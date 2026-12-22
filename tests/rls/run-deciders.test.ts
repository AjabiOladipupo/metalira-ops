/**
 * Slice 13.2 reviews: `payroll_run_deciders`, who a run's next step can't wait for, next to the
 * database's real refusal in each case the app's own list used to miss: a rent proof an owner
 * checked, someone they left out of pay or settled outside, a set-off they attested, the annual
 * working days they set. And previewApprove, through the real engine: a change it finds is recorded,
 * so the run says it must be returned, and never lets an approval through.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import { loadRunDetail } from "@/server/payroll/run-data";
import { loadRunTurn } from "@/server/payroll/run-turn";
import {
  approveRunSpec,
  createRunSpec,
  INPUTS_CHANGED_MESSAGE,
  previewApprove,
  submitRunSpec,
  TWO_PERSON_MESSAGE,
} from "@/server/payroll/runs";
import type { Database } from "@/types/db";

import { addPayrollWorker } from "./helpers/payroll";
import { joinSeat } from "./helpers/payroll-seats";
import { download, giveBankDetails, makeBatch, release } from "./helpers/payout";
import { verifyRelief } from "./helpers/reliefs";
import {
  adminClient,
  anonClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
/** The last finished pay cycle, and the current one. */
let last: { start: string; end: string };
let current: { start: string; end: string };

const monthFrom = (start: string, months: number) => {
  const [y, m, d] = start.split("-").map(Number) as [number, number, number];
  return new Date(Date.UTC(y, m - 1 + months, d)).toISOString().slice(0, 10);
};
const cycleFrom = (start: string) => ({ start, end: addDays(monthFrom(start, 1), -1) });

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ s: string }>(
    "select private.timesheet_period_start((now() at time zone 'Africa/Lagos')::date, 20)::text as s",
  );
  current = cycleFrom(rows[0]!.s);
  last = cycleFrom(monthFrom(current.start, -1));
});
afterAll(async () => {
  await db?.end();
});

interface Co {
  owner: TenantUser;
  second: TestUser;
  hr: TestUser;
  finance: TestUser;
}

/** Two owners, HR and Finance. HR prepares. */
async function company(tag: string): Promise<Co> {
  const owner = await createTenantUser(`rdec-${tag}`, `Deciders ${tag}`);
  const join = async (role: Role) => {
    const user = await createTestUser(`rdec-${tag}-${role}`);
    const made = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(made.error).toBeNull();
    return user;
  };
  return {
    owner,
    second: await join("owner"),
    hr: await join("hr"),
    finance: await join("finance"),
  };
}

const ctxOf = (co: Co, user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: co.owner.orgId,
  role,
});

async function person(co: Co, firstName: string, extra: Record<string, unknown> = {}) {
  const { workerId } = await addPayrollWorker(admin, co.owner.orgId, {
    first_name: firstName,
    ...extra,
  });
  await giveBankDetails(admin, co.owner.orgId, workerId);
  return workerId;
}

async function submitted(co: Co, start: string): Promise<string> {
  const { runId } = await runMutation(ctxOf(co, co.hr, "hr"), createRunSpec, {
    periodStart: start,
  });
  const { data } = await admin.from("payroll_anomalies").select("id").eq("run_id", runId);
  if (data!.length > 0) {
    const ack = await co.hr.client.rpc("acknowledge_payroll_anomalies", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_anomaly_ids: data!.map((a) => a.id),
    });
    expect(ack.error).toBeNull();
  }
  await runMutation(ctxOf(co, co.hr, "hr"), submitRunSpec, { runId });
  return runId;
}

/** Who is barred at which step, as `by` reads it. */
async function deciders(by: Client, orgId: string, runId: string) {
  const { data, error } = await by.rpc("payroll_run_deciders", {
    p_organisation_id: orgId,
    p_run_id: runId,
  });
  expect(error).toBeNull();
  return new Map(data!.map((m) => [m.user_id, `${m.step} ${m.barred ? "barred" : "free"}`]));
}

async function turnFor(user: TestUser, orgId: string, runId: string) {
  const d = await loadRunDetail(user.client, orgId, runId);
  const result = await loadRunTurn(user.client, orgId, d!, user.id, lagosToday());
  expect(result).not.toBeNull();
  return result!;
}

