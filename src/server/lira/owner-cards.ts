import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { INDUSTRIES, NIGERIAN_STATES } from "@/lib/company";
import {
  loadCompanySettings,
  loadInvoiceNumbered,
  type CompanySettings,
} from "@/server/capabilities/owner-card-data";
import { saveAttendance, saveAttendanceSpec } from "@/server/identity/attendance-settings";
import {
  COMPANY_CHANGED,
  saveBusiness,
  saveBusinessSpec,
  saveInvoices,
  saveInvoicesSpec,
  type OrganisationMatch,
} from "@/server/identity/company-mutations";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";

import type { CardConfig, PinnedContext } from "./cards";
import { isNone, key, text } from "./onboarding-cards";

/**
 * Role parity for owners, super admins and admins (owner's role-parity decisions, 3 Dec 2026;
 * docs/LIRA.md "What role parity owner and admin built"): the company settings they save on
 * Settings > Company details, as cards the person confirms. Each runs the screen's own `mutate()` spec as
 * the person (cards.ts), so roles (owner, super admin, admin), the Settings area, Zod, the
 * database's own checks (organisations_update policy, column grants, MLIN3) and the `lira` audit
 * channel all apply.
 *
 * Each screen form saves several fields at once. The model names only the fields it may change;
 * the prepare step reads the company as the person and keeps every other field as it is, and the
 * pin refuses Confirm if any of them moved since the card was made, so a card never writes back
 * an old value over someone's newer change.
 *
 * Screen only, refused on the card with where to do it:
 * - what the business does (it switches parts of the app), the pay calendar (it decides pay
 *   periods, pay dates and the PAYE rule set a run uses), the company phone;
 * - VAT registration (tax), emailing receipts to clients (Lira sends no client email), the
 *   invoice email (a contact detail).
 */

type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha = (value: unknown) =>
  createHash("sha256")
    .update(JSON.stringify(value ?? null), "utf8")
    .digest("hex");

const COMPANY_PAGES = [{ path: "/app", type: "layout" }] as const;
const COMPANY_LINK = { href: "/app/settings/company", label: "Open company details" };
const ATTENDANCE_LINK = {
  href: "/app/settings/attendance-rules",
  label: "Open attendance settings",
};
const CHANGED = COMPANY_CHANGED;

// ---------------------------------------------------------------------------------------------
// Business details
// ---------------------------------------------------------------------------------------------

const ON_SCREEN = (what: string) => `${what} Change it on Settings > Company details.`;

const BUSINESS_REFUSE = {
  businessType: ON_SCREEN("What the business does switches parts of the app on or off."),
  phone: ON_SCREEN("The company phone is a contact detail Lira doesn't take."),
  payCycleStartDay: ON_SCREEN(
    "The pay calendar decides pay periods, pay dates and the tax rules a pay run uses.",
  ),
  payDay: ON_SCREEN(
    "The pay calendar decides pay periods, pay dates and the tax rules a pay run uses.",
  ),
  advance: "Setup progress is the owner's own click in the setup wizard.",
} as const;

/** One industry, by its id or its name as the form lists it. */
export function industryOf(value: string): string | null {
  const k = key(value);
  const exact = INDUSTRIES.find((i) => i.id === k.replace(/\s+/g, "_") || key(i.name) === k);
  if (exact) return exact.id;
  const partial = INDUSTRIES.filter((i) => key(i.name).includes(k));
  return k.length >= 3 && partial.length === 1 ? partial[0]!.id : null;
}

/** One of the 36 states or the FCT, as stored. */
export function stateOf(value: string): string | null {
  const k = key(value);
  if (["abuja", "fct", "fct abuja", "federal capital territory"].includes(k)) return "FCT Abuja";
  return NIGERIAN_STATES.find((s) => key(s) === k) ?? null;
}

/** The business form as it is now: every field the screen saves, as the form would send it. */
function businessForm(c: CompanySettings): Raw {
  return {
    businessType: c.businessType,
    legalName: c.legalName ?? "",
    tradingName: c.tradingName ?? "",
    rcNumber: c.rcNumber ?? "",
    tin: c.tin ?? "",
    industry: c.industry ?? "",
    headOfficeState: c.headOfficeState ?? "",
    address: c.address ?? "",
    phone: c.phone ?? "",
    payCycleStartDay: String(c.payCycleStartDay),
    payDay: String(c.payDay),
  };
}

