import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { createElement } from "react";
import { z } from "zod";

import {
  groupByClient,
  reminderLine,
  reminderPayLine,
  reminderSubject,
  reminderWithheldPayLine,
  remindersDue,
  type ReminderPolicy,
} from "@/lib/billing/reminders";
import { bankTrustFromStored, bankTrustLine, type BankTrust } from "@/lib/bank-verification";
import { invoiceFileName } from "@/lib/billing/invoice-document";
import { todayIn } from "@/lib/dates";
import { formatNaira, toKobo, type Kobo } from "@/lib/money";
import type { ManagerRole } from "@/lib/roles";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { emailAppUrl } from "@/server/email/config";
import { sendClientEmail } from "@/server/email/send";
import { emailDisplayName } from "@/server/email/team";
import { ReminderEmail, type ReminderEmailAccount } from "@/server/email/templates/reminder";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import {
  loadInvoiceBank,
  loadInvoicePdfBytes,
  makeInvoiceDocument,
  type HeldBankDetails,
} from "@/server/business/invoicing/invoice-documents";
import {
  BILLING_EMAIL_CAPS,
  billingCompanyCap,
  billingPlatformCap,
  errorName,
  loadRecipients,
} from "@/server/business/invoicing/invoice-sends";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

import { organisationToday } from "../contracts-data";

import { loadAgeing, loadReminderPauses } from "./ageing-data";

/**
 * Invoice reminders (slice 6.8; docs/PHASE_6.md decisions 20 and 21, open questions 12 and 13).
 *
 * - Pausing: the owner or Finance pauses reminders for a client or one invoice with a reason
 *   ("In dispute") and resumes them later (set_reminder_pause, insert-only rows, audited). It
 *   changes no money and sends nothing, so Lira may offer it, with this preview (`agent: true`).
 * - The daily job (`runBillingReminders`, /api/cron/billing): reads every posted invoice with a
 *   balance through the secret-key definer `reminder_candidates` (invoice_balances answers only
 *   signed-in readers), decides per invoice with `remindersDue` in the company's calendar day,
 *   groups a client's due invoices into one email, and for each: builds the email (balances, the
 *   bank account in full, the invoice numbers as the narration, the PDFs when one or two), claims
 *   it through claim_reminder_email (which re-checks every invoice and goes through
 *   claim_billing_email's caps: 30 a company and 60 in all a day on Resend Free, 20 a client, one
 *   reminder per invoice a day), sends it with sendClientEmail and writes the outcome once.
 *   Over a cap the claim is recorded as refused and the invoice waits for the next day's run.
 *   Logs carry counts and error names only: no address, amount, account or invoice number.
 */

type Client = SupabaseClient<Database>;

/** Who pauses and resumes reminders ("Roles and access"). */
export const REMINDER_PAUSERS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
/** Who reads pauses and the ageing board. */
export const AGEING_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

const PLAIN = /^MLRM[1-6]$|^22023$/;

export function fromReminderDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Only the owner or Finance pauses reminders.");
  }
  if (error.code === "P0002") {
    throw new MutationError("invalid", "That client wasn't found. Reload the page.");
  }
  if (PLAIN.test(error.code)) throw new MutationError("invalid", error.message);
  throw new MutationError(
    "failed",
    "The change was not saved.",
    {},
    { cause: { code: error.code } },
  );
}

// ---------------------------------------------------------------------------
// Pause and resume
// ---------------------------------------------------------------------------

const uuid = z.uuid("Reload the page and try again.");
const optionalUuid = z
  .string()
  .trim()
  .transform((v) => (v === "" ? undefined : v))
  .pipe(uuid.optional())
  .optional();

export const pauseRemindersSchema = z.object({
  clientId: uuid,
  invoiceId: optionalUuid,
  reason: z
    .string()
    .trim()
    .min(1, 'Say why, for example "In dispute".')
    .max(500, "Keep the reason to 500 characters."),
});