const approve = (user: TestUser, orgId: string, runId: string) =>
  user.client.rpc("approve_payroll_run", { p_organisation_id: orgId, p_run_id: runId });

async function asReplica(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

describe("an owner checked a rent proof, HR prepared the run", () => {
  let co: Co;
  let runId: string;
  let batchId: string;

  beforeAll(async () => {
    co = await company("proof");
    // One owner and Finance are the only ones who could release.
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      co.owner.orgId,
      co.second.id,
    ]);
    const worker = await person(co, "Musa");
    await verifyRelief(
      admin,
      { client: co.hr.client, userId: co.hr.id },
      { client: co.owner.client, userId: co.owner.id },
      co.owner.orgId,
      worker,
      "rent",
      50_000_000n,
      Number(last.end.slice(0, 4)),
    );
    runId = await submitted(co, last.start);
  });

  it("in review: the owner is barred, told why on their own screen, and refused", async () => {
    for (const by of [co.owner, co.hr, co.finance]) {
      expect(await deciders(by.client, co.owner.orgId, runId)).toEqual(
        new Map([
          [co.owner.id, "approve barred"],
          [co.finance.id, "approve free"],
        ]),
      );
    }
    expect((await turnFor(co.hr, co.owner.orgId, runId)).turn).toMatchObject({
      title: "Waiting for Finance to approve",
      detail: null,
    });
    expect((await turnFor(co.owner, co.owner.orgId, runId)).turn.detail).toContain(
      "You entered or checked",
    );
    await expect(previewApprove(ctxOf(co, co.owner, "owner"), { runId })).rejects.toThrow(
      TWO_PERSON_MESSAGE,
    );
    expect((await approve(co.owner, co.owner.orgId, runId)).error?.code).toBe("MLPRE");
  });

  it("approved: Finance waits for an owner to make the file, then releases it", async () => {
    await runMutation(ctxOf(co, co.finance, "finance"), approveRunSpec, { runId });
    expect(await deciders(co.finance.client, co.owner.orgId, runId)).toEqual(
      new Map([
        [co.owner.id, "make free"],
        [co.finance.id, "make barred"],
      ]),
    );
    expect((await turnFor(co.finance, co.owner.orgId, runId)).turn).toMatchObject({
      who: "others",
      title: "Waiting for an owner to make the bank file",
    });
    expect((await turnFor(co.owner, co.owner.orgId, runId)).turn.who).toBe("you");

    const made = await makeBatch(admin, co.owner.client, co.owner.orgId, runId);
    expect(made.error).toBeNull();
    batchId = made.batchId;
    expect((await download(co.owner.client, co.owner.orgId, batchId)).error).toBeNull();
    expect(await deciders(co.hr.client, co.owner.orgId, runId)).toEqual(
      new Map([
        [co.owner.id, "release barred"],
        [co.finance.id, "release free"],
      ]),
    );
    expect((await release(co.owner.client, co.owner.orgId, runId, batchId)).error?.code).toBe(
      "MLBF8",
    );
    expect((await turnFor(co.finance, co.owner.orgId, runId)).turn.title).toBe(
      "Your turn: release this run",
    );
    expect((await release(co.finance.client, co.owner.orgId, runId, batchId)).error).toBeNull();
  });

  it("nobody outside payroll or the company, and no role hiding Payroll, reads it", async () => {
    const stranger = await createTenantUser("rdec-other", "Another Company");
    const hiding = await joinSeat(admin, db, co.owner, "finance hiding payroll");
    const ops = await createTestUser("rdec-ops");
    await insertMembership(admin, {
      organisation_id: co.owner.orgId,
      user_id: ops.id,
      role: "ops_manager",
    });
    const read = (by: Client, orgId = co.owner.orgId) =>
      by.rpc("payroll_run_deciders", { p_organisation_id: orgId, p_run_id: runId });
    expect((await read(stranger.client)).error?.code).toBe("42501");
    // Another company's run named under one's own company.
    expect((await read(stranger.client, stranger.orgId)).error?.code).toBe("42501");
    expect((await read(ops.client)).error?.code).toBe("42501");
    expect((await read(hiding.client)).error?.code).toMatch(/^(42501|MLAR1)$/);
    expect((await read(anonClient())).error).not.toBeNull();
    expect((await read(admin)).error).not.toBeNull();
    // And a role hiding Payroll isn't someone the run can wait for.
    expect([...(await deciders(co.finance.client, co.owner.orgId, runId)).keys()]).not.toContain(
      hiding.id,
    );
  });
});

