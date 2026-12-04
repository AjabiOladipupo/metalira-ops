import "server-only";

import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { loadTeam } from "@/server/identity/team";

/**
 * What the role-parity owner and admin cards and reads read (docs/LIRA.md "What role parity owner
 * and admin built"), each with the person's own client, under their own row-level security,
 * never the secret key. The previews (./owner-card-previews.ts), the reads (./owner-reads.ts) and
 * the cards' prepare steps and pins (src/server/lira/owner-cards.ts) read through these functions
 * only, so a unit test can stand in for the database in one place.
 *
 * The company's phone and invoice email are read only to keep them as they are when a card saves
 * the form they sit on; no card shows them and no read returns them. A manager's email is never
 * read for Lira: the team read strips it from the Team screen's own loader.
 */

type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

function failed(what: string, cause: unknown): never {
  throw new MutationError("failed", `Could not read ${what}.`, {}, { cause });
}

/** The company settings the owner and admin save on Settings > Company, as stored. */
export interface CompanySettings {
  name: string;
  legalName: string | null;
  tradingName: string | null;
  rcNumber: string | null;
  tin: string | null;
  industry: string | null;
  headOfficeState: string | null;
  address: string | null;
  phone: string | null;
  businessType: string;
  payCycleStartDay: number;
  payDay: number;
  invoiceEmail: string | null;
  invoiceNumberStart: number;
  paymentTermsDays: number;
  vatRegistered: boolean;
  vatRegisteredFrom: string | null;
  autoEmailReceipts: boolean;
  lateGraceMinutes: number;
  noShowAfterMinutes: number;
  shiftsEnabled: boolean;
  peopleEnabled: boolean;
  payrollEnabled: boolean;
  liraEnabled: boolean;
  setupDone: boolean;
}

const COLUMNS =
  "name, legal_name, trading_name, rc_number, tin, industry, head_office_state, address, phone, business_type, pay_cycle_start_day, pay_day, invoice_email, invoice_number_start, payment_terms_days, vat_registered, vat_registered_from, auto_email_receipts, late_grace_minutes, no_show_after_minutes, shifts_enabled, people_enabled, payroll_enabled, lira_enabled, setup_completed_at";

/** The active company's settings, read as the person (RLS: members only). */
export async function loadCompanySettings(ctx: ReadCtx): Promise<CompanySettings> {
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select(COLUMNS)
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error) failed("the company", error);
  if (!data) throw new MutationError("forbidden", "That company wasn't found.");
  return {
    name: data.name,
    legalName: data.legal_name,
    tradingName: data.trading_name,
    rcNumber: data.rc_number,
    tin: data.tin,
    industry: data.industry,
    headOfficeState: data.head_office_state,
    address: data.address,
    phone: data.phone,
    businessType: data.business_type,
    payCycleStartDay: data.pay_cycle_start_day,
    payDay: data.pay_day,
    invoiceEmail: data.invoice_email,
    invoiceNumberStart: data.invoice_number_start,
    paymentTermsDays: data.payment_terms_days,
    vatRegistered: data.vat_registered,
    vatRegisteredFrom: data.vat_registered_from,
    autoEmailReceipts: data.auto_email_receipts,
    lateGraceMinutes: data.late_grace_minutes,
    noShowAfterMinutes: data.no_show_after_minutes,
    shiftsEnabled: data.shifts_enabled,
    peopleEnabled: data.people_enabled,
    payrollEnabled: data.payroll_enabled,
    liraEnabled: data.lira_enabled,
    setupDone: data.setup_completed_at !== null,
  };
}

/**
 * Whether any invoice of the company has a number yet: once one has, where numbers start can't
 * change (private.organisations_invoice_start_guard, MLIN3). Null when it couldn't be checked.
 */
export async function loadInvoiceNumbered(ctx: ReadCtx): Promise<boolean | null> {
  const { data, error } = await ctx.supabase
    .from("invoices")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .not("number", "is", null)
    .limit(1);
  if (error) return null;
  return (data ?? []).length > 0;
}

/**
 * Timesheet days still pending or disputed: they are worked out again from the punches with the
 * company's attendance minutes when the timesheets next refresh (refresh_timesheet_lines);
 * approved and rejected days are frozen. Null when the person can't read them all.
 */
export async function loadOpenTimesheetDays(ctx: ReadCtx): Promise<number | null> {
  const { count, error } = await ctx.supabase
    .from("timesheet_lines")
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", ctx.organisationId)
    .in("status", ["pending", "disputed"]);
  if (error) return null;
  return count ?? 0;
}

/** One manager on Settings > Team, as Lira may name them: never their email. */
export interface TeamAccessMember {
  name: string;
  role: string;
  /** The packs a custom role works as, built-in labels only; empty for a built-in role. */
  customPacks: string[];
  payrollConfirmationNeeded: boolean;
  joinedAt: string;
}

export interface TeamAccess {
  members: TeamAccessMember[];
  /** Pending invites by role: counts only, never an address. */
  invites: { role: string; customPacks: string[]; expiresAt: string }[];
}

/** Settings > Team, read with the screen's own loader, emails dropped here. */
export async function loadTeamAccess(ctx: ReadCtx): Promise<TeamAccess> {
  const team = await loadTeam(ctx.supabase, ctx.organisationId);
  // A company's own role is named by the company: never its name, only "custom" and its packs
  // (CR.5 security review M1). A bare custom kind with no role row stays "custom", with no packs.
  const roleOf = (role: string, customRoleId: string | null) => (customRoleId ? "custom" : role);
  return {
    members: team.members.map((m) => ({
      name: m.fullName?.trim() || "Name not set",
      role: roleOf(m.role, m.customRoleId),
      customPacks: m.customRoleId ? m.packs.map(String) : [],
      payrollConfirmationNeeded: m.payrollConfirmationNeeded,
      joinedAt: m.joinedAt,
    })),
    invites: team.invites.map((i) => ({
      role: roleOf(i.role, i.customRoleId),
      // An invite's custom role is named by the company; its packs aren't on the invite row.
      customPacks: [],
      expiresAt: i.expiresAt,
    })),
  };
}
