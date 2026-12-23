import "server-only";

import { createHash } from "node:crypto";
import { createElement } from "react";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  receiptDocumentView,
  receiptFileName,
  type ReceiptDocumentInput,
} from "@/lib/billing/receipt-document";
import { HAND_METHODS } from "@/lib/billing/hand-payments";
import { lagosToday } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { emailAppUrl } from "@/server/email/config";
import { EmailConfigError, EmailSendError, sendClientEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { ReceiptEmail, receiptEmailSubject } from "@/server/email/templates/receipt";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import {
  BILLING_EMAIL_CAPS,
  CAP_MESSAGE,
  billingCompanyCap,
  billingPlatformCap,
  contactsLabel,
  loadRecipients,
  type SendRecipients,
} from "@/server/business/invoicing/invoice-sends";
import {
  INVOICES_BUCKET,
  INVOICE_URL_SECONDS,
} from "@/server/business/invoicing/invoice-documents";
import { loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { loadLogoPng } from "@/server/pdf/logo";
import { subscriptionReadOnly } from "@/server/billing/subscription-status";
import { featurePaused } from "@/server/billing/feature-pause";
import { FEATURE_PAUSED_MESSAGE } from "@/lib/admin/features";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { renderReceiptPdf } from "./receipt-pdf";

/**
 * Receipts (slice 6.6; docs/PHASE_6.md decision 17). The database numbers a receipt inside the
 * transaction that confirms or allocates a payment (private.apply_payment, allocate_payment) and
 * cancels it when an allocation is reversed; this module makes its PDF and emails it.
 *
 * - `issueReceiptDocuments(org, paymentIds)`: the receipt hook's body (receipt-hook.ts), after a
 *   payment is confirmed by the exact match or by a person: for each payment's standing receipt,
 *   make the PDF (idempotent) and, when the company emails receipts
 *   (`organisations.auto_email_receipts`, on by default), send it to the client's billing
 *   contacts with a copy to the invoice email, through 6.3's caps (`claim_receipt_email` ->
 *   `claim_billing_email(..., 'receipt', ...)`) and `finish_invoice_send`. Never throws.
 * - `retryReceipts()`: the daily job's step: any recent standing receipt without its PDF, or
 *   (with emailing on) without a sent email, is made and sent again (a send over a cap waits for
 *   the next day's run, decision 20).
 * - "Send again" (owner, Finance) and "Download PDF" (owner, Finance; a 60-second link after
 *   `open_receipt_document` said yes and audited it).
 *
 * The receipt prints the account masked (bank name and last 4), so nothing is decrypted here.
 * Never logged: PDF bytes, paths, URLs, addresses, names or amounts. Logs carry error names and
 * codes only.
 */

type Client = SupabaseClient<Database>;

/** Owner and Finance send receipts again and download their PDFs (as they confirm payments). */
export const RECEIPT_EDITORS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
/** Who reads receipts (as payments): owner, admin and Finance. */
export const RECEIPT_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

/** How far back the daily job looks for receipts to make or send. */
export const RECEIPT_RETRY_DAYS = 14;

const reload = "Reload the page and try again";

export class ReceiptDocumentError extends Error {
  override name = "ReceiptDocumentError";
  constructor(
    readonly reason: "not_found" | "storage" | "inconsistent",
    message: string,
  ) {
    super(message);
  }
}

/** Object path in the bucket: the database fixes the same one from the row's ids. */
export function receiptObjectPath(organisationId: string, receiptId: string): string {
  return `${organisationId}/receipts/${receiptId}.pdf`;
}

const kobo = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform((v) => toKobo(v));

const receiptRow = z.object({
  id: z.uuid(),
  payment_id: z.uuid(),
  client_id: z.uuid(),
  number: z.string().regex(/^RCT-[0-9]{4,15}$/),
  replaces_receipt_id: z.uuid().nullable(),
  amount_kobo: kobo,
  allocated_kobo: kobo,
  credit_kept_kobo: kobo,
  value_date: z.string(),
  issued_at: z.string(),
  supplier_legal_name: z.string(),
  supplier_trading_name: z.string().nullable(),
  supplier_rc_number: z.string().nullable(),
  supplier_tin: z.string().nullable(),
  supplier_address: z.string().nullable(),
  client_legal_name: z.string(),
  bank_name: z.string().nullable(),
  account_last4: z
    .string()
    .regex(/^[0-9]{4}$/)
    .nullable(),
  method: z.enum(HAND_METHODS),
});

const lineRow = z.object({
  invoice_number: z.string(),
  amount_kobo: kobo,
  wht_kobo: kobo,
  vat_withheld_kobo: kobo,
  outstanding_after_kobo: kobo,
});

const RECEIPT_COLUMNS =
  "id, payment_id, client_id, number, replaces_receipt_id, amount_kobo::text, allocated_kobo::text, credit_kept_kobo::text, value_date, issued_at, supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address, client_legal_name, bank_name, account_last4, method";

/** A receipt as it prints, read with the secret key, scoped to the company. */
export interface StoredReceipt {
  id: string;
  number: string;
  paymentId: string;
  clientId: string;
  amountKobo: Kobo;
  cancelled: boolean;
  invoiceCount: number;
  /** When it was issued: its PDF uses the company's PDF style in force then (slice PDF.1). */
  issuedAt: string;
  document: ReceiptDocumentInput;
}

/** The company's date of an instant ("2026-10-30T23:30:00Z" is 31 Oct in Lagos). */
function lagosDate(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(iso));
}

export async function loadStoredReceipt(
  admin: Client,
  organisationId: string,
  receiptId: string,
): Promise<StoredReceipt> {
  const [head, lines, cancelled] = await Promise.all([
    admin
      .from("receipts")
      .select(RECEIPT_COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("id", receiptId)
      .maybeSingle(),
    admin
      .from("receipt_lines")
      .select(
        "invoice_number, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text, outstanding_after_kobo::text",
      )
      .eq("organisation_id", organisationId)
      .eq("receipt_id", receiptId)
      .order("position"),
    admin
      .from("receipt_cancellations")
      .select("id, created_at")
      .eq("organisation_id", organisationId)
      .eq("receipt_id", receiptId)
      .limit(1),
  ]);
  if (head.error) throw new Error(`Could not read the receipt (${head.error.code})`);
  if (lines.error) throw new Error(`Could not read the receipt lines (${lines.error.code})`);
  if (cancelled.error) throw new Error(`Could not read the receipt (${cancelled.error.code})`);
  if (!head.data) throw new ReceiptDocumentError("not_found", "That receipt wasn't found.");
  const r = receiptRow.parse(head.data);
  // Slice 6.10: a replacement names the receipt it replaces (same company only).
  let replacesNumber: string | null = null;
  if (r.replaces_receipt_id) {
    const { data: replaced, error: replacedError } = await admin
      .from("receipts")
      .select("number")
      .eq("organisation_id", organisationId)
      .eq("id", r.replaces_receipt_id)
      .maybeSingle();
    if (replacedError) throw new Error(`Could not read the receipt (${replacedError.code})`);
    replacesNumber = replaced?.number ?? null;
  }
  const cancellation = (cancelled.data ?? [])[0] ?? null;
  const parsed = (lines.data ?? []).map((raw) => lineRow.parse(raw));
  // The stored figures must agree before anything prints them.
  const allocated = parsed.reduce((sum, l) => sum + l.amount_kobo, 0n);
  if (allocated !== r.allocated_kobo || r.allocated_kobo + r.credit_kept_kobo > r.amount_kobo) {
    throw new ReceiptDocumentError("inconsistent", "The receipt's figures don't agree.");
  }
  return {
    id: r.id,
    number: r.number,
    paymentId: r.payment_id,
    clientId: r.client_id,
    amountKobo: r.amount_kobo,
    cancelled: cancellation !== null,
    invoiceCount: parsed.length,
    issuedAt: r.issued_at,
    document: {
      number: r.number,
      issuedOn: lagosDate(r.issued_at),
      valueDate: r.value_date,
      amountKobo: r.amount_kobo,
      allocatedKobo: r.allocated_kobo,
      creditKeptKobo: r.credit_kept_kobo,
      supplier: {
        legalName: r.supplier_legal_name,
        tradingName: r.supplier_trading_name,
        rcNumber: r.supplier_rc_number,
        tin: r.supplier_tin,
        address: r.supplier_address,
      },
      receivedFrom: r.client_legal_name,
      bankName: r.bank_name,
      accountLast4: r.account_last4,
      method: r.method,
      lines: parsed.map((l) => ({
        invoiceNumber: l.invoice_number,
        amountKobo: l.amount_kobo,
        whtKobo: l.wht_kobo,
        vatWithheldKobo: l.vat_withheld_kobo,
        outstandingAfterKobo: l.outstanding_after_kobo,
      })),
      replacesNumber,
      cancelledOn: cancellation ? lagosDate(cancellation.created_at) : null,
    },
  };
}

// ---------------------------------------------------------------------------
// The PDF
// ---------------------------------------------------------------------------

/** Storage's answer when an object is already at the path. */
function isAlreadyThere(error: Error): boolean {
  const fields = error as Error & { statusCode?: unknown; status?: unknown };
  const status = String(fields.statusCode ?? fields.status ?? "");
  return status === "409" || /already exists|duplicate/i.test(error.message);
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function latestDocument(admin: Client, organisationId: string, receiptId: string) {
  const { data, error } = await admin
    .from("receipt_documents")
    .select("id, sha256, size_bytes")
    .eq("organisation_id", organisationId)
    .eq("receipt_id", receiptId)
    .order("made_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the receipt PDF (${error.code})`);
  return data;
}

/**
 * Makes, uploads and records a receipt's PDF, unless it is made already. `actorId` is the person
 * whose decision or download this follows (null for the server's own). Call it only with ids from
 * a verified session or the database, never from request input.
 */
export async function makeReceiptDocument(
  organisationId: string,
  receiptId: string,
  options: { actorId?: string | null } = {},
): Promise<{ documentId: string; made: boolean }> {
  const ids = z
    .object({ organisationId: z.uuid(), receiptId: z.uuid() })
    .parse({ organisationId, receiptId });
  const actorId = options.actorId ? z.uuid().parse(options.actorId) : null;
  const admin = createAdminSupabase({ channel: "system" });

  const existing = await latestDocument(admin, ids.organisationId, ids.receiptId);
  if (existing) return { documentId: existing.id, made: false };

  const receipt = await loadStoredReceipt(admin, ids.organisationId, ids.receiptId);
  const { data: org } = await admin
    .from("organisations")
    .select("logo_path")
    .eq("id", ids.organisationId)
    .maybeSingle();
  const logoPng = await loadLogoPng(admin, org?.logo_path ?? null);
  // Slice PDF.1: the company's PDF style in force when the receipt was issued.
  const documentStyle = styleOnly(
    await loadDocumentStyle(admin, ids.organisationId, receipt.issuedAt),
  );
  // The stored PDF is the receipt as issued (rule 5): never the Cancelled mark, which only the
  // on-the-fly copy of a cancelled receipt carries (slice 6.10).
  let bytes = await renderReceiptPdf(
    { ...receipt.document, cancelledOn: null },
    { logoPng, madeOn: lagosToday(), documentStyle },
  );

  const path = receiptObjectPath(ids.organisationId, ids.receiptId);
  // Never overwrite (rule 5): a file already at the path is the receipt's PDF.
  const upload = await admin.storage.from(INVOICES_BUCKET).upload(path, bytes, {
    contentType: "application/pdf",
    upsert: false,
  });
  if (upload.error) {
    if (!isAlreadyThere(upload.error)) {
      throw new ReceiptDocumentError("storage", `Upload refused (${upload.error.name})`);
    }
    const stored = await admin.storage.from(INVOICES_BUCKET).download(path);
    if (stored.error || !stored.data) {
      throw new ReceiptDocumentError("storage", "Existing PDF unreadable");
    }
    bytes = new Uint8Array(await stored.data.arrayBuffer());
  }
  const { data: documentId, error } = await admin.rpc("record_receipt_document", {
    p_organisation_id: ids.organisationId,
    p_receipt_id: ids.receiptId,
    p_actor: actorId as string,
    p_sha256: sha256(bytes),
    p_size_bytes: bytes.length,
  });
  if (error || !documentId) throw new Error(`Record refused (${error?.code ?? "no id"})`);
  return { documentId, made: true };
}

/** The stored PDF's bytes, checked against the recorded SHA-256. */
async function loadReceiptPdfBytes(
  admin: Client,
  organisationId: string,
  receiptId: string,
): Promise<Uint8Array> {
  const doc = await latestDocument(admin, organisationId, receiptId);
  if (!doc) throw new ReceiptDocumentError("storage", "The PDF isn't made yet.");
  const { data, error } = await admin.storage
    .from(INVOICES_BUCKET)
    .download(receiptObjectPath(organisationId, receiptId));
  if (error || !data) throw new ReceiptDocumentError("storage", "The PDF can't be read.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== doc.size_bytes || sha256(bytes) !== doc.sha256) {
    throw new ReceiptDocumentError("storage", "The stored PDF isn't the one recorded.");
  }
  return bytes;
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export type ReceiptSendOutcome =
  | { status: "sent" | "not_configured"; sendId: string; recipients: number }
  | { status: "failed"; sendId: string; error: string }
  | { status: "refused_cap"; sendId: string }
  | {
      status: "skipped";
      reason: "off" | "already" | "cancelled" | "no_invoice" | "no_contact" | "sending" | "paused";
    };

const claimResult = z.union([
  z.object({
    send_id: z.uuid(),
    status: z.enum(["pending", "refused_cap"]),
    refused_by: z.string().nullable(),
  }),
  z.object({ status: z.literal("skipped"), reason: z.enum(["off", "already", "no_contact"]) }),
]);

const errorName = (error: unknown) =>
  error instanceof EmailSendError
    ? error.code.replace(/[^A-Za-z0-9_ .-]/g, "").slice(0, 80) || "EmailSendError"
    : error instanceof Error
      ? error.name
      : "unknown";

/**
 * Emails one standing receipt to its client's billing contacts (decision 17), as `actorId` (a
 * person's "Send again") or as the server (null: only when the company emails receipts and it
 * isn't sent yet). Makes the PDF first when it isn't made. Returns the outcome; throws only when
 * reading or the database fails.
 */
export async function sendReceipt(
  organisationId: string,
  receiptId: string,
  actorId: string | null,
): Promise<ReceiptSendOutcome> {
  const admin = createAdminSupabase({ channel: actorId ? "web" : "system" });
  const receipt = await loadStoredReceipt(admin, organisationId, receiptId);
  if (receipt.cancelled) return { status: "skipped", reason: "cancelled" };
  if (receipt.invoiceCount === 0) return { status: "skipped", reason: "no_invoice" };
  const recipients: SendRecipients = await loadRecipients(
    { supabase: admin, organisationId },
    receipt.clientId,
  );
  // The server's own send still claims with no contact, so a receipt issued while emailing is
  // off is recorded as off and never sent later (M1).
  if (recipients.contacts.length === 0 && actorId !== null) {
    return { status: "skipped", reason: "no_contact" };
  }

  await makeReceiptDocument(organisationId, receiptId, { actorId });
  const [pdf, org] = await Promise.all([
    loadReceiptPdfBytes(admin, organisationId, receiptId),
    admin
      .from("organisations")
      .select("name, trading_name, legal_name")
      .eq("id", organisationId)
      .maybeSingle(),
  ]);

  // Everything the email needs is built before the claim, so a claimed send only waits on the
  // email itself.
  const view = receiptDocumentView(receipt.document);
  const companyName = emailDisplayName(
    org.data?.trading_name ?? org.data?.name ?? receipt.document.supplier.legalName,
  );
  const message: Parameters<typeof sendClientEmail>[0] = {
    to: recipients.contacts.map((c) => c.email),
    cc: recipients.ccInvoiceEmail ? [recipients.ccInvoiceEmail] : undefined,
    replyTo: recipients.ccInvoiceEmail ?? undefined,
    companyName,
    subject: receiptEmailSubject(companyName, receipt.number, view.amount),
    react: createElement(ReceiptEmail, {
      appUrl: emailAppUrl(),
      companyName,
      clientName: emailDisplayName(receipt.document.receivedFrom),
      number: receipt.number,
      amount: view.amount,
      receivedLine: view.receivedLine,
      forLine: view.forLine,
      method: view.method,
    }),
    attachments: [
      {
        filename: receiptFileName(receipt.number),
        content: pdf,
        contentType: "application/pdf",
      },
    ],
    tags: [{ name: "type", value: "receipt" }],
  };

  const { data: claimed, error: claimError } = await admin.rpc("claim_receipt_email", {
    p_organisation_id: organisationId,
    p_receipt_id: receiptId,
    p_contact_ids: recipients.contacts.map((c) => c.id),
    p_cc_invoice_email: recipients.ccInvoiceEmail !== null,
    p_actor: actorId as string,
    p_company_cap: billingCompanyCap(),
    p_client_cap: BILLING_EMAIL_CAPS.client,
    p_platform_cap: billingPlatformCap(),
  });
  if (claimError) {
    if (claimError.code === "MLRT3") return { status: "skipped", reason: "cancelled" };
    if (claimError.code === "MLRT4") return { status: "skipped", reason: "no_invoice" };
    if (claimError.code === "MLRT6") return { status: "skipped", reason: "sending" };
    // Slice AP.4 (review L7): client emails paused by Metalira support.
    if (claimError.code === "MLFK1") return { status: "skipped", reason: "paused" };
    throw new Error(`Could not claim the receipt email (${claimError.code})`);
  }
  const claim = claimResult.parse(claimed);
  if (claim.status === "skipped") return { status: "skipped", reason: claim.reason };
  if (claim.status === "refused_cap") return { status: "refused_cap", sendId: claim.send_id };

  const count = recipients.contacts.length + (recipients.ccInvoiceEmail ? 1 : 0);
  let outcome: "sent" | "not_configured";
  let messageId: string | null = null;
  try {
    const result = await sendClientEmail({
      ...message,
      idempotencyKey: `receipt-send/${claim.send_id}`,
    });
    outcome = result.status;
    if (result.status === "sent") messageId = result.id;
  } catch (error) {
    const name = errorName(error);
    console.error("receipt.send_failed:", name);
    const { error: finishError } = await admin.rpc("finish_invoice_send", {
      p_organisation_id: organisationId,
      p_send_id: claim.send_id,
      p_status: "failed",
      p_message_id: null as unknown as string,
      p_error_name: name,
    });
    if (finishError) console.error("receipt.send_record_failed:", `code ${finishError.code}`);
    return {
      status: "failed",
      sendId: claim.send_id,
      error: error instanceof EmailConfigError ? "config" : name,
    };
  }
  const { error: finishError } = await admin.rpc("finish_invoice_send", {
    p_organisation_id: organisationId,
    p_send_id: claim.send_id,
    p_status: outcome,
    p_message_id: (messageId && /^[A-Za-z0-9_.:-]{1,120}$/.test(messageId)
      ? messageId
      : null) as unknown as string,
    p_error_name: null as unknown as string,
  });
  if (finishError) console.error("receipt.send_record_failed:", `code ${finishError.code}`);
  return { status: outcome, sendId: claim.send_id, recipients: count };
}

function logFailure(event: string, error: unknown) {
  console.error(
    event,
    error instanceof ReceiptDocumentError
      ? error.reason
      : error instanceof Error
        ? error.name
        : "unknown error",
  );
}

/**
 * Makes the PDF and, when the company emails receipts, sends it. Never throws. True when a PDF
 * was made or an email went out.
 */
async function deliverReceipt(organisationId: string, receiptId: string): Promise<boolean> {
  let made: boolean;
  try {
    made = (await makeReceiptDocument(organisationId, receiptId)).made;
  } catch (error) {
    logFailure("receipt.pdf_failed:", error);
    return false;
  }
  try {
    const sent = await sendReceipt(organisationId, receiptId, null);
    return made || sent.status === "sent";
  } catch (error) {
    logFailure("receipt.send_failed:", error);
    return made;
  }
}

/**
 * The receipt hook's body: for each payment confirmed or allocated, its standing receipt's PDF and
 * email (decision 17). Ids come from the payment functions, never from request input. Never
 * throws: what fails here is retried by the daily job.
 */
export async function issueReceiptDocuments(
  organisationId: string,
  paymentIds: readonly string[],
): Promise<void> {
  try {
    const ids = z
      .array(z.uuid())
      .max(5000)
      .parse([...new Set(paymentIds)]);
    if (ids.length === 0) return;
    z.uuid().parse(organisationId);
    const admin = createAdminSupabase({ channel: "system" });
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const { data, error } = await admin
        .from("receipts")
        .select("id, payment_id, receipt_cancellations(id)")
        .eq("organisation_id", organisationId)
        .in("payment_id", chunk)
        .order("issued_at", { ascending: true });
      if (error) throw new Error(`Could not read the receipts (${error.code})`);
      const standing = (data ?? []).filter(
        (r) => (r.receipt_cancellations as unknown[] | null)?.length === 0,
      );
      for (const r of standing) await deliverReceipt(organisationId, r.id);
    }
  } catch (error) {
    logFailure("receipt.issue_failed:", error);
  }
}

/**
 * The daily job's step: recent standing receipts without a PDF, or (with emailing on, paying an
 * invoice) without an email that went, was recorded as email not set up, or was recorded as off
 * (the company didn't email receipts when it was issued, M1), are made and sent. A
 * send over yesterday's cap goes today. Reads newest first, page by page, so receipts already done
 * never crowd out the ones that still need it (money review M4).
 */
/** A receipt send in one of these is done for the daily job (`off` since review M1). */
const RECEIPT_SEND_DONE: readonly string[] = ["sent", "not_configured", "pending", "off"];

/**
 * The server's own claim with no contact, for a paying receipt while the company doesn't email
 * receipts: claim_receipt_email records it as off (once) and sends nothing. If emailing was
 * switched on meanwhile, the claim skips it ("no_contact") and the next run sends it as usual.
 * Never throws.
 */
async function recordReceiptOff(organisationId: string, receiptId: string): Promise<void> {
  try {
    const admin = createAdminSupabase({ channel: "system" });
    const { error } = await admin.rpc("claim_receipt_email", {
      p_organisation_id: organisationId,
      p_receipt_id: receiptId,
      p_contact_ids: [],
      p_cc_invoice_email: false,
      p_actor: null as unknown as string,
      p_company_cap: billingCompanyCap(),
      p_client_cap: BILLING_EMAIL_CAPS.client,
      p_platform_cap: billingPlatformCap(),
    });
    if (error && error.code !== "MLRT3" && error.code !== "MLRT4") {
      console.error("receipt.off_record_failed:", `code ${error.code}`);
    }
  } catch (error) {
    logFailure("receipt.off_record_failed:", error);
  }
}

export async function retryReceipts(
  now: Date = new Date(),
): Promise<{ checked: number; delivered: number }> {
  const admin = createAdminSupabase({ channel: "system" });
  const since = new Date(now.getTime() - RECEIPT_RETRY_DAYS * 86_400_000).toISOString();
  const PAGE = 500;
  const MAX_PAGES = 20;
  let checked = 0;
  let delivered = 0;
  const readOnlyBy = new Map<string, boolean>();
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const { data, error } = await admin
      .from("receipts")
      .select(
        "id, organisation_id, receipt_cancellations(id), receipt_documents(id), receipt_lines(id), invoice_sends(status, created_at), organisations(auto_email_receipts)",
      )
      .gte("issued_at", since)
      .order("issued_at", { ascending: false })
      .order("id", { ascending: false })
      .range(page * PAGE, page * PAGE + PAGE - 1);
    if (error) throw new Error(`Could not read the receipts (${error.code})`);
    const rows = data ?? [];
    checked += rows.length;
    for (const r of rows) {
      if (((r.receipt_cancellations as unknown[] | null) ?? []).length > 0) continue;
      const hasPdf = ((r.receipt_documents as unknown[] | null) ?? []).length > 0;
      const paysInvoice = ((r.receipt_lines as unknown[] | null) ?? []).length > 0;
      const emails =
        (r.organisations as { auto_email_receipts: boolean } | null)?.auto_email_receipts ?? false;
      // Done: an email went, was recorded as not set up or as off, or one is pending (any age,
      // as before). A failed or capped send alone isn't done.
      const done = ((r.invoice_sends as { status: string }[] | null) ?? []).some((x) =>
        RECEIPT_SEND_DONE.includes(x.status),
      );
      if (hasPdf && (!paysInvoice || done)) continue;
      if (hasPdf && !emails) {
        // Emailing is off and nothing is recorded yet (no send, or only a failed or capped one):
        // record it as off, so switching emails on never sends it later (migration review L1).
        await recordReceiptOff(r.organisation_id, r.id);
        continue;
      }
      // Slice 9.4 (review L9): while the subscription is read-only a receipt is recorded as off,
      // never retried, so no client gets it late after the company pays.
      // A receipt without its PDF yet is still made (no email goes while read-only: the claim is
      // paused), and recorded as off on the next run.
      let readOnly = hasPdf && paysInvoice ? readOnlyBy.get(r.organisation_id) : false;
      if (readOnly === undefined) {
        // Slice AP.4 (review L1): client emails paused by Metalira support are recorded as off
        // too, so a receipt never goes late once they're resumed.
        readOnly =
          (await subscriptionReadOnly(admin, r.organisation_id, "server")) ||
          (await featurePaused(admin, r.organisation_id, "client_emails", "server"));
        readOnlyBy.set(r.organisation_id, readOnly);
      }
      if (readOnly) {
        const off = await admin.rpc("record_receipt_off_read_only", {
          p_organisation_id: r.organisation_id,
          p_receipt_id: r.id,
        });
        if (off.error) console.error("receipt.off_record_failed:", `code ${off.error.code}`);
        continue;
      }
      if (await deliverReceipt(r.organisation_id, r.id)) delivered += 1;
    }
    if (rows.length < PAGE) break;
  }
  return { checked, delivered };
}

// ---------------------------------------------------------------------------
// "Send again" and "Download PDF" (owner, Finance)
// ---------------------------------------------------------------------------

export const receiptSchema = z.object({ receiptId: z.uuid(reload) });

interface ReceiptPlan {
  receiptId: string;
  number: string;
  clientName: string;
  amountKobo: Kobo;
  recipients: SendRecipients;
}

/** Reads what a send needs as the user; refuses a cancelled receipt or no contact. */
async function planReceiptSend(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  receiptId: string,
): Promise<ReceiptPlan> {
  const { data, error } = await ctx.supabase
    .from("receipts")
    .select(
      "id, number, client_id, amount_kobo::text, clients(name), receipt_cancellations(id), receipt_lines(id)",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", receiptId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the receipt (${error.code})`);
  if (!data) throw new MutationError("invalid", `That receipt wasn't found. ${reload}.`);
  if (((data.receipt_cancellations as unknown[] | null) ?? []).length > 0) {
    throw new MutationError("invalid", `${data.number} was cancelled, so it isn't sent again.`);
  }
  if (((data.receipt_lines as unknown[] | null) ?? []).length === 0) {
    throw new MutationError(
      "invalid",
      `${data.number} pays no invoice, so it isn't emailed. Download it instead.`,
    );
  }
  const recipients = await loadRecipients(ctx, data.client_id);
  if (recipients.contacts.length === 0) {
    throw new MutationError(
      "invalid",
      "Add a billing contact with an email address for this client first.",
    );
  }
  return {
    receiptId: data.id,
    number: data.number,
    clientName: (data.clients as { name: string } | null)?.name ?? "the client",
    amountKobo: toKobo(data.amount_kobo),
    recipients,
  };
}

export async function previewSendReceipt(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof receiptSchema>,
): Promise<CapabilityPreview> {
  const plan = await planReceiptSend(ctx, data.receiptId);
  const r = plan.recipients;
  return {
    summary: `Sends ${plan.number} for ${formatNaira(plan.amountKobo)} to ${plan.clientName} (${contactsLabel(r.contacts.length, r.role)}) with the PDF attached.${r.role === "ops" ? " The client has no billing contact, so it goes to its operations contact." : ""}`,
    changes: [
      { label: "To", after: contactsLabel(r.contacts.length, r.role) },
      {
        label: "Copy and replies",
        after: r.ccInvoiceEmail
          ? "Your invoice email"
          : "None: add an invoice email in Settings > Company details",
      },
      { label: "Attachment", after: receiptFileName(plan.number) },
    ],
  };
}

export type SendReceiptResult = { receiptId: string; status: "sent" | "not_configured" };

/** "Send again": owner or Finance. Over a cap: CAP_MESSAGE, recorded, never dropped. */
export const sendReceiptSpec: MutationSpec<typeof receiptSchema, SendReceiptResult> = {
  area: "collections",
  schema: receiptSchema,
  roles: RECEIPT_EDITORS,
  run: async (ctx) => {
    const plan = await planReceiptSend(ctx, ctx.data.receiptId);
    let outcome: ReceiptSendOutcome;
    try {
      outcome = await sendReceipt(ctx.organisationId, plan.receiptId, ctx.userId);
    } catch (error) {
      logFailure("receipt.send_failed:", error);
      throw new MutationError(
        "failed",
        "The receipt couldn't be sent. Try again in a minute.",
        {},
        { cause: { code: "receipt" } },
      );
    }
    switch (outcome.status) {
      case "sent":
      case "not_configured":
        return { receiptId: plan.receiptId, status: outcome.status };
      case "refused_cap":
        throw new MutationError("invalid", CAP_MESSAGE);
      case "failed":
        throw new MutationError(
          "failed",
          outcome.error === "config"
            ? "Email isn't set up yet, so the receipt wasn't sent."
            : "The email didn't go. Try again in a few minutes.",
          {},
          { cause: { code: outcome.error } },
        );
      default:
        throw new MutationError(
          "invalid",
          outcome.reason === "paused"
            ? FEATURE_PAUSED_MESSAGE
            : outcome.reason === "sending"
              ? `${plan.number} is being sent now. Try again in a few minutes.`
              : outcome.reason === "cancelled"
                ? `${plan.number} was cancelled, so it isn't sent again.`
                : outcome.reason === "no_contact"
                  ? "Add a billing contact with an email address for this client first."
                  : `${plan.number} pays no invoice, so it isn't emailed. Download it instead.`,
        );
    }
  },
};

export type ReceiptLink =
  { ok: true; url: string } | { ok: false; reason: "not_found" | "not_ready" | "forbidden" };

const openSchema = z.object({
  document_id: z.uuid(),
  storage_path: z.string().regex(/^[0-9a-f-]{36}\/receipts\/[0-9a-f-]{36}\.pdf$/),
  number: z.string().regex(/^RCT-[0-9]{4,15}$/),
});

/**
 * "Download PDF" on a receipt (owner, Finance): makes the PDF when it isn't made yet, then
 * `open_receipt_document` decides and audits as the user, and only then does the secret key sign
 * a 60-second URL, as a download named "RCT-0001.pdf". Never log the URL.
 */
export const downloadReceiptPdfSpec: MutationSpec<typeof receiptSchema, ReceiptLink> = {
  area: "collections",
  schema: receiptSchema,
  roles: RECEIPT_EDITORS,
  run: async ({ supabase, organisationId, userId, data }) => {
    // The receipt must be the company's and readable by the user (RLS) before the secret key runs.
    const { data: row, error: readError } = await supabase
      .from("receipts")
      .select("id, receipt_cancellations(id)")
      .eq("organisation_id", organisationId)
      .eq("id", data.receiptId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the receipt (${readError.code})`);
    if (!row) return { ok: false, reason: "not_found" };
    // Slice 6.10: a cancelled receipt downloads as a copy marked "Cancelled", made on the fly by
    // the route below (which checks, audits and renders), never the stored PDF.
    if (((row.receipt_cancellations as unknown[] | null) ?? []).length > 0) {
      return { ok: true, url: cancelledReceiptPdfPath(row.id) };
    }
    try {
      await makeReceiptDocument(organisationId, row.id, { actorId: userId });
    } catch (error) {
      logFailure("receipt.pdf_failed:", error);
      return { ok: false, reason: "not_ready" };
    }
    const { data: opened, error } = await supabase.rpc("open_receipt_document", {
      p_organisation_id: organisationId,
      p_receipt_id: row.id,
    });
    if (error) {
      if (error.code === "MLRT5") return { ok: false, reason: "not_ready" };
      if (error.code === "42501") return { ok: false, reason: "forbidden" };
      if (error.code === "P0002") return { ok: false, reason: "not_found" };
      throw new Error(`Could not open the receipt PDF (${error.code})`);
    }
    const doc = openSchema.parse(opened);
    // Sign only this company's object for this receipt (security review L1).
    if (doc.storage_path !== receiptObjectPath(organisationId, row.id)) {
      return { ok: false, reason: "not_found" };
    }
    const { data: signed, error: signError } = await createAdminSupabase()
      .storage.from(INVOICES_BUCKET)
      .createSignedUrl(doc.storage_path, INVOICE_URL_SECONDS, {
        download: receiptFileName(doc.number),
      });
    if (signError || !signed?.signedUrl) {
      console.error("receipt.pdf_sign_failed:", signError?.name ?? "no url");
      return { ok: false, reason: "not_ready" };
    }
    return { ok: true, url: signed.signedUrl };
  },
};

/** The route that streams a cancelled receipt's marked copy (slice 6.10). */
export function cancelledReceiptPdfPath(receiptId: string): string {
  return `/app/collections/receipts/${receiptId}/pdf`;
}

export type CancelledReceiptPdf =
  | { ok: true; bytes: Uint8Array; fileName: string }
  | { ok: false; reason: "not_found" | "not_ready" | "forbidden" | "not_cancelled" };

/**
 * A cancelled receipt's copy marked "Cancelled" (slice 6.10; owner, Finance): the receipt must be
 * the company's, readable by the user (RLS) and cancelled; its stored PDF is made first, and
 * `open_receipt_document` decides and audits the download as the user. Only then does the secret
 * key read the receipt's figures to render the copy. The copy is never stored, logged or emailed.
 */
export const cancelledReceiptPdfSpec: MutationSpec<typeof receiptSchema, CancelledReceiptPdf> = {
  area: "collections",
  schema: receiptSchema,
  roles: RECEIPT_EDITORS,
  run: async ({ supabase, organisationId, userId, data }) => {
    const { data: row, error: readError } = await supabase
      .from("receipts")
      .select("id, receipt_cancellations(id)")
      .eq("organisation_id", organisationId)
      .eq("id", data.receiptId)
      .maybeSingle();
    if (readError) throw new Error(`Could not read the receipt (${readError.code})`);
    if (!row) return { ok: false, reason: "not_found" };
    if (((row.receipt_cancellations as unknown[] | null) ?? []).length === 0) {
      return { ok: false, reason: "not_cancelled" };
    }
    try {
      await makeReceiptDocument(organisationId, row.id, { actorId: userId });
    } catch (error) {
      logFailure("receipt.pdf_failed:", error);
      return { ok: false, reason: "not_ready" };
    }
    const { data: opened, error } = await supabase.rpc("open_receipt_document", {
      p_organisation_id: organisationId,
      p_receipt_id: row.id,
    });
    if (error) {
      if (error.code === "MLRT5") return { ok: false, reason: "not_ready" };
      if (error.code === "42501") return { ok: false, reason: "forbidden" };
      if (error.code === "P0002") return { ok: false, reason: "not_found" };
      throw new Error(`Could not open the receipt PDF (${error.code})`);
    }
    const doc = openSchema.parse(opened);
    const admin = createAdminSupabase({ channel: "system" });
    const receipt = await loadStoredReceipt(admin, organisationId, row.id);
    if (!receipt.cancelled) return { ok: false, reason: "not_cancelled" };
    const { data: org } = await admin
      .from("organisations")
      .select("logo_path")
      .eq("id", organisationId)
      .maybeSingle();
    const logoPng = await loadLogoPng(admin, org?.logo_path ?? null);
    // Slice PDF.1: the copy looks as the receipt did when it was issued.
    const documentStyle = styleOnly(
      await loadDocumentStyle(admin, organisationId, receipt.issuedAt),
    );
    const bytes = await renderReceiptPdf(receipt.document, {
      logoPng,
      madeOn: lagosToday(),
      documentStyle,
    });
    return {
      ok: true,
      bytes,
      fileName: receiptFileName(`${doc.number}-cancelled`),
    };
  },
};

export const sendReceiptPreview: PreviewFn<typeof receiptSchema> = (ctx) =>
  previewSendReceipt(ctx, ctx.data);
