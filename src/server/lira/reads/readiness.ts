import "server-only";

import { invoiceReadiness, type InvoiceReadiness } from "@/lib/billing/invoice-readiness";
import { defaultUpTo } from "@/lib/billing/unbilled";
import type { LiraLink } from "@/lib/lira";
import type { ReadContext } from "@/server/capabilities/types";
import type { ClientRow } from "@/server/business/clients-data";
import { organisationToday } from "@/server/business/contracts-data";
import type { loadBillingSettingsSummary } from "@/server/business/invoicing/billing-settings-data";
import { loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import { MutationError } from "@/server/identity/mutate";

import {
  distinctLinks,
  mayRead,
  readSection,
  registryLookup,
  screen,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";
import { hasCompanyBankInForce } from "./data";

/**
 * Lira's readiness reads (docs/LIRA.md stage 2 decisions 10 and 20).
 *
 * - `billing.readiness`: yes or no for what a first invoice needs: the company's TIN, a company
 *   bank account in force, a billing contact for every active client, the VAT status and the
 *   accountant's confirmation, each with the screen that fixes it. It says only whether a bank
 *   account is set, never its number or bank.
 * - `invoices.readiness`: per client, what stops its next draft (./invoice-readiness in lib).
 */

type Loaded<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

export interface ReadinessItem {
  key: "companyTin" | "bankAccount" | "billingContacts" | "vatStatus" | "accountant";
  label: string;
  /** Yes: nothing to fix. Null when it couldn't be read. */
  ok: boolean | null;
  detail: string;
  /** The screen that fixes it, when the person's role may open it. */
  fix: LiraLink | null;
}

export interface BillingReadiness {
  ready: boolean;
  itemsToFix: number;
  items: ReadinessItem[];
  links: LiraLink[];
}

const BILLING_SETTINGS: LiraLink = { href: "/app/settings/billing", label: "Billing settings" };
const BANK_ACCOUNT: LiraLink = {
  href: "/app/settings/bank-account",
  label: "Company bank account",
};
const COMPANY: LiraLink = { href: "/app/settings/company", label: "Company settings" };
const CLIENTS: LiraLink = { href: "/app/clients", label: "Clients" };

export async function billingReadiness(
  readCtx: ReadContext,
  deps: {
    lookup?: CapabilityLookup;
    bankInForce?: typeof hasCompanyBankInForce;
  } = {},
): Promise<BillingReadiness> {
  const ctx: CompositeContext = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const bankInForce = deps.bankInForce ?? hasCompanyBankInForce;

  // The company's settings: only for the roles that read Settings > Billing.
  const settingsRead = lookup("billing.settings_summary");
  const canSettings = settingsRead ? await mayRead(ctx, settingsRead) : false;
  const [settings, clients, bank] = await Promise.all([
    readSection<Loaded<typeof loadBillingSettingsSummary>>(ctx, lookup, "billing.settings_summary"),
    readSection<ClientRow[]>(ctx, lookup, "clients.list"),
    canSettings
      ? bankInForce(ctx.supabase, ctx.organisationId).catch(() => null)
      : Promise.resolve(undefined),
  ]);

  const items: ReadinessItem[] = [];
  if (settings.status !== "hidden") {
    const s = settings.status === "ok" ? settings.data : null;
    items.push({
      key: "companyTin",
      label: "Company TIN",
      ok: s ? s.hasTin : null,
      detail: s
        ? s.hasTin
          ? "Set."
          : "Not set: invoices need the company's TIN."
        : "Couldn't read it.",
      fix: screen(ctx, COMPANY),
    });
  }
  if (bank !== undefined) {
    items.push({
      key: "bankAccount",
      label: "Company bank account in force",
      ok: bank,
      detail:
        bank === null
          ? "Couldn't read it."
          : bank
            ? "Set. Clients pay into it."
            : "Not set: invoices need the account clients pay into.",
      fix: screen(ctx, BANK_ACCOUNT),
    });
  }
  if (clients.status !== "hidden") {
    const missing =
      clients.status === "ok"
        ? clients.data.filter((c) => c.status === "active" && c.primaryBillingEmail === null).length
        : null;
    items.push({
      key: "billingContacts",
      label: "A billing contact for every client",
      ok: missing === null ? null : missing === 0,
      detail:
        missing === null
          ? "Couldn't read it."
          : missing === 0
            ? "Every active client has one."
            : `${missing} active ${missing === 1 ? "client has" : "clients have"} no billing contact.`,
      fix: screen(ctx, CLIENTS),
    });
  }
  if (settings.status !== "hidden") {
    const s = settings.status === "ok" ? settings.data : null;
    // Registered or not are both a status; the gap is registered with no VAT rate in force.
    const vatOk = s ? !s.vatRegistered || s.vatInForce !== null : null;
    items.push({
      key: "vatStatus",
      label: "VAT status",
      ok: vatOk,
      detail: !s
        ? "Couldn't read it."
        : s.vatRegistered
          ? s.vatInForce
            ? `VAT registered${s.vatRegisteredFrom ? ` from ${s.vatRegisteredFrom}` : ""}; a VAT rate is in force.`
            : "VAT registered, but no VAT rate is in force today."
          : // AC.2: still ready (owner, 3 Dec 2026); the footer follows the declaration.
            s.smallBusinessConfirmed === true
            ? 'Not VAT registered: invoices carry no VAT and print "VAT Exempt – Small Business (NTA 2025)".'
            : s.smallBusinessConfirmed === false
              ? "Not VAT registered, but the small-business declaration doesn't meet every condition: the company appears to need VAT registration. Speak to the accountant."
              : "Not VAT registered: invoices carry no VAT. Confirm the small-business conditions in Settings, or register for VAT.",
      fix: screen(ctx, BILLING_SETTINGS),
    });
    items.push({
      key: "accountant",
      label: "Accountant's confirmation of VAT and WHT",
      ok: s ? s.accountantConfirmed : null,
      detail: !s ? "Couldn't read it." : s.accountantConfirmed ? "Recorded." : "Not recorded yet.",
      fix: screen(ctx, BILLING_SETTINGS),
    });
  }

  const toFix = items.filter((i) => i.ok !== true);
  return {
    ready: items.length > 0 && toFix.length === 0,
    itemsToFix: items.filter((i) => i.ok === false).length,
    items,
    links: distinctLinks(toFix.map((i) => i.fix)),
  };
}

export interface InvoiceReadinessResult extends InvoiceReadiness {
  /** Whether the client list could say which clients have a billing contact. */
  billingContactsKnown: boolean;
  links: LiraLink[];
}

export async function invoicesReadiness(
  readCtx: ReadContext,
  deps: {
    lookup?: CapabilityLookup;
    load?: typeof loadUnbilledInputsAndQueue;
    today?: (c: CompositeContext) => Promise<string>;
  } = {},
): Promise<InvoiceReadinessResult> {
  const ctx: CompositeContext = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const load = deps.load ?? loadUnbilledInputsAndQueue;
  const todayOf = deps.today ?? ((c) => organisationToday(c.supabase, c.organisationId));

  // The queue is the Unbilled screen's: the same role check as `unbilled.summary`.
  const unbilledRead = lookup("unbilled.summary");
  if (!unbilledRead || !(await mayRead(ctx, unbilledRead))) {
    throw new MutationError("forbidden", "Your role can't see unbilled work.");
  }
  const today = await todayOf(ctx);
  const [{ inputs, queue }, clients] = await Promise.all([
    load(ctx.supabase, ctx.organisationId, { upTo: defaultUpTo(today), billToToday: false }),
    readSection<ClientRow[]>(ctx, lookup, "clients.list"),
  ]);
  const contacts =
    clients.status === "ok"
      ? new Map(clients.data.map((c) => [c.id, c.primaryBillingEmail !== null]))
      : null;
  const result = invoiceReadiness(inputs, queue, contacts ? (id) => contacts.get(id) : null);
  const blocked = result.clients.filter((c) => !c.ready);
  return {
    ...result,
    billingContactsKnown: contacts !== null,
    links: distinctLinks([
      blocked.length > 0 ? screenFor(ctx, "unbilled.summary") : null,
      blocked.some((c) => c.noBillingContact) ? screen(ctx, CLIENTS) : null,
      blocked.some((c) => c.timesheetDaysNotApproved > 0 || c.unitsToCorrect > 0)
        ? screen(ctx, { href: "/app/timesheets", label: "Timesheets" })
        : null,
    ]),
  };
}
