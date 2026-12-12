/**
 * The capability registry (src/server/capabilities, slice 2.1) must list every Server Action:
 * a `"use server"` module's exports are all callable from the browser, so each one needs a
 * stable name, a description, its roles and its kind before it ships. The registry may not point
 * at an action that doesn't exist, and writes that change several rows or money need a preview
 * before the ops agent may offer them.
 */
import { describe, expect, it } from "vitest";
import { z } from "zod";

import { MANAGER_ROLES } from "@/lib/roles";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import { LIRA_MONEY_CARDS, isCardCapability } from "@/server/lira/cards";
import {
  LIRA_DECISION_CARDS,
  LIRA_MANAGER_DECISION_CARDS,
  LIRA_SUPERVISOR_CAPABILITIES,
  LIRA_SUPERVISOR_DECISION_CARDS,
} from "@/server/lira/supervisor/names";
import { isSupervisorCardCapability } from "@/server/lira/supervisor/tools";
import { LIRA_WORKER_CAPABILITIES } from "@/server/lira/worker/names";

import { sourceFiles } from "../helpers/source-files";

const isServerActionModule = (text: string) => /^\s*["']use server["']/m.test(text);

/** Every exported name of a module, by the forms the code base uses. */
function exportedNames(text: string): { functions: string[]; other: string[] } {
  const functions = [...text.matchAll(/^export\s+async\s+function\s+(\w+)/gm)].map((m) => m[1]!);
  const other = [
    ...text.matchAll(/^export\s+(?:const|let|var|class|function(?!\s*\*)|default)\s*(\w*)/gm),
    ...text.matchAll(/^export\s*\{([^}]*)\}/gm),
  ].map((m) => (m[1] ?? "").trim());
  return { functions, other };
}

const actionModules = sourceFiles().filter(
  ({ file, text }) => file.startsWith("src/") && isServerActionModule(text),
);

const exported = actionModules.flatMap(({ file, text }) =>
  exportedNames(text).functions.map((name) => `${file}#${name}`),
);

const registered = CAPABILITIES.flatMap((c) =>
  c.action ? [`${c.action.module}#${c.action.export}`] : [],
);

/** The owner's named money cards (decisions 1 and 6, role parity Finance of 3 Dec 2026). */
const NAMED_MONEY_CARDS = [
  // Slice 7.6 (owner approved Phase 7): log one cost, issue one item to a site.
  "costs.log",
  "imports.commit",
  "invoices.post",
  // Slice L2.13 (owner decision 39): log a finished job, services or project businesses only.
  "jobs.record",
  "payments.allocate",
  "payments.confirm",
  "payroll.add_adjustment",
  // Slice L2.14 (owner, 3 Dec 2026, answer 9): the final-pay run, a second card.
  "payroll.create_off_cycle_run",
  "payroll.create_run",
  "payroll.recalculate_run",
  "payroll.remove_adjustment",
  "payroll.submit_run",
  // Slice L2.13 (owner decision 47): a rate change as a new dated version.
  "rate_cards.add_version",
  "stock.issue",
];

