/**
 * Slice PE.1: the worker's pay estimate read (`public.my_pay_estimate_inputs`, migration
 * 20261206010000) against the real database.
 * - A worker gets their own inputs only: the read takes no worker id, finds the caller's own
 *   worker record from the session, and nothing of another worker's comes back.
 * - Another company, a manager without a worker record, and a signed-out caller get 42501.
 * - The payroll gate stays shut outside the read: right after it, the same worker still can't
 *   call payroll_inputs, payroll_rotation_days or payroll_tax_context themselves.
 * - No company figure reaches the phone: the headcount is capped at what pension needs (3), the
 *   ITF turnover and the go-live month are null.
 * - The engine runs on what comes back (an estimate for a monthly worker on ₦120,000).
 * - Security review L1 and L2 (SQL, one transaction each, the authenticated role with a worker's
 *   claims): the setting is gone after the read, also after an error caught in a savepoint; a
 *   forced setting never opens a read for no worker or another worker; a worker in two companies
 *   gets each company's own record; a manager who is also a worker gets only their own; a company
 *   where the caller is only a manager is refused. Each of the run's four reads checks the scope.
 * - Security review M2: the worker app notice's acknowledgement (record_app_notice_reading).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { APP_NOTICE } from "@/lib/messages/consent";

import { estimatePay } from "@/lib/payroll/pay-estimate";

import { addPayrollWorker } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

let admin: Client;
let owner: TenantUser;
let outsider: TenantUser;
let hr: TestUser;
let musaUser: TestUser;
let graceUser: TestUser;
let musa: { workerId: string; payRateId: string };
let grace: { workerId: string; payRateId: string };

async function addMember(user: TestUser, role: string, orgId: string, workerId?: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role: role as "owner",
    worker_id: workerId ?? null,
  });
  expect(error).toBeNull();
}

const estimate = (client: Client, orgId = owner.orgId) =>
  client.rpc("my_pay_estimate_inputs", { p_organisation_id: orgId });

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("pe-owner", "Pay Estimate Org");
  outsider = await createTenantUser("pe-outsider", "Pay Estimate Other Org");
  hr = await createTestUser("pe-hr");
  musaUser = await createTestUser("pe-musa");
  graceUser = await createTestUser("pe-grace");
  await addMember(hr, "hr", owner.orgId);
  musa = await addPayrollWorker(admin, owner.orgId);
  grace = await addPayrollWorker(admin, owner.orgId, { first_name: "Grace", last_name: "Edet" });
  await addMember(musaUser, "worker", owner.orgId, musa.workerId);
  await addMember(graceUser, "worker", owner.orgId, grace.workerId);
});

describe("a worker's own pay estimate", () => {
  it("returns the caller's own inputs only, and the engine estimates from them", async () => {
    const { data, error } = await estimate(musaUser.client);
    expect(error).toBeNull();
    const raw = data as Record<string, unknown>;
    expect(raw.worker_id).toBe(musa.workerId);
    const inputs = raw.inputs as { workers: { worker_id: string }[] };
    expect(inputs.workers.map((w) => w.worker_id)).toEqual([musa.workerId]);
    const text = JSON.stringify(raw);
    expect(text).not.toContain(grace.workerId);
    expect(text).not.toContain(grace.payRateId);
    // No company figures.
    const tax = raw.tax as Record<string, unknown>;
    expect(tax.headcount as number).toBeLessThanOrEqual(3);
    expect(tax.itf_turnover_over_50m).toBeNull();
    expect(tax.go_live_month).toBeNull();
    expect(raw.state).toBe("open");
    // Released payslips only as rows; approved ones only inside one total (none here).
    expect(raw.year_slips).toEqual([]);
    expect((raw.unreleased_ytd as { count: number }).count).toBe(0);

    const e = estimatePay(raw);
    expect(e.kind).toBe("estimate");
    if (e.kind === "estimate") {
      expect(e.payType).toBe("monthly");
      expect(e.grossKobo).toBe(12_000_000n);
      expect(e.netKobo).toBeLessThan(e.grossKobo);
    }
  });

  it("gives Grace hers, never Musa's", async () => {
    const { data, error } = await estimate(graceUser.client);
    expect(error).toBeNull();
    const raw = data as Record<string, unknown>;
    expect(raw.worker_id).toBe(grace.workerId);
    expect(JSON.stringify(raw)).not.toContain(musa.workerId);
  });

  it("refuses another company, a manager with no worker record and a signed-out caller", async () => {
    expect((await estimate(musaUser.client, outsider.orgId)).error?.code).toBe("42501");
    expect((await estimate(outsider.client)).error?.code).toBe("42501");
    expect((await estimate(hr.client)).error?.code).toBe("42501");
    expect((await estimate(anonClient())).error).not.toBeNull();
  });

  it("leaves the payroll gate shut for the worker outside the read", async () => {
    expect((await estimate(musaUser.client)).error).toBeNull();
    const period = await admin.rpc("payroll_period", {
      p_organisation_id: owner.orgId,
      p_date: new Date().toISOString().slice(0, 10),
    });
    expect(period.error).toBeNull();
    const start = period.data![0]!.period_start;
    const payDate = period.data![0]!.pay_date;
    const inputs = await musaUser.client.rpc("payroll_inputs", {
      p_organisation_id: owner.orgId,
      p_period_start: start,
      p_worker_ids: [musa.workerId],
    });
    expect(inputs.error?.code).toBe("42501");
    const rotation = await musaUser.client.rpc("payroll_rotation_days", {
      p_organisation_id: owner.orgId,
      p_period_start: start,
      p_worker_ids: [musa.workerId],
    });
    expect(rotation.error?.code).toBe("42501");
    const tax = await musaUser.client.rpc("payroll_tax_context", {
      p_organisation_id: owner.orgId,
      p_pay_date: payDate,
      p_worker_ids: [musa.workerId],
    });
    expect(tax.error?.code).toBe("42501");
  });
});

// ---------------------------------------------------------------------------------------------
// SQL level (security review L1 and L2): one transaction each, as the authenticated role.
// ---------------------------------------------------------------------------------------------

let db: pg.Client;

afterAll(async () => {
  await db?.end();
});

/** Runs `body` in one transaction as `authenticated` with `userId`'s worker-app claims. */
async function asWorker<T>(userId: string, body: () => Promise<T>): Promise<T> {
  await db.query("begin");
  try {
    await db.query("select set_config('request.jwt.claims', $1, true)", [
      await liveClaims(db, {
        sub: userId,
        role: "authenticated",
        app_metadata: { login: "worker" },
        amr: [{ method: "otp" }],
      }),
    ]);
    await db.query("set local role authenticated");
    return await body();
  } finally {
    await db.query("rollback");
  }
}