export const resumeRemindersSchema = z.object({
  clientId: uuid,
  invoiceId: optionalUuid,
  reason: z
    .string()
    .trim()
    .max(500, "Keep the reason to 500 characters.")
    .optional()
    .transform((v) => (v ? v : undefined)),
});

export type PauseResult = { pauseId: string; paused: boolean };

const pauseResult = z.object({ pause_id: z.uuid(), paused: z.boolean() });

async function setPause(
  supabase: Client,
  organisationId: string,
  data: { clientId: string; invoiceId?: string; reason?: string },
  pause: boolean,
): Promise<PauseResult> {
  const { data: out, error } = await supabase.rpc("set_reminder_pause", {
    p_organisation_id: organisationId,
    p_client_id: data.clientId,
    p_invoice_id: (data.invoiceId ?? null) as unknown as string,
    p_pause: pause,
    p_reason: (data.reason ?? null) as unknown as string,
  });
  if (error) fromReminderDbError(error);
  const r = pauseResult.parse(out);
  return { pauseId: r.pause_id, paused: r.paused };
}

/** "Pause reminders" on a client or an invoice, with a reason. Owner or Finance. */
export const pauseRemindersSpec: MutationSpec<typeof pauseRemindersSchema, PauseResult> = {
  area: "collections",
  schema: pauseRemindersSchema,
  roles: REMINDER_PAUSERS,
  run: ({ supabase, organisationId, data }) => setPause(supabase, organisationId, data, true),
};

/** "Resume reminders". Owner or Finance. */
export const resumeRemindersSpec: MutationSpec<typeof resumeRemindersSchema, PauseResult> = {
  area: "collections",
  schema: resumeRemindersSchema,
  roles: REMINDER_PAUSERS,
  run: ({ supabase, organisationId, data }) => setPause(supabase, organisationId, data, false),
};

async function describeTarget(
  supabase: Client,
  organisationId: string,
  data: { clientId: string; invoiceId?: string },
) {
  const [client, invoice] = await Promise.all([
    supabase
      .from("clients")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("id", data.clientId)
      .maybeSingle(),
    data.invoiceId
      ? supabase
          .from("invoices")
          .select("id, number, client_id, lifecycle")
          .eq("organisation_id", organisationId)
          .eq("id", data.invoiceId)
          .maybeSingle()
      : Promise.resolve({ data: null, error: null }),
  ]);
  if (client.error || !client.data) {
    throw new MutationError("invalid", "That client wasn't found. Reload the page.");
  }
  if (
    data.invoiceId &&
    (invoice.error ||
      !invoice.data ||
      invoice.data.client_id !== data.clientId ||
      invoice.data.lifecycle !== "posted")
  ) {
    throw new MutationError("invalid", "Pause reminders on a posted invoice of that client.");
  }
  return { clientName: client.data.name, number: invoice.data?.number ?? null };
}

async function previewPause(
  ctx: Parameters<PreviewFn<typeof pauseRemindersSchema>>[0],
  pause: boolean,
): Promise<CapabilityPreview> {
  const { supabase, organisationId, data } = ctx;
  const target = await describeTarget(supabase, organisationId, data);
  const pauses = await loadReminderPauses(supabase, organisationId, {
    clientId: data.clientId,
    readable: true,
  });
  const state = data.invoiceId ? pauses.invoice(data.invoiceId) : pauses.client(data.clientId);
  const { ageing } = await loadAgeing(supabase, organisationId, {
    today: await organisationToday(supabase, organisationId),
    clientId: data.clientId,
  });
  const what = target.number ?? target.clientName;
  const open = data.invoiceId
    ? ageing.invoices.filter((i) => i.invoiceId === data.invoiceId)
    : ageing.invoices;
  const owed = open.reduce((s, i) => s + i.outstandingKobo, 0n);
  if (state.paused === pause) {
    return {
      summary: `Reminders for ${what} are already ${pause ? "paused" : "on"}. Nothing changes.`,
      changes: [],
    };
  }
  const reason = "reason" in data && data.reason ? data.reason : null;
  return {
    summary: pause
      ? `Pauses payment reminders for ${what} (${open.length} open ${open.length === 1 ? "invoice" : "invoices"}, ${formatNaira(owed)} owed) until you resume them. No email is sent and no balance changes.`
      : `Resumes payment reminders for ${what}: the daily job sends the next one when it falls due. No balance changes.`,
    changes: [
      {
        label: `Reminders for ${what}`,
        before: pause ? "On" : `Paused${state.reason ? `: ${state.reason}` : ""}`,
        after: pause ? `Paused${reason ? `: ${reason}` : ""}` : "On",
      },
    ],
  };
}

