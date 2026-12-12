/**
 * Slice 8.8: a payslip is split over the days it paid, which are its standing `timesheet_line`
 * sources plus, for a whole-period run, every approved day of the worker in its period that no
 * other released payslip sources. `namePaidDay` is only for a source the engine does record, such
 * as an arrears day paid by a later run (tests/rls/project-labour-engine.test.ts uses the real
 * engine's own sources); it is written with the user triggers off and put back exactly as they
 * were, inside the caller's transaction (as tests/rls/labour-cost.test.ts does for released runs).
 */
import type pg from "pg";

const GUARDED = ["public.payroll_runs", "public.payslips", "public.payslip_sources"];
const TRIGGERS = `select tgrelid::regclass::text as t, tgname, tgenabled
  from pg_trigger where not tgisinternal and tgrelid = any($1::regclass[]) order by 1, 2`;
const ENABLE: Record<string, string> = {
  A: "enable always",
  O: "enable",
  R: "enable replica",
  D: "disable",
};

/** Runs `work` with the payroll tables' user triggers off; call inside an open transaction. */
export async function withPayrollTriggersOff(db: pg.Client, work: () => Promise<void>) {
  const before = (
    await db.query<{ t: string; tgname: string; tgenabled: string }>(TRIGGERS, [GUARDED])
  ).rows;
  for (const t of GUARDED) await db.query(`alter table ${t} disable trigger user`);
  await work();
  for (const r of before) {
    await db.query(`alter table ${r.t} ${ENABLE[r.tgenabled]} trigger "${r.tgname}"`);
  }
  const after = (
    await db.query<{ t: string; tgname: string; tgenabled: string }>(TRIGGERS, [GUARDED])
  ).rows;
  if (JSON.stringify(after) !== JSON.stringify(before)) {
    throw new Error("The payroll triggers weren't put back as they were");
  }
}

/** Names one day as a standing source of a released payslip (the day it paid). */
export async function namePaidDay(
  db: pg.Client,
  row: {
    organisationId: string;
    payslipId: string;
    runId: string;
    workerId: string;
    lineId: string;
    date: string;
  },
) {
  await withPayrollTriggersOff(db, async () => {
    await db.query(
      `insert into public.payslip_sources (organisation_id, payslip_id, run_id, worker_id,
         source_kind, source_id, from_date, to_date, line_positions, stands)
       values ($1, $2, $3, $4, 'timesheet_line', $5, $6, $6, '{1}', true)`,
      [row.organisationId, row.payslipId, row.runId, row.workerId, row.lineId, row.date],
    );
  });
}
