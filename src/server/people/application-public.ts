import "server-only";

import { createHash, createHmac } from "node:crypto";
import { isIPv6 } from "node:net";

import { after, connection } from "next/server";
import { z } from "zod";

import {
  APPLICANT_NOTICE,
  applicationSchema,
  CV_TOO_BIG,
  NO_CV_WRITE_INSTEAD,
  MAX_PUBLIC_CV_BYTES,
  NOT_TAKING,
  type ApplicationResult,
  type PublicOpening,
} from "@/lib/applications";
import { sanitiseFileName, sniffDocumentType } from "@/lib/contract-documents";
import { CV_BUCKET } from "@/lib/hiring";
import { errorSummary } from "@/lib/observability/scrub";
import { clientIp } from "@/server/identity/worker-sign-in";
import { derivePiiSubkey } from "@/server/crypto/pii";
import { legalDocumentApproved } from "@/server/legal/approved";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * The signed-out application page (slice 5.4b). Nothing is trusted: the database decides whether the link
 * takes applications, counts the try and records the applicant. While the applicant notice isn't approved
 * nothing is even looked up. Logs carry error names only, never a name, an address or a file.
 */
const CODE = /^[A-Za-z0-9_-]{22}$/;

/** The server's half of the lock; private.applicant_notice_version() is the database's. */
export const applicationPageUnlocked = () => legalDocumentApproved(APPLICANT_NOTICE);

const openingRow = z.object({
  title: z.string(),
  description: z.string().nullable(),
  company_name: z.string(),
  privacy_email: z.string(),
  privacy_url: z.string(),
  cv_open: z.boolean(),
  notice_version: z.string(),
});

export async function loadPublicOpening(code: string): Promise<PublicOpening | null> {
  await connection();
  if (!applicationPageUnlocked() || !CODE.test(code)) return null;
  const { data, error } = await createAdminSupabase({ channel: "system" }).rpc(
    "public_job_opening",
    { p_code: code },
  );
  if (error) throw new Error(`An application link could not be checked (${error.code})`);
  if (!data) return null;
  const o = openingRow.parse(data);
  // The words shown must be the words approved.
  if (o.notice_version !== APPLICANT_NOTICE.version) return null;
  return {
    title: o.title,
    description: o.description,
    companyName: o.company_name,
    privacyEmail: o.privacy_email,
    privacyUrl: o.privacy_url,
    cvOpen: o.cv_open,
  };
}

const claimRow = z.object({ organisation_id: z.uuid(), file_id: z.uuid().nullable() });

const closed: ApplicationResult = { ok: false, message: NOT_TAKING };

/**
 * One person's IPv6 is a whole /64, so that is what is counted, and again by /56, which one customer may
 * hold; a mapped IPv4 is its IPv4.
 */
export function networkOf(ip: string, prefix: 64 | 56 = 64): string {
  const bare = ip.split("%")[0]!.toLowerCase();
  const mapped = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/.exec(bare);
  if (mapped) return mapped[1]!;
  if (!isIPv6(bare)) return bare;
  const [head = "", tail] = bare.split("::");
  const groups = (part: string) => (part === "" ? [] : part.split(":"));
  const front = groups(head);
  const back = tail === undefined ? [] : groups(tail);
  // A trailing dotted part stands for two groups.
  const size = front.length + back.length + (bare.includes(".") ? 1 : 0);
  const all = [...front, ...Array<string>(Math.max(0, 8 - size)).fill("0"), ...back];
  const top = all.slice(0, 4).map((g) => Number.parseInt(g || "0", 16));
  if (prefix === 56) top[3] = top[3]! & 0xff00;
  return `${top.map((g) => g.toString(16)).join(":")}::/${prefix}`;
}

/**
 * Where a try came from, hashed with a key only the server has (made from PII_ENCRYPTION_KEY), so the
 * stored value can't be turned back into an address. On Vercel the address is always there; without it
 * nothing is taken (local and CI runs, where every visitor is one machine, share a key).
 */
function fromAddress(headers: { get(name: string): string | null }) {
  const ip = clientIp(headers) ?? (process.env.VERCEL ? null : "local");
  if (!ip) return null;
  const hashed = (purpose: string, value: string) =>
    createHmac("sha256", derivePiiSubkey(purpose)).update(value).digest("hex");
  return {
    address: hashed("apply-network-key", networkOf(ip)),
    network: hashed("apply-wide-network-key", networkOf(ip, 56)),
  };
}

const text = (form: FormData, key: string) => {
  const v = form.get(key);
  return typeof v === "string" ? v : "";
};

