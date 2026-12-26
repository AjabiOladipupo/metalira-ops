/**
 * Slice 1.11 (owner decision 19): a staff ID can be corrected only while the worker has no
 * punches, timesheets or pay records, which private.worker_has_work_records decides. This test
 * lists every public table with a worker_id column and fails when a new one appears until it is
 * declared here: as a work record (and handled in the hook) or as not one. Each later phase that
 * adds clock-ins, timesheets, payroll lines or payslips must replace the hook with a real check
 * of its table, using a foreign key to workers so an insert can't race an approval (see the
 * function's comment in migration 20261117180000).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { pgClient } from "./helpers/supabase";

/** Tables that record work or pay under the worker's staff ID: checked by the hook. */
const WORK_RECORD_TABLES: readonly string[] = ["punches", "timesheet_lines", "payslips"];

/** Tables with a worker_id that are not work records, and why. */
const NOT_WORK_RECORDS: Record<string, string> = {
  bank_detail_changes: "bank-detail requests; nothing worked or paid",
  training_assignments:
    "a course a person was given and whether they finished it (slice 5.2); nothing worked or paid",
  goals: "a goal and how far along it is (slice 5.1a); nothing worked or paid",
  goal_updates: "progress recorded on a goal (slice 5.1a); nothing worked or paid",
  reviews: "where a person's review has got to (slice 5.1b); nothing worked or paid",
  review_words: "what was written in a review (slice 5.1b); nothing worked or paid",
  review_notes: "a note on a review (slice 5.1b); nothing worked or paid",
  certificate_files:
    "copies of a worker's certificates and licences (slice L2.16); nothing worked or paid",
  letters: "letters sent to a person (slice 2.2a); nothing worked or paid",
  worker_checklists: "a person's joiner or leaver list (slice 2.3); nothing worked or paid",
  worker_checklist_tasks: "the tasks on that list (slice 2.3); nothing worked or paid",
  shift_offers: "a shift offered or posted for someone to take (slice 3.1); nothing worked or paid",
  shift_claims: "who asked for it (slice 3.1); the change itself is on the rota",
  tablet_punches: "which punches a shared tablet made (slice 3.4); the punch itself is the record",
  tablet_refusals: "what a shared tablet refused (slice 3.4); nothing worked or paid",
  worker_checklist_events: "who ticked or skipped a task (slice 2.3); nothing worked or paid",
  letter_contents: "what a letter says (slice 2.2a); nothing worked or paid, and it sets no pay",
  letter_signatures: "a person's answer to a letter (slice 2.2a); nothing worked or paid",
  worker_documents:
    "the papers on a person's file (slice 2.1): ID copies, contracts, forms; nothing worked or paid",
  worker_document_requests:
    "a paper a person was asked to send (slice 2.1); nothing worked or paid",
  equipment_movements:
    "what the company gave a person and got back (slice 2.4); things, nothing worked or paid",
  contractors: "people and businesses paid who aren't employees (slice 3.10); not workers",
  contractor_bank_changes:
    "a contractor's bank account (slice 3.10); nothing worked or paid to a worker",
  contractor_payments:
    "a payment to a contractor (slice 3.10); they aren't employees and nothing here reads pay",
  contractor_payment_bounces:
    "a contractor payment the bank didn't pay (slice 3.10); nothing about a worker",
  contractor_batches: "a contractor bank file (slice 3.10); not a payroll file",
  hmo_plans: "the names of health plans (slice 3.8); nothing worked or paid",
  worker_hmo_enrolments:
    "who is on which health plan (slice 3.8); a list, nothing worked or paid through the app",
  pension_file_layouts:
    "the columns of a pension schedule (slice 3.8); how a file looks, nothing worked or paid",
  expense_receipts:
    "a receipt photo of an expense claim (slice 3.2); money to repay, nothing worked or paid",
  expense_claims:
    "an expense a person asks to be repaid (slice 3.2); nothing worked or paid through the app",
  expense_claim_decisions:
    "the answers to an expense claim (slice 3.2); nothing worked or paid through the app",
  equipment_confirmations:
    "a person's answer that they received something (slice 2.4); nothing worked or paid",
  certificate_reminders: "renewal reminders sent to a worker (slice L2.16); nothing worked or paid",
  document_expiry_reminders:
    "a reminder that a paper expires soon (slice 4.5); nothing worked or paid",
  worker_certificates:
    "a worker's certificates and licences with their expiry (slice L2.16); nothing worked or paid",
  id_card_events: "what stopped an employee's ID card; nothing worked or paid",
  id_card_notices: "a person's reading of the ID card notice; nothing worked or paid",
  id_card_settings: "whether the company uses ID cards; nothing worked or paid",
  id_cards: "an employee's ID card; nothing worked or paid",
  profile_photo_notices: "a person's reading of the profile picture notice; nothing worked or paid",
  profile_photos: "a person's own profile picture; nothing worked or paid",
  person_field_values:
    "what the company's own fields say about a person (slice 2.5); information only, nothing worked or paid",
  worker_probations: "an employee's probation dates (slice L2.18); nothing worked or paid",
  rota_pay_exceptions:
    "whose usual days count instead of the rota in a pay cycle, as dated versions (slice 12.7); nothing worked or paid",
  leave_day_answers:
    "which leave days with no shift were working days (slice 12.10); a decision about leave, nothing worked or paid",
  worker_pay_settlements:
    "pay the company settled outside Metalira (slice 12.4); a decision about work already recorded",
  attendance_settings:
    "whether a person or group clocks in, as dated versions (slice 12.9); nothing worked or paid",
  worker_cost_splits:
    "how a person's cost is shared in reports, as dated versions (slice 3.11); nothing worked or paid",
  worker_pay_exclusions:
    "whether a person is paid through payroll, as dated versions (slice 12.4); nothing worked or paid",
  worker_offboardings:
    "why and with what notice an employment ended (slice L2.14); nothing worked or paid",
  set_off_agreement_files:
    "scans of a worker's signed set-off agreements (slice LW.1); nothing worked or paid",
  worker_set_off_agreements:
    "a worker's signed agreement that a loan, advance or property may come off final pay (slice LW.1); each set-off is paid through a payslip, which is the work record",
  probation_decisions:
    "a person's decision on an employee's probation (slice L2.18); nothing worked or paid",
  worker_rotations:
    "a worker's rotation pattern and posts as dated versions (slice L2.19); a plan, nothing worked or paid",
  bank_account_lookups:
    "account name lookups from the bank network (slice 2.3b); nothing worked or paid",
  import_rows: "the import row that created the worker",
  inbox_items: "messages to the worker in the worker app (slice 3.1); nothing worked or paid",
  leave_decisions:
    "decisions on leave requests (slice 4.4); time off asked for, not work done or pay; Phase 5 pays from payroll lines",
  leave_ledger:
    "leave days granted, taken and adjusted (slice 4.4), keyed by the worker record, not the staff ID; nothing worked or paid",
  leave_requests:
    "time off a worker asks for (slice 4.4); approved leave days get no timesheet line, so nothing worked is recorded",
  memberships: "the worker's login",
  data_exports:
    "a copy of a person's data built for a data request (slice 9.2); a record of the export, nothing worked or paid",
  worker_lira_choices:
    "a worker's reading of the Lira notice and their own Lira switch (slice 9.6); nothing worked or paid",
  worker_data_requests:
    "a worker's request for a copy of their data (slice 9.2); nothing worked or paid",
  manager_clock_links:
    "a manager login's link to its own employee record (slice MC.1); punches made after it are the work records",
  pay_rates: "rates of pay, not payments",
  pay_rate_items: "rates of pay, not payments",
  pay_grade_assignments: "which grade wrote a rate of pay, not a payment",
  pay_review_people: "a proposed and approved change to a rate of pay (slice 5.3b), not a payment",
  payroll_adjustments:
    "earnings and deductions on a payroll run (slice 5.2); each is paid through a payslip, which is the work record",
  payroll_anomalies:
    "what looks wrong on a payroll run (slice 5.2); a flag about the worker, nothing worked or paid",
  payroll_nhf_numbers:
    "a worker's NHF number on file (slice 5.9a); a statutory detail, nothing worked or paid",
  payroll_opening_balances:
    "a worker's tax year before go-live (slice 5.9a), entered by HR; pay made outside the app, not a payslip",
  payroll_relief_declarations:
    "reliefs a worker declares for a tax year (slice 5.9a); tax inputs, nothing worked or paid",
  payroll_relief_proofs: "proof files of a relief declaration (slice 5.9a); nothing worked or paid",
  payroll_relief_verifications:
    "HR's check of a relief's proof (slice 5.9a); nothing worked or paid",
  payroll_run_workers:
    "the workers an off-cycle payroll run pays (slice 5.7b); each is paid through a payslip, which is the work record",
  payroll_final_pay_items:
    "a leaver's typed final-pay items (slice 5.9c); each is paid through a payslip, which is the work record",
  payout_items:
    "a payslip's line in a bank file (slice 5.4); each hangs off a payslip, which is the work record",
  payout_supplement_items:
    "a left-out payslip's line in a supplementary bank file (slice 5.7c); each hangs off a payslip, which is the work record",
  payslip_sources:
    "what each payslip pays (slice 5.2); each hangs off a payslip, which is the work record",
  shift_assignments:
    "the roster (slice 3.2): planned shifts, not work done; punches (3.5) are the work records",
  staff_id_corrections: "the corrections themselves",
  staff_queries:
    "disciplinary and HR queries (slice 4.6): an HR record about the worker, kept by worker id, not staff ID; nothing worked or paid",
  timesheet_corrections:
    "corrections to a timesheet line (slice 4.2); each hangs off a line, which is the work record and is never deleted while a correction points at it",
  timesheet_decisions:
    "decisions on a timesheet line (slice 4.3); each hangs off a line, which is the work record and is never deleted once a decision points at it",
  work_units:
    "billable units made from approved timesheet lines (slice 4.3); each hangs off a line, which is the work record and is never deleted once decided",
  timesheets:
    "the pay-period container of a worker's timesheet lines (slice 4.2); the lines are the work records",
  worker_assignments: "mapping to clients, sites and projects",
  worker_change_requests: "profile change requests from the worker app",
  worker_consents:
    "location and selfie consents (slice 3.1); the punches they allow are the work records",
  worker_credentials: "the phone login",
  worker_invites: "invite links",
  cost_entries:
    "business costs a company logs (slice 7.1), optionally tagged to a worker; nothing worked or paid",
  onboarding_invites:
    "self-onboarding invites (slice U.4); points at the worker approval created, records no work",
  worker_detail_links:
    "details links (slice 11.11): an employee fills in some of their own details; points at the employee, records no work",
  break_records:
    "a break a worker clocked or a manager recorded (slice 3.5); each hangs off a punch or a timesheet line, which are the work records",
  bank_change_link_origins:
    "where a bank-detail change that came from a details link came from (slice 11.11); points at the employee, records no work",
};

let db: pg.Client;

beforeAll(async () => {
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("work records and staff ID corrections", () => {
  it("every public table with a worker_id is declared a work record or not", async () => {
    const { rows } = await db.query<{ table_name: string }>(
      `select distinct c.table_name
       from information_schema.columns c
       join information_schema.tables t
         on t.table_schema = c.table_schema and t.table_name = c.table_name
       where c.table_schema = 'public' and c.column_name = 'worker_id'
         and t.table_type = 'BASE TABLE'
       order by 1`,
    );
    const declared = new Set([...WORK_RECORD_TABLES, ...Object.keys(NOT_WORK_RECORDS)]);
    const undeclared = rows.map((r) => r.table_name).filter((name) => !declared.has(name));
    expect(
      undeclared,
      "Declare each in tests/rls/work-records-hook.test.ts; a work record also needs a check in private.worker_has_work_records",
    ).toEqual([]);
  });

  it("the hook names every work-record table", async () => {
    const { rows } = await db.query<{ src: string }>(
      "select prosrc as src from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'private' and p.proname = 'worker_has_work_records'",
    );
    for (const table of WORK_RECORD_TABLES) {
      expect(rows[0]!.src, table).toContain(`public.${table}`);
    }
  });
});
