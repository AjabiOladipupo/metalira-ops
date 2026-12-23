/**
 * Whoever set a worker's declared rent can't approve the run that first uses it (docs/PHASE_5.md
 * "Rent and the second person", migration 20270109118000), through the app's own steps.
 * - The year of the run's pay date or later, on rules that ask for proof of rent and on rules that
 *   don't (where the rent changes the tax).
 * - Late December: set after December's run was worked out, first used by January's; a first run; and
 *   again when the run that used it is reversed.
 * - Nobody else is caught, and nobody the rule caught before is let go.
 * The dates are the runs' own, and the rent's stamp is moved, so it says the same whenever it runs.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createOffCycleRunSpec } from "@/server/payroll/runs";
import { runMutation } from "@/server/identity/mutate";

import { download, makeBatch, release } from "./helpers/payout";
import {
  admin,
  approve,
  assistant,
  closeRotaPay,
  company,
  create,
  ctxOf,
  db,
  openRotaPay,
  recalculate,
  submit,
  type Co,
} from "./helpers/rota-pay";

/** Cycles by their first day: paid on 25 November and 25 December 2026, and 25 January 2027. */
const [NOV, DEC, JAN] = ["2026-10-20", "2026-11-20", "2026-12-20"] as const;
const REFUSED = /^You prepared or changed this run, so a different person must approve it\./;

/** As the table's owner with its triggers aside, all back as they were when it commits. */
async function setAside(table: string, sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    const { rows } = await db.query<{ name: string; how: string }>(
      `select tgname as name, tgenabled as how from pg_trigger
       where tgrelid = $1::regclass and not tgisinternal and tgenabled <> 'D'`,
      [`public.${table}`],
    );
    await db.query(`alter table public.${table} disable trigger user`);
    const done = await db.query(sql, params);
    expect(done.rowCount).toBe(1);
    for (const { name, how } of rows) {
      await db.query(
        `alter table public.${table} enable ${how === "A" ? "always " : ""}trigger ${name}`,
      );
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** The owner sets the declared rent on screen; then its stamp is moved to `at`. */
async function setRent(co: Co, workerId: string, at?: string, kobo = 240_000_000) {
  const { error } = await co.owner.client
    .from("workers")
    .update({ annual_rent_declared_kobo: kobo })
    .eq("id", workerId);
  expect(error).toBeNull();
  if (at) {
    await setAside("workers", "update public.workers set rent_declared_at = $2 where id = $1", [
      workerId,
      at,
    ]);
  }
}

const paye = async (runId: string, workerId: string) =>
  (
    await db.query<{ paye: string }>(
      "select paye_kobo::text as paye from public.payslips where run_id = $1 and worker_id = $2",
      [runId, workerId],
    )
  ).rows[0]!.paye;
const touched = async (co: Co, runId: string) =>
  (
    await db.query<{ t: boolean }>(
      "select $3::uuid = any (private.payroll_run_touchers($1, $2)) as t",
      [co.owner.orgId, runId, co.owner.id],
    )
  ).rows[0]!.t;
const finishable = async (co: Co, runId: string) =>
  (
    await co.owner.client.rpc("payroll_run_finishable", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
    })
  ).data;
const byOwner = (co: Co, runId: string) => approve(co, runId, co.owner, "owner");
/** Prepared by HR and sent for approval. */
async function sent(co: Co, start: string): Promise<string> {
  const runId = await create(co, start);
  await recalculate(co, runId);
  await submit(co, runId);
  return runId;
}
/** Approved by Finance, and worked out and approved on that day. */
async function approvedOn(co: Co, start: string, day: string): Promise<string> {
  const runId = await sent(co, start);
  await approve(co, runId);
  await setAside(
    "payroll_runs",
    `update public.payroll_runs set calculated_at = $2::date + time '09:00',
       submitted_at = $2::date + time '10:00', approved_at = $2::date + time '11:00' where id = $1`,
    [runId, day],
  );
  return runId;
}

/** Finance asks for the reversal; its own id. */
async function reverse(co: Co, runId: string): Promise<string> {
  const { data, error } = await co.finance.client.rpc("reverse_payroll_run", {
    p_organisation_id: co.owner.orgId,
    p_run_id: runId,
    p_reason: "Wrong pay date",
  });
  expect(error).toBeNull();
  return data as unknown as string;
}
const approveReversal = (co: Co, by: { client: Co["owner"]["client"] }, runId: string) =>
  by.client.rpc("approve_payroll_reversal", {
    p_organisation_id: co.owner.orgId,
    p_run_id: runId,
  });

beforeAll(openRotaPay);
afterAll(closeRotaPay);

describe("set after the new year, for a run paid in December", () => {
  it("counts, on rules that ask for proof of rent; Finance still approves", async () => {
    const co = await company("rent-proof");
    const ada = await assistant(co, "Ada");
    const runId = await create(co, DEC);
    await recalculate(co, runId);
    const before = await paye(runId, ada);
    await setRent(co, ada, "2027-01-05T09:00:00Z");
    await recalculate(co, runId);
    // Without proof the rent gives no relief: the check doesn't depend on whether it did.
    expect(await paye(runId, ada)).toBe(before);
    await submit(co, runId);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
    await approve(co, runId);
  });

  it("counts, on rules without proof, where it lowers the tax", async () => {
    const co = await company("rent-old");
    const ada = await assistant(co, "Ada");
    const runId = await create(co, DEC);
    await setAside(
      "tax_rule_sets",
      "update public.tax_rule_sets set rules = rules - 'adviser' where organisation_id = $1",
      [co.owner.orgId],
    );
    await recalculate(co, runId);
    const before = BigInt(await paye(runId, ada));
    await setRent(co, ada, "2027-01-05T09:00:00Z");
    await recalculate(co, runId);
    expect(BigInt(await paye(runId, ada))).toBeLessThan(before);
    await submit(co, runId);
    await expect(byOwner(co, runId)).rejects.toThrow(/Entering a worker's rent or tax records/);
    await approve(co, runId);
  });

  it("is said before the run is sent, when nobody else could approve it", async () => {
    const co = await company("rent-stuck");
    const ada = await assistant(co, "Ada");
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      co.owner.orgId,
      co.finance.id,
    ]);
    const runId = await create(co, DEC);
    await recalculate(co, runId);
    expect(await finishable(co, runId)).not.toBe("no_approver");
    await setRent(co, ada, "2027-01-05T09:00:00Z");
    await recalculate(co, runId);
    expect(await finishable(co, runId)).toBe("no_approver");
  });
});

