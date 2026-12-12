import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { bankTrustFor, type BankTrust, type NameResult } from "@/lib/bank-verification";
import { last4Matches } from "@/lib/company-bank";
import { invoiceFileName, type InvoiceDocumentInput } from "@/lib/billing/invoice-document";
import { lagosToday } from "@/lib/dates";
import { toKobo } from "@/lib/money";
import { bankVerificationRequiredFrom } from "@/server/billing/bank-verification-config";
import { companyBankContext } from "@/server/billing/company-bank";
import { PiiDecryptError, decryptPiiBytes } from "@/server/crypto/pii";
import { loadLogoPng } from "@/server/pdf/logo";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { renderInvoicePdf } from "./invoice-pdf";

/**
 * Invoice PDFs (slice 6.3; docs/PHASE_6.md 6.3 and "Choices made" on the invoice PDF).
 *
 * - `makeInvoiceDocument(org, invoice)`: once an invoice is posted, render its PDF from what was
 *   posted (the supplier and client snapshots, the lines, the totals and the VAT treatment),
 *   upload it to the private `invoices` bucket without overwriting, and record it
 *   (`record_invoice_document`, the secret key). Idempotent: a PDF already recorded is kept.
 *   Run inside `after()` when posting, synchronously before a send, and from "Make the PDF".
 * - The bank details: the account post_invoice chose (`invoices.organisation_bank_account_id`),
 *   read through `org_bank_account_as_of` at the moment posting read it
 *   (`invoice_document_bank_at`), decrypted with pii.ts into a buffer that is zeroed once the PDF
 *   (or the email) is made, and refused when it doesn't decrypt or its last 4 digits aren't the
 *   ones the invoice shows (slice 2.3's rule).
 * - `invoiceDownloadLink`: a 60-second signed URL, signed with the secret key only after
 *   `open_invoice_document`, called as the signed-in user, said yes and audited the download.
 *
 * Never logged: PDF bytes, object paths, signed URLs, the account number, names or amounts. Logs
 * carry error names and codes only.
 */

type Client = SupabaseClient<Database>;

export const INVOICES_BUCKET = "invoices";
export const INVOICE_URL_SECONDS = 60;

export class InvoiceDocumentError extends Error {
  override name = "InvoiceDocumentError";
  constructor(
    readonly reason: "not_found" | "not_posted" | "bank_unreadable" | "storage" | "inconsistent",
    message: string,
  ) {
    super(message);
  }
}

export const BANK_UNREADABLE_MESSAGE =
  "The company's bank account for this invoice can't be read. Ask an owner to check it in Settings > Bank account.";

/** Object path in the bucket: the database fixes the same one from the row's ids. */
export function invoiceObjectPath(organisationId: string, invoiceId: string): string {
  return `${organisationId}/${invoiceId}.pdf`;
}

const kobo = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => toKobo(v));

const postedRow = z.object({
  id: z.uuid(),
  lifecycle: z.enum(["draft", "posted", "discarded"]),
  number: z.string().nullable(),
  client_id: z.uuid(),
  period_from: z.string(),
  period_to: z.string(),
  issue_date: z.string().nullable(),
  due_date: z.string().nullable(),
  terms_days: z.number().int().nullable(),
  organisation_bank_account_id: z.uuid().nullable(),
  vat_treatment: z.enum(["standard", "exempt", "zero_rated", "not_registered", "not_charged"]),
  vat_rate_bps: z.number().int(),
  vat_reference: z.string().nullable(),
  vat_off_basis: z.enum(["exempt_supply", "other"]).nullable(),
  vat_off_note: z.string().nullable(),
  small_business_footer: z.string().max(200).nullable(),
  client_deducts_wht: z.enum(["expected", "not_deducted"]),
  client_withholds_vat: z.boolean(),
  subtotal_kobo: kobo,
  vat_kobo: kobo,
  total_kobo: kobo,
  expected_wht_kobo: kobo,
  expected_vat_withheld_kobo: kobo,
  supplier_legal_name: z.string().nullable(),
  supplier_trading_name: z.string().nullable(),
  supplier_rc_number: z.string().nullable(),
  supplier_tin: z.string().nullable(),
  supplier_address: z.string().nullable(),
  client_legal_name: z.string().nullable(),
  client_address: z.string().nullable(),
  client_tin: z.string().nullable(),
  contract_reference: z.string().nullable(),
  contract_name: z.string().nullable(),
  // FP.5: a deposit invoice and its date of payment.
  kind: z.enum(["regular", "deposit"]),
  deposit_paid_on: z.string().nullable(),
});