describe("who is paid, changed by an owner (12.4)", () => {
  it.each(["left out", "settled outside"] as const)("%s: that owner is refused", async (how) => {
    const co = await company(how.replace(" ", "-"));
    await person(co, "Ada");
    const other = await person(co, "Grace");
    const done =
      how === "left out"
        ? await co.second.client.rpc("set_worker_pay_exclusion", {
            p_organisation_id: co.owner.orgId,
            p_worker_id: other,
            p_excluded: true,
            p_effective_from: last.start,
            p_reason: "Paid by the head office",
            p_dry_run: false,
          })
        : { error: null };
    expect(done.error).toBeNull();
    const runId = await submitted(co, last.start);
    if (how === "settled outside") {
      // A settlement of an earlier day by the second owner, as `settle_worker_pay` stores it.
      await asReplica(
        `insert into public.worker_pay_settlements (organisation_id, worker_id, days, reason, created_by)
         values ($1, $2, array[$3::date], 'Paid in cash', $4)`,
        [co.owner.orgId, other, addDays(last.start, -5), co.second.id],
      );
    }
    const seen = await deciders(co.hr.client, co.owner.orgId, runId);
    expect(seen.get(co.second.id)).toBe("approve barred");
    expect(seen.get(co.owner.id)).toBe("approve free");
    expect((await turnFor(co.second, co.owner.orgId, runId)).turn.who).toBe("others");
    expect((await approve(co.second, co.owner.orgId, runId)).error?.code).toBe("MLPRE");
  });
});

describe("a leaver's final pay", () => {
  /** A final-pay run HR made, sent for review without working it out: only who touched it matters. */
  async function finalRun(
    co: Co,
    workerId: string,
    day: string,
    build: (id: string) => Promise<void>,
  ) {
    const { rows } = await db.query<{ s: string }>(
      "select private.timesheet_period_start($1::date, 20)::text as s",
      [day],
    );
    const run = await co.hr.client.rpc("create_off_cycle_run", {
      p_organisation_id: co.owner.orgId,
      p_period_start: rows[0]!.s,
      p_pay_date: day,
      p_reason: "final_pay",
      p_note: "Resigned",
      p_worker_ids: [workerId],
    });
    expect(run.error).toBeNull();
    await build(run.data!);
    await asReplica(
      `update public.payroll_runs
       set calculated_at = now(), calculated_by = $2, inputs_sha256 = repeat('a', 64),
         needs_recalculation = false
       where id = $1`,
      [run.data!, co.hr.id],
    );
    await asReplica(
      `update public.payroll_runs
       set status = 'review', submitted_at = now(), submitted_by = $2
       where id = $1`,
      [run.data!, co.hr.id],
    );
    return run.data!;
  }

  async function refused(co: Co, runId: string) {
    const seen = await deciders(co.finance.client, co.owner.orgId, runId);
    expect(seen.get(co.second.id)).toBe("approve barred");
    expect(seen.get(co.owner.id)).toBe("approve free");
    expect((await turnFor(co.second, co.owner.orgId, runId)).turn.who).toBe("others");
    expect((await approve(co.second, co.owner.orgId, runId)).error?.code).toBe("MLPRE");
  }

  it("the owner who attested the set-off agreement can't approve it", async () => {
    const co = await company("setoff");
    const day = addDays(lagosToday(), 5);
    const leaver = await person(co, "Bola", { end_date: day });
    const agreed = await co.second.client.rpc("add_set_off_agreement", {
      p_organisation_id: co.owner.orgId,
      p_worker_id: leaver,
      p_kind: "property",
      p_signed_on: "2026-08-01",
      p_description: "Company laptop; its value off final pay if not returned",
      p_amount_kobo: "5000000",
    });
    expect(agreed.error).toBeNull();
    const runId = await finalRun(co, leaver, day, async (id) => {
      const added = await co.hr.client.rpc("add_final_set_off", {
        p_organisation_id: co.owner.orgId,
        p_run_id: id,
        p_worker_id: leaver,
        p_agreement_id: agreed.data!,
        p_series_id: null as unknown as string,
        p_amount_kobo: "3000000",
        p_label: "Laptop not returned",
        p_reason: "Leaving; the agreement allows it off final pay",
      });
      expect(added.error).toBeNull();
    });
    await refused(co, runId);
  });

  it("nor the owner who set the annual working days their leave was priced on", async () => {
    const co = await company("days");
    const day = addDays(lagosToday(), 5);
    const leaver = await person(co, "Chidi", { end_date: day });
    const set = await co.second.client.rpc("set_annual_working_days", {
      p_organisation_id: co.owner.orgId,
      p_days: 250,
      p_effective_from: lagosToday(),
    });
    expect(set.error).toBeNull();
    const runId = await finalRun(co, leaver, day, async (id) => {
      const item = await co.hr.client.rpc("add_final_pay_item", {
        p_organisation_id: co.owner.orgId,
        p_run_id: id,
        p_worker_id: leaver,
        p_item_type: "leave_in_lieu",
        p_days: 5,
        p_amount_kobo: "1440000",
        p_computed_kobo: "1440000",
        p_reason: "Untaken leave on leaving",
        p_change_reason: "Leave record kept on paper",
      });
      expect(item.error).toBeNull();
    });
    await refused(co, runId);
  });
});

