import "server-only";

import { createHash, randomUUID } from "node:crypto";

import { z } from "zod";

import {
  VAT_PROOF_KINDS,
  VAT_PROOF_KIND_LABELS,
  namedPaymentShares,
} from "@/lib/billing/withholding-evidence";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";

import {
  CREDIT_EDITORS,
  SCAN_MIME,
  WHT_EVIDENCE_BUCKET,
  fromCreditDbError,
  isoDate,
  reasonText,
  requiredNaira,
  textOf,
  type ScanLink,
  type WhtScan,
} from "./credit-notes";
import { loadVatProofTracker } from "./vat-proofs-data";

/**
 * Proof of VAT withheld at source (slice AC.1; the accountant's answer 10), mirroring the WHT
 * credit-note tracker: a client that withholds VAT sends a VAT withholding schedule, a remittance
 * receipt or the TaxPro-Max VAT credit note; Finance records its number, date and amount against
 * the payments it covers, with an optional scan (PDF, PNG or JPEG, checked by its first bytes) in
 * the private `billing-evidence` bucket at {organisation_id}/vat/{id}.{type}. Insert-only; a
 * mistaken record is voided with a reason. The proof is at most the VAT withheld recorded on the
 * payments it names, shared in proportion to it. Owner or Finance, through mutate() and SQL
 * functions that check the role again; Lira registers them as agent: false. Scans and URLs are
 * never logged.
 */

const reload = "Reload the page and try again";
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

export const recordVatProofSchema = z.object({
  clientId: z.uuid(reload),
  kind: z.enum(VAT_PROOF_KINDS, "Choose what the client sent"),
  allocationIds: z
    .string()
    .transform((v) => [...new Set(v.split(/[\s,]+/).filter(Boolean))])
    .pipe(
      z
        .array(z.uuid("Choose the payments it covers"))
        .min(1, "Choose the payments it covers")
        .max(200),
    ),
  reference: textOf(1, 100, "the number on it"),
  issuedOn: isoDate,
  amount: requiredNaira,
});

export const voidVatProofSchema = z.object({
  proofId: z.uuid(reload),
  reason: reasonText,
});

export const vatProofScanSchema = z.object({ proofId: z.uuid(reload) });

export async function previewRecordVatProof(
  ctx: Ctx,
  data: z.output<typeof recordVatProofSchema>,
  hasScan = false,
): Promise<CapabilityPreview> {
  const today = lagosToday();
  if (data.issuedOn > today) {
    throw new MutationError("invalid", "The proof's date isn't in the future.");
  }
  const tracker = await loadVatProofTracker(ctx.supabase, ctx.organisationId, today, {
    clientId: data.clientId,
  });
  const rows = data.allocationIds.map((id) => tracker.rows.find((r) => r.allocationId === id));
  if (rows.some((r) => !r || r.state !== "awaited")) {
    throw new MutationError(
      "invalid",
      `Each payment must be this client's, with VAT withheld and still awaiting proof. ${reload}.`,
    );
  }
  const recorded = rows.reduce((s, r) => s + r!.vatWithheldKobo, 0n);
  const amount = data.amount!;
  if (amount > recorded) {
    throw new MutationError(
      "invalid",
      `The proof is more than the ${formatNaira(recorded)} VAT withheld on the payments it covers. Add the payments it covers.`,
    );
  }
  const shares = new Map(
    namedPaymentShares(
      amount,
      rows.map((r) => ({ allocationId: r!.allocationId, recordedKobo: r!.vatWithheldKobo })),
    ).map((sh) => [sh.allocationId, sh.shareKobo]),
  );
  return {
    summary: `Records the client's ${VAT_PROOF_KIND_LABELS[data.kind].toLowerCase()} ${data.reference} of ${formatDate(data.issuedOn)} for ${formatNaira(amount)} of VAT withheld, covering ${rows.length} ${rows.length === 1 ? "payment" : "payments"}${hasScan ? ", with the scan" : ""}.${amount < recorded ? ` It is ${formatNaira(recorded - amount)} less than the VAT withheld on them: follow it up with the client.` : ""}`,
    changes: rows.map((r) => ({
      label: `${r!.invoiceNumber} · ${formatDate(r!.date)}`,
      before: `Awaiting · ${formatNaira(r!.vatWithheldKobo)}`,
      after:
        shares.get(r!.allocationId) === r!.vatWithheldKobo
          ? "Received"
          : `Received · share ${formatNaira(shares.get(r!.allocationId) ?? 0n)}`,
    })),
  };
}