/** A line's kobo: only a deposit deduction is negative (FP.5). */
const signedKobo = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => toKobo(v));

const lineRow = z.object({
  position: z.number().int(),
  kind: z.enum([
    "work",
    "overtime",
    "fixed",
    "job",
    "manual",
    "deposit",
    "deposit_deduction",
    "cost",
    "milestone",
  ]),
  unit: z.enum([
    "shift",
    "hour",
    "visit",
    "month",
    "job",
    "overtime_hour",
    "manual",
    "deposit",
    "deposit_deduction",
    "cost",
    "milestone",
  ]),
  description: z.string(),
  source_summary: z.string(),
  quantity: z.string(),
  unit_rate_kobo: signedKobo,
  amount_kobo: signedKobo,
  vatable: z.boolean(),
  disbursement: z.boolean(),
  manual_reason: z.string().nullable(),
  deduction_vat_kobo: signedKobo.nullable(),
});

/** A posted invoice as the document prints it, without the bank details. */
export interface PostedInvoice {
  id: string;
  number: string;
  clientId: string;
  bankAccountId: string;
  totalKobo: bigint;
  dueDate: string;
  termsDays: number;
  document: Omit<InvoiceDocumentInput, "bank">;
}

/** Reads a posted invoice with the secret key, scoped to the company. */
export async function loadPostedInvoice(
  admin: Client,
  organisationId: string,
  invoiceId: string,
): Promise<PostedInvoice> {
  const [head, lines] = await Promise.all([
    admin
      .from("invoices")
      .select(
        "id, lifecycle, number, client_id, period_from, period_to, issue_date, due_date, terms_days, organisation_bank_account_id, vat_treatment, vat_rate_bps, vat_reference, vat_off_basis, vat_off_note, small_business_footer, client_deducts_wht, client_withholds_vat, subtotal_kobo::text, vat_kobo::text, total_kobo::text, expected_wht_kobo::text, expected_vat_withheld_kobo::text, supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address, client_legal_name, client_address, client_tin, contract_reference, contract_name, kind, deposit_paid_on",
      )
      .eq("organisation_id", organisationId)
      .eq("id", invoiceId)
      .maybeSingle(),
    admin
      .from("invoice_lines")
      .select(
        "position, kind, unit, description, source_summary, quantity, unit_rate_kobo::text, amount_kobo::text, vatable, disbursement, manual_reason, deduction_vat_kobo::text",
      )
      .eq("organisation_id", organisationId)
      .eq("invoice_id", invoiceId)
      .order("position"),
  ]);
  if (head.error) throw new Error(`Could not read the invoice (${head.error.code})`);
  if (lines.error) throw new Error(`Could not read the invoice lines (${lines.error.code})`);
  if (!head.data) throw new InvoiceDocumentError("not_found", "That invoice wasn't found.");
  const r = postedRow.parse(head.data);
  if (
    r.lifecycle !== "posted" ||
    !r.number ||
    !r.issue_date ||
    !r.due_date ||
    r.terms_days === null ||
    !r.organisation_bank_account_id
  ) {
    throw new InvoiceDocumentError("not_posted", "A PDF is made once the invoice is posted.");
  }
  const parsedLines = (lines.data ?? []).map((raw) => lineRow.parse(raw));
  // The stored figures must agree before anything prints them (money review L3).
  const lineSum = parsedLines.reduce((sum, l) => sum + l.amount_kobo, 0n);
  if (lineSum !== r.subtotal_kobo || r.subtotal_kobo + r.vat_kobo !== r.total_kobo) {
    throw new InvoiceDocumentError("inconsistent", "The invoice's figures don't agree.");
  }
  return {
    id: r.id,
    number: r.number,
    clientId: r.client_id,
    bankAccountId: r.organisation_bank_account_id,
    totalKobo: r.total_kobo,
    dueDate: r.due_date,
    termsDays: r.terms_days,
    document: {
      number: r.number,
      issueDate: r.issue_date,
      dueDate: r.due_date,
      termsDays: r.terms_days,
      periodFrom: r.period_from,
      periodTo: r.period_to,
      supplier: {
        legalName: r.supplier_legal_name ?? "",
        tradingName: r.supplier_trading_name,
        rcNumber: r.supplier_rc_number,
        tin: r.supplier_tin,
        address: r.supplier_address,
      },
      billTo: {
        legalName: r.client_legal_name ?? "",
        address: r.client_address,
        tin: r.client_tin,
      },
      contract: { reference: r.contract_reference ?? "", name: r.contract_name ?? "" },
      lines: parsedLines.map((l) => {
        return {
          description: l.description,
          sourceSummary: l.source_summary,
          kind: l.kind,
          unit: l.unit,
          quantity: l.quantity,
          unitRateKobo: l.unit_rate_kobo,
          amountKobo: l.amount_kobo,
          vatable: l.vatable,
          disbursement: l.disbursement,
          manualReason: l.manual_reason,
          ...(l.deduction_vat_kobo !== null ? { deductionVatKobo: l.deduction_vat_kobo } : {}),
        };
      }),
      deposit: r.kind === "deposit" ? { paidOn: r.deposit_paid_on } : null,
      vatTreatment: r.vat_treatment,
      vatRateBps: r.vat_rate_bps,
      vatReference: r.vat_reference,
      vatOffBasis: r.vat_off_basis,
      vatOffNote: r.vat_off_note,
      smallBusinessFooter: r.small_business_footer,
      subtotalKobo: r.subtotal_kobo,
      vatKobo: r.vat_kobo,
      totalKobo: r.total_kobo,
      expectedWhtKobo: r.expected_wht_kobo,
      expectedVatWithheldKobo: r.expected_vat_withheld_kobo,
      clientDeductsWht: r.client_deducts_wht,
      clientWithholdsVat: r.client_withholds_vat,
    },
  };
}