async function prepareBusiness(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const current = await loadCompanySettings(ctx);
  const out = businessForm(current);
  let changes = 0;
  const legal = text(raw, "legalName");
  if (legal) {
    if (isNone(legal)) return "The registered name can't be cleared.";
    out.legalName = legal;
    changes += 1;
  }
  for (const field of ["tradingName", "rcNumber", "tin", "address"] as const) {
    const value = text(raw, field, 300);
    if (!value) continue;
    out[field] = isNone(value) ? "" : value;
    changes += 1;
  }
  const industry = text(raw, "industry");
  if (industry) {
    const id = industryOf(industry);
    if (!id) {
      return `Say one kind of organisation: ${INDUSTRIES.map((i) => i.name).join("; ")}.`;
    }
    out.industry = id;
    changes += 1;
  }
  const state = text(raw, "headOfficeState");
  if (state) {
    const found = stateOf(state);
    if (!found) return "Say the head office state as one of the 36 states or FCT Abuja.";
    out.headOfficeState = found;
    changes += 1;
  }
  if (changes === 0) {
    return "Say what to change: registered or trading name, RC number, TIN, kind of organisation, head office state or address.";
  }
  return out;
}

/** Every field the business form saves, as stored: Confirm refuses if any moved. */
const businessPinOf = (c: CompanySettings) => sha(businessForm(c));

async function businessPin(ctx: ReadCtx): Promise<string> {
  return businessPinOf(await loadCompanySettings(ctx));
}

// ---------------------------------------------------------------------------------------------
// Invoice settings
// ---------------------------------------------------------------------------------------------

const INVOICES_REFUSE = {
  vatRegistered: ON_SCREEN("VAT registration is a tax setting, best checked with your accountant."),
  vatRegisteredFrom: ON_SCREEN(
    "VAT registration is a tax setting, best checked with your accountant.",
  ),
  autoEmailReceipts: ON_SCREEN(
    "Emailing receipts to clients is switched on the screen; Lira sends no client email.",
  ),
  invoiceEmail: ON_SCREEN("The invoice email is a contact detail Lira doesn't take."),
  advance: "Setup progress is the owner's own click in the setup wizard.",
} as const;

/** "30", "30 days", "on receipt" (0). Null when it isn't a number of days. */
export function termsDays(value: string): string | null {
  const k = key(value);
  if (["on receipt", "immediately", "due on receipt", "0"].includes(k)) return "0";
  const m = /^(\d{1,3})(\s*days?)?$/.exec(k);
  return m ? String(Number(m[1])) : null;
}

/** The invoice form as it is now, as the form would send it. */
function invoicesForm(c: CompanySettings): Raw {
  return {
    invoiceEmail: c.invoiceEmail ?? "",
    invoiceNumberStart: String(c.invoiceNumberStart),
    paymentTermsDays: String(c.paymentTermsDays),
    vatRegistered: c.vatRegistered ? "yes" : "no",
    vatRegisteredFrom: c.vatRegistered ? (c.vatRegisteredFrom ?? "") : "",
    autoEmailReceipts: c.autoEmailReceipts ? "on" : "",
  };
}

async function prepareInvoices(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const current = await loadCompanySettings(ctx);
  if (!current.invoiceEmail) {
    return "Set the company's invoice email on Settings > Company details first.";
  }
  const out = invoicesForm(current);
  let changes = 0;
  const terms = text(raw, "paymentTermsDays");
  if (terms) {
    const days = termsDays(terms);
    if (days === null)
      return 'Say the payment terms as a number of days from 0 to 365, or "on receipt".';
    out.paymentTermsDays = days;
    changes += 1;
  }
  const start = text(raw, "invoiceNumberStart").replace(/^inv-?/i, "");
  if (start) {
    if (!/^\d{1,9}$/.test(start)) return "Say the first invoice number as a whole number.";
    if (Number(start) !== current.invoiceNumberStart) {
      const numbered = await loadInvoiceNumbered(ctx);
      if (numbered === null) {
        return "Lira couldn't check whether an invoice has a number yet. Change where numbers start on Settings > Company details.";
      }
      if (numbered) return "An invoice already has a number, so where numbers start can't change.";
    }
    out.invoiceNumberStart = String(Number(start));
    changes += 1;
  }
  if (changes === 0)
    return "Say what to change: the company's payment terms or the first invoice number.";
  return out;
}