describe("capability registry", () => {
  it("finds the Server Action modules", () => {
    expect(actionModules.length).toBeGreaterThan(5);
    expect(exported).toContain("src/server/business/actions.ts#createClientAction");
  });

  it("exports only async functions from Server Action modules", () => {
    const offenders = actionModules.flatMap(({ file, text }) =>
      exportedNames(text).other.map((name) => `${file}: ${name || "(unnamed)"}`),
    );
    expect(offenders).toEqual([]);
  });

  it("registers every exported Server Action", () => {
    const missing = exported.filter((ref) => !registered.includes(ref));
    expect(missing).toEqual([]);
  });

  it("points only at Server Actions that exist, once each", () => {
    const stale = registered.filter((ref) => !exported.includes(ref));
    expect(stale).toEqual([]);
    // createInvitesSpec backs two actions, but each action has one capability.
    expect(new Set(registered).size).toBe(registered.length);
  });

  it("gives every capability a unique, stable-looking name and a one-line description", () => {
    const names = CAPABILITIES.map((c) => c.name);
    expect(new Set(names).size).toBe(names.length);
    for (const c of CAPABILITIES) {
      expect(c.name).toMatch(/^[a-z][a-z_]*\.[a-z][a-z_]*$/);
      expect(c.description).toMatch(/^[A-Z].{9,119}\.$/);
      expect(c.description).not.toContain("\n");
    }
    expect(findCapability("clients.create")?.action?.export).toBe("createClientAction");
  });

  it("uses Zod schemas and known roles", () => {
    for (const c of CAPABILITIES) {
      if (c.input !== null) expect(c.input, c.name).toBeInstanceOf(z.ZodType);
      for (const role of c.roles) expect(MANAGER_ROLES, c.name).toContain(role);
      if (c.audience === "manager") expect(c.roles.length, c.name).toBeGreaterThan(0);
      else expect(c.roles, c.name).toEqual([]);
    }
  });

  it("backs every read with a function and every write with an action", () => {
    for (const c of CAPABILITIES) {
      if (c.action === null) {
        expect(c.kind, c.name).toBe("read");
        expect(typeof c.read, c.name).toBe("function");
      }
      if (c.kind !== "read") expect(c.action, c.name).not.toBeNull();
    }
  });

  it("needs a preview before the agent may offer a multi-row or money write", () => {
    const offenders = CAPABILITIES.filter(
      (c) => (c.changes === "many" || c.kind === "money") && c.agent && !c.preview,
    ).map((c) => c.name);
    expect(offenders).toEqual([]);
  });

  it("explains every capability the agent may not offer", () => {
    const offenders = CAPABILITIES.filter((c) => !c.agent && !c.agentNote).map((c) => c.name);
    expect(offenders).toEqual([]);
  });

  it("never lets the agent sign in, reveal personal data, approve as second person or pay", () => {
    for (const c of CAPABILITIES) {
      if (c.audience === "public") expect(c.agent, c.name).toBe(false);
      // Slice L2.21: a worker-app capability is the agent's only when a crew supervisor's Lira
      // names it (LIRA_SUPERVISOR_CAPABILITIES, pinned below).
      // Slice 9.7: or a worker's own Lira names it (LIRA_WORKER_CAPABILITIES, pinned below).
      if (c.audience === "worker") {
        expect(c.agent, c.name).toBe(
          LIRA_SUPERVISOR_CAPABILITIES.has(c.name) || LIRA_WORKER_CAPABILITIES.has(c.name),
        );
      }
      if (/reveal|^auth\.|^account\./.test(c.name)) expect(c.agent, c.name).toBe(false);
      // Slice L2.21 S.2 and role parity HR: the only decisions Lira may ever offer are the named
      // ones (LIRA_DECISION_CARDS, pinned below): a crew supervisor's step-1 decisions on their
      // crew, and a manager's one-day, one-request decisions, never a second approval.
      if (/decide/.test(c.name)) expect(c.agent, c.name).toBe(LIRA_DECISION_CARDS.has(c.name));
      // Money writes stay with people, except those the owner named for Lira: committing a
      // people import (decision 1, slice L2.5), preparing a run and submitting it for approval
      // (decision 6, slice L2.6), and role parity Finance (3 Dec 2026): posting an invoice,
      // recording and allocating client payments, payroll adjustments and recalculating.
      if (c.kind === "money") expect(c.agent, c.name).toBe(LIRA_MONEY_CARDS.has(c.name));
    }
    expect([...LIRA_MONEY_CARDS].sort()).toEqual(NAMED_MONEY_CARDS);
    expect([...LIRA_SUPERVISOR_CAPABILITIES].sort()).toEqual([
      "crew.lira_clock_in",
      "crew.today",
      "crew_team.approve_days",
      "crew_team.days",
      "crew_team.decide_leave",
      "crew_team.leave",
      "crew_team.reject_day",
      "crew_team.summary",
    ]);
    for (const name of LIRA_SUPERVISOR_CAPABILITIES) {
      expect(findCapability(name)?.audience, name).toBe("worker");
    }
    // Slice 9.7: a worker's own reads and their two requests; never money, never a decision.
    expect([...LIRA_WORKER_CAPABILITIES].sort()).toEqual([
      "me.hours",
      "me.inbox_count",
      "me.leave_balance",
      "me.pay_estimate",
      "me.payslip_explain",
      "me.request_leave",
      "me.shifts",
      "timesheets.dispute",
    ]);
    for (const name of LIRA_WORKER_CAPABILITIES) {
      const c = findCapability(name);
      expect(c?.audience, name).toBe("worker");
      expect(c?.kind, name).not.toBe("money");
      expect(LIRA_SUPERVISOR_CAPABILITIES.has(name), name).toBe(false);
      expect(LIRA_DECISION_CARDS.has(name), name).toBe(false);
    }
    expect([...LIRA_DECISION_CARDS].sort()).toEqual([
      "crew_team.approve_days",
      "crew_team.decide_leave",
      "crew_team.reject_day",
      // Role parity HR (owner decision 2, 3 Dec 2026): manager cards, one day or request each.
      "leave.decide_hr",
      "leave.decide_line_manager",
      "people.resolve_change_request",
      // Slice L2.18 (owner, 3 Dec 2026): one employee confirmed after probation.
      "probation.confirm",
      "timesheets.approve",
      "timesheets.reject",
    ]);
    for (const name of LIRA_DECISION_CARDS) {
      const c = findCapability(name)!;
      const supervisor = LIRA_SUPERVISOR_DECISION_CARDS.has(name);
      expect(LIRA_MANAGER_DECISION_CARDS.has(name), name).toBe(!supervisor);
      expect(isSupervisorCardCapability(c), name).toBe(supervisor);
      expect(isCardCapability(c), name).toBe(!supervisor);
      // Never money, and every manager decision card is one row at a time (a card per day,
      // per request): the bulk approvals stay on the screen.
      expect(c.kind, name).toBe("write");
    }
    // Second approvals, the bulk and single-step screen approvals, and the crew punch stay with
    // people.
    for (const name of [
      "bank_changes.decide",
      "company_bank.decide",
      "owners.decide_change",
      "staff_ids.decide_correction",
      "crew_team.approve_day",
      "crew.record_punch",
      "timesheets.bulk_approve",
      "timesheets.approve_clean",
      "timesheets.reopen",
      "timesheets.bulk_reopen",
      "leave.bulk_approve",
      "people.create_worker",
      "people.change_pay",
      "people.reveal_personal_data",
      "bank_changes.request",
    ]) {
      expect(findCapability(name)?.agent, name).toBe(false);
    }
  });

  it("keeps approving, the bank file, release and mark-paid with people (rule 10, decision 6)", () => {
    // Every payroll step after submitting, except the counts-only summary reads.
    const people = CAPABILITIES.filter(
      (c) =>
        c.name.startsWith("payroll.") &&
        !c.name.endsWith("_summary") &&
        // Role parity Finance (owner, 3 Dec 2026): publishing a released run's payslips is a card
        // (pinned below); approving, releasing, reversing, returning and bank files never are.
        /approve|release|bank_file|supplementary_file|reverse|return_run|payslip_pdf/.test(c.name),
    ).map((c) => c.name);
    for (const name of [
      "payroll.approve_run",
      "payroll.approve_reversal",
      "payroll.return_run",
      "payroll.reverse_run",
      "payroll.make_bank_file",
      "payroll.download_bank_file",
      "payroll.release_run",
      "payroll.make_supplementary_file",
      "payroll.download_supplementary_file",
      "payroll.confirm_supplementary_file",
    ]) {
      expect(people, name).toContain(name);
    }
    for (const name of [
      ...people,
      "payout_matches.mark_paid_outside_file",
      "payout_matches.confirm",
    ]) {
      expect(findCapability(name)?.agent, name).toBe(false);
    }
    // Publishing payslips is the one step after release Lira offers, as a write card (never
    // money): it makes the missing PDFs and tells workers, released runs only.
    const publish = findCapability("payroll.publish_payslips")!;
    expect(publish.kind).toBe("write");
    expect(isCardCapability(publish)).toBe(true);
  });

  it("has exactly the named money capabilities the agent may offer, each as a card", () => {
    const named = NAMED_MONEY_CARDS;
    expect(
      CAPABILITIES.filter((c) => c.kind === "money" && c.agent)
        .map((c) => c.name)
        .sort(),
    ).toEqual(named);
    for (const name of named) expect(isCardCapability(findCapability(name)!), name).toBe(true);
    // Any other money capability, even with the flag on, is never a card.
    const others = CAPABILITIES.filter((c) => c.kind === "money" && !named.includes(c.name));
    expect(others.length).toBeGreaterThan(0);
    for (const other of others) {
      expect(isCardCapability({ ...other, agent: true }), other.name).toBe(false);
    }
  });

  it("never reaches the secret-key client", () => {
    const offenders = sourceFiles()
      .filter(({ file }) => file.startsWith("src/server/capabilities/"))
      .filter(({ text }) => /supabase\/admin|createAdminSupabase/.test(text))
      .map(({ file }) => file);
    expect(offenders).toEqual([]);
  });

  it("takes the roles of the client actions from their specs", () => {
    expect(findCapability("clients.create")?.roles).toEqual([
      "owner",
      "super_admin",
      "admin",
      "ops_manager",
    ]);
    expect(findCapability("contacts.add")?.roles).toEqual([
      "owner",
      "super_admin",
      "admin",
      "finance",
      "ops_manager",
    ]);
  });

  it("keeps the owner's screen-only exceptions off Lira, owners included (role parity owner)", () => {
    // docs/LIRA.md "What role parity owner and admin built": access, roles and owners (custom
    // roles and super admin included), Lira's own switches, the plan, the company bank account and
    // its solo path, and money and tax settings stay on the screen for everyone.
    for (const name of [
      "team.invite",
      "team.resend_invite",
      "team.cancel_invite",
      "team.change_role",
      "team.remove_member",
      "team.create_custom_role",
      "team.update_custom_role",
      "team.archive_custom_role",
      "team.confirm_payroll_approver",
      "owners.request_change",
      "owners.decide_change",
      "company.set_lira",
      "company.save_plan",
      "company_bank.request",
      "company_bank.decide",
      "company_bank.confirm_solo",
      "billing.add_vat_rate_version",
      "billing.set_reminders",
      "payroll.add_rule_set_version",
      "payroll.set_holiday_pay",
      "payroll.set_remittance_due_days",
      "office_posts.add",
    ]) {
      const c = findCapability(name);
      expect(c, name).toBeDefined();
      expect(c!.agent, name).toBe(false);
      expect(isCardCapability(c!), name).toBe(false);
    }
    // The company settings Lira may change are cards of kind write on the screen's own specs.
    for (const name of [
      "company.save_business",
      "company.save_invoices",
      "company.save_attendance",
    ]) {
      const c = findCapability(name)!;
      expect(c.kind, name).toBe("write");
      expect(isCardCapability(c), name).toBe(true);
    }
  });
});