/**
 * The decrypted account. `release()` zeroes the decrypted Buffer; the strings made from it for
 * the one render or email (and the PDF and HTML themselves) can't be zeroed, so this narrows how
 * long a copy lives rather than guaranteeing none remains (security review L4).
 */
export interface HeldBankDetails {
  bankName: string;
  accountName: string;
  last4: string;
  /**
   * Slice 9.5: whether the account was verified when the invoice's posting read it, and so what
   * the PDF, the email and reminders print about it (verified line, the old disclaimer, or the
   * account withheld once verification is required).
   */
  trust: BankTrust;
  /** The account number as text, for the one render or email that needs it. */
  accountNumber: () => string;
  /** Zeroes the decrypted bytes. Call once the PDF or the email is made. */
  release: () => void;
}

const verificationRow = z.object({
  verified_at: z.string(),
  business_type: z.enum(["registered", "unregistered"]),
  lookup_status: z.string(),
  lookup_source: z.string().nullable(),
  document_match: z.enum(["match", "partial", "mismatch"]),
});

/**
 * Slice 9.5: the account's verification at the posting moment (`at`), as the invoice prints it.
 * A read that fails refuses (bank_unreadable), so nothing prints an account as checked, or prints
 * one that should be withheld, on a guess.
 */
export async function loadInvoiceBankTrust(
  admin: Client,
  organisationId: string,
  accountId: string,
  at: string,
): Promise<BankTrust> {
  const { data, error } = await admin.rpc("bank_verification_as_of", {
    p_organisation_id: organisationId,
    p_account_id: accountId,
    p_at: at,
  });
  if (error) throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
  const row = verificationRow.safeParse((data as unknown[] | null)?.[0]);
  return bankTrustFor({
    verification: row.success
      ? {
          verifiedAt: row.data.verified_at,
          businessType: row.data.business_type,
          lookupStatus: row.data.lookup_status,
          lookupSource: row.data.lookup_source,
          documentMatch: row.data.document_match satisfies NameResult,
        }
      : null,
    postedOn: lagosToday(new Date(at)),
    requiredFrom: bankVerificationRequiredFrom(),
  });
}

/** Slice 9.5: one invoice's account check, read at its posting moment (reminders). */
export async function loadInvoiceTrust(
  admin: Client,
  organisationId: string,
  invoice: Pick<PostedInvoice, "id" | "bankAccountId">,
): Promise<BankTrust> {
  const at = await admin.rpc("invoice_document_bank_at", {
    p_organisation_id: organisationId,
    p_invoice_id: invoice.id,
  });
  if (at.error || !at.data) {
    throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
  }
  return loadInvoiceBankTrust(admin, organisationId, invoice.bankAccountId, at.data);
}

const bankRow = z.object({
  id: z.uuid(),
  bank_name: z.string(),
  account_name: z.string(),
  bank_account_enc: z.string().nullable(),
  bank_account_last4: z.string(),
});

/**
 * The invoice's bank account, decrypted on the server. Refuses (InvoiceDocumentError
 * bank_unreadable) when the account in force at posting isn't the invoice's, the number doesn't
 * decrypt, or its last 4 digits aren't the ones shown on screens and emails.
 */