async function invoicesPin(ctx: ReadCtx, data: { invoiceNumberStart?: number }): Promise<string> {
  return invoicesPinOf(ctx, await loadCompanySettings(ctx), data);
}

async function invoicesPinOf(
  ctx: ReadCtx,
  current: CompanySettings,
  data: { invoiceNumberStart?: number },
): Promise<string> {
  // A first invoice posted between the card and Confirm locks where numbers start.
  const numbered =
    data.invoiceNumberStart !== undefined && data.invoiceNumberStart !== current.invoiceNumberStart
      ? await loadInvoiceNumbered(ctx)
      : null;
  return sha({ form: invoicesForm(current), numbered });
}

// ---------------------------------------------------------------------------------------------
// Attendance minutes
// ---------------------------------------------------------------------------------------------

/** "15", "15 minutes", "2 hours" (120). Null when it isn't a whole number of minutes or hours. */
export function minutesOf(value: string): string | null {
  const k = key(value);
  const m = /^(\d{1,3})\s*(m|min|mins|minute|minutes)?$/.exec(k);
  if (m) return String(Number(m[1]));
  const h = /^(\d{1,2})\s*(h|hr|hrs|hour|hours)$/.exec(k);
  return h ? String(Number(h[1]) * 60) : null;
}

async function prepareAttendance(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const current = await loadCompanySettings(ctx);
  const out: Raw = {
    lateGraceMinutes: String(current.lateGraceMinutes),
    noShowAfterMinutes: String(current.noShowAfterMinutes),
  };
  let changes = 0;
  for (const field of ["lateGraceMinutes", "noShowAfterMinutes"] as const) {
    const value = text(raw, field);
    if (!value) continue;
    const m = minutesOf(value);
    if (m === null) return "Say the minutes as a whole number, like 15 or 2 hours.";
    out[field] = m;
    changes += 1;
  }
  if (changes === 0) return "Say what to change: late after, or no-show after, in minutes.";
  return out;
}

const attendancePinOf = (c: CompanySettings) =>
  sha({ late: c.lateGraceMinutes, noShow: c.noShowAfterMinutes });

async function attendancePin(ctx: ReadCtx): Promise<string> {
  return attendancePinOf(await loadCompanySettings(ctx));
}

// ---------------------------------------------------------------------------------------------
// Confirm: the pin checked again inside the write (security review L1)
// ---------------------------------------------------------------------------------------------

/*
 * cards.ts checks a card's pin and then runs its spec, so a change saved on the screen between
 * the two would be overwritten. These card specs close that gap: each reads the company again as
 * the person, checks the card's pin on that read, and saves with the screen's own save function
 * made conditional on the values just read (`OrganisationMatch`), so the update lands only on the
 * row as pinned; otherwise nothing changes and the card is refused with COMPANY_CHANGED. The
 * screen's specs are unchanged: they pass no match.
 */

const businessMatch = (c: CompanySettings): OrganisationMatch => ({
  name: c.name,
  business_type: c.businessType,
  legal_name: c.legalName,
  trading_name: c.tradingName,
  rc_number: c.rcNumber,
  tin: c.tin,
  industry: c.industry,
  head_office_state: c.headOfficeState,
  address: c.address,
  phone: c.phone,
  pay_cycle_start_day: c.payCycleStartDay,
  pay_day: c.payDay,
});

const invoicesMatch = (c: CompanySettings): OrganisationMatch => ({
  invoice_email: c.invoiceEmail,
  invoice_number_start: c.invoiceNumberStart,
  payment_terms_days: c.paymentTermsDays,
  vat_registered: c.vatRegistered,
  vat_registered_from: c.vatRegisteredFrom,
  auto_email_receipts: c.autoEmailReceipts,
});

const attendanceMatch = (c: CompanySettings): OrganisationMatch => ({
  late_grace_minutes: c.lateGraceMinutes,
  no_show_after_minutes: c.noShowAfterMinutes,
});

/** The company as it is now, read as the person, once the card's pin matches it. */
async function pinnedCompany(
  ctx: MutationContext & PinnedContext,
  pinOf: (c: CompanySettings) => string | Promise<string>,
): Promise<CompanySettings> {
  const current = await loadCompanySettings(ctx);
  if (typeof ctx.pinned !== "string" || (await pinOf(current)) !== ctx.pinned) {
    throw new MutationError("invalid", COMPANY_CHANGED);
  }
  return current;
}