export const pauseRemindersPreview: PreviewFn<typeof pauseRemindersSchema> = (ctx) =>
  previewPause(ctx, true);
export const resumeRemindersPreview: PreviewFn<typeof resumeRemindersSchema> = (ctx) =>
  previewPause(ctx as Parameters<PreviewFn<typeof pauseRemindersSchema>>[0], false);

// ---------------------------------------------------------------------------
// The daily job
// ---------------------------------------------------------------------------

const kobo = z
  .union([z.string(), z.number()])
  .transform((v) => String(v))
  .pipe(z.string().regex(/^\d{1,15}$/))
  .transform((v) => toKobo(v));

const candidateRow = z.object({
  organisation_id: z.uuid(),
  timezone: z.string().nullable(),
  reminders_enabled: z.boolean(),
  reminder_days_before_due: z.number().int(),
  reminder_days_after_due: z.array(z.number().int()),
  reminder_repeat_days: z.number().int(),
  reminder_cap: z.number().int(),
  invoice_id: z.uuid(),
  client_id: z.uuid(),
  number: z.string(),
  number_value: z.number().int(),
  issue_date: z.string(),
  due_date: z.string(),
  terms_days: z.number().int(),
  total_kobo: kobo,
  outstanding_kobo: kobo,
  currency: z.literal("NGN"),
  client_paused: z.boolean(),
  invoice_paused: z.boolean(),
  steps_answered: z.array(z.string()),
});

type Candidate = z.output<typeof candidateRow>;

interface DueItem {
  invoiceId: string;
  clientId: string;
  number: string;
  dueDate: string;
  stepOn: string;
  totalKobo: Kobo;
  outstandingKobo: Kobo;
}

export interface ReminderRunResult {
  companies: number;
  /** Invoices due a reminder today. */
  invoicesDue: number;
  emails: {
    sent: number;
    /** Over a cap: recorded as refused, tried again tomorrow. */
    refused: number;
    failed: number;
    /** Recorded without an email key outside production. */
    notConfigured: number;
    /** Not attempted: no contact, unreadable bank details, a re-check refused it, or out of time. */
    skipped: number;
  };
}

export interface ReminderRunOptions {
  /** One company only (tests). */
  organisationId?: string;
  /** The calendar day to run as (tests); otherwise each company's own day. */
  today?: string;
  /** Stop starting new emails after this moment (ms since epoch). */
  deadline?: number;
}

function policyOf(c: Candidate): ReminderPolicy {
  return {
    enabled: c.reminders_enabled,
    daysBeforeDue: c.reminder_days_before_due,
    daysAfterDue: c.reminder_days_after_due,
    repeatDays: c.reminder_repeat_days,
    cap: c.reminder_cap,
  };
}

function logCount(event: string, value: string) {
  console.error(`billing.${event}:`, value);
}

/**
 * Sends today's reminders for every company (or one), inside the caps. Safe to run more than once
 * a day: answered steps and the one-reminder-a-day rule stop a second email.
 */
