import "server-only";

import { createHash } from "node:crypto";

import { Document, Image, Page, StyleSheet, Text, View, renderToBuffer } from "@react-pdf/renderer";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import { creditNoteFileName } from "@/lib/billing/credit-notes";
import { formatVatRate } from "@/lib/billing/vat";
import { vatWithheldCreditLine } from "@/lib/billing/withholding-evidence";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import { creditNoteLineDescription } from "@/lib/billing/credit-notes";
import { emailAppUrl } from "@/server/email/config";
import { EmailConfigError, EmailSendError, sendClientEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { CreditNoteEmail, creditNoteEmailSubject } from "@/server/email/templates/credit-note";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { registerPdfFonts } from "@/server/pdf/fonts";
import { loadLogoPng } from "@/server/pdf/logo";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import {
  BILLING_EMAIL_CAPS,
  CAP_MESSAGE,
  billingCompanyCap,
  billingPlatformCap,
  loadRecipients,
  type SendRecipients,
} from "../invoicing/invoice-sends";

/**
 * Credit-note PDFs and emails (slice 6.7), reusing 6.3's pieces: the private `invoices` bucket
 * (at {organisation_id}/credit-notes/{id}.pdf, never overwritten), Inter and the PNG logo, the
 * client billing caps (`claim_billing_email`, kind credit_note, keyed on the invoice) and
 * `sendClientEmail`. A credit note asks for no money, so it prints no bank details and needs no
 * decryption: the company's and client's names come from the invoice's snapshots. Bytes, URLs and
 * addresses are never logged.
 */

type Client = SupabaseClient<Database>;

const BUCKET = "invoices";
const URL_SECONDS = 60;

export function creditNoteObjectPath(organisationId: string, creditNoteId: string): string {
  return `${organisationId}/credit-notes/${creditNoteId}.pdf`;
}

const sha256 = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

function isAlreadyThere(error: Error): boolean {
  const fields = error as Error & { statusCode?: unknown; status?: unknown };
  const status = String(fields.statusCode ?? fields.status ?? "");
  return status === "409" || /already exists|duplicate/i.test(error.message);
}

// ---------------------------------------------------------------------------
// What the document prints
// ---------------------------------------------------------------------------

export interface CreditNoteDocument {
  id: string;
  number: string;
  issueDate: string;
  reason: string;
  invoiceId: string;
  invoiceNumber: string;
  clientId: string;
  supplier: {
    legalName: string;
    tradingName: string | null;
    rcNumber: string | null;
    tin: string | null;
    address: string | null;
  };
  billTo: { legalName: string; address: string | null; tin: string | null };
  vatTreatment: string;
  vatRateBps: number;
  /** The client withheld VAT at source on the invoice (AC.1, the accountant's answer 1). */
  clientWithholdsVat: boolean;
  lines: { description: string; amountKobo: Kobo; billAgain: boolean }[];
  subtotalKobo: Kobo;
  vatKobo: Kobo;
  totalKobo: Kobo;
  whtKeptKobo: Kobo;
  toCreditKobo: Kobo;
}

const k = z
  .string()
  .regex(/^-?\d{1,15}$/)
  .transform((v) => toKobo(v));

const headRow = z.object({
  id: z.uuid(),
  number: z.string(),
  issue_date: z.string(),
  reason: z.string(),
  invoice_id: z.uuid(),
  client_id: z.uuid(),
  vat_rate_bps: z.number().int(),
  subtotal_kobo: k,
  vat_kobo: k,
  total_kobo: k,
  wht_kept_kobo: k,
  to_credit_kobo: k,
  invoices: z.object({
    number: z.string().nullable(),
    vat_treatment: z.string(),
    client_withholds_vat: z.boolean(),
    supplier_legal_name: z.string().nullable(),
    supplier_trading_name: z.string().nullable(),
    supplier_rc_number: z.string().nullable(),
    supplier_tin: z.string().nullable(),
    supplier_address: z.string().nullable(),
    client_legal_name: z.string().nullable(),
    client_address: z.string().nullable(),
    client_tin: z.string().nullable(),
  }),
});

/** A credit note as its document prints it, read with `client` (the secret key or a reader). */
export async function loadCreditNoteDocument(
  client: Client,
  organisationId: string,
  creditNoteId: string,
): Promise<CreditNoteDocument | null> {
  const [head, lines] = await Promise.all([
    client
      .from("credit_notes")
      .select(
        "id, number, issue_date, reason, invoice_id, client_id, vat_rate_bps, subtotal_kobo::text, vat_kobo::text, total_kobo::text, wht_kept_kobo::text, to_credit_kobo::text, invoices(number, vat_treatment, client_withholds_vat, supplier_legal_name, supplier_trading_name, supplier_rc_number, supplier_tin, supplier_address, client_legal_name, client_address, client_tin)",
      )
      .eq("organisation_id", organisationId)
      .eq("id", creditNoteId)
      .maybeSingle(),
    client
      .from("credit_note_lines")
      .select("position, amount_kobo::text, bill_again, invoice_lines(description, kind)")
      .eq("organisation_id", organisationId)
      .eq("credit_note_id", creditNoteId)
      .order("position"),
  ]);
  if (head.error) throw new Error(`Could not read the credit note (${head.error.code})`);
  if (lines.error) throw new Error(`Could not read the credit note lines (${lines.error.code})`);
  if (!head.data) return null;
  const h = headRow.parse(head.data);
  const inv = h.invoices;
  return {
    id: h.id,
    number: h.number,
    issueDate: h.issue_date,
    reason: h.reason,
    invoiceId: h.invoice_id,
    invoiceNumber: inv.number ?? "",
    clientId: h.client_id,
    supplier: {
      legalName: inv.supplier_legal_name ?? "",
      tradingName: inv.supplier_trading_name,
      rcNumber: inv.supplier_rc_number,
      tin: inv.supplier_tin,
      address: inv.supplier_address,
    },
    billTo: {
      legalName: inv.client_legal_name ?? "",
      address: inv.client_address,
      tin: inv.client_tin,
    },
    vatTreatment: inv.vat_treatment,
    vatRateBps: h.vat_rate_bps,
    clientWithholdsVat: inv.client_withholds_vat,
    lines: (lines.data ?? []).map((l) => ({
      // FP.5 (review L6): a deduction given back reads as that, not as the deduction again.
      description: creditNoteLineDescription(
        (l.invoice_lines as { description?: string; kind?: string } | null) ?? null,
      ),
      amountKobo: toKobo(l.amount_kobo),
      billAgain: l.bill_again,
    })),
    subtotalKobo: h.subtotal_kobo,
    vatKobo: h.vat_kobo,
    totalKobo: h.total_kobo,
    whtKeptKobo: h.wht_kept_kobo,
    toCreditKobo: h.to_credit_kobo,
  };
}

/** "₦21,637.50 is held as your credit with us." when the credit note released cash. */
export function creditHeldLine(doc: Pick<CreditNoteDocument, "toCreditKobo" | "whtKeptKobo">) {
  if (doc.toCreditKobo <= 0n) return null;
  const wht =
    doc.whtKeptKobo > 0n
      ? ` The ${formatNaira(doc.whtKeptKobo)} WHT you deducted on these lines stays with your WHT credit note.`
      : "";
  return `The invoice was already paid: ${formatNaira(doc.toCreditKobo)} is held as your credit with us, to use against another invoice or to be refunded.${wht}`;
}

// ---------------------------------------------------------------------------
// The PDF
// ---------------------------------------------------------------------------

const FG = "#0A0A0A";
const MUTED = "#52525B";
const LINE = "#E4E4E7";
const SURFACE = "#F4F4F5";

const s = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 10,
    color: FG,
    paddingTop: 36,
    paddingBottom: 56,
    paddingHorizontal: 40,
    lineHeight: 1.4,
  },
  header: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
  brand: { flexDirection: "row", gap: 10, alignItems: "center", flexShrink: 1, flexGrow: 1 },
  brandText: { flexShrink: 1 },
  logo: { width: 52, height: 52, objectFit: "contain" },
  company: { fontSize: 13, lineHeight: 1.3, fontWeight: 600 },
  muted: { color: MUTED },
  small: { fontSize: 8.5, color: MUTED },
  titleBlock: { alignItems: "flex-end", width: 190, flexShrink: 0 },
  title: { fontSize: 22, lineHeight: 1.2, fontWeight: 700 },
  parties: { flexDirection: "row", gap: 24, marginTop: 20 },
  party: { flex: 1 },
  label: {
    fontSize: 8,
    fontWeight: 600,
    letterSpacing: 0.6,
    textTransform: "uppercase",
    color: MUTED,
    marginBottom: 3,
  },
  strong: { fontWeight: 600 },
  table: { marginTop: 20 },
  thead: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: LINE,
    paddingBottom: 5,
    color: MUTED,
    fontSize: 8.5,
  },
  tr: {
    flexDirection: "row",
    borderBottomWidth: 1,
    borderBottomColor: SURFACE,
    paddingVertical: 6,
  },
  cDesc: { flex: 1, paddingRight: 8 },
  cAmount: { width: 110, textAlign: "right", paddingLeft: 4 },
  totals: { marginTop: 14, marginLeft: "auto", width: 260 },
  totalRow: { flexDirection: "row", justifyContent: "space-between", gap: 12, paddingVertical: 3 },
  totalStrong: {
    borderTopWidth: 1,
    borderTopColor: LINE,
    marginTop: 3,
    paddingTop: 6,
    fontWeight: 700,
    fontSize: 11,
    lineHeight: 1.3,
  },
  note: { marginTop: 14, padding: 12, borderRadius: 8, backgroundColor: SURFACE, fontSize: 9.5 },
  footer: {
    position: "absolute",
    bottom: 24,
    left: 40,
    right: 40,
    fontSize: 8,
    color: MUTED,
    flexDirection: "row",
    justifyContent: "space-between",
  },
});