async function code(sql: string, params: unknown[] = []): Promise<string | null> {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
    await db.query("release savepoint s");
    return null;
  } catch (error) {
    await db.query("rollback to savepoint s");
    return (error as { code?: string }).code ?? "unknown";
  }
}

const setting = async () =>
  (
    await db.query<{ v: string | null }>(
      "select coalesce(current_setting('metalira.own_pay_estimate', true), '') as v",
    )
  ).rows[0]!.v;

const ESTIMATE = "select public.my_pay_estimate_inputs($1) as r";

describe("estimate mode in SQL (security review L1, L2)", () => {
  let period: { start: string; payDate: string };
  let other: TenantUser;
  let otherMusa: { workerId: string };
  let both: TestUser;
  let managerWorker: TestUser;
  let mw: { workerId: string };
  let managerOnly: TenantUser;

  beforeAll(async () => {
    db = await pgClient();
    const p = await admin.rpc("payroll_period", {
      p_organisation_id: owner.orgId,
      p_date: new Date().toISOString().slice(0, 10),
    });
    period = { start: p.data![0]!.period_start, payDate: p.data![0]!.pay_date };
    // A worker in two companies, and a manager (HR) who is also a worker of the first.
    other = await createTenantUser("pe-other", "Pay Estimate Second Org");
    both = await createTestUser("pe-both");
    const firstJob = await addPayrollWorker(admin, owner.orgId, { first_name: "Ada" });
    otherMusa = await addPayrollWorker(admin, other.orgId, { first_name: "Ada" });
    await addMember(both, "worker", owner.orgId, firstJob.workerId);
    await addMember(both, "worker", other.orgId, otherMusa.workerId);
    managerWorker = await createTestUser("pe-mw");
    mw = await addPayrollWorker(admin, owner.orgId, { first_name: "Bola" });
    await addMember(managerWorker, "worker", owner.orgId, mw.workerId);
    await addMember(managerWorker, "hr", other.orgId);
    managerOnly = other;
    // Keep TS quiet about the unused first job id beyond this point.
    expect(firstJob.workerId).not.toBe(otherMusa.workerId);
  });

  it("(a) clears the setting: payroll_run_inputs for every worker right after is refused", async () => {
    await asWorker(musaUser.id, async () => {
      expect(await code(ESTIMATE, [owner.orgId])).toBeNull();
      expect(await setting()).toBe("");
      expect(
        await code("select private.payroll_run_inputs($1, $2, null, null)", [
          owner.orgId,
          period.start,
        ]),
      ).toBe("42501");
    });
  });

  it("a forced setting opens no read for every worker or for another worker", async () => {
    await asWorker(musaUser.id, async () => {
      await db.query("select set_config('metalira.own_pay_estimate', $1, true)", [
        `${musaUser.id}/${owner.orgId}/${musa.workerId}`,
      ]);
      expect(
        await code("select private.payroll_run_inputs($1, $2, null, null)", [
          owner.orgId,
          period.start,
        ]),
      ).toBe("42501");
      expect(
        await code("select private.payroll_tax_context($1, $2, $3)", [
          owner.orgId,
          period.payDate,
          [grace.workerId],
        ]),
      ).toBe("42501");
      expect(
        await code("select private.payroll_leave_corrections($1, $2, $3, null)", [
          owner.orgId,
          period.start,
          [musa.workerId, grace.workerId],
        ]),
      ).toBe("42501");
      // Naming Grace's record in the setting doesn't help either: she isn't the caller's.
      await db.query("select set_config('metalira.own_pay_estimate', $1, true)", [
        `${musaUser.id}/${owner.orgId}/${grace.workerId}`,
      ]);
      expect(
        await code("select private.payroll_rotation_days($1, $2, $3, null)", [
          owner.orgId,
          period.start,
          [grace.workerId],
        ]),
      ).toBe("42501");
    });
  });

  it("(b) an error inside the read, caught in a savepoint, leaves no setting behind", async () => {
    await db.query("begin");
    try {
      // Only inside this transaction: the leave read fails as the worker reaches it.
      await db.query(`
        create or replace function private.payroll_leave_corrections(
          p_organisation_id uuid, p_period_start date, p_worker_ids uuid[], p_run_id uuid
        ) returns jsonb language plpgsql stable security definer set search_path = '' as $f$
        begin
          raise exception 'boom' using errcode = 'P0001';
        end;
        $f$`);
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, {
          sub: musaUser.id,
          role: "authenticated",
          app_metadata: { login: "worker" },
        }),
      ]);
      await db.query("set local role authenticated");
      expect(await code(ESTIMATE, [owner.orgId])).toBe("P0001");
      expect(await setting()).toBe("");
      expect(
        await code("select private.payroll_run_inputs($1, $2, $3, null)", [
          owner.orgId,
          period.start,
          [musa.workerId],
        ]),
      ).toBe("42501");
    } finally {
      await db.query("rollback");
    }
  });

  it("(c) a worker in two companies gets each company's own record", async () => {
    await asWorker(both.id, async () => {
      const first = (await db.query<{ r: { worker_id: string } }>(ESTIMATE, [owner.orgId])).rows[0]!
        .r;
      const second = (await db.query<{ r: { worker_id: string } }>(ESTIMATE, [other.orgId]))
        .rows[0]!.r;
      expect(second.worker_id).toBe(otherMusa.workerId);
      expect(first.worker_id).not.toBe(otherMusa.workerId);
      expect(JSON.stringify(first)).not.toContain(otherMusa.workerId);
    });
  });

  it("(d) a manager who is also a worker gets only their own record", async () => {
    await asWorker(managerWorker.id, async () => {
      const r = (
        await db.query<{ r: { worker_id: string; inputs: { workers: { worker_id: string }[] } } }>(
          ESTIMATE,
          [owner.orgId],
        )
      ).rows[0]!.r;
      expect(r.worker_id).toBe(mw.workerId);
      expect(r.inputs.workers.map((w) => w.worker_id)).toEqual([mw.workerId]);
    });
  });

  it("(e) a company where the caller is only a manager is refused", async () => {
    await asWorker(managerWorker.id, async () => {
      expect(await code(ESTIMATE, [managerOnly.orgId])).toBe("42501");
    });
  });

  it("each of the run's four reads calls the two-argument gate once, the old one never", async () => {
    const { rows } = await db.query<{ proname: string; n: number; old: number }>(`
      select p.proname,
        (length(p.prosrc) - length(replace(p.prosrc,
          'perform private.require_payroll_reader(p_organisation_id, p_worker_ids);', '')))
          / length('perform private.require_payroll_reader(p_organisation_id, p_worker_ids);') as n,
        (length(p.prosrc) - length(replace(p.prosrc,
          'perform private.require_payroll_reader(p_organisation_id);', '')))
          / length('perform private.require_payroll_reader(p_organisation_id);') as old
      from pg_proc p
      where p.pronamespace = 'private'::regnamespace
        and p.proname in ('payroll_run_inputs', 'payroll_rotation_days',
          'payroll_leave_corrections', 'payroll_tax_context')
      order by p.proname`);
    expect(rows).toEqual([
      { proname: "payroll_leave_corrections", n: 1, old: 0 },
      { proname: "payroll_rotation_days", n: 1, old: 0 },
      { proname: "payroll_run_inputs", n: 1, old: 0 },
      { proname: "payroll_tax_context", n: 1, old: 0 },
    ]);
  });

  it("fails closed: a read that goes back to the one-argument gate refuses the estimate", async () => {
    await db.query("begin");
    try {
      // Only inside this transaction: the tax read as a later migration might restate it, with
      // the one-argument gate.
      await db.query(`
        do $d$
        begin
          execute replace(
            pg_get_functiondef('private.payroll_tax_context(uuid, date, uuid[])'::regprocedure),
            'perform private.require_payroll_reader(p_organisation_id, p_worker_ids);',
            'perform private.require_payroll_reader(p_organisation_id);'
          );
        end;
        $d$`);
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, {
          sub: musaUser.id,
          role: "authenticated",
          app_metadata: { login: "worker" },
        }),
      ]);
      await db.query("set local role authenticated");
      expect(await code(ESTIMATE, [owner.orgId])).toBe("42501");
      expect(await setting()).toBe("");
    } finally {
      await db.query("rollback");
    }
  });

  it("limits each person to 10 estimates a minute (security re-review L-6)", async () => {
    await db.query("begin");
    try {
      await db.query("delete from private.pay_estimate_attempts where user_id = $1", [musaUser.id]);
      await db.query(
        "insert into private.pay_estimate_attempts (user_id) select $1 from generate_series(1, 9)",
        [musaUser.id],
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, {
          sub: musaUser.id,
          role: "authenticated",
          app_metadata: { login: "worker" },
        }),
      ]);
      await db.query("set local role authenticated");
      expect(await code(ESTIMATE, [owner.orgId])).toBeNull();
      expect(await code(ESTIMATE, [owner.orgId])).toBe("MLPE1");
    } finally {
      await db.query("rollback");
    }
  });
});