export async function runBillingReminders(
  options: ReminderRunOptions = {},
): Promise<ReminderRunResult> {
  const admin = createAdminSupabase({ channel: "system" });
  const deadline = options.deadline ?? Date.now() + 30_000;
  const result: ReminderRunResult = {
    companies: 0,
    invoicesDue: 0,
    emails: { sent: 0, refused: 0, failed: 0, notConfigured: 0, skipped: 0 },
  };
  const { data, error } = await admin.rpc("reminder_candidates", {
    p_organisation_id: (options.organisationId ?? null) as unknown as string,
  });
  if (error) throw new Error(`Could not read reminder candidates (${error.code})`);
  const byOrg = new Map<string, Candidate[]>();
  let unreadable = 0;
  for (const raw of data ?? []) {
    // One unreadable row never stops anyone's reminders (security review M2): it is counted.
    const parsed = candidateRow.safeParse(raw);
    if (!parsed.success) {
      unreadable += 1;
      continue;
    }
    const c = parsed.data;
    const list = byOrg.get(c.organisation_id) ?? [];
    list.push(c);
    byOrg.set(c.organisation_id, list);
  }

  if (unreadable > 0) logCount("reminder_rows_unreadable", String(unreadable));
  if ((data ?? []).length >= 20_000) logCount("reminder_candidates_truncated", "20000");

  // A different company order each day, so the platform ceiling never starves the same
  // companies (security review L1).
  const day = new Date().toISOString().slice(0, 10);
  const order = [...byOrg.keys()].sort((a, b) => {
    const ha = createHash("sha256").update(`${day}:${a}`).digest("hex");
    const hb = createHash("sha256").update(`${day}:${b}`).digest("hex");
    return ha < hb ? -1 : ha > hb ? 1 : 0;
  });

  let platformFull = false;
  for (const organisationId of order) {
    const rows = byOrg.get(organisationId) ?? [];
    if (platformFull) break;
    const first = rows[0];
    if (!first) continue;
    const today = options.today ?? todayIn(first.timezone ?? "Africa/Lagos");
    const due: DueItem[] = [];
    for (const c of rows) {
      let decision: ReturnType<typeof remindersDue>;
      try {
        decision = remindersDue(
          {
            invoiceId: c.invoice_id,
            clientId: c.client_id,
            outstandingKobo: c.outstanding_kobo,
            dueDate: c.due_date,
            termsDays: c.terms_days,
            clientPaused: c.client_paused,
            invoicePaused: c.invoice_paused,
          },
          c.steps_answered,
          today,
          policyOf(c),
        );
      } catch (error) {
        logCount("reminder_row_skipped", errorName(error));
        continue;
      }
      if (decision.due) {
        due.push({
          invoiceId: c.invoice_id,
          clientId: c.client_id,
          number: c.number,
          dueDate: c.due_date,
          stepOn: decision.stepOn,
          totalKobo: c.total_kobo,
          outstandingKobo: c.outstanding_kobo,
        });
      }
    }
    if (due.length === 0) continue;
    result.companies += 1;
    result.invoicesDue += due.length;

    const company = await admin
      .from("organisations")
      .select("name, trading_name, legal_name")
      .eq("id", organisationId)
      .maybeSingle();
    const companyName = emailDisplayName(
      company.data?.trading_name ?? company.data?.name ?? company.data?.legal_name ?? null,
    );

    for (const [clientId, items] of groupByClient(due)) {
      if (Date.now() > deadline) {
        result.emails.skipped += 1;
        continue;
      }
      let outcome: SendOutcome;
      try {
        outcome = await sendClientReminder(admin, {
          organisationId,
          clientId,
          items,
          today,
          companyName,
        });
      } catch (error) {
        // One client's failure never stops the others (security review M2).
        logCount("reminder_skipped", errorName(error));
        outcome = "skipped";
      }
      if (outcome === "refused_company") {
        result.emails.refused += 1;
        break;
      }
      if (outcome === "refused_platform") {
        result.emails.refused += 1;
        platformFull = true;
        break;
      }
      if (outcome === "refused") result.emails.refused += 1;
      else if (outcome === "sent") result.emails.sent += 1;
      else if (outcome === "failed") result.emails.failed += 1;
      else if (outcome === "not_configured") result.emails.notConfigured += 1;
      else result.emails.skipped += 1;
    }
  }
  return result;
}

type SendOutcome =
  | "sent"
  | "not_configured"
  | "failed"
  | "skipped"
  | "refused"
  | "refused_company"
  | "refused_platform";