describe("set in late December, for the run paid in January", () => {
  it("counts when December's run was worked out before it, even if approved after", async () => {
    const co = await company("rent-late");
    const ada = await assistant(co, "Ada");
    await approvedOn(co, DEC, "2026-12-22");
    // Between working it out (09:00) and its approval (11:00): that run didn't use it.
    await setRent(co, ada, "2026-12-22T09:30:00Z");
    const runId = await sent(co, JAN);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
    await approve(co, runId);
  });

  it("doesn't count once an approved run has used it: last year's rent, as before", async () => {
    const co = await company("rent-used");
    const ada = await assistant(co, "Ada");
    await setRent(co, ada, "2026-12-10T09:00:00Z");
    await approvedOn(co, DEC, "2026-12-22");
    const runId = await sent(co, JAN);
    expect(await touched(co, runId)).toBe(false);
    await byOwner(co, runId);
  });

  it("counts for a company's first run", async () => {
    const co = await company("rent-first");
    const ada = await assistant(co, "Ada");
    await setRent(co, ada, "2026-12-28T09:00:00Z");
    const runId = await sent(co, JAN);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
    await approve(co, runId);
  });

  it("counts again once the run that used it is reversed; the reversal itself isn't held", async () => {
    const co = await company("rent-back");
    const ada = await assistant(co, "Ada");
    // The year before December's pay date, so only having been used decides.
    await setRent(co, ada, "2025-12-10T09:00:00Z");
    const december = await approvedOn(co, DEC, "2026-12-22");
    const asked = await reverse(co, december);
    expect(await touched(co, asked)).toBe(false);
    expect((await approveReversal(co, co.owner, asked)).error).toBeNull();
    // December is prepared again, and no approved run stands that used the rent.
    const runId = await sent(co, DEC);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
  });

  it("counts for someone no approved run has paid yet", async () => {
    const co = await company("rent-new");
    await assistant(co, "Ada");
    await approvedOn(co, DEC, "2026-12-22");
    const bola = await assistant(co, "Bola");
    // Before December's run, which left them out.
    await setRent(co, bola, "2026-12-10T09:00:00Z");
    const runId = await sent(co, JAN);
    expect(await touched(co, runId)).toBe(true);
  });
});

describe("as before", () => {
  it("the same year counts, though an approved run used it", async () => {
    const co = await company("rent-same");
    const ada = await assistant(co, "Ada");
    await setRent(co, ada, "2026-11-02T09:00:00Z");
    await approvedOn(co, NOV, "2026-11-22");
    const runId = await sent(co, DEC);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
  });

  it("a rent nobody is named for counts for nobody", async () => {
    const co = await company("rent-null");
    const ada = await assistant(co, "Ada");
    await setRent(co, ada);
    await setAside("workers", "update public.workers set rent_declared_by = null where id = $1", [
      ada,
    ]);
    const runId = await sent(co, DEC);
    const { rows } = await db.query<{ t: string[] }>(
      "select private.payroll_run_touchers($1, $2) as t",
      [co.owner.orgId, runId],
    );
    expect(rows[0]!.t).toEqual([co.hr.id]);
    await byOwner(co, runId);
  });

  it("a run with no rent changed is untouched, though another worker's was", async () => {
    const co = await company("rent-none");
    await assistant(co, "Ada");
    await approvedOn(co, NOV, "2026-11-22");
    const runId = await sent(co, DEC);
    // On file, and not in this run.
    const later = await assistant(co, "Later");
    await setRent(co, later);
    expect(await touched(co, runId)).toBe(false);
  });
});