describe("the worker app notice (security review M2)", () => {
  const read = (client: Client, version: string = APP_NOTICE.version, orgId = owner.orgId) =>
    client.rpc("record_app_notice_reading", {
      p_organisation_id: orgId,
      p_notice_version: version,
    });

  it("records the worker's acknowledgement once, with its version and time", async () => {
    const first = await read(graceUser.client);
    expect(first.error).toBeNull();
    const again = await read(graceUser.client);
    expect(again.data).toBe(first.data);
    const { rows } = await db.query<{ kind: string; notice_version: string; open: boolean }>(
      `select kind, notice_version, withdrawn_at is null as open, accepted_at is not null as at
       from public.worker_consents where worker_id = $1 and kind = 'app_notice'`,
      [grace.workerId],
    );
    expect(rows).toEqual([
      { kind: "app_notice", notice_version: APP_NOTICE.version, open: true, at: true },
    ]);
    // Her own reading only: Musa reads none of hers.
    const seen = await musaUser.client
      .from("worker_consents")
      .select("id")
      .eq("worker_id", grace.workerId);
    expect(seen.data).toEqual([]);
  });

  it("is a notice, not consent: never agreed to or withdrawn, and only known versions", async () => {
    expect((await read(graceUser.client, "9.9")).error?.code).toBe("MLCN3");
    const agreed = await graceUser.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "app_notice",
      p_notice_version: APP_NOTICE.version,
    });
    expect(agreed.error?.code).toBe("MLCN3");
    const withdrawn = await graceUser.client.rpc("withdraw_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "app_notice",
    });
    expect(withdrawn.error?.code).toBe("MLCN3");
  });

  it("only a worker records one, in their own company", async () => {
    expect((await read(hr.client)).error?.code).toBe("MLCN1");
    expect((await read(graceUser.client, APP_NOTICE.version, outsider.orgId)).error?.code).toBe(
      "MLCN1",
    );
    expect((await read(anonClient())).error).not.toBeNull();
  });
});
