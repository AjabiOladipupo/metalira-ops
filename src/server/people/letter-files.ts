import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";

import { LETTERS_BUCKET } from "@/lib/letters";
import { errorSummary } from "@/lib/observability/scrub";
import { STAFF_DOCUMENTS_BUCKET } from "@/lib/staff-documents";
import { loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { loadLogoPng } from "@/server/pdf/logo";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { renderLetterPdf, type LetterForPdf, type SignatureForPdf } from "./letter-pdf";

/**
 * A letter's stored PDFs (slice 2.2a), made by the server with the secret key.
 *
 * - `sent`: what the person reads, made the first time anybody opens the letter. Nobody can sign before it
 *   is stored and the database holds its fingerprint.
 * - `signed`: the same text with the page of facts, made after they sign, then put in their Documents (2.1).
 *
 * Each is stored once, without overwrite. Two makers at once: the one stored first stands, the other reads
 * it back and records that one's fingerprint. Whoever calls has already checked who may open the letter.
 * Logs carry error names only: never a path, a name or the text.
 */
type Admin = SupabaseClient<Database>;
export type LetterCopy = "sent" | "signed";

export const letterPath = (organisationId: string, letterId: string, which: LetterCopy) =>
  `${organisationId}/${letterId}-${which}.pdf`;

export const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

export function alreadyThere(error: Error): boolean {
  const e = error as Error & { statusCode?: unknown; status?: unknown };
  return String(e.statusCode ?? e.status ?? "") === "409" || /already exists/i.test(error.message);
}

export async function readStored(admin: Admin, bucket: string, path: string): Promise<Uint8Array> {
  const { data, error } = await admin.storage.from(bucket).download(path);
  if (error || !data) throw new Error("A letter's file could not be read");
  return new Uint8Array(await data.arrayBuffer());
}

async function loadForPdf(admin: Admin, organisationId: string, letterId: string) {
  const { data, error } = await admin
    .from("letters")
    .select(
      "id, name, kind, signer_name, signer_role, signer_email, sent_at, letter_contents ( body, body_sha256, company_name, company_address, logo_path, person_name, staff_id, sent_pdf_sha256, signed_pdf_sha256 ), letter_signatures ( answer, typed_name, statement, at, checked_with, pdf_sha256, body_sha256, pin_set_at, invite_sent_at, invite_sent_by, invite_by_sender )",
    )
    .eq("organisation_id", organisationId)
    .eq("id", letterId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the letter (${error.code})`);
  const one = <T>(v: T | T[] | null | undefined): T | null =>
    Array.isArray(v) ? (v[0] ?? null) : (v ?? null);
  const content = one(data?.letter_contents);
  if (!data || !content) throw new Error("The letter wasn't found");
  return { letter: data, content, signature: one(data.letter_signatures) };
}

/** Makes and records a copy if there is none yet, and gives its fingerprint. */
export async function ensureLetterPdf(
  organisationId: string,
  letterId: string,
  which: LetterCopy,
): Promise<string> {
  const admin = createAdminSupabase({ channel: "system" });
  const { letter, content, signature } = await loadForPdf(admin, organisationId, letterId);
  const recorded = which === "sent" ? content.sent_pdf_sha256 : content.signed_pdf_sha256;
  if (recorded) return recorded;

  const [logoPng, style] = await Promise.all([
    loadLogoPng(admin, content.logo_path),
    loadDocumentStyle(admin, organisationId, letter.sent_at),
  ]);
  const forPdf: LetterForPdf = {
    name: letter.name,
    kind: letter.kind === "sign" ? "sign" : "confirm",
    body: content.body,
    companyName: content.company_name,
    companyAddress: content.company_address,
    personName: content.person_name,
    staffId: content.staff_id,
    signerName: letter.signer_name,
    signerRole: letter.signer_role,
    signerEmail: letter.signer_email,
    sentAt: letter.sent_at,
    logoPng,
    documentStyle: styleOnly(style),
  };
  let facts: SignatureForPdf | null = null;
  if (which === "signed") {
    if (signature?.answer !== "signed" || !signature.typed_name || !signature.pdf_sha256) {
      throw new Error("The letter isn't signed in the app");
    }
    facts = {
      typedName: signature.typed_name,
      statement: signature.statement,
      at: signature.at,
      checkedWith: signature.checked_with === "pin" ? "pin" : "password",
      pdfSha256: signature.pdf_sha256,
      bodySha256: signature.body_sha256,
      pinSetAt: signature.pin_set_at,
      inviteSentAt: signature.invite_sent_at,
      inviteSentBy: signature.invite_sent_by,
      inviteBySender: signature.invite_by_sender === true,
    };
  }
  const made = await renderLetterPdf(forPdf, facts);
  const path = letterPath(organisationId, letterId, which);
  const { error } = await admin.storage
    .from(LETTERS_BUCKET)
    .upload(path, made, { contentType: "application/pdf", upsert: false });
  if (error && !alreadyThere(error)) throw new Error("A letter's PDF could not be stored");
  // Always the stored bytes, never the ones just made: two servers may have made one each.
  const bytes = await readStored(admin, LETTERS_BUCKET, path);
  const { data, error: refused } = await admin.rpc("record_letter_pdf", {
    p_organisation_id: organisationId,
    p_letter_id: letterId,
    p_which: which,
    p_sha256: sha256(bytes),
    p_size_bytes: bytes.length,
  });
  if (refused || !data) throw new Error(`The letter's PDF was not recorded (${refused?.code})`);
  return data;
}

/** The stored bytes, or an error when they aren't what the database recorded. */
export async function readLetterPdf(
  organisationId: string,
  letterId: string,
  which: LetterCopy,
  recorded: string,
): Promise<Uint8Array> {
  const bytes = await readStored(
    createAdminSupabase({ channel: "system" }),
    LETTERS_BUCKET,
    letterPath(organisationId, letterId, which),
  );
  if (sha256(bytes) !== recorded) throw new Error("A letter's file isn't the one recorded");
  return bytes;
}

/**
 * After a signature: makes the signed copy and puts the same bytes in the person's Documents. While
 * Documents is off that part waits; the daily job does it once it is on. Safe to run again.
 */
export async function finishSignedLetter(
  organisationId: string,
  letterId: string,
): Promise<boolean> {
  try {
    const recorded = await ensureLetterPdf(organisationId, letterId, "signed");
    const admin = createAdminSupabase({ channel: "system" });
    const { data: org } = await admin
      .from("organisations")
      .select("documents_enabled, people_enabled")
      .eq("id", organisationId)
      .maybeSingle();
    if (!org?.documents_enabled || !org.people_enabled) return false;
    const bytes = await readLetterPdf(organisationId, letterId, "signed", recorded);
    const { error } = await admin.storage
      .from(STAFF_DOCUMENTS_BUCKET)
      .upload(`${organisationId}/${letterId}.pdf`, bytes, {
        contentType: "application/pdf",
        upsert: false,
      });
    // One already there is filed already, or the database says it is too old and the sweep takes it first.
    if (error && !alreadyThere(error)) throw new Error("The signed copy could not be stored");
    const filed = await admin.rpc("file_signed_letter", {
      p_organisation_id: organisationId,
      p_letter_id: letterId,
    });
    if (filed.error) throw new Error(`The signed copy was not filed (${filed.error.code})`);
    return true;
  } catch (error) {
    console.error("letters.finish_failed:", errorSummary(error));
    return false;
  }
}
