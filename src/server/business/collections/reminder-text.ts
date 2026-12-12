import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { bankTrustFromStored } from "@/lib/bank-verification";
import {
  composeReminder,
  maskedPayLine,
  withheldPayLine,
  reminderInvoiceLine,
  reminderWordingProblem,
  REMINDER_WORDING_MAX,
} from "@/lib/billing/reminder-text";
import { COMPANY_BANK_REVEALERS, last4Matches } from "@/lib/company-bank";
import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import type { CapabilityPreview, PreviewFn } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { PiiAccessError, PiiRecordNotFoundError, revealPii } from "@/server/people/pii-access";
import type { Database } from "@/types/db";

import { organisationToday } from "../contracts-data";

import { loadReminderPauses } from "./ageing-data";
import { loadInvoiceBalances, type InvoiceBalance } from "./payments-data";

/**
 * A payment reminder the person sends themselves (slice L2.8, docs/LIRA.md stage 2 decision 38).
 *
 * - Lira drafts a short polite opening (no numbers, no late-fee wording: `reminderWordingProblem`).
 *   The server adds the invoice line (number, what is still owed, the due date, worded as the
 *   reminder email words it) and the pay line.
 * - The card shows the whole message with the bank account masked ("ending 1234"). The full
 *   number is added only when the person presses Copy, by `reminderTextSpec` as the person:
 *   owner and Finance only, the roles that may see the company account in full. The reveal goes
 *   through `revealPii` (their own client, audited `pii.reveal`, labelled `lira` from a card).
 *   The model never sees the number; Metalira never sends the message.
 * - The account is the one printed on the invoice, and only while it is still the account in
 *   force: if the company account changed after the invoice was posted, the reminder is refused
 *   ("check which account the client should pay"), so a copied reminder never sends a client to
 *   an old account or a new one their invoice doesn't name.
 * - Only a posted naira invoice with something still owed, whose client and invoice reminders
 *   aren't paused (as the reminder email skips paused ones). Every read runs with the person's
 *   own client.
 */

type Client = SupabaseClient<Database>;
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

/** Who may copy a reminder with the bank account in full (the company account's revealers). */
export const REMINDER_TEXT_ROLES = COMPANY_BANK_REVEALERS;

export const reminderTextSchema = z.object({
  invoiceId: z.uuid("Choose the invoice."),
  wording: z
    .string()
    .trim()
    .max(REMINDER_WORDING_MAX + 1)
    .superRefine((value, issue) => {
      const problem = reminderWordingProblem(value);
      if (problem) issue.addIssue({ code: "custom", message: problem });
    }),
});

export const NOT_OWED = "Nothing is owed on that invoice now, so there's nothing to remind about.";
export const NOT_POSTED = "That invoice wasn't found, or it isn't posted yet.";
export const BANK_CHANGED =
  "The company bank account changed after this invoice was posted. Check which account the client should pay, then write this reminder yourself.";
export const PAUSED = "Reminders are paused for this invoice.";
export const NOT_NAIRA = "Lira drafts reminders for naira invoices only.";
export const NO_BANK =
  "The company's bank account for this invoice can't be read. Ask an owner to check it in Settings > Bank account.";

export interface ReminderFacts {
  invoiceId: string;
  number: string;
  clientName: string;
  balance: InvoiceBalance;
  today: string;
  bank: { id: string; bankName: string; accountName: string; last4: string };
  /**
   * Slice 9.5 (review fix M6): the invoice withheld its account (not verified once verification
   * was required, stored at posting): the reminder gives no account, only the line asking the
   * client to contact the company, named as here.
   */
  withheldFor: string | null;
}

const invoiceRow = z.object({
  id: z.uuid(),
  lifecycle: z.string(),
  number: z.string().nullable(),
  client_id: z.uuid(),
  currency: z.string(),
  organisation_bank_account_id: z.uuid().nullable(),
  clients: z.object({ name: z.string() }).nullable(),
  bank_trust: z.string().nullish(),
  supplier_legal_name: z.string().nullish(),
  supplier_trading_name: z.string().nullish(),
});