describe("after approval", () => {
  it("rent set while the run waits holds back its release and its reversal", async () => {
    const co = await company("rent-release");
    const ada = await assistant(co, "Ada");
    const runId = await sent(co, DEC);
    await approve(co, runId);
    await setRent(co, ada, "2027-01-05T09:00:00Z");
    const file = await makeBatch(admin, co.finance.client, co.owner.orgId, runId);
    expect(file.error).toBeNull();
    expect((await download(co.finance.client, co.owner.orgId, file.batchId)).error).toBeNull();
    const refused = await release(co.owner.client, co.owner.orgId, runId, file.batchId);
    expect(refused.error?.code).toBe("MLBF8");

    const { data, error } = await co.finance.client.rpc("reverse_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_reason: "Wrong pay date",
      p_not_uploaded: true,
    });
    expect(error).toBeNull();
    const held = await co.owner.client.rpc("approve_payroll_reversal", {
      p_organisation_id: co.owner.orgId,
      p_run_id: data as unknown as string,
      p_not_uploaded: true,
    });
    expect(held.error?.code).toBe("MLRV4");
  });
});

describe("set again by someone else", () => {
  it("the run waits until it is worked out with their figure, or theirs is taken back", async () => {
    const co = await company("rent-again");
    const ada = await assistant(co, "Ada");
    await setAside(
      "workers",
      "update public.workers set annual_rent_declared_kobo = 0 where id = $1",
      [ada],
    );
    await setRent(co, ada);
    const runId = await sent(co, DEC);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
    const byHr = (kobo: number) =>
      co.hr.client.from("workers").update({ annual_rent_declared_kobo: kobo }).eq("id", ada);
    // The same figure again changes nothing: it is still the owner's.
    expect((await byHr(240_000_000)).error).toBeNull();
    expect(await touched(co, runId)).toBe(true);
    // Another figure isn't the one the run was worked out with.
    expect((await byHr(120_000_000)).error).toBeNull();
    expect(await touched(co, runId)).toBe(false);
    await expect(byOwner(co, runId)).rejects.toThrow(/changed since|recalculate/);
    // Put back, HR has entered the figure the run uses, and it is approved as it stands.
    expect((await byHr(240_000_000)).error).toBeNull();
    await byOwner(co, runId);
  });
});

describe("other runs", () => {
  it("a missed worker's own run, and a leaver in their last cycle", async () => {
    const co = await company("rent-off");
    const leaver = await assistant(co, "Leaver");
    await setAside("workers", "update public.workers set end_date = '2027-01-08' where id = $1", [
      leaver,
    ]);
    await approvedOn(co, DEC, "2026-12-22");
    const missed = await assistant(co, "Missed");
    await setRent(co, missed, "2026-12-23T09:00:00Z");
    const off = await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), createOffCycleRunSpec, {
      periodStart: DEC,
      reason: "missed_worker",
      workerIds: [missed],
      payDate: "2027-01-05",
      note: "Left out by mistake",
    } as never);
    expect(await touched(co, off.runId)).toBe(true);

    const runId = await sent(co, JAN);
    // No approved regular run has paid the missed worker, so their rent still counts here.
    expect(await touched(co, runId)).toBe(true);
    // Set again by HR, it is HR's; then only the leaver's is the owner's.
    const again = await co.hr.client
      .from("workers")
      .update({ annual_rent_declared_kobo: 120_000_000 })
      .eq("id", missed);
    expect(again.error).toBeNull();
    expect(await touched(co, runId)).toBe(false);
    await setRent(co, leaver, "2026-12-23T09:00:00Z");
    expect(await touched(co, runId)).toBe(true);
    await expect(byOwner(co, runId)).rejects.toThrow(REFUSED);
  });

  it("another company's run never counts, for either answer", async () => {
    const co = await company("rent-a");
    const other = await company("rent-b");
    const ada = await assistant(co, "Ada");
    await assistant(other, "Bola");
    await setRent(co, ada, "2026-12-23T09:00:00Z");
    await approvedOn(other, DEC, "2026-12-22");
    const runId = await sent(co, JAN);
    // The other company's December run used no rent of this one's.
    expect(await touched(co, runId)).toBe(true);
    const theirs = await sent(other, JAN);
    expect(await touched(other, theirs)).toBe(false);
    const { rows } = await db.query<{ t: boolean }>(
      "select $3::uuid = any (private.payroll_run_touchers($1, $2)) as t",
      [other.owner.orgId, theirs, co.owner.id],
    );
    expect(rows[0]!.t).toBe(false);
  });
});
