import "server-only";

import { areaHiddenMessage, canSeeArea, type Access, type GateArea } from "@/lib/access";
import { specAreas, type MutationSpec } from "@/server/identity/mutate";

/**
 * The parts of the app each of Lira's tools and cards belongs to (slice CR.5, docs/ROLES.md
 * "CR.5 (Lira per role)"). A custom role shows only some areas (CR.4); Lira follows it:
 *
 * - a read whose areas the role hides is not offered to the model, and Lira's dispatcher refuses
 *   it if it is called anyway (`hiddenReadArea`);
 * - a card is tagged by its `mutate()` spec's own `area` (required since CR.4): not offered, and
 *   refused at propose and at Confirm (`hiddenCardArea`); `runMutation()` checks it once more;
 * - a composite read's sections each check their own read's areas (reads/context.ts).
 *
 * A read names every area its screen is (`areasForHref` of its link) and the parts whose data it
 * shows, and the role must show all of them. The database's area checks (CR.4, MLAR1 and the
 * restrictive select policies) stay the backstop: Lira runs as the signed-in person.
 *
 * Built-in roles, owners and super admins see every area, so nothing here changes for them.
 * `tests/unit/lira/areas.test.ts` fails on a Lira tool with no tag unless it is on
 * `AREA_FREE_LIRA_READS`.
 */

/** Every Lira read and the areas the role must show to use it. */
export const LIRA_READ_AREAS: Readonly<Record<string, readonly GateArea[]>> = {
  // Composite reads (L2.3): the screen they open; each section checks its own read as well.
  "billing.cash_pipeline": ["collections"],
  "billing.readiness": ["settings", "billing"],
  "invoices.readiness": ["unbilled"],
  "collections.call_list": ["collections"],
  "coverage.vs_contract": ["roster"],

  // L2.10 reads (docs/LIRA.md "L2.10 More reads"). The client health card opens Clients, and each
  // of its sections checks its own read's areas (reads/context.ts `mayRead`).
  "contracts.ending_soon": ["clients"],
  "rate_cards.propose_uplift": ["clients"],
  "clients.health": ["clients"],
  "reports.service_report_link": ["clients"],
  "reports.accountant_pack_link": ["accountant_pack"],
  // Approved Work Units against invoice lines: Ready to bill and Invoices.
  "billing.overtime_leak": ["unbilled", "invoices"],
  "wht.summary": ["collections"],
  "payments.short_explain": ["collections"],
  // Timesheet days against recorded jobs: Ready to bill and Timesheets.
  "work.unlogged": ["unbilled", "timesheets"],
  // Slice 7.6: the Revenue page; each source inside is shown only for the areas the role shows
  // (marginsSeen: Invoices, Payroll, Costs, Stores), else "Not shown".
  "revenue.margins": ["revenue"],
  "revenue.trend": ["revenue"],
  "revenue.losers": ["revenue"],
  "stock.low": ["stores"],
  // Slice 8.6: the Projects pages. The budget's parts are shown only as the database's
  // project_budget gives them to the role (costs, materials, labour pay), else "Not shown".
  "projects.status": ["projects"],
  "projects.overdue_tasks": ["projects"],
  "projects.kpis_off_track": ["projects"],
  "projects.budget": ["projects"],

  "company.attendance_settings": ["settings"],
  "offices.list": ["settings"],
  "leave.setup_summary": ["settings"],
  "calendar.holidays": ["settings"],
  "calendar.official_holidays": ["settings"],
  // Slice 12.0: VAT and numbering only mean something with invoices.
  "billing.settings_summary": ["settings", "billing"],
  // Role parity owner and admin: Settings > Company details and Settings > Team.
  "company.profile": ["settings"],
  "company.managers": ["settings"],

  // Slice 12.0: bank statements stay with Payroll while Clients and billing is off.
  "statements.summary": ["statements"],
  // Payout debits match payslips: Collections and Payroll, as paying payslips does (CR.4 default 6).
  "payout_matches.summary": ["statements", "payroll"],
  "payments.summary": ["collections"],
  "credit_notes.summary": ["collections"],
  "ageing.summary": ["collections"],

  "imports.review": ["people"],
  // Role parity HR: the employee page shows change requests.
  "people.own_fields": ["people"],
  "people.reports_to": ["people"],
  "people.change_requests": ["people"],
  "queries.summary": ["people"],
  // L2.15: a query draft opens People's New query form with facts from Timesheets.
  "queries.draft": ["people", "timesheets"],
  "consents.summary": ["people"],

  "team.members": ["team"],
  "team.summary": ["team"],
  "team.shifts": ["team"],
  "team.board_summary": ["team"],

  "attendance.today_summary": ["attendance"],
  "attendance.crew_summary": ["attendance"],
  "attendance.live_board": ["attendance"],
  "patrols.day": ["attendance"],
  "patrols.today_summary": ["attendance"],
  // L2.11: rounds scored on the patrol history (Live attendance > Patrols).
  "patrols.missed": ["attendance"],
  // L2.16: certificates and licences are People's (People > Certificates).
  "credentials.expiring": ["people"],
  // Slice 2.1: whose documents are missing or running out (People > Documents).
  "documents.missing_or_expiring": ["people"],
  "letters.unanswered": ["people"],
  // Slice 2.4: the equipment register (People > Equipment).
  "equipment.who_has": ["people"],
  "checklists.left": ["people"],
  // L2.18: probations due for a decision (People > Probation).
  "probation.due": ["people"],
  // L2.17: incident counts by kind, severity and site (Incidents, linked from Live attendance).
  "incidents.summary": ["attendance"],

  "clients.summary": ["clients"],
  "clients.list": ["clients"],
  "sites.summary": ["clients"],
  "sites.without_geofence": ["clients"],
  // Role parity ops manager: a client's site page (an office's under Settings is the same read).
  "checkpoints.for_site": ["clients"],
  "contacts.for_client": ["clients"],
  "contracts.summary": ["clients"],
  "contracts.list": ["clients"],
  "contract_documents.summary": ["clients"],
  "contract_documents.list": ["clients"],
  "headcount.summary": ["clients"],
  "headcount.for_contract": ["clients"],
  "posts.for_contract": ["clients"],
  "posts.history": ["clients"],

  "unbilled.summary": ["unbilled"],
  "invoices.summary": ["invoices"],

  "required_shifts.summary": ["roster"],
  "roster.week": ["roster"],
  "roster.summary": ["roster"],
  "roster.suggestions": ["roster"],
  // L2.19: who is on a rotation (Roster > Rotations).
  "roster.rotations": ["roster", "settings"],
  "roster.publication_status": ["roster"],

  "timesheets.summary": ["timesheets"],
  "timesheets.days": ["timesheets"],
  "timesheets.review": ["timesheets"],

  "payroll.rules_summary": ["settings", "payroll"],
  "payroll.minimum_wage_check": ["settings", "payroll"],
  "payroll.inputs": ["payroll"],
  "payroll.run_summary": ["payroll"],
  "payroll.payslip_explain": ["payroll"],
  "payroll.readiness": ["payroll"],
  "payroll.integrity_checks": ["payroll"],
  "payroll.run_variance": ["payroll"],
  "payroll.bank_file_summary": ["payroll"],
  "payroll.remittances_summary": ["payroll"],

  "leave.summary": ["leave"],
  "leave.requests": ["leave"],
  "leave.balances": ["leave"],
};