const bankRow = z.object({
  id: z.uuid(),
  bank_name: z.string(),
  account_name: z.string(),
  bank_account_last4: z.string(),
});

/** The invoice, what is still owed on it and its bank account, read as the person. */
export async function loadReminderFacts(ctx: ReadCtx, invoiceId: string): Promise<ReminderFacts> {
  const supabase = ctx.supabase as Client;
  const { data, error } = await supabase
    .from("invoices")
    .select(
      "id, lifecycle, number, client_id, currency, organisation_bank_account_id, clients(name), bank_trust, supplier_legal_name, supplier_trading_name",
    )
    .eq("organisation_id", ctx.organisationId)
    .eq("id", invoiceId)
    .maybeSingle();
  if (error) throw new MutationError("failed", "Could not read the invoice.", {}, { cause: error });
  const row = invoiceRow.safeParse(data);
  if (!row.success || row.data.lifecycle !== "posted" || !row.data.number) {
    throw new MutationError("invalid", NOT_POSTED);
  }
  // Money is NGN kobo with a currency column (rule 1): the wording below is naira only.
  if (row.data.currency !== "NGN") throw new MutationError("invalid", NOT_NAIRA);
  // As the reminder email does: nothing for a paused client or invoice (L2.8 review default).
  const pauses = await loadReminderPauses(supabase, ctx.organisationId, {
    clientId: row.data.client_id,
    readable: true,
  });
  if (pauses.client(row.data.client_id).paused || pauses.invoice(invoiceId).paused) {
    throw new MutationError("invalid", PAUSED);
  }
  const today = await organisationToday(supabase, ctx.organisationId);
  const [balance] = await loadInvoiceBalances(supabase, ctx.organisationId, {
    today,
    invoiceIds: [invoiceId],
  });
  if (!balance) throw new MutationError("invalid", NOT_POSTED);
  if (balance.outstandingKobo <= 0n) throw new MutationError("invalid", NOT_OWED);

  // The account in force now, masked (every manager reads it this way).
  const masked = await supabase.rpc("org_bank_account_masked", {
    p_organisation_id: ctx.organisationId,
  });
  if (masked.error) {
    throw new MutationError(
      "failed",
      "Could not read the bank account.",
      {},
      { cause: masked.error },
    );
  }
  const bank = bankRow.safeParse((masked.data as unknown[] | null)?.[0]);
  if (!bank.success || !row.data.organisation_bank_account_id) {
    throw new MutationError("invalid", NO_BANK);
  }
  if (bank.data.id !== row.data.organisation_bank_account_id) {
    throw new MutationError("invalid", BANK_CHANGED);
  }
  return {
    invoiceId,
    number: row.data.number,
    clientName: row.data.clients?.name ?? "Client",
    balance,
    today,
    bank: {
      id: bank.data.id,
      bankName: bank.data.bank_name,
      accountName: bank.data.account_name,
      last4: bank.data.bank_account_last4,
    },
    withheldFor:
      bankTrustFromStored({
        bank_trust: row.data.bank_trust ?? null,
        bank_verified_at: null,
        bank_trust_business_type: null,
        bank_name_checked: null,
      }).kind === "withheld"
        ? (row.data.supplier_trading_name ?? row.data.supplier_legal_name ?? "the company")
        : null,
  };
}

function lineInput(facts: ReminderFacts) {
  return {
    number: facts.number,
    outstandingKobo: facts.balance.outstandingKobo,
    totalKobo: facts.balance.totalKobo,
    dueDate: facts.balance.dueDate,
  };
}

