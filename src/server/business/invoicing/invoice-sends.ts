import "server-only";

import { createElement } from "react";
import { z } from "zod";

import { invoiceDocumentView } from "@/lib/billing/invoice-document";
import { invoiceFileName } from "@/lib/billing/invoice-document";
import { formatNaira, type Kobo } from "@/lib/money";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { emailAppUrl } from "@/server/email/config";
import { emailClosedTo } from "@/server/email/branch-closed";
import { EmailConfigError, EmailSendError, sendClientEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { InvoiceEmail, invoiceEmailSubject } from "@/server/email/templates/invoice";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";

import {
  InvoiceDocumentError,
  invoiceDownloadLink,
  loadInvoiceBank,
  loadInvoicePdfBytes,
  loadPostedInvoice,
  makeInvoiceDocument,
  type InvoiceLink,
} from "./invoice-documents";
import {
  INVOICE_POSTERS,
  fromInvoiceDbError,
  postInvoiceSchema,
  postInvoiceSpec,
  previewPostInvoice,
} from "./invoices";

/**
 * Sending invoices to clients (slice 6.3; docs/PHASE_6.md decisions 19 and 20).
 *
 * - Recipients: every active billing contact of the client (at most 10); an ops contact only when
 *   the client has no billing contact, with a warning. A copy goes to the company's invoice email,
 *   which is also the reply-to address. The email comes from Metalira's verified domain with the
 *   company's name as the sender.
 * - Caps (decision 20): claim_billing_email writes an invoice_sends row under one lock, counting
 *   recipients over the last 24 hours: 300 a company, 20 a client, one reminder per invoice, and
 *   the platform ceiling from BILLING_EMAIL_PLATFORM_CAP (60 on Resend Free). Over a cap the row
 *   is written as refused_cap and the screen says "Daily email limit reached. Download the PDF or
 *   send tomorrow." Never dropped, never queued silently.
 * - The send: the PDF is made first if it isn't (and its stored bytes checked against the
 *   recorded SHA-256), the bank details are decrypted for the body and zeroed after, then the
 *   claim, the email through src/server/email/send.ts, and finish_invoice_send with the outcome.
 *   invoice_sends and audit_log hold contact ids, never addresses; logs carry error names only.
 * - "Post and send" posts, makes the PDF and sends, from one preview. Owner or Finance.
 */

/** Who sends invoices (decision 28): the posters. */
export const INVOICE_SENDERS = INVOICE_POSTERS;

/** Who downloads invoice PDFs ("Roles and access": no PDF for admin). */
export const INVOICE_PDF_READERS = [
  "owner",
  "super_admin",
  "finance",
  "ops_manager",
] as const satisfies readonly ManagerRole[];

/** Decision 20's caps, in recipients a rolling day. */
export const BILLING_EMAIL_CAPS = { company: 300, client: 20 } as const;
/** The platform ceiling on Resend Free (100 a day for everything). Raised with Resend Pro. */
export const DEFAULT_PLATFORM_CAP = 60;
/** The highest ceiling the environment may set (the Playwright build uses it). */
export const MAX_PLATFORM_CAP = 100_000;

export const CAP_MESSAGE = "Daily email limit reached. Download the PDF or send tomorrow.";

export function billingPlatformCap(env: NodeJS.ProcessEnv = process.env): number {
  const raw = env.BILLING_EMAIL_PLATFORM_CAP?.trim();
  if (!raw || !/^\d{1,6}$/.test(raw)) return DEFAULT_PLATFORM_CAP;
  return Math.min(Number(raw), MAX_PLATFORM_CAP);
}

/**
 * The per-company cap: decision 20's 300, but never more than half the platform ceiling, so one
 * company can't use up every company's sending for the day (security review M1). On Resend Free
 * (ceiling 60) that is 30 a company, as the manager email caps.
 */
export function billingCompanyCap(env: NodeJS.ProcessEnv = process.env): number {
  return Math.min(BILLING_EMAIL_CAPS.company, Math.floor(billingPlatformCap(env) / 2));
}

const money = (k: Kobo) => formatNaira(k);
const uuid = z.uuid("Reload the page and try again.");

export const invoiceSendSchema = z.object({ invoiceId: uuid });

// ---------------------------------------------------------------------------
// Recipients
// ---------------------------------------------------------------------------

export interface SendRecipients {
  contacts: { id: string; email: string }[];
  /** Billing contacts, or ops contacts when the client has none. */
  role: "billing" | "ops";
  ccInvoiceEmail: string | null;
  /** Someone was left out as a manager limited to branches (slice 4.3c). */
  limitedLeftOut: boolean;
}

export const LIMITED_RECIPIENT_MESSAGE =
  "Managers limited to branches aren't sent money documents, and nobody else is listed. Add another billing contact for this client.";

export const LIMITED_REFUSED_MESSAGE =
  "Nothing was sent: an address belongs to a manager limited to branches. Reload the page and try again.";

/** Why nobody can be sent to. */
export function noContactMessage(recipients: SendRecipients): string {
  return recipients.limitedLeftOut
    ? LIMITED_RECIPIENT_MESSAGE
    : "Add a billing contact with an email address for this client first.";
}

/** "2 billing contacts", "1 ops contact". */
export function contactsLabel(count: number, role: "billing" | "ops"): string {
  return `${count} ${role} ${count === 1 ? "contact" : "contacts"}`;
}

const contactRow = z.object({ id: z.uuid(), email: z.string(), role: z.string() });

/** The client's recipients (also the daily reminders', slice 6.8, with the secret-key client). */
export async function loadRecipients(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  clientId: string,
): Promise<SendRecipients> {
  const [contacts, org] = await Promise.all([
    ctx.supabase
      .from("client_contacts")
      .select("id, email, role")
      .eq("organisation_id", ctx.organisationId)
      .eq("client_id", clientId)
      .eq("status", "active")
      .in("role", ["billing", "ops"])
      .order("is_primary", { ascending: false })
      .order("created_at"),
    ctx.supabase
      .from("organisations")
      .select("invoice_email")
      .eq("id", ctx.organisationId)
      .maybeSingle(),
  ]);
  if (contacts.error) fromInvoiceDbError(contacts.error);
  if (org.error) fromInvoiceDbError(org.error);
  const rows = (contacts.data ?? []).map((r) => contactRow.parse(r));
  const valid = (r: { email: string }) => z.email().safeParse(r.email).success;
  // Slice 4.3c: left out here, before any claim, so they are never recorded as sent to.
  const closed = new Set<string>();
  const cc = org.data?.invoice_email ?? null;
  await Promise.all(
    [...rows.map((r) => r.email), ...(cc ? [cc] : [])].map(async (address) => {
      if (await emailClosedTo(address, ctx.organisationId)) closed.add(address);
    }),
  );
  const open = (r: { email: string }) => valid(r) && !closed.has(r.email);
  const billing = rows.filter((r) => r.role === "billing" && open(r));
  const ops = rows.filter((r) => r.role === "ops" && open(r));
  const chosen = billing.length > 0 ? billing : ops;
  return {
    contacts: chosen.slice(0, 10).map(({ id, email }) => ({ id, email })),
    role: billing.length > 0 ? "billing" : "ops",
    ccInvoiceEmail: cc && !closed.has(cc) && z.email().safeParse(cc).success ? cc : null,
    limitedLeftOut: closed.size > 0,
  };
}

// ---------------------------------------------------------------------------
// Plan and preview
// ---------------------------------------------------------------------------

const headRow = z.object({
  id: z.uuid(),
  lifecycle: z.enum(["draft", "posted", "discarded"]),
  number: z.string().nullable(),
  client_id: z.uuid(),
  total_kobo: z.string().regex(/^\d{1,15}$/),
  clients: z.object({ name: z.string() }).nullable(),
});

export interface SendPlan {
  invoiceId: string;
  number: string;
  clientId: string;
  clientName: string;
  totalKobo: Kobo;
  recipients: SendRecipients;
}

/** Reads what a send needs as the user; refuses a draft, a discarded invoice or no contact. */
export async function planSend(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  invoiceId: string,
): Promise<SendPlan> {
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select("id, lifecycle, number, client_id, total_kobo::text, clients(name)")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", invoiceId)
    .maybeSingle();
  if (error) fromInvoiceDbError(error);
  if (!data) throw new MutationError("invalid", "That invoice wasn't found. Reload the page.");
  const head = headRow.parse(data);
  if (head.lifecycle !== "posted" || !head.number) {
    throw new MutationError("invalid", "An invoice is sent once it is posted.");
  }
  const recipients = await loadRecipients(ctx, head.client_id);
  if (recipients.contacts.length === 0) {
    throw new MutationError("invalid", noContactMessage(recipients));
  }
  return {
    invoiceId: head.id,
    number: head.number,
    clientId: head.client_id,
    clientName: head.clients?.name ?? "the client",
    totalKobo: BigInt(head.total_kobo),
    recipients,
  };
}

function recipientChanges(r: SendRecipients): CapabilityPreview["changes"] {
  return [
    { label: "To", after: contactsLabel(r.contacts.length, r.role) },
    {
      label: "Copy and replies",
      after: r.ccInvoiceEmail
        ? "Your invoice email"
        : "None: add an invoice email in Settings > Company details",
    },
  ];
}

function opsWarning(r: SendRecipients): string {
  return r.role === "ops"
    ? " The client has no billing contact, so it goes to its operations contact."
    : "";
}

export async function previewSendInvoice(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof invoiceSendSchema>,
): Promise<CapabilityPreview> {
  const plan = await planSend(ctx, data.invoiceId);
  const r = plan.recipients;
  return {
    summary: `Sends ${plan.number} for ${money(plan.totalKobo)} to ${plan.clientName} (${contactsLabel(r.contacts.length, r.role)}) with the PDF attached and the bank details.${opsWarning(r)}`,
    changes: [
      ...recipientChanges(r),
      { label: "Amount", after: money(plan.totalKobo) },
      { label: "Attachment", after: invoiceFileName(plan.number) },
    ],
  };
}

// ---------------------------------------------------------------------------
// Send
// ---------------------------------------------------------------------------

export type SendOutcome =
  | { status: "sent"; sendId: string; recipients: number }
  | { status: "not_configured"; sendId: string; recipients: number };

const claimResult = z.object({
  send_id: z.uuid(),
  status: z.enum(["pending", "refused_cap"]),
  refused_by: z.string().nullable(),
});

export const errorName = (error: unknown) =>
  error instanceof EmailSendError
    ? error.code.replace(/[^A-Za-z0-9_ .-]/g, "").slice(0, 80) || "EmailSendError"
    : error instanceof Error
      ? error.name
      : "unknown";

/**
 * Sends a posted invoice to the client's billing contacts (decision 19), as `actorId`. Makes the
 * PDF first when it isn't made. Throws MutationError "invalid" with CAP_MESSAGE over a cap (the
 * refusal is recorded), or "failed" when the email didn't go (recorded as failed).
 */
export async function sendInvoiceNow(
  ctx: Pick<MutationContext, "supabase" | "organisationId" | "userId">,
  plan: SendPlan,
): Promise<SendOutcome> {
  const admin = createAdminSupabase({ channel: "web" });
  try {
    await makeInvoiceDocument(ctx.organisationId, plan.invoiceId, { actorId: ctx.userId });
  } catch (error) {
    throw documentRefusal(error);
  }
  const [invoice, pdf, org] = await Promise.all([
    loadPostedInvoice(admin, ctx.organisationId, plan.invoiceId).catch((e: unknown) => {
      throw documentRefusal(e);
    }),
    loadInvoicePdfBytes(admin, ctx.organisationId, plan.invoiceId).catch((e: unknown) => {
      throw documentRefusal(e);
    }),
    ctx.supabase
      .from("organisations")
      .select("name, trading_name, legal_name")
      .eq("id", ctx.organisationId)
      .maybeSingle(),
  ]);
  const bank = await loadInvoiceBank(admin, ctx.organisationId, invoice).catch((e: unknown) => {
    throw documentRefusal(e);
  });

  // Everything the email needs is built before the claim, so a claimed send only waits on the
  // email itself (security review L1).
  let message: Parameters<typeof sendClientEmail>[0];
  try {
    const r = plan.recipients;
    const companyName = emailDisplayName(
      org.data?.trading_name ?? org.data?.name ?? invoice.document.supplier.legalName,
    );
    const view = invoiceDocumentView({
      ...invoice.document,
      bank: {
        bankName: bank.bankName,
        accountName: bank.accountName,
        accountNumber: bank.accountNumber(),
      },
    });
    const amount = money(invoice.totalKobo);
    message = {
      to: r.contacts.map((c) => c.email),
      cc: r.ccInvoiceEmail ? [r.ccInvoiceEmail] : undefined,
      replyTo: r.ccInvoiceEmail ?? undefined,
      organisationId: ctx.organisationId,
      companyName,
      subject: invoiceEmailSubject(companyName, plan.number, amount),
      react: createElement(InvoiceEmail, {
        appUrl: emailAppUrl(),
        companyName,
        clientName: emailDisplayName(invoice.document.billTo.legalName),
        number: plan.number,
        amount,
        amountToTransfer:
          view.amountToPayKobo !== invoice.totalKobo ? money(view.amountToPayKobo) : null,
        whtNote: view.paymentBreakdown.length === 0 ? view.whtNote : null,
        vatProofNote: view.vatProofNote,
        // AC.2: the VAT wording the PDF prints (the small-business footer among them).
        vatNote: view.vatNote,
        dueLine: view.dueLine,
        period: view.workPeriod,
        bankName: view.bankName,
        accountName: view.accountName,
        accountNumber: view.accountNumber,
        // Slice 9.5: the PDF's own line about the account, or the account withheld.
        bankTrustLine: view.bankTrustLine,
        bankWithheld: view.bankWithheld,
      }),
      attachments: [
        { filename: invoiceFileName(plan.number), content: pdf, contentType: "application/pdf" },
      ],
      tags: [{ name: "type", value: "invoice" }],
    };
  } finally {
    bank.release();
  }

  const r = plan.recipients;
  const { data: claimed, error: claimError } = await admin.rpc("claim_billing_email", {
    p_organisation_id: ctx.organisationId,
    p_invoice_id: plan.invoiceId,
    p_kind: "invoice",
    p_contact_ids: r.contacts.map((c) => c.id),
    p_cc_invoice_email: r.ccInvoiceEmail !== null,
    p_actor: ctx.userId,
    p_company_cap: billingCompanyCap(),
    p_client_cap: BILLING_EMAIL_CAPS.client,
    p_platform_cap: billingPlatformCap(),
  });
  if (claimError) fromInvoiceDbError(claimError);
  const claim = claimResult.parse(claimed);
  const recipients = r.contacts.length + (r.ccInvoiceEmail ? 1 : 0);
  if (claim.status === "refused_cap") {
    throw new MutationError("invalid", CAP_MESSAGE);
  }

  let outcome: "sent" | "not_configured";
  let messageId: string | null = null;
  try {
    const result = await sendClientEmail({
      ...message,
      idempotencyKey: `invoice-send/${claim.send_id}`,
    });
    outcome = result.status;
    if (result.status === "sent") messageId = result.id;
  } catch (error) {
    const name = errorName(error);
    console.error("invoice.send_failed:", name);
    const { error: finishError } = await admin.rpc("finish_invoice_send", {
      p_organisation_id: ctx.organisationId,
      p_send_id: claim.send_id,
      p_status: "failed",
      p_message_id: null as unknown as string,
      p_error_name: name,
    });
    if (finishError) console.error("invoice.send_record_failed:", `code ${finishError.code}`);
    if (error instanceof EmailSendError && error.code === "branch_limit") {
      throw new MutationError("invalid", LIMITED_REFUSED_MESSAGE);
    }
    throw new MutationError(
      "failed",
      error instanceof EmailConfigError
        ? "Email isn't set up yet, so the invoice wasn't sent."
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
  if (finishError) console.error("invoice.send_record_failed:", `code ${finishError.code}`);
  return { status: outcome, sendId: claim.send_id, recipients };
}

/** Maps a PDF or bank refusal to the screen's words. */
function documentRefusal(error: unknown): Error {
  if (error instanceof MutationError) return error;
  if (error instanceof InvoiceDocumentError) {
    if (error.reason === "bank_unreadable") return new MutationError("invalid", error.message);
    if (error.reason === "not_posted") {
      return new MutationError("invalid", "An invoice is sent once it is posted.");
    }
    if (error.reason === "not_found") {
      return new MutationError("invalid", "That invoice wasn't found. Reload the page.");
    }
  }
  console.error(
    "invoice.pdf_failed:",
    error instanceof InvoiceDocumentError
      ? error.reason
      : error instanceof Error
        ? error.name
        : "unknown",
  );
  return new MutationError(
    "failed",
    "The PDF couldn't be made. Try again in a minute.",
    {},
    { cause: { code: "pdf" } },
  );
}

/** "Send to Coastline (2 billing contacts)": owner or Finance. */
export const sendInvoiceSpec: MutationSpec<
  typeof invoiceSendSchema,
  SendOutcome & { invoiceId: string }
> = {
  area: "invoices",
  schema: invoiceSendSchema,
  roles: INVOICE_SENDERS,
  run: async (ctx) => {
    const plan = await planSend(ctx, ctx.data.invoiceId);
    const outcome = await sendInvoiceNow(ctx, plan);
    return { ...outcome, invoiceId: plan.invoiceId };
  },
};

// ---------------------------------------------------------------------------
// Post and send
// ---------------------------------------------------------------------------

export async function previewPostAndSend(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof postInvoiceSchema>,
): Promise<CapabilityPreview> {
  const post = await previewPostInvoice(ctx, data);
  const { data: head, error } = await ctx.supabase
    .from("invoices")
    .select("client_id, clients(name)")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.invoiceId)
    .maybeSingle();
  if (error) fromInvoiceDbError(error);
  if (!head) throw new MutationError("invalid", "That invoice wasn't found. Reload the page.");
  const r = await loadRecipients(ctx, head.client_id);
  if (r.contacts.length === 0) {
    throw new MutationError("invalid", noContactMessage(r));
  }
  const client = (head.clients as { name: string } | null)?.name ?? "the client";
  return {
    summary: `${post.summary} Then sends it to ${client} (${contactsLabel(r.contacts.length, r.role)}) with the PDF attached.${opsWarning(r)}`,
    changes: [...post.changes, ...recipientChanges(r)],
  };
}

export type PostAndSendResult = {
  invoiceId: string;
  number: string;
  organisationId: string;
  actorId: string;
  /** The send's outcome, or why it didn't go (the invoice is posted either way). */
  send: SendOutcome | { status: "refused"; message: string };
};

/** "Post and send": posts, makes the PDF and sends it. Owner or Finance. */
export const postAndSendSpec: MutationSpec<typeof postInvoiceSchema, PostAndSendResult> = {
  area: "invoices",
  schema: postInvoiceSchema,
  roles: INVOICE_SENDERS,
  run: async (ctx) => {
    // The preview checked the recipients; posting itself refuses a client with no billing or ops
    // contact (MLIND). Once posted, a send that doesn't go is reported, never undoes the posting.
    const posted = await postInvoiceSpec.run(ctx);
    let send: PostAndSendResult["send"];
    try {
      const plan = await planSend(ctx, posted.invoiceId);
      send = await sendInvoiceNow(ctx, plan);
    } catch (error) {
      send = {
        status: "refused",
        message:
          error instanceof MutationError
            ? error.message
            : "The email didn't go. Try again in a few minutes.",
      };
    }
    return { ...posted, send };
  },
};

// ---------------------------------------------------------------------------
// Make the PDF, download it
// ---------------------------------------------------------------------------

/** "Make the PDF", when making it after posting failed. Owner or Finance. */
export const makeInvoicePdfSpec: MutationSpec<
  typeof invoiceSendSchema,
  { invoiceId: string; made: boolean }
> = {
  area: "invoices",
  schema: invoiceSendSchema,
  roles: INVOICE_POSTERS,
  run: async (ctx) => {
    // The invoice must be the company's and readable by the user (RLS) before the secret key runs.
    const { data, error } = await ctx.supabase
      .from("invoices")
      .select("id, lifecycle")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", ctx.data.invoiceId)
      .maybeSingle();
    if (error) fromInvoiceDbError(error);
    if (!data) throw new MutationError("invalid", "That invoice wasn't found. Reload the page.");
    if (data.lifecycle !== "posted") {
      throw new MutationError("invalid", "A PDF is made once the invoice is posted.");
    }
    try {
      const made = await makeInvoiceDocument(ctx.organisationId, data.id, {
        actorId: ctx.userId,
      });
      return { invoiceId: data.id, made: made.made };
    } catch (error) {
      throw documentRefusal(error);
    }
  },
};

/** "Download PDF" on a posted invoice (owner, Finance, operations manager): a 60-second link. */
export const downloadInvoicePdfSpec: MutationSpec<typeof invoiceSendSchema, InvoiceLink> = {
  area: "invoices",
  schema: invoiceSendSchema,
  roles: INVOICE_PDF_READERS,
  run: ({ supabase, organisationId, data }) =>
    invoiceDownloadLink(supabase, organisationId, data.invoiceId),
};

// ---------------------------------------------------------------------------
// Previews in the registry's shape
// ---------------------------------------------------------------------------

export const sendInvoicePreview: PreviewFn<typeof invoiceSendSchema> = (ctx) =>
  previewSendInvoice(ctx, ctx.data);
export const postAndSendPreview: PreviewFn<typeof postInvoiceSchema> = (ctx) =>
  previewPostAndSend(ctx, ctx.data);