export async function loadInvoiceBank(
  admin: Client,
  organisationId: string,
  invoice: Pick<PostedInvoice, "id" | "bankAccountId">,
): Promise<HeldBankDetails> {
  const at = await admin.rpc("invoice_document_bank_at", {
    p_organisation_id: organisationId,
    p_invoice_id: invoice.id,
  });
  if (at.error || !at.data) {
    throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
  }
  const { data, error } = await admin.rpc("org_bank_account_as_of", {
    p_organisation_id: organisationId,
    p_at: at.data,
  });
  const row = bankRow.safeParse((data as unknown[] | null)?.[0]);
  if (
    error ||
    !row.success ||
    row.data.id !== invoice.bankAccountId ||
    !row.data.bank_account_enc
  ) {
    throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
  }
  let bytes: Buffer;
  try {
    bytes = decryptPiiBytes(
      row.data.bank_account_enc,
      companyBankContext(organisationId, row.data.id),
    );
  } catch (cause) {
    if (cause instanceof PiiDecryptError) {
      throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
    }
    throw cause;
  }
  const number = bytes.toString("utf8");
  if (!/^\d{10}$/.test(number) || !last4Matches(number, row.data.bank_account_last4)) {
    bytes.fill(0);
    throw new InvoiceDocumentError("bank_unreadable", BANK_UNREADABLE_MESSAGE);
  }
  let trust: BankTrust;
  try {
    trust = await loadInvoiceBankTrust(admin, organisationId, row.data.id, at.data);
  } catch (error) {
    bytes.fill(0);
    throw error;
  }
  let released = false;
  return {
    bankName: row.data.bank_name,
    accountName: row.data.account_name,
    last4: row.data.bank_account_last4,
    trust,
    accountNumber: () => {
      if (released) throw new Error("The bank details were released.");
      return bytes.toString("utf8");
    },
    release: () => {
      released = true;
      bytes.fill(0);
    },
  };
}