const claimResult = z.object({
  send_id: z.uuid(),
  status: z.enum(["pending", "refused_cap"]),
  refused_by: z.string().nullable(),
});

const invoiceBankRow = z.object({
  id: z.uuid(),
  organisation_bank_account_id: z.uuid(),
  client_legal_name: z.string().nullable(),
  // Slice 9.5 (review fix M5): what each invoice prints about the account, stored at posting.
  bank_trust: z.string().nullish(),
  bank_verified_at: z.string().nullish(),
  bank_trust_business_type: z.string().nullish(),
  bank_name_checked: z.boolean().nullish(),
});

/** One reminder email to one client, covering `items` (oldest due first). */
async function sendClientReminder(
  admin: Client,
  args: {
    organisationId: string;
    clientId: string;
    items: DueItem[];
    today: string;
    companyName: string | null;
  },
): Promise<SendOutcome> {
  const { organisationId, clientId, items, today, companyName } = args;
  const recipients = await loadRecipients({ supabase: admin, organisationId }, clientId).catch(
    () => null,
  );
  if (!recipients || recipients.contacts.length === 0) {
    logCount("reminder_skipped", "no_contact");
    return "skipped";
  }
  const invoices = await admin
    .from("invoices")
    .select(
      "id, organisation_bank_account_id, client_legal_name, bank_trust, bank_verified_at, bank_trust_business_type, bank_name_checked",
    )
    .eq("organisation_id", organisationId)
    .in(
      "id",
      items.map((i) => i.invoiceId),
    );
  if (invoices.error) {
    logCount("reminder_skipped", `read ${invoices.error.code}`);
    return "skipped";
  }
  const heads = new Map(
    (invoices.data ?? []).map((raw) => {
      const r = invoiceBankRow.parse(raw);
      return [r.id, r] as const;
    }),
  );

  // The bank account each invoice printed, decrypted once per account and zeroed after.
  const byAccount = new Map<string, DueItem[]>();
  for (const item of items) {
    const head = heads.get(item.invoiceId);
    if (!head) {
      logCount("reminder_skipped", "invoice_missing");
      return "skipped";
    }
    const list = byAccount.get(head.organisation_bank_account_id) ?? [];
    list.push(item);
    byAccount.set(head.organisation_bank_account_id, list);
  }
  const held: HeldBankDetails[] = [];
  let message: Parameters<typeof sendClientEmail>[0];
  try {
    const accounts: ReminderEmailAccount[] = [];
    for (const [accountId, list] of byAccount) {
      const firstItem = list[0]!;
      let bank: HeldBankDetails;
      try {
        bank = await loadInvoiceBank(admin, organisationId, {
          id: firstItem.invoiceId,
          bankAccountId: accountId,
        });
      } catch (error) {
        logCount("reminder_skipped", `bank ${errorName(error)}`);
        return "skipped";
      }
      held.push(bank);
      const details = {
        bankName: bank.bankName,
        accountName: bank.accountName,
        accountNumber: bank.accountNumber(),
      };
      // Slice 9.5: each invoice prints what its posting stored about the account (verified,
      // not yet, or withheld once verification was required), so invoices of one account can
      // differ; they are listed apart when they do.
      const byTrust = new Map<string, { trust: BankTrust; numbers: string[] }>();
      for (const item of list) {
        const head = heads.get(item.invoiceId);
        if (!head) {
          logCount("reminder_skipped", "invoice_missing");
          return "skipped";
        }
        const trust: BankTrust = bankTrustFromStored({
          bank_trust: head.bank_trust ?? null,
          bank_verified_at: head.bank_verified_at ?? null,
          bank_trust_business_type: head.bank_trust_business_type ?? null,
          bank_name_checked: head.bank_name_checked ?? null,
        });
        const line = bankTrustLine(trust, companyName ?? "the company");
        const entry = byTrust.get(line) ?? { trust, numbers: [] };
        entry.numbers.push(item.number);
        byTrust.set(line, entry);
      }
      for (const [line, { trust, numbers }] of byTrust) {
        const withheld = trust.kind === "withheld";
        accounts.push({
          ...(withheld ? { bankName: "", accountName: "", accountNumber: "" } : details),
          numbers,
          payLine: withheld
            ? reminderWithheldPayLine(companyName ?? "the company", numbers)
            : reminderPayLine(details, numbers),
          trustLine: line,
          withheld,
        });
      }
    }

    // The PDFs, when the reminder names one or two invoices (an email carries at most two).
    let attachments: { filename: string; content: Uint8Array; contentType: "application/pdf" }[] =
      [];
    if (items.length <= 2) {
      try {
        for (const item of items) {
          await makeInvoiceDocument(organisationId, item.invoiceId, { actorId: null });
          attachments.push({
            filename: invoiceFileName(item.number),
            content: await loadInvoicePdfBytes(admin, organisationId, item.invoiceId),
            contentType: "application/pdf",
          });
        }
      } catch (error) {
        // The reminder still carries everything needed to pay; the PDF is a copy.
        logCount("reminder_pdf_left_out", errorName(error));
        attachments = [];
      }
    }

    const clientName = emailDisplayName(heads.get(items[0]!.invoiceId)?.client_legal_name ?? null);
    message = {
      to: recipients.contacts.map((c) => c.email),
      cc: recipients.ccInvoiceEmail ? [recipients.ccInvoiceEmail] : undefined,
      replyTo: recipients.ccInvoiceEmail ?? undefined,
      organisationId,
      companyName,
      subject: reminderSubject(
        companyName,
        items.map((i) => i.number),
      ),
      react: createElement(ReminderEmail, {
        appUrl: emailAppUrl(),
        companyName,
        clientName,
        lines: items.map((i) => reminderLine(i, today)),
        accounts,
        attached: attachments.length > 0,
      }),
      attachments: attachments.length > 0 ? attachments : undefined,
      tags: [{ name: "type", value: "reminder" }],
    };
  } finally {
    for (const bank of held) bank.release();
  }

  const { data: claimed, error: claimError } = await admin.rpc("claim_reminder_email", {
    p_organisation_id: organisationId,
    p_client_id: clientId,
    p_invoice_ids: items.map((i) => i.invoiceId),
    p_steps: items.map((i) => i.stepOn),
    // The balances the email states: the claim refuses when one moved (MLRM7, money review M1).
    p_outstanding: items.map((i) => i.outstandingKobo.toString()),
    p_contact_ids: recipients.contacts.map((c) => c.id),
    p_cc_invoice_email: recipients.ccInvoiceEmail !== null,
    p_company_cap: billingCompanyCap(),
    p_client_cap: BILLING_EMAIL_CAPS.client,
    p_platform_cap: billingPlatformCap(),
  });
  if (claimError) {
    logCount("reminder_skipped", `claim ${claimError.code}`);
    return "skipped";
  }
  const claim = claimResult.parse(claimed);
  if (claim.status === "refused_cap") {
    if (claim.refused_by === "platform") return "refused_platform";
    if (claim.refused_by === "company") return "refused_company";
    return "refused";
  }

  let status: "sent" | "not_configured" | "failed";
  let messageId: string | null = null;
  let failure: string | null = null;
  try {
    const sent = await sendClientEmail({
      ...message,
      idempotencyKey: `invoice-reminder/${claim.send_id}`,
    });
    status = sent.status;
    if (sent.status === "sent") messageId = sent.id;
  } catch (error) {
    status = "failed";
    failure = errorName(error);
    logCount("reminder_failed", failure);
  }
  const { error: finishError } = await admin.rpc("finish_invoice_send", {
    p_organisation_id: organisationId,
    p_send_id: claim.send_id,
    p_status: status,
    p_message_id: (messageId && /^[A-Za-z0-9_.:-]{1,120}$/.test(messageId)
      ? messageId
      : null) as unknown as string,
    p_error_name: failure as unknown as string,
  });
  if (finishError) logCount("reminder_record_failed", `code ${finishError.code}`);
  return status;
}