/**
 * Lira reads that belong to no area: Home's composite reads ("what needs me", the daily brief)
 * and, from slice 11.9, the guide's two. They open Home or Help, and every section inside checks
 * the area of what it reuses (`setup.progress` runs the same loaders as Home's checklist cards,
 * which leave out a step the role can't open; `help.search` returns only page titles and
 * summaries, open to every manager role), so a hidden part is left out, never summarised.
 */
export const AREA_FREE_LIRA_READS: ReadonlySet<string> = new Set([
  "lira.brief",
  "lira.approvals_waiting",
  "setup.progress",
  "help.search",
]);

/**
 * The areas a Lira read needs, or null when it is not tagged at all. An untagged read that is not
 * area-free is hidden from every custom role (fail closed); the unit test keeps the list whole.
 */
export function liraReadAreas(name: string): readonly GateArea[] | null {
  if (AREA_FREE_LIRA_READS.has(name)) return [];
  return Object.hasOwn(LIRA_READ_AREAS, name) ? (LIRA_READ_AREAS[name] ?? null) : null;
}

/**
 * The first area of read `name` the person's role hides, or null when they see them all. A read
 * with no tag counts as hidden for a role that narrows areas, never for built-in roles.
 */
export function hiddenReadArea(name: string, access: Access): GateArea | "untagged" | null {
  if (access.areas === null) return null;
  const areas = liraReadAreas(name);
  if (areas === null) return "untagged";
  return areas.find((area) => !canSeeArea(access, area)) ?? null;
}

/** The first area of a card's spec the person's role hides, or null. */
export function hiddenCardArea(
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  spec: Pick<MutationSpec<any, any>, "area">,
  access: Access,
): GateArea | null {
  return specAreas(spec.area).find((area) => !canSeeArea(access, area)) ?? null;
}

/**
 * The first area hiding a card from the person's role, or null. A card whose spec checks the
 * area per record (slice L2.11, `anyArea`: a site's rounds are Clients or Settings by the site)
 * is offered when the role shows any one of them; its prepare step and spec check the record's.
 */
export function hiddenCardConfigArea(
  config: {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    spec: Pick<MutationSpec<any, any>, "area">;
    anyArea?: readonly GateArea[];
  },
  access: Access,
): GateArea | null {
  if (config.spec.area === null && config.anyArea && config.anyArea.length > 0) {
    return config.anyArea.some((area) => canSeeArea(access, area)) ? null : config.anyArea[0]!;
  }
  return hiddenCardArea(config.spec, access);
}

/** What Lira says when a tool's part of the app is hidden for the person's role. */
export function liraAreaRefusal(hidden: GateArea | "untagged", access?: Access): string {
  return hidden === "untagged"
    ? "Lira can't use that for your role."
    : areaHiddenMessage(hidden, access);
}

/**
 * The person's role as tool results name it to the model: a built-in role's label, or "Your
 * role" for a custom role, whose name a company types (security review M1, CR.5). Text built
 * only for the panel may use `access.label`.
 */
export function modelRoleSubject(access: Access): string {
  return access.customRole ? "Your role" : `The ${access.label} role`;
}