/** The spec for one proof; the scan (checked bytes) rides along when there is one. */
export function recordVatProofSpec(
  scan: WhtScan | null = null,
): MutationSpec<typeof recordVatProofSchema, { proofId: string }> {
  return {
    schema: recordVatProofSchema,
    area: "collections",
    roles: CREDIT_EDITORS,
    run: async (ctx) => {
      const { supabase, organisationId, data } = ctx;
      const id = randomUUID();
      let path: string | null = null;
      const admin = createAdminSupabase({ channel: "web" });
      if (scan) {
        path = `${organisationId}/vat/${id}.${scan.type}`;
        const upload = await admin.storage.from(WHT_EVIDENCE_BUCKET).upload(path, scan.bytes, {
          contentType: SCAN_MIME[scan.type],
          upsert: false,
        });
        if (upload.error) {
          console.error("vat_proof_scan.upload_failed:", upload.error.name);
          throw new MutationError("failed", "The scan didn't upload. Try again in a minute.");
        }
      }
      const { data: saved, error } = await supabase.rpc("record_vat_withholding_proof", {
        p_organisation_id: organisationId,
        p_id: id,
        p_client_id: data.clientId,
        p_kind: data.kind,
        p_reference: data.reference,
        p_issued_on: data.issuedOn,
        p_amount_kobo: data.amount!.toString(),
        p_allocation_ids: data.allocationIds,
        ...(scan
          ? {
              p_scan_type: scan.type,
              p_scan_sha256: createHash("sha256").update(scan.bytes).digest("hex"),
              p_scan_size_bytes: scan.bytes.length,
            }
          : {}),
      });
      if (error) {
        if (path) {
          const { error: removeError } = await admin.storage
            .from(WHT_EVIDENCE_BUCKET)
            .remove([path]);
          if (removeError) console.error("vat_proof_scan.remove_failed:", removeError.name);
        }
        fromCreditDbError(error);
      }
      return { proofId: saved! };
    },
  };
}

export const recordVatProofPreview: PreviewFn<typeof recordVatProofSchema> = (ctx) =>
  previewRecordVatProof(ctx, ctx.data);

export async function previewVoidVatProof(
  ctx: Ctx,
  data: z.output<typeof voidVatProofSchema>,
): Promise<CapabilityPreview> {
  const tracker = await loadVatProofTracker(ctx.supabase, ctx.organisationId, lagosToday());
  const proof = tracker.proofs.find((p) => p.id === data.proofId);
  if (!proof || proof.voided) {
    throw new MutationError("invalid", `That proof isn't standing. ${reload}.`);
  }
  return {
    summary: `Voids the proof of VAT withheld ${proof.reference} (${formatNaira(proof.amountKobo)}). Its ${proof.allocations} ${proof.allocations === 1 ? "payment is" : "payments are"} awaited again.`,
    changes: [{ label: proof.reference, before: "Received", after: "Voided" }],
  };
}

export const voidVatProofSpec: MutationSpec<typeof voidVatProofSchema, { voidId: string }> = {
  area: "collections",
  schema: voidVatProofSchema,
  roles: CREDIT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: id, error } = await supabase.rpc("void_vat_withholding_proof", {
      p_organisation_id: organisationId,
      p_id: data.proofId,
      p_reason: data.reason,
    });
    if (error) fromCreditDbError(error);
    return { voidId: id! };
  },
};

export const voidVatProofPreview: PreviewFn<typeof voidVatProofSchema> = (ctx) =>
  previewVoidVatProof(ctx, ctx.data);

/** A 60-second signed URL for a proof's scan; open_vat_withholding_proof_scan decides. */
export async function vatProofScanLink(
  supabase: Ctx["supabase"],
  organisationId: string,
  id: string,
): Promise<ScanLink> {
  if (!UUID_RE.test(id)) return { ok: false, message: "That scan wasn't found." };
  const { data, error } = await supabase.rpc("open_vat_withholding_proof_scan", {
    p_organisation_id: organisationId,
    p_id: id,
  });
  if (error) {
    return {
      ok: false,
      message:
        error.code === "42501" ? "The owner or Finance opens scans." : "That scan wasn't found.",
    };
  }
  const parsed = z
    .object({
      storage_path: z.string().regex(/^[0-9a-f-]{36}\/vat\/[0-9a-f-]{36}\.(pdf|png|jpg)$/),
      scan_type: z.enum(["pdf", "png", "jpg"]),
    })
    .parse(data);
  // The path the database gave must be this company's and this record's.
  if (!parsed.storage_path.startsWith(`${organisationId}/vat/${id.toLowerCase()}.`)) {
    return { ok: false, message: "That scan wasn't found." };
  }
  const { data: signed, error: signError } = await createAdminSupabase()
    .storage.from(WHT_EVIDENCE_BUCKET)
    .createSignedUrl(parsed.storage_path, 60, {
      download: `vat-withheld-proof.${parsed.scan_type}`,
    });
  if (signError || !signed?.signedUrl) {
    console.error("vat_proof_scan.sign_failed:", signError?.name ?? "no url");
    return { ok: false, message: "The scan can't be opened now. Try again in a minute." };
  }
  return { ok: true, url: signed.signedUrl };
}

export const openVatProofScanSpec: MutationSpec<typeof vatProofScanSchema, ScanLink> = {
  area: "collections",
  schema: vatProofScanSchema,
  roles: CREDIT_EDITORS,
  run: async ({ supabase, organisationId, data }) =>
    vatProofScanLink(supabase, organisationId, data.proofId),
};