export async function submitApplication(
  code: string,
  form: FormData,
  headers: { get(name: string): string | null },
): Promise<ApplicationResult> {
  if (!applicationPageUnlocked() || !CODE.test(code)) return closed;
  // A box people don't see. Whatever fills it is told it worked, and nothing is kept.
  if (text(form, "website") !== "") return { ok: true };

  const parsed = applicationSchema.safeParse({
    firstName: text(form, "firstName"),
    lastName: text(form, "lastName"),
    email: text(form, "email"),
    phone: text(form, "phone"),
    message: text(form, "message"),
  });
  if (!parsed.success) {
    const issue = parsed.error.issues[0]!;
    return { ok: false, message: issue.message, field: String(issue.path[0] ?? "") };
  }
  const a = parsed.data;

  const file = form.get("cv");
  let cv: { bytes: Uint8Array; fileName: string } | null = null;
  if (file instanceof File && (file.size > 0 || file.name !== "")) {
    const notPdf: ApplicationResult = {
      ok: false,
      field: "cv",
      message: CV_TOO_BIG,
    };
    if (file.size === 0 || file.size > MAX_PUBLIC_CV_BYTES) return notPdf;
    const bytes = new Uint8Array(await file.arrayBuffer());
    // The first bytes, whatever the name or type says.
    if (sniffDocumentType(bytes) !== "pdf") return notPdf;
    cv = { bytes, fileName: sanitiseFileName(file.name, "pdf") };
  }
  if (!cv && a.message === "") {
    return { ok: false, field: "message", message: "Write a few words or attach your CV." };
  }

  const from = fromAddress(headers);
  if (!from) return closed;
  const admin = createAdminSupabase({ channel: "system" });
  // A file is taken away again only when we know nothing names it: kept, or a refusal. After anything
  // unclear it is left to the daily sweep, because the application may have been saved.
  let path: string | null = null;
  const discard = () => {
    const name = path;
    if (!name) return;
    // After the answer, so that how long it took says nothing.
    after(async () => {
      const removed = await admin.storage.from(CV_BUCKET).remove([name]);
      if (removed.error) console.error("applications.cv_remove_failed:", removed.error.name);
    });
  };
  try {
    const claim = await admin.rpc("claim_public_application", {
      p_code: code,
      p_address: from.address,
      p_network: from.network,
      p_cv_bytes: cv?.bytes.length ?? 0,
    });
    if (claim.error) throw new Error(`claim ${claim.error.code}`);
    if (!claim.data) return closed;
    const room = claimRow.parse(claim.data);

    // No room for the file and nothing written: nothing is recorded, so that a later send isn't taken
    // for a repeat. Said before looking for an earlier application, so it is the same for everyone.
    if (cv && !room.file_id && a.message === "") {
      return { ok: false, field: "message", message: NO_CV_WRITE_INSTEAD };
    }

    // No room for the file: the rest is still taken, and they are told.
    const kept = room.file_id ? cv : null;
    if (kept) {
      const name = `${room.organisation_id}/p-${room.file_id}.pdf`;
      const stored = await admin.storage
        .from(CV_BUCKET)
        .upload(name, kept.bytes, { contentType: "application/pdf", upsert: false });
      if (stored.error) throw new Error("upload failed");
      path = name;
    }
    const sent: ApplicationResult = { ok: true, ...(cv && !kept ? { withoutCv: true } : {}) };
    const { data, error } = await admin.rpc("record_public_application", {
      p_code: code,
      p_notice_version: APPLICANT_NOTICE.version,
      p_first_name: a.firstName,
      p_last_name: a.lastName,
      p_email: a.email || undefined,
      p_phone: a.phone || undefined,
      p_summary: a.message || undefined,
      p_file_id: kept ? room.file_id! : undefined,
      p_file_name: kept?.fileName,
      p_size_bytes: kept?.bytes.length,
      p_sha256: kept ? createHash("sha256").update(kept.bytes).digest("hex") : undefined,
    });
    // Two sent at once: the first stands.
    if (error?.code === "23505") {
      discard();
      return sent;
    }
    if (error?.code === "23514" || error?.code === "MLHG2") {
      discard();
      return { ok: false, message: "Check what you typed, then send it again." };
    }
    if (error) throw new Error(`record ${error.code}`);
    if (data !== "added") discard();
    // "kept" answers as "added" does, so nobody learns who has applied.
    return data === "added" || data === "kept" ? sent : closed;
  } catch (error) {
    console.error("applications.failed:", errorSummary(error));
    return { ok: false, message: "That didn't work. Try again in a minute." };
  }
}