describe("previewApprove finds a change", () => {
  async function changedAfterSubmit(
    tag: string,
    start: string,
    change: (co: Co, w: string) => Promise<void>,
  ) {
    const co = await company(tag);
    const worker = await person(co, "Lola");
    const runId = await submitted(co, start);
    const finance = ctxOf(co, co.finance, "finance");
    // Nothing changed: the preview passes and records nothing.
    expect((await previewApprove(finance, { runId })).summary).toContain("Approves");
    const checks = () =>
      admin.from("payroll_approval_checks").select("matches").eq("run_id", runId);
    expect((await checks()).data).toEqual([]);
    expect((await turnFor(co.finance, co.owner.orgId, runId)).progress.stages.check).toBe("done");

    await change(co, worker);
    await expect(previewApprove(finance, { runId })).rejects.toThrow(INPUTS_CHANGED_MESSAGE);
    expect((await checks()).data).toEqual([{ matches: false }]);
    const seen = await turnFor(co.finance, co.owner.orgId, runId);
    expect(seen.turn.title).toBe("Your turn: check this run again");
    expect(seen.turn.detail).toContain("When last checked, on ");
    expect(seen.progress.stages.check).toBe("todo");
    expect(seen.outOfDate).toBe(true);
    // The failed check never lets an approval through, directly or by the action.
    expect((await approve(co.finance, co.owner.orgId, runId)).error?.code).toBe("MLPRF");
    await expect(runMutation(finance, approveRunSpec, { runId })).rejects.toThrow();
    const { data } = await admin.from("payroll_runs").select("status").eq("id", runId).single();
    expect(data!.status).toBe("review");
  }

  it("a timesheet correction after the run was submitted", async () => {
    await changedAfterSubmit("sheet", last.start, async (co, worker) => {
      const day = addDays(last.start, 1);
      await asReplica(
        `with sheet as (
           insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
           values ($1, $2, $3, $4)
           on conflict (organisation_id, worker_id, period_start) do update
             set period_end = excluded.period_end
           returning id
         )
         insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
           no_shift_punch_id, scheduled_minutes, worked_minutes, ot_minutes, status, exceptions)
         select $1, sheet.id, $2, $5, gen_random_uuid(), 480, 600, 120, 'approved', '{}' from sheet`,
        [co.owner.orgId, worker, last.start, last.end, day],
      );
    });
  });

  it("who clocks in, switched off for someone on it (12.9)", async () => {
    await changedAfterSubmit("clock", current.start, async (co, worker) => {
      const set = await co.owner.client.rpc("set_attendance", {
        p_organisation_id: co.owner.orgId,
        p_scope: "worker",
        p_target: worker,
        p_attendance: "off",
        p_effective_from: lagosToday(),
        p_dry_run: false,
      });
      expect(set.error).toBeNull();
    });
  });
});