/** Storage's answer when an object is already at the path. */
function isAlreadyThere(error: Error): boolean {
  const fields = error as Error & { statusCode?: unknown; status?: unknown };
  const status = String(fields.statusCode ?? fields.status ?? "");
  return status === "409" || /already exists|duplicate/i.test(error.message);
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

interface LatestDocument {
  id: string;
  sha256: string;
  size_bytes: number;
}

async function latestDocument(
  admin: Client,
  organisationId: string,
  invoiceId: string,
): Promise<LatestDocument | null> {
  const { data, error } = await admin
    .from("invoice_documents")
    .select("id, sha256, size_bytes")
    .eq("organisation_id", organisationId)
    .eq("invoice_id", invoiceId)
    .order("made_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the invoice PDF (${error.code})`);
  return data;
}

export interface MadeDocument {
  documentId: string;
  /** False when the PDF was already made. */
  made: boolean;
}

/**
 * Makes, uploads and records a posted invoice's PDF, unless it is made already. `actorId` is the
 * person whose posting or send this follows (null for a retry). Call it only with ids from a
 * verified session or the posting itself, never from request input.
 */
export async function makeInvoiceDocument(
  organisationId: string,
  invoiceId: string,
  options: { actorId?: string | null } = {},
): Promise<MadeDocument> {
  const ids = z
    .object({ organisationId: z.uuid(), invoiceId: z.uuid() })
    .parse({ organisationId, invoiceId });
  const actorId = options.actorId ? z.uuid().parse(options.actorId) : null;
  const admin = createAdminSupabase({ channel: "system" });

  const existing = await latestDocument(admin, ids.organisationId, ids.invoiceId);
  if (existing) return { documentId: existing.id, made: false };

  const invoice = await loadPostedInvoice(admin, ids.organisationId, ids.invoiceId);
  const { data: org } = await admin
    .from("organisations")
    .select("logo_path")
    .eq("id", ids.organisationId)
    .maybeSingle();
  const logoPng = await loadLogoPng(admin, org?.logo_path ?? null);
  const bank = await loadInvoiceBank(admin, ids.organisationId, invoice);
  let bytes: Uint8Array;
  try {
    bytes = await renderInvoicePdf(
      {
        ...invoice.document,
        bank: {
          bankName: bank.bankName,
          accountName: bank.accountName,
          accountNumber: bank.accountNumber(),
        },
        bankTrust: bank.trust,
      },
      { logoPng, madeOn: lagosToday() },
    );
  } finally {
    bank.release();
  }

  const path = invoiceObjectPath(ids.organisationId, ids.invoiceId);
  // Never overwrite (rule 5): a file already at the path (an upload whose record failed, or a
  // make running at the same time) is the invoice's PDF, so record that file as it is.
  const upload = await admin.storage.from(INVOICES_BUCKET).upload(path, bytes, {
    contentType: "application/pdf",
    upsert: false,
  });
  if (upload.error) {
    if (!isAlreadyThere(upload.error)) {
      throw new InvoiceDocumentError("storage", `Upload refused (${upload.error.name})`);
    }
    const stored = await admin.storage.from(INVOICES_BUCKET).download(path);
    if (stored.error || !stored.data) {
      throw new InvoiceDocumentError("storage", "Existing PDF unreadable");
    }
    bytes = new Uint8Array(await stored.data.arrayBuffer());
  }
  const { data: documentId, error } = await admin.rpc("record_invoice_document", {
    p_organisation_id: ids.organisationId,
    p_invoice_id: ids.invoiceId,
    p_actor: actorId as string,
    p_sha256: sha256(bytes),
    p_size_bytes: bytes.length,
  });
  if (error || !documentId) throw new Error(`Record refused (${error?.code ?? "no id"})`);
  return { documentId, made: true };
}

/**
 * The stored PDF's bytes (to attach to an email), checked against the recorded SHA-256. Throws
 * InvoiceDocumentError storage when it isn't there or doesn't match.
 */
export async function loadInvoicePdfBytes(
  admin: Client,
  organisationId: string,
  invoiceId: string,
): Promise<Uint8Array> {
  const doc = await latestDocument(admin, organisationId, invoiceId);
  if (!doc) throw new InvoiceDocumentError("storage", "The PDF isn't made yet.");
  const { data, error } = await admin.storage
    .from(INVOICES_BUCKET)
    .download(invoiceObjectPath(organisationId, invoiceId));
  if (error || !data) throw new InvoiceDocumentError("storage", "The PDF can't be read.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== doc.size_bytes || sha256(bytes) !== doc.sha256) {
    throw new InvoiceDocumentError("storage", "The stored PDF isn't the one recorded.");
  }
  return bytes;
}

/**
 * Runs makeInvoiceDocument inside `after()` once a posting commits: a failure is logged by error
 * name and the invoice page offers "Make the PDF".
 */
export async function makeInvoiceDocumentQuietly(
  organisationId: string,
  invoiceId: string,
  actorId: string | null,
): Promise<void> {
  try {
    await makeInvoiceDocument(organisationId, invoiceId, { actorId });
  } catch (error) {
    console.error(
      "invoice.pdf_failed:",
      error instanceof InvoiceDocumentError
        ? error.reason
        : error instanceof Error
          ? error.name
          : "unknown error",
    );
  }
}

// ---------------------------------------------------------------------------
// Opening a PDF
// ---------------------------------------------------------------------------

export type InvoiceLink =
  { ok: true; url: string } | { ok: false; reason: "not_found" | "not_ready" | "forbidden" };

const openSchema = z.object({
  document_id: z.uuid(),
  storage_path: z.string().regex(/^[0-9a-f-]{36}\/[0-9a-f-]{36}\.pdf$/),
  number: z.string().regex(/^INV-[0-9]{4,9}$/),
});

/**
 * A 60-second signed URL for a posted invoice's PDF. `supabase` is the signed-in user's own
 * client: `open_invoice_document` decides and audits as them; only then does the secret key sign
 * the URL, as a download named "INV-0412.pdf". Never log the URL.
 */
export async function invoiceDownloadLink(
  supabase: Client,
  organisationId: string,
  invoiceId: string,
): Promise<InvoiceLink> {
  if (!z.uuid().safeParse(invoiceId).success) return { ok: false, reason: "not_found" };
  const { data, error } = await supabase.rpc("open_invoice_document", {
    p_organisation_id: organisationId,
    p_invoice_id: invoiceId,
  });
  if (error) {
    if (error.code === "MLINK" || error.code === "MLINJ") return { ok: false, reason: "not_ready" };
    if (error.code === "42501") return { ok: false, reason: "forbidden" };
    if (error.code === "P0002") return { ok: false, reason: "not_found" };
    throw new Error(`Could not open the invoice PDF (${error.code})`);
  }
  const doc = openSchema.parse(data);
  const { data: signed, error: signError } = await createAdminSupabase()
    .storage.from(INVOICES_BUCKET)
    .createSignedUrl(doc.storage_path, INVOICE_URL_SECONDS, {
      download: invoiceFileName(doc.number),
    });
  if (signError || !signed?.signedUrl) {
    console.error("invoice.pdf_sign_failed:", signError?.name ?? "no url");
    return { ok: false, reason: "not_ready" };
  }
  return { ok: true, url: signed.signedUrl };
}
