import "server-only";

import { INDUSTRIES, invoiceNumberPreview, ordinal, paymentTermsLabel } from "@/lib/company";
import { ROLE_LABELS, isRole } from "@/lib/roles";

import { loadCompanySettings, loadTeamAccess } from "./owner-card-data";
import type { ReadContext } from "./types";

/**
 * Reads for role parity owner and admin (docs/LIRA.md "What role parity owner and admin built"):
 * what Settings > Company details and Settings > Team show, so Lira can answer about the company's set-up
 * before it offers a card for it.
 *
 * - Never a phone, an email or the company's address: whether each is set, nothing more.
 * - Never a custom role's name (a company types it, CR.5 security review M1): "Custom role"
 *   with the built-in roles it works as.
 * - Never the subscription plan (owner only, on screen).
 */

const MAX_MEMBERS = 50;

/** Settings > Company details: the details, invoicing, pay calendar, attendance and parts switched on. */
export async function companyProfile(ctx: ReadContext) {
  const c = await loadCompanySettings(ctx);
  return {
    name: c.name,
    registeredName: c.legalName,
    tradingName: c.tradingName,
    rcNumber: c.rcNumber,
    tinSet: Boolean(c.tin),
    industry: c.industry ? (INDUSTRIES.find((i) => i.id === c.industry)?.name ?? c.industry) : null,
    headOfficeState: c.headOfficeState,
    addressSet: Boolean(c.address),
    phoneSet: Boolean(c.phone),
    businessType: c.businessType === "services" ? "Services or projects" : "Workforce",
    setupDone: c.setupDone,
    partsOn: {
      shifts: c.shiftsEnabled,
      people: c.peopleEnabled,
      payroll: c.payrollEnabled,
    },
    payCalendar: {
      cycleStarts: ordinal(c.payCycleStartDay),
      payDay: ordinal(c.payDay),
    },
    invoicing: {
      paymentTerms: paymentTermsLabel(c.paymentTermsDays),
      firstInvoiceNumber: invoiceNumberPreview(c.invoiceNumberStart),
      vatRegistered: c.vatRegistered,
      vatRegisteredFrom: c.vatRegistered ? c.vatRegisteredFrom : null,
      emailReceiptsToClients: c.autoEmailReceipts,
      invoiceEmailSet: Boolean(c.invoiceEmail),
    },
    attendance: {
      lateAfterMinutes: c.lateGraceMinutes,
      noShowAfterMinutes: c.noShowAfterMinutes,
    },
    liraOn: c.liraEnabled,
  };
}

const label = (role: string) => (isRole(role) ? ROLE_LABELS[role] : "Custom role");

function roleText(role: string, packs: string[]): string {
  if (role !== "custom") return label(role);
  const works = packs.filter(isRole).map((p) => ROLE_LABELS[p]);
  return works.length > 0 ? `Custom role (works as ${works.join(", ")})` : "Custom role";
}

/** Settings > Team: who manages the company and in which role, and the invites waiting. */
export async function teamAccess(ctx: ReadContext) {
  const team = await loadTeamAccess(ctx);
  const byRole = new Map<string, number>();
  for (const i of team.invites) {
    const r = roleText(i.role, i.customPacks);
    byRole.set(r, (byRole.get(r) ?? 0) + 1);
  }
  return {
    managers: team.members.slice(0, MAX_MEMBERS).map((m) => ({
      name: m.name,
      role: roleText(m.role, m.customPacks),
      joined: m.joinedAt.slice(0, 10),
      ...(m.payrollConfirmationNeeded ? { waitsForOwnerConfirmation: true } : {}),
    })),
    more: Math.max(0, team.members.length - MAX_MEMBERS),
    pendingInvites: [...byRole].map(([role, count]) => ({ role, count })),
    note: "Inviting, removing and changing a manager's role or an owner are done on Settings > Team.",
  };
}
