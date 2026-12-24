import "server-only";

import type { LiraLink } from "@/lib/lira";

/**
 * The screen that shows the full answer behind each of Lira's read tools (docs/LIRA_STAGE_1.md
 * decision 9). Links come from here, never from the model's text; the panel shows a link only
 * when the person's role may open it, and only internal `/app/` paths.
 */
export const LIRA_LINKS: Record<string, LiraLink> = {
  "company.attendance_settings": {
    href: "/app/settings/attendance-rules",
    label: "Attendance settings",
  },
  // Role parity owner and admin.
  "company.profile": { href: "/app/settings/company", label: "Company details" },
  "company.managers": { href: "/app/settings/team", label: "Team" },
  "team.members": { href: "/app/team", label: "My team" },
  "team.summary": { href: "/app/team", label: "My team" },
  "team.board_summary": { href: "/app/team", label: "My team" },
  "team.shifts": { href: "/app/team", label: "My team" },
  "queries.summary": { href: "/app/people", label: "People" },
  // L2.15: the draft's own form link is the "Open the form" button; this is the list.
  "queries.draft": { href: "/app/people", label: "People" },
  // L2.5: an attached employee file's check (owner and HR, People on).
  "imports.review": { href: "/app/people/import", label: "People import" },
  "attendance.today_summary": { href: "/app/attendance", label: "Live attendance" },
  "attendance.crew_summary": { href: "/app/attendance", label: "Live attendance" },
  "attendance.live_board": { href: "/app/attendance", label: "Live attendance" },
  "patrols.day": { href: "/app/attendance/patrols", label: "Patrols" },
  "patrols.today_summary": { href: "/app/attendance/patrols", label: "Patrols" },
  // L2.11: rounds done, part done and missed.
  "patrols.missed": { href: "/app/attendance/patrols", label: "Patrols" },
  // L2.16: certificates expiring or expired.
  "credentials.expiring": { href: "/app/people/certificates", label: "Certificates" },
  // Slice 2.1: documents missing or running out.
  "documents.missing_or_expiring": { href: "/app/people/documents", label: "Documents" },
  "checklists.left": { href: "/app/people/checklists", label: "Joining and leaving" },
  "letters.unanswered": { href: "/app/people/letters", label: "Letters" },
  // Slice 2.4: who holds what, and what leavers haven't returned.
  "equipment.who_has": { href: "/app/people/equipment", label: "Equipment" },
  // L2.18: probations due for a decision.
  "probation.due": { href: "/app/people/probation", label: "Probation" },
  // L2.17: the incident log.
  "incidents.summary": { href: "/app/incidents", label: "Incidents" },
  "consents.summary": { href: "/app/people", label: "People" },
  // Role parity HR: open change requests are on each employee's page under People.
  "people.own_fields": { href: "/app/people", label: "People" },
  "people.reports_to": { href: "/app/people/org-chart", label: "Org chart" },
  "people.change_requests": { href: "/app/people", label: "People" },
  "clients.summary": { href: "/app/clients", label: "Clients" },
  "clients.list": { href: "/app/clients", label: "Clients" },
  "sites.summary": { href: "/app/clients", label: "Clients and sites" },
  "sites.without_geofence": { href: "/app/clients", label: "Clients and sites" },
  // Role parity ops manager: each site page lists its checkpoints; each client page its contacts.
  "checkpoints.for_site": { href: "/app/clients", label: "Clients and sites" },
  "contacts.for_client": { href: "/app/clients", label: "Clients" },
  "offices.list": { href: "/app/settings/offices", label: "Offices" },
  "contracts.summary": { href: "/app/clients", label: "Clients and contracts" },
  "contracts.list": { href: "/app/clients", label: "Clients and contracts" },
  "contract_documents.summary": { href: "/app/clients", label: "Clients and contracts" },
  "contract_documents.list": { href: "/app/clients", label: "Clients and contracts" },
  "headcount.summary": { href: "/app/clients", label: "Clients and contracts" },
  "headcount.for_contract": { href: "/app/clients", label: "Clients and contracts" },
  "posts.for_contract": { href: "/app/clients", label: "Clients and contracts" },
  "posts.history": { href: "/app/clients", label: "Clients and contracts" },
  "required_shifts.summary": { href: "/app/roster", label: "Rota" },
  "roster.week": { href: "/app/roster", label: "Rota" },
  "roster.summary": { href: "/app/roster", label: "Rota" },
  "roster.suggestions": { href: "/app/roster", label: "Rota" },
  // Slice L2.19: who is on which rotation (HR reads them too, so the patterns page).
  "roster.rotations": { href: "/app/settings/rotations", label: "Rotation patterns" },
  "roster.publication_status": { href: "/app/roster", label: "Rota" },
  "leave.setup_summary": { href: "/app/settings/leave", label: "Leave settings" },
  "calendar.holidays": { href: "/app/settings/holidays", label: "Holidays" },
  "calendar.official_holidays": { href: "/app/settings/holidays", label: "Holidays" },
  "payroll.rules_summary": { href: "/app/settings/payroll", label: "Payroll rules" },
  "timesheets.summary": { href: "/app/timesheets", label: "Timesheets" },
  "timesheets.days": { href: "/app/timesheets", label: "Timesheets" },
  "timesheets.review": { href: "/app/timesheets", label: "Timesheets" },
  "payroll.run_summary": { href: "/app/payroll", label: "Pay staff" },
  "payroll.payslip_explain": { href: "/app/payroll", label: "Pay staff" },
  "payroll.bank_file_summary": { href: "/app/payroll", label: "Pay staff" },
  // L2.1: counts only (workers by pay type, approved days, leave, holidays); owner, HR, finance.
  "payroll.inputs": { href: "/app/payroll", label: "Pay staff" },
  "payroll.remittances_summary": {
    href: "/app/payroll/remittances",
    label: "Statutory remittances",
  },
  // L2.4: payroll checks, counts only (owner, HR, finance).
  "payroll.readiness": { href: "/app/payroll", label: "Pay staff" },
  "payroll.minimum_wage_check": { href: "/app/settings/payroll", label: "Payroll rules" },
  "payroll.integrity_checks": { href: "/app/payroll", label: "Pay staff" },
  "payroll.run_variance": { href: "/app/payroll", label: "Pay staff" },
  "leave.summary": { href: "/app/leave", label: "Leave" },
  "leave.requests": { href: "/app/leave", label: "Leave" },
  "leave.balances": { href: "/app/leave/balances", label: "Leave balances" },
  "billing.settings_summary": { href: "/app/settings/billing", label: "Invoice settings" },
  // Phase 6 reads (6.1, 6.4). The panel shows a link only when the role may open the screen
  // (canAccessHref): Unbilled is owner, admin, finance and ops_manager; Collections is owner,
  // admin and finance.
  "unbilled.summary": { href: "/app/unbilled", label: "Ready to bill" },
  "invoices.summary": { href: "/app/invoices", label: "Invoices" },
  "statements.summary": { href: "/app/collections/statements", label: "Bank statements" },
  // 6.9: payout debits (owner and finance read the Money out screen).
  "payout_matches.summary": { href: "/app/collections/money-out", label: "Money out" },
  "payments.summary": { href: "/app/collections", label: "Money in" },
  "credit_notes.summary": { href: "/app/collections/wht", label: "WHT credit notes" },
  // 6.8: ageing by client (owner, admin and finance read Collections).
  "ageing.summary": { href: "/app/collections/ageing", label: "Ageing" },
  // L2.3 composite reads. Each also returns the links of its own sections (built here from the
  // reads they reuse and the nav), which the panel adds when the role may open them.
  "lira.brief": { href: "/app", label: "Home" },
  "lira.approvals_waiting": { href: "/app", label: "Home" },
  // Slice 11.9: the guide. The checklists are on Home; each step's own screen is in the result.
  "setup.progress": { href: "/app", label: "Home" },
  "help.search": { href: "/app/help", label: "Help" },
  "billing.cash_pipeline": { href: "/app/collections", label: "Money in" },
  "billing.readiness": { href: "/app/settings/billing", label: "Invoice settings" },
  "invoices.readiness": { href: "/app/unbilled", label: "Ready to bill" },
  "collections.call_list": { href: "/app/collections/ageing", label: "Ageing" },
  "coverage.vs_contract": { href: "/app/roster", label: "Rota" },
  // L2.10 reads (docs/LIRA.md "L2.10 More reads"). clients.health and work.unlogged also return
  // the links of their own sections.
  "contracts.ending_soon": { href: "/app/clients", label: "Clients and contracts" },
  // Slice L2.13 (decision 47): a rate change worked out before its card.
  "rate_cards.propose_uplift": { href: "/app/clients", label: "Clients and contracts" },
  "clients.health": { href: "/app/clients", label: "Clients" },
  "reports.service_report_link": { href: "/app/reports", label: "Reports" },
  "reports.accountant_pack_link": { href: "/app/reports", label: "Reports" },
  "billing.overtime_leak": { href: "/app/unbilled", label: "Ready to bill" },
  "wht.summary": { href: "/app/collections/wht", label: "WHT credit notes" },
  "payments.short_explain": { href: "/app/collections", label: "Money in" },
  "work.unlogged": { href: "/app/unbilled", label: "Ready to bill" },
  // Slice 7.6: business analysis over 7.5's margins, and low stock.
  "revenue.margins": { href: "/app/revenue", label: "Money overview" },
  "revenue.trend": { href: "/app/revenue", label: "Money overview" },
  "revenue.losers": { href: "/app/revenue", label: "Money overview" },
  "stock.low": { href: "/app/stores", label: "Stores" },
  // Slice 8.6: Lira's project reads open Projects.
  "projects.status": { href: "/app/projects", label: "Projects" },
  "projects.overdue_tasks": { href: "/app/projects", label: "Projects" },
  "projects.kpis_off_track": { href: "/app/projects", label: "Projects" },
  "projects.budget": { href: "/app/projects", label: "Projects" },
};
