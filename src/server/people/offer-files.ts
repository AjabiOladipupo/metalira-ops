import "server-only";

import { LETTERS_BUCKET } from "@/lib/letters";
import { errorSummary } from "@/lib/observability/scrub";
import { STAFF_DOCUMENTS_BUCKET } from "@/lib/staff-documents";
import { loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { loadLogoPng } from "@/server/pdf/logo";
import { createAdminSupabase } from "@/server/supabase/admin";

import {
  alreadyThere,
  letterPath,
  readLetterPdf,
  readStored,
  sha256,
  type LetterCopy,
} from "./letter-files";
import { renderLetterPdf, type AcceptanceForPdf } from "./letter-pdf";

/**
 * A job offer's stored PDFs (slice 2.2b), beside the letters' and by the same rules: made once, stored
 * without overwrite, and fingerprinted from the stored bytes. `sent` before anybody can answer; `signed` is the
 * accepted copy, whose last page says it was accepted from an emailed link with nobody signed in.
 */
export async function ensureOfferPdf(
  organisationId: string,
  offerId: string,
  which: LetterCopy,
): Promise<string> {
  const admin = createAdminSupabase({ channel: "system" });
  const { data, error } = await admin
    .from("job_offers")
    .select(
      "id, name, email, signer_name, signer_role, signer_email, sent_at, job_offer_contents ( body, body_sha256, company_name, company_address, logo_path, person_name, sent_pdf_sha256, signed_pdf_sha256 ), job_offer_answers ( answer, typed_name, statement, at, email, link_sent_at, pdf_sha256, body_sha256 )",
    )
    .eq("organisation_id", organisationId)
    .eq("id", offerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the offer (${error.code})`);
  const one = <T>(v: T | T[] | null | undefined): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
  const content = one(data?.job_offer_contents);
  if (!data || !content) throw new Error("The offer wasn't found");
  const recorded = which === "sent" ? content.sent_pdf_sha256 : content.signed_pdf_sha256;
  if (recorded) return recorded;

  let acceptance: AcceptanceForPdf | null = null;
  if (which === "signed") {
    const a = one(data.job_offer_answers);
    if (a?.answer !== "accepted" || !a.typed_name || !a.pdf_sha256) {
      throw new Error("The offer wasn't accepted");
    }
    acceptance = {
      typedName: a.typed_name,
      statement: a.statement,
      at: a.at,
      email: a.email,
      linkSentAt: a.link_sent_at,
      pdfSha256: a.pdf_sha256,
      bodySha256: a.body_sha256,
    };
  }
  const [logoPng, style] = await Promise.all([
    loadLogoPng(admin, content.logo_path),
    loadDocumentStyle(admin, organisationId, data.sent_at),
  ]);
  const made = await renderLetterPdf(
    {
      name: data.name,
      kind: "sign",
      body: content.body,
      companyName: content.company_name,
      companyAddress: content.company_address,
      personName: content.person_name,
      staffId: null,
      signerName: data.signer_name,
      signerRole: data.signer_role,
      signerEmail: data.signer_email,
      sentAt: data.sent_at,
      logoPng,
      documentStyle: styleOnly(style),
    },
    null,
    acceptance,
  );
  const path = letterPath(organisationId, offerId, which);
  const { error: refused } = await admin.storage
    .from(LETTERS_BUCKET)
    .upload(path, made, { contentType: "application/pdf", upsert: false });
  if (refused && !alreadyThere(refused)) throw new Error("An offer's PDF could not be stored");
  const bytes = await readStored(admin, LETTERS_BUCKET, path);
  const saved = await admin.rpc("record_offer_pdf", {
    p_offer_id: offerId,
    p_which: which,
    p_sha256: sha256(bytes),
    p_size_bytes: bytes.length,
  });
  if (saved.error || !saved.data) {
    throw new Error(`The offer's PDF was not recorded (${saved.error?.code})`);
  }
  return saved.data;
}

/**
 * Makes the accepted copy; and, once they have signed the same text in the app, puts the same bytes in their
 * Documents. Safe to run again: the daily job does what was left.
 */
export async function finishAcceptedOffer(
  organisationId: string,
  offerId: string,
  file: boolean,
): Promise<boolean> {
  try {
    const recorded = await ensureOfferPdf(organisationId, offerId, "signed");
    if (!file) return true;
    const bytes = await readLetterPdf(organisationId, offerId, "signed", recorded);
    const admin = createAdminSupabase({ channel: "system" });
    const { error } = await admin.storage
      .from(STAFF_DOCUMENTS_BUCKET)
      .upload(`${organisationId}/${offerId}.pdf`, bytes, {
        contentType: "application/pdf",
        upsert: false,
      });
    if (error && !alreadyThere(error)) throw new Error("The accepted copy could not be stored");
    const filed = await admin.rpc("file_accepted_offer", { p_offer_id: offerId });
    if (filed.error) throw new Error(`The accepted copy was not filed (${filed.error.code})`);
    return true;
  } catch (error) {
    console.error("offers.finish_failed:", errorSummary(error));
    return false;
  }
}

/** The 06:00 job's part: accepted copies still to be made, or put on somebody's file. */
export async function finishOffers(deadline: number): Promise<number> {
  const { data, error } = await createAdminSupabase({ channel: "system" }).rpc("offers_to_finish", {
    p_limit: 100,
  });
  if (error) throw new Error(`Could not list accepted offers to finish (${error.code})`);
  let finished = 0;
  for (const o of data ?? []) {
    if (Date.now() >= deadline) break;
    if (await finishAcceptedOffer(o.organisation_id, o.offer_id, o.file)) finished += 1;
  }
  return finished;
}