/** What the card shows: the whole message, with the account masked. */
export function describeReminder(facts: ReminderFacts, wording: string): CapabilityPreview {
  return {
    summary:
      facts.withheldFor !== null
        ? `A reminder for ${facts.number} for you to send yourself. The invoice doesn't show the bank account (not verified), so neither does the reminder; Metalira doesn't send it.`
        : `A reminder for ${facts.number} for you to send yourself. Copy adds the bank account in full; Metalira doesn't send it.`,
    changes: [
      { label: "Client", after: facts.clientName },
      { label: "Invoice", after: facts.number },
      { label: "Still owed", after: formatNaira(facts.balance.outstandingKobo) },
      { label: "Due", after: formatDate(facts.balance.dueDate) },
      { label: "Opening", after: wording.trim() },
      { label: "Then", after: reminderInvoiceLine(lineInput(facts), facts.today) },
      {
        label: "Pay line",
        after:
          facts.withheldFor !== null
            ? withheldPayLine(facts.withheldFor, facts.number)
            : maskedPayLine(
                {
                  bankName: facts.bank.bankName,
                  accountName: facts.bank.accountName,
                  last4: facts.bank.last4,
                },
                facts.number,
              ),
      },
    ],
  };
}

export async function previewReminderText(
  ctx: ReadCtx,
  data: z.output<typeof reminderTextSchema>,
): Promise<CapabilityPreview> {
  return describeReminder(await loadReminderFacts(ctx, data.invoiceId), data.wording);
}

export const reminderTextPreview: PreviewFn<typeof reminderTextSchema> = (ctx) =>
  previewReminderText(ctx, ctx.data);

/** What the copy depends on: the invoice, what is owed, the due date and the account. */
export function reminderPinOf(facts: ReminderFacts): string {
  return JSON.stringify([
    facts.invoiceId,
    facts.number,
    facts.balance.outstandingKobo.toString(),
    facts.balance.totalKobo.toString(),
    facts.balance.dueDate,
    facts.bank.id,
    facts.bank.last4,
    facts.bank.bankName,
    facts.bank.accountName,
    facts.withheldFor,
  ]);
}

export interface CopiedReminder {
  invoiceId: string;
  number: string;
  /** The whole message with the account number in full: shown to the person, never logged. */
  text: string;
}

/**
 * Copy: the message with the account in full, for the person to send themselves. Writes nothing
 * but the `pii.reveal` audit row.
 */
export const reminderTextSpec: MutationSpec<typeof reminderTextSchema, CopiedReminder> = {
  area: "collections",
  schema: reminderTextSchema,
  roles: REMINDER_TEXT_ROLES,
  run: async (ctx) => {
    const facts = await loadReminderFacts(ctx, ctx.data.invoiceId);
    // Slice 9.5 (review fix M6): the invoice withheld its account, so the copy gives none and no
    // number is revealed.
    if (facts.withheldFor !== null) {
      return {
        invoiceId: facts.invoiceId,
        number: facts.number,
        text: composeReminder({
          wording: ctx.data.wording,
          invoice: lineInput(facts),
          today: facts.today,
          bank: { withheldFor: facts.withheldFor },
        }),
      };
    }
    let accountNumber: string | null;
    try {
      accountNumber = await revealPii({
        organisationId: ctx.organisationId,
        field: "bank_account",
        entity: "organisation_bank_accounts",
        entityId: facts.bank.id,
        reason: `Payment reminder for ${facts.number}`,
      });
    } catch (error) {
      if (error instanceof PiiAccessError) {
        throw new MutationError("forbidden", "Your role can't see the bank account in full.");
      }
      if (error instanceof PiiRecordNotFoundError) throw new MutationError("invalid", NO_BANK);
      throw error;
    }
    if (
      !accountNumber ||
      !/^\d{10}$/.test(accountNumber) ||
      !last4Matches(accountNumber, facts.bank.last4)
    ) {
      throw new MutationError("invalid", NO_BANK);
    }
    return {
      invoiceId: facts.invoiceId,
      number: facts.number,
      text: composeReminder({
        wording: ctx.data.wording,
        invoice: lineInput(facts),
        today: facts.today,
        bank: {
          bankName: facts.bank.bankName,
          accountName: facts.bank.accountName,
          accountNumber,
        },
      }),
    };
  },
};