function CreditNotePdf({
  doc,
  logoPng,
  madeOn,
}: {
  doc: CreditNoteDocument;
  logoPng: Uint8Array | null;
  madeOn: string;
}) {
  const name = doc.supplier.tradingName ?? doc.supplier.legalName;
  const totals: { label: string; value: string; strong?: boolean }[] = [
    { label: "Subtotal credited", value: formatNaira(doc.subtotalKobo) },
  ];
  if (doc.vatTreatment === "standard") {
    totals.push({ label: `VAT ${formatVatRate(doc.vatRateBps)}`, value: formatNaira(doc.vatKobo) });
  }
  totals.push({ label: "Total credited", value: formatNaira(doc.totalKobo), strong: true });
  const held = creditHeldLine(doc);
  const vatWithheldLine = vatWithheldCreditLine(doc);
  return (
    <Document title={`Credit note ${doc.number}`} author={name}>
      <Page size="A4" style={s.page}>
        <View style={s.header}>
          <View style={s.brand}>
            {logoPng ? (
              // eslint-disable-next-line jsx-a11y/alt-text -- react-pdf Image has no alt
              <Image style={s.logo} src={{ data: Buffer.from(logoPng), format: "png" }} />
            ) : null}
            <View style={s.brandText}>
              <Text style={s.company}>{name}</Text>
              {doc.supplier.tradingName && doc.supplier.tradingName !== doc.supplier.legalName ? (
                <Text style={s.small}>{doc.supplier.legalName}</Text>
              ) : null}
              <Text style={s.small}>
                {[
                  doc.supplier.rcNumber ? `RC ${doc.supplier.rcNumber}` : null,
                  doc.supplier.tin ? `TIN ${doc.supplier.tin}` : null,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </Text>
              {doc.supplier.address ? <Text style={s.small}>{doc.supplier.address}</Text> : null}
            </View>
          </View>
          <View style={s.titleBlock}>
            <Text style={s.title}>Credit note</Text>
            <Text>
              {doc.number} · {formatDate(doc.issueDate)}
            </Text>
            <Text style={s.muted}>Credits invoice {doc.invoiceNumber}</Text>
          </View>
        </View>

        <View style={s.parties}>
          <View style={s.party}>
            <Text style={s.label}>Credit to</Text>
            <Text style={s.strong}>{doc.billTo.legalName}</Text>
            {doc.billTo.address ? <Text style={s.muted}>{doc.billTo.address}</Text> : null}
            {doc.billTo.tin ? <Text style={s.muted}>TIN {doc.billTo.tin}</Text> : null}
          </View>
          <View style={s.party}>
            <Text style={s.label}>Reason</Text>
            <Text>{doc.reason}</Text>
          </View>
        </View>

        <View style={s.table}>
          <View style={s.thead}>
            <Text style={s.cDesc}>Description</Text>
            <Text style={s.cAmount}>Amount</Text>
          </View>
          {doc.lines.map((l, i) => (
            <View key={i} style={s.tr} wrap={false}>
              <Text style={s.cDesc}>{l.description}</Text>
              <Text style={s.cAmount}>{formatNaira(l.amountKobo)}</Text>
            </View>
          ))}
        </View>

        <View style={s.totals}>
          {totals.map((r) => (
            <View key={r.label} style={r.strong ? [s.totalRow, s.totalStrong] : s.totalRow}>
              <Text>{r.label}</Text>
              <Text>{r.value}</Text>
            </View>
          ))}
        </View>

        {held ? <Text style={s.note}>{held}</Text> : null}
        {vatWithheldLine ? <Text style={s.note}>{vatWithheldLine}</Text> : null}

        <View style={s.footer} fixed>
          <Text>
            {doc.number} · credits {doc.invoiceNumber}
          </Text>
          <Text>Made {formatDate(madeOn)}</Text>
        </View>
      </Page>
    </Document>
  );
}

export async function renderCreditNotePdf(
  doc: CreditNoteDocument,
  options: { logoPng: Uint8Array | null; madeOn: string },
): Promise<Uint8Array> {
  registerPdfFonts();
  const buffer = await renderToBuffer(
    <CreditNotePdf doc={doc} logoPng={options.logoPng} madeOn={options.madeOn} />,
  );
  return new Uint8Array(buffer.buffer, buffer.byteOffset, buffer.byteLength);
}

// ---------------------------------------------------------------------------
// Making, loading and opening the PDF
// ---------------------------------------------------------------------------

async function latestDocument(admin: Client, organisationId: string, creditNoteId: string) {
  const { data, error } = await admin
    .from("credit_note_documents")
    .select("id, sha256, size_bytes")
    .eq("organisation_id", organisationId)
    .eq("credit_note_id", creditNoteId)
    .order("made_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`Could not read the credit note PDF (${error.code})`);
  return data;
}

/**
 * Makes, uploads and records a credit note's PDF, unless it is made already. Call it only with
 * ids from a verified session or the posting itself.
 */
export async function makeCreditNoteDocument(
  organisationId: string,
  creditNoteId: string,
  actorId: string | null,
): Promise<{ documentId: string; made: boolean }> {
  const ids = z
    .object({ organisationId: z.uuid(), creditNoteId: z.uuid() })
    .parse({ organisationId, creditNoteId });
  const actor = actorId ? z.uuid().parse(actorId) : null;
  const admin = createAdminSupabase({ channel: "system" });
  const existing = await latestDocument(admin, ids.organisationId, ids.creditNoteId);
  if (existing) return { documentId: existing.id, made: false };

  const doc = await loadCreditNoteDocument(admin, ids.organisationId, ids.creditNoteId);
  if (!doc) throw new Error("Credit note not found");
  const { data: org } = await admin
    .from("organisations")
    .select("logo_path")
    .eq("id", ids.organisationId)
    .maybeSingle();
  const logoPng = await loadLogoPng(admin, org?.logo_path ?? null);
  let bytes = await renderCreditNotePdf(doc, { logoPng, madeOn: lagosToday() });

  const path = creditNoteObjectPath(ids.organisationId, ids.creditNoteId);
  const upload = await admin.storage.from(BUCKET).upload(path, bytes, {
    contentType: "application/pdf",
    upsert: false,
  });
  if (upload.error) {
    if (!isAlreadyThere(upload.error)) throw new Error(`Upload refused (${upload.error.name})`);
    const stored = await admin.storage.from(BUCKET).download(path);
    if (stored.error || !stored.data) throw new Error("Existing PDF unreadable");
    bytes = new Uint8Array(await stored.data.arrayBuffer());
  }
  const { data: documentId, error } = await admin.rpc("record_credit_note_document", {
    p_organisation_id: ids.organisationId,
    p_credit_note_id: ids.creditNoteId,
    p_actor: actor as string,
    p_sha256: sha256(bytes),
    p_size_bytes: bytes.length,
  });
  if (error || !documentId) throw new Error(`Record refused (${error?.code ?? "no id"})`);
  return { documentId, made: true };
}

/** Inside `after()` once a credit note posts: a failure is logged by name and can be retried. */
export async function makeCreditNoteDocumentQuietly(
  organisationId: string,
  creditNoteId: string,
  actorId: string | null,
): Promise<void> {
  try {
    await makeCreditNoteDocument(organisationId, creditNoteId, actorId);
  } catch (error) {
    console.error("credit_note.pdf_failed:", error instanceof Error ? error.name : "unknown");
  }
}

async function loadCreditNotePdfBytes(
  admin: Client,
  organisationId: string,
  creditNoteId: string,
): Promise<Uint8Array> {
  const doc = await latestDocument(admin, organisationId, creditNoteId);
  if (!doc) throw new Error("The PDF isn't made yet.");
  const { data, error } = await admin.storage
    .from(BUCKET)
    .download(creditNoteObjectPath(organisationId, creditNoteId));
  if (error || !data) throw new Error("The PDF can't be read.");
  const bytes = new Uint8Array(await data.arrayBuffer());
  if (bytes.length !== doc.size_bytes || sha256(bytes) !== doc.sha256) {
    throw new Error("The stored PDF isn't the one recorded.");
  }
  return bytes;
}

export type CreditNoteLink =
  { ok: true; url: string } | { ok: false; reason: "not_found" | "not_ready" | "forbidden" };

const openSchema = z.object({
  document_id: z.uuid(),
  storage_path: z.string().regex(/^[0-9a-f-]{36}\/credit-notes\/[0-9a-f-]{36}\.pdf$/),
  number: z.string().regex(/^CN-[0-9]{4,9}$/),
});

/** A 60-second signed URL for a credit note's PDF; open_credit_note_document decides and audits. */
export async function creditNoteDownloadLink(
  supabase: Client,
  organisationId: string,
  creditNoteId: string,
): Promise<CreditNoteLink> {
  if (!z.uuid().safeParse(creditNoteId).success) return { ok: false, reason: "not_found" };
  const { data, error } = await supabase.rpc("open_credit_note_document", {
    p_organisation_id: organisationId,
    p_credit_note_id: creditNoteId,
  });
  if (error) {
    if (error.code === "MLCXC") return { ok: false, reason: "not_ready" };
    if (error.code === "42501") return { ok: false, reason: "forbidden" };
    if (error.code === "P0002") return { ok: false, reason: "not_found" };
    throw new Error(`Could not open the credit note PDF (${error.code})`);
  }
  const doc = openSchema.parse(data);
  if (doc.storage_path !== creditNoteObjectPath(organisationId, creditNoteId.toLowerCase())) {
    return { ok: false, reason: "not_found" };
  }
  const { data: signed, error: signError } = await createAdminSupabase()
    .storage.from(BUCKET)
    .createSignedUrl(doc.storage_path, URL_SECONDS, { download: creditNoteFileName(doc.number) });
  if (signError || !signed?.signedUrl) {
    console.error("credit_note.pdf_sign_failed:", signError?.name ?? "no url");
    return { ok: false, reason: "not_ready" };
  }
  return { ok: true, url: signed.signedUrl };
}

// ---------------------------------------------------------------------------
// Sending
// ---------------------------------------------------------------------------

export interface CreditNoteSendPlan {
  doc: CreditNoteDocument;
  recipients: SendRecipients;
}

/** What a send needs, read as the user; refuses a credit note with no contact to send to. */
export async function planCreditNoteSend(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  creditNoteId: string,
): Promise<CreditNoteSendPlan> {
  const doc = await loadCreditNoteDocument(ctx.supabase, ctx.organisationId, creditNoteId);
  if (!doc) throw new MutationError("invalid", "That credit note wasn't found. Reload the page.");
  const recipients = await loadRecipients(ctx, doc.clientId);
  if (recipients.contacts.length === 0) {
    throw new MutationError(
      "invalid",
      "Add a billing contact with an email address for this client first.",
    );
  }
  return { doc, recipients };
}

const claimResult = z.object({
  send_id: z.uuid(),
  status: z.enum(["pending", "refused_cap"]),
  refused_by: z.string().nullable(),
});

const errorName = (error: unknown) =>
  error instanceof EmailSendError
    ? error.code.replace(/[^A-Za-z0-9_ .-]/g, "").slice(0, 80) || "EmailSendError"
    : error instanceof Error
      ? error.name
      : "unknown";

/** Sends a credit note to the client's billing contacts, inside 6.3's caps, as `ctx.userId`. */
export async function sendCreditNoteNow(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  plan: CreditNoteSendPlan,
): Promise<{ status: "sent" | "not_configured"; recipients: number }> {
  const admin = createAdminSupabase({ channel: "web" });
  try {
    await makeCreditNoteDocument(ctx.organisationId, plan.doc.id, ctx.userId);
  } catch (error) {
    console.error("credit_note.pdf_failed:", error instanceof Error ? error.name : "unknown");
    throw new MutationError("failed", "The PDF couldn't be made. Try again in a minute.");
  }
  const [pdf, org] = await Promise.all([
    loadCreditNotePdfBytes(admin, ctx.organisationId, plan.doc.id).catch(() => {
      throw new MutationError("failed", "The PDF couldn't be read. Try again in a minute.");
    }),
    ctx.supabase
      .from("organisations")
      .select("name, trading_name")
      .eq("id", ctx.organisationId)
      .maybeSingle(),
  ]);
  const doc = plan.doc;
  const r = plan.recipients;
  const companyName = emailDisplayName(
    org.data?.trading_name ?? org.data?.name ?? doc.supplier.legalName,
  );
  const amount = formatNaira(-doc.totalKobo);
  const message: Parameters<typeof sendClientEmail>[0] = {
    to: r.contacts.map((c) => c.email),
    cc: r.ccInvoiceEmail ? [r.ccInvoiceEmail] : undefined,
    replyTo: r.ccInvoiceEmail ?? undefined,
    companyName,
    subject: creditNoteEmailSubject(companyName, doc.number, doc.invoiceNumber),
    react: createElement(CreditNoteEmail, {
      appUrl: emailAppUrl(),
      companyName,
      clientName: emailDisplayName(doc.billTo.legalName),
      number: doc.number,
      invoiceNumber: doc.invoiceNumber,
      amount,
      reason: doc.reason,
      creditLine: creditHeldLine(doc),
    }),
    attachments: [
      { filename: creditNoteFileName(doc.number), content: pdf, contentType: "application/pdf" },
    ],
    tags: [{ name: "type", value: "credit_note" }],
  };

  const { data: claimed, error: claimError } = await admin.rpc("claim_billing_email", {
    p_organisation_id: ctx.organisationId,
    p_invoice_id: doc.invoiceId,
    p_kind: "credit_note",
    p_contact_ids: r.contacts.map((c) => c.id),
    p_cc_invoice_email: r.ccInvoiceEmail !== null,
    p_actor: ctx.userId,
    p_company_cap: billingCompanyCap(),
    p_client_cap: BILLING_EMAIL_CAPS.client,
    p_platform_cap: billingPlatformCap(),
  });
  // Slice AP.4 (review L7): client emails paused by Metalira support, in the database's words.
  if (claimError?.code === "MLFK1") throw new MutationError("invalid", claimError.message);
  if (claimError) throw new Error(`Could not claim the email (${claimError.code})`);
  const claim = claimResult.parse(claimed);
  if (claim.status === "refused_cap") throw new MutationError("invalid", CAP_MESSAGE);
  const recipients = r.contacts.length + (r.ccInvoiceEmail ? 1 : 0);

  let outcome: "sent" | "not_configured";
  let messageId: string | null = null;
  try {
    const result = await sendClientEmail({
      ...message,
      idempotencyKey: `credit-note-send/${claim.send_id}`,
    });
    outcome = result.status;
    if (result.status === "sent") messageId = result.id;
  } catch (error) {
    const name = errorName(error);
    console.error("credit_note.send_failed:", name);
    const { error: finishError } = await admin.rpc("finish_invoice_send", {
      p_organisation_id: ctx.organisationId,
      p_send_id: claim.send_id,
      p_status: "failed",
      p_message_id: null as unknown as string,
      p_error_name: name,
    });
    if (finishError) console.error("credit_note.send_record_failed:", `code ${finishError.code}`);
    throw new MutationError(
      "failed",
      error instanceof EmailConfigError
        ? "Email isn't set up yet, so the credit note wasn't sent."
        : "The email didn't go. Try again in a few minutes.",
      {},
      { cause: { code: name } },
    );
  }
  const { error: finishError } = await admin.rpc("finish_invoice_send", {
    p_organisation_id: ctx.organisationId,
    p_send_id: claim.send_id,
    p_status: outcome,
    p_message_id: (messageId && /^[A-Za-z0-9_.:-]{1,120}$/.test(messageId)
      ? messageId
      : null) as unknown as string,
    p_error_name: null as unknown as string,
  });
  if (finishError) console.error("credit_note.send_record_failed:", `code ${finishError.code}`);
  return { status: outcome, recipients };
}

// ---------------------------------------------------------------------------
// Specs
// ---------------------------------------------------------------------------

const SENDERS = ["owner", "super_admin", "finance"] as const satisfies readonly ManagerRole[];

export const creditNoteIdSchema = z.object({
  creditNoteId: z.uuid("Reload the page and try again"),
});

function contactsLabel(count: number, role: "billing" | "ops"): string {
  return `${count} ${role} ${count === 1 ? "contact" : "contacts"}`;
}

export async function previewSendCreditNote(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof creditNoteIdSchema>,
): Promise<CapabilityPreview> {
  const plan = await planCreditNoteSend(ctx, data.creditNoteId);
  const r = plan.recipients;
  return {
    summary: `Sends ${plan.doc.number} for ${formatNaira(-plan.doc.totalKobo)} to ${contactsLabel(r.contacts.length, r.role)} with the PDF attached.${r.role === "ops" ? " The client has no billing contact, so it goes to its operations contact." : ""}`,
    changes: [
      { label: "To", after: contactsLabel(r.contacts.length, r.role) },
      { label: "Copy and replies", after: r.ccInvoiceEmail ? "Your invoice email" : "None" },
      { label: "Attachment", after: creditNoteFileName(plan.doc.number) },
    ],
  };
}

export const sendCreditNoteSpec: MutationSpec<
  typeof creditNoteIdSchema,
  { status: "sent" | "not_configured"; recipients: number; invoiceId: string }
> = {
  area: "collections",
  schema: creditNoteIdSchema,
  roles: SENDERS,
  run: async (ctx) => {
    const plan = await planCreditNoteSend(ctx, ctx.data.creditNoteId);
    const out = await sendCreditNoteNow(ctx, plan);
    return { ...out, invoiceId: plan.doc.invoiceId };
  },
};

export const sendCreditNotePreview: PreviewFn<typeof creditNoteIdSchema> = (ctx) =>
  previewSendCreditNote(ctx, ctx.data);

export const downloadCreditNotePdfSpec: MutationSpec<typeof creditNoteIdSchema, CreditNoteLink> = {
  area: "collections",
  schema: creditNoteIdSchema,
  roles: SENDERS,
  run: async ({ supabase, organisationId, data }) =>
    creditNoteDownloadLink(supabase, organisationId, data.creditNoteId),
};
