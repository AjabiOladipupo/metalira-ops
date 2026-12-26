import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { connection } from "next/server";
import { z } from "zod";

import {
  APPLICANT_NOTICE,
  applicationSchema,
  MAX_PUBLIC_CV_BYTES,
  NOT_TAKING,
  type ApplicationResult,
  type PublicOpening,
} from "@/lib/applications";
import { sanitiseFileName, sniffDocumentType } from "@/lib/contract-documents";
import { CV_BUCKET } from "@/lib/hiring";
import { errorSummary } from "@/lib/observability/scrub";
import { clientIp } from "@/server/identity/worker-sign-in";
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
  privacy_url: z.string().nullable(),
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
  };
}

const closed: ApplicationResult = { ok: false, message: NOT_TAKING };

/**
 * Where a try came from, hashed. On Vercel the address is always there; without it nothing is taken
 * (local and CI runs, where every visitor is one machine, share a key).
 */
function fromAddress(headers: { get(name: string): string | null }): string | null {
  const ip = clientIp(headers) ?? (process.env.VERCEL ? null : "local");
  return ip ? createHash("sha256").update(`apply:${ip}`).digest("hex") : null;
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
      message: "Attach your CV as a PDF of 4 MB or less.",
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

  const address = fromAddress(headers);
  if (!address) return closed;
  const admin = createAdminSupabase({ channel: "system" });
  let path: string | null = null;
  let keep = false;
  try {
    const claim = await admin.rpc("claim_public_application", {
      p_code: code,
      p_address: address,
    });
    if (claim.error) throw new Error(`claim ${claim.error.code}`);
    if (!claim.data) return closed;

    const fileId = cv ? randomUUID() : null;
    if (cv) {
      path = `${claim.data}/${fileId}.pdf`;
      const stored = await admin.storage
        .from(CV_BUCKET)
        .upload(path, cv.bytes, { contentType: "application/pdf", upsert: false });
      if (stored.error) throw new Error("upload failed");
    }
    const { data, error } = await admin.rpc("record_public_application", {
      p_code: code,
      p_notice_version: APPLICANT_NOTICE.version,
      p_first_name: a.firstName,
      p_last_name: a.lastName,
      p_email: a.email || undefined,
      p_phone: a.phone || undefined,
      p_summary: a.message || undefined,
      p_file_id: fileId ?? undefined,
      p_file_name: cv?.fileName,
      p_size_bytes: cv?.bytes.length,
      p_sha256: cv ? createHash("sha256").update(cv.bytes).digest("hex") : undefined,
    });
    // Two sent at once: the first stands.
    if (error?.code === "23505") return { ok: true };
    if (error?.code === "23514" || error?.code === "MLHG2") {
      return { ok: false, message: "Check what you typed, then send it again." };
    }
    if (error) throw new Error(`record ${error.code}`);
    keep = data === "added";
    // "kept" answers as "added" does, so nobody learns who has applied.
    return data === "added" || data === "kept" ? { ok: true } : closed;
  } catch (error) {
    console.error("applications.failed:", errorSummary(error));
    return { ok: false, message: "That didn't work. Try again in a minute." };
  } finally {
    if (path && !keep) {
      // The daily sweep takes it if this doesn't.
      const removed = await admin.storage.from(CV_BUCKET).remove([path]);
      if (removed.error) console.error("applications.cv_remove_failed:", removed.error.name);
    }
  }
}