export const businessCardSpec = {
  ...saveBusinessSpec,
  run: async (ctx) => {
    const current = await pinnedCompany(ctx, businessPinOf);
    await saveBusiness(ctx, businessMatch(current));
  },
} satisfies MutationSpec<(typeof saveBusinessSpec)["schema"], void>;

export const invoicesCardSpec = {
  ...saveInvoicesSpec,
  run: async (ctx) => {
    const current = await pinnedCompany(ctx, (c) => invoicesPinOf(ctx, c, ctx.data));
    await saveInvoices(ctx, invoicesMatch(current));
  },
} satisfies MutationSpec<(typeof saveInvoicesSpec)["schema"], void>;

export const attendanceCardSpec = {
  ...saveAttendanceSpec,
  run: async (ctx) => {
    const current = await pinnedCompany(ctx, attendancePinOf);
    await saveAttendance(ctx, attendanceMatch(current));
  },
} satisfies MutationSpec<(typeof saveAttendanceSpec)["schema"], void>;

// ---------------------------------------------------------------------------------------------
// The cards
// ---------------------------------------------------------------------------------------------

export const OWNER_CARDS: Readonly<Record<string, CardConfig>> = {
  "company.save_business": {
    spec: businessCardSpec,
    title: "Change the company details",
    toolInput: z.object({
      legalName: z.string().optional().describe("The registered business name."),
      tradingName: z.string().optional().describe('The trading name, or "none".'),
      rcNumber: z.string().optional().describe('The CAC number, like RC 1234567, or "none".'),
      tin: z.string().optional().describe('The company\'s TIN, like 12345678-0001, or "none".'),
      industry: z.string().optional().describe("The industry, as the form lists it."),
      headOfficeState: z.string().optional().describe("The head office state, like Lagos."),
      address: z.string().optional().describe('The business address, or "none".'),
    }),
    fields: {
      legalName: null,
      tradingName: null,
      rcNumber: null,
      tin: null,
      industry: null,
      headOfficeState: null,
      address: null,
    },
    refuse: BUSINESS_REFUSE,
    prepare: prepareBusiness,
    pin: businessPin,
    pinMessage: CHANGED,
    toolDescription:
      "Changes the company's registered or trading name, RC number, company TIN, industry, head office state or address on Settings > Company details; the rest stays as it is. Never what the business does, the pay calendar or the phone.",
    done: () => ({ message: "Company details saved.", link: COMPANY_LINK }),
    revalidate: COMPANY_PAGES,
  },
  "company.save_invoices": {
    spec: invoicesCardSpec,
    title: "Change the invoice settings",
    toolInput: z.object({
      paymentTermsDays: z
        .string()
        .optional()
        .describe('The company\'s payment terms in days, 0 to 365, or "on receipt".'),
      invoiceNumberStart: z
        .string()
        .optional()
        .describe("The number the first invoice gets, before any invoice is numbered."),
    }),
    fields: { paymentTermsDays: null, invoiceNumberStart: null },
    refuse: INVOICES_REFUSE,
    prepare: prepareInvoices,
    pin: invoicesPin,
    pinMessage: CHANGED,
    toolDescription:
      "Changes the company's payment terms (used by clients and contracts with none of their own) or, before any invoice is numbered, where invoice numbers start. Never VAT registration, the invoice email or emailing receipts.",
    done: () => ({ message: "Invoice settings saved.", link: COMPANY_LINK }),
    revalidate: COMPANY_PAGES,
  },
  "company.save_attendance": {
    spec: attendanceCardSpec,
    title: "Change the attendance minutes",
    toolInput: z.object({
      lateGraceMinutes: z
        .string()
        .optional()
        .describe("Minutes after a shift starts before a clock-in counts as late, 0 to 120."),
      noShowAfterMinutes: z
        .string()
        .optional()
        .describe(
          "Minutes after a shift starts with no clock-in before it is a no-show, 15 to 480.",
        ),
    }),
    fields: { lateGraceMinutes: null, noShowAfterMinutes: null },
    prepare: prepareAttendance,
    pin: attendancePin,
    pinMessage: CHANGED,
    done: () => ({ message: "Attendance minutes saved.", link: ATTENDANCE_LINK }),
    revalidate: [{ path: "/app/settings/attendance-rules" }],
  },
};
