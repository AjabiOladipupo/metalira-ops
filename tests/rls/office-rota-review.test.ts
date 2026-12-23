/**
 * Slice 12.7, the security and money reviews: nobody changes their own pay through the rota or
 * their own place, only those a change really reaches are kept from approving, an approval refuses
 * figures older than a shift, and a gap in the rota can be put right after its days have passed.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { loadRotaEditors, loadRotaOffices } from "@/server/payroll/office-pay";
import { loadRotaPayExceptions } from "@/server/payroll/rota-pay-exception";

import {
  admin,
  approve,
  assistant,
  based,
  closeRotaPay,
  code,
  company,
  create,
  current,
  db,
  gross,
  last,
  months,
  next,
  office,
  openRotaPay,
  raw,
  read,
  recalculate,
  set,
  submit,
  tueSat,
  withCard,
  withoutShift,
  work,
  type Co,
  type Role,
} from "./helpers/rota-pay";
import { addPayrollWorker } from "./helpers/payroll";
import { createTestUser, insertMembership, pgClient, type TestUser } from "./helpers/supabase";
import { checkInputsForApproval } from "@/server/payroll/run";

beforeAll(openRotaPay);
afterAll(closeRotaPay);

const OWN = "MLPOW";
const MOVED = "MLOR7";
const wait = () => new Promise((done) => setTimeout(done, 10_500));

async function member(co: Co, role: Role): Promise<TestUser> {
  const user = await createTestUser(`orr-${role}`);
  const made = await insertMembership(admin, {
    organisation_id: co.owner.orgId,
    user_id: user.id,
    role,
  });
  expect(made.error).toBeNull();
  return user;
}

/** Makes an employee record the login's own, as an accepted link does. */
const ownRecord = (co: Co, user: TestUser, workerId: string) =>
  raw(async () => {
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id,
         manager_user_id, status, requested_by, requested_at, expires_at)
       select m.organisation_id, $1, m.id, m.user_id, 'pending', m.user_id, now(),
         now() + interval '7 days'
       from public.memberships m where m.organisation_id = $2 and m.user_id = $3`,
      [workerId, co.owner.orgId, user.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [workerId],
    );
    await db.query(
      "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
      [workerId, co.owner.orgId, user.id],
    );
  });

const assign = (co: Co, by: TestUser, workerId: string, date: string) =>
  by.client.rpc("assign_worker_to_shift", {
    p_organisation_id: co.owner.orgId,
    p_post_id: co.post,
    p_shift_date: date,
    p_worker_id: workerId,
  });
const map = (co: Co, by: TestUser, workerId: string, site: string | null) =>
  by.client.rpc("save_worker_mapping", {
    p_organisation_id: co.owner.orgId,
    p_worker_id: workerId,
    ...(site ? { p_site_id: site } : {}),
  });
const usual = (
  co: Co,
  by: TestUser,
  workerId: string,
  over: { yes?: boolean; start?: string; reason?: string; dry?: boolean; known?: boolean } = {},
) =>
  by.client.rpc("set_rota_pay_exception", {
    p_organisation_id: co.owner.orgId,
    p_worker_id: workerId,
    p_period_start: over.start ?? current.start,
    p_usual_days: over.yes ?? true,
    p_reason: over.reason ?? "Her shifts were never planned",
    p_dry_run: over.dry ?? false,
    p_no_approver_known: over.known ?? false,
  });

/** Every weekday from tomorrow needs one assistant, so a shift can be given. */
async function openPosts(co: Co) {
  await raw(async () => {
    await db.query(
      `insert into public.roster_requirements
         (organisation_id, post_id, site_id, days_of_week, start_time, end_time, required_count, effective_from)
       values ($1, $2, $3, array[1,2,3,4,5,6,7], '08:00', '16:00', 9, '2025-01-01')`,
      [co.owner.orgId, co.post, co.shop],
    );
  });
}

const authors = async (co: Co, runId: string) => {
  const { rows } = await db.query<{ a: string }>(
    `select distinct x::text as a from public.payroll_runs r,
       private.office_pay_authors(r.organisation_id, r.id, r.kind, r.period_start, r.period_end, null) x
     where r.id = $1`,
    [runId],
  );
  return rows.map((r) => r.a);
};
const flags = async (runId: string, workerId: string) => {
  const { data } = await admin
    .from("payroll_anomalies")
    .select("code, severity, detail")
    .eq("run_id", runId)
    .eq("worker_id", workerId)
    .like("code", "rota_%")
    .order("code");
  return data!;
};

describe("one's own shifts where the rota decides one's own pay (security M1)", () => {
  let co: Co;
  const day = () => addDays(next.start, 2);
  beforeAll(async () => {
    co = await company("own");
    await openPosts(co);
  });

  it.each(["owner", "admin", "ops_manager", "hr", "line_manager"] as const)(
    "a %s can't add, take off or copy their own",
    async (role) => {
      const user = role === "owner" ? co.owner : role === "hr" ? co.hr : await member(co, role);
      const own = await assistant(co, `Own ${role}`);
      // Before the place is on the rota their pay doesn't move with it: the roster's rules alone.
      await ownRecord(co, user, own);
      const mate = await assistant(co, `Mate ${role}`);
      await work(co, own, [next.start]);
      const rule = await set(
        co,
        role === "hr" ? co.owner.client : co.hr.client,
        "rota",
        next.start,
      );
      expect([null, "MLOR4", "MLOR5"]).toContain(code(rule));
      const added = await assign(co, user, own, day());
      expect(added.error).not.toBeNull();
      if (role !== "hr" && role !== "line_manager") {
        expect(code(added)).toBe(OWN);
        expect((await assign(co, user, mate, day())).error).toBeNull();
      }
      const { data: mine } = await admin
        .from("shift_assignments")
        .select("id")
        .eq("worker_id", own)
        .eq("status", "assigned");
      const removed = await user.client.rpc("remove_assignment", {
        p_organisation_id: co.owner.orgId,
        p_assignment_id: mine![0]!.id,
        p_reason: "Not coming in",
      });
      expect(removed.error).not.toBeNull();
      await user.client.rpc("copy_last_week", {
        p_organisation_id: co.owner.orgId,
        p_site_id: co.shop,
        p_week_start: addDays(monday(next.start), 7),
        p_dry_run: false,
      });
      const { data: after } = await admin
        .from("shift_assignments")
        .select("id")
        .eq("worker_id", own)
        .eq("status", "assigned");
      expect(after).toEqual(mine);
    },
    60_000,
  );

  it("a week either side of being based there counts too (security L2)", async () => {
    const boss = await member(co, "ops_manager");
    const own = await assistant(co, "Own week");
    const quiet = await office(co.owner.orgId, "Ajah office");
    await ownRecord(co, boss, own);
    const from = addDays(next.start, 20);
    const to = addDays(from, 5);
    // Based at the shop from `from` to `to` only; at the quiet office before and after.
    await based(co, own, quiet, "2025-02-03");
    await based(co, own, co.shop, from);
    await based(co, own, quiet, addDays(to, 1));
    const at = async (date: string) => {
      await db.query("begin");
      try {
        await db.query("set local session_replication_role = replica");
        const post = await db.query<{ id: string }>(
          `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date,
             starts_at, ends_at, required_count)
           values ($1, $2, null, $3, $4, $4::date + time '08:00', $4::date + time '16:00', 9)
           on conflict (post_id, shift_date) do update set required_count = 9 returning id`,
          [co.owner.orgId, co.post, co.shop, date],
        );
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: boss.id, role: "authenticated" }),
        ]);
        await db.query(
          `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
             worker_id, starts_at, ends_at, status)
           values ($1, $2, $3, $4, $5, $4::date + time '08:00', $4::date + time '16:00', 'assigned')`,
          [co.owner.orgId, post.rows[0]!.id, co.shop, date, own],
        );
        return null;
      } catch (e) {
        return (e as { code: string }).code;
      } finally {
        await db.query("rollback");
      }
    };
    expect(await at(addDays(from, -8))).toBeNull();
    expect(await at(addDays(from, -7))).toBe(OWN);
    expect(await at(from)).toBe(OWN);
    expect(await at(addDays(to, 7))).toBe(OWN);
    expect(await at(addDays(to, 8))).toBeNull();
  });

  it("whatever writes the row: gap filling and rotations go through the same table", async () => {
    const boss = await member(co, "ops_manager");
    const own = await assistant(co, "Own row");
    await work(co, own, [next.start]);
    await ownRecord(co, boss, own);
    const as = async (sql: string) => {
      await db.query("begin");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [
          JSON.stringify({ sub: boss.id, role: "authenticated" }),
        ]);
        await db.query(sql, [own]);
        return null;
      } catch (e) {
        return (e as { code: string }).code;
      } finally {
        await db.query("rollback");
      }
    };
    expect(
      await as(
        "update public.shift_assignments set status = 'removed', removed_at = now(), removed_reason = 'other' where worker_id = $1",
      ),
    ).toBe(OWN);
  });
});

function monday(d: string): string {
  const n = (new Date(`${d}T00:00:00Z`).getUTCDay() + 6) % 7;
  return addDays(d, -n);
}

describe("one's own place (security M2)", () => {
  it("can't be moved on or off the rota by oneself, in one step or three", async () => {
    const co = await company("place");
    const boss = await member(co, "admin");
    const own = await assistant(co, "Own place");
    const mate = await assistant(co, "Mate place");
    const quiet = await office(co.owner.orgId, "Yaba office");
    const quiet2 = await office(co.owner.orgId, "Lekki office");
    await ownRecord(co, boss, own);
    expect((await set(co, co.owner.client, "rota", current.start)).error).toBeNull();

    expect(code(await map(co, boss, own, quiet))).toBe(MOVED);
    expect(code(await map(co, boss, own, null))).toBe(MOVED);
    // Someone else moves them off; now they can't bring themselves back, but another quiet place is fine.
    expect((await map(co, co.owner, own, quiet)).error).toBeNull();
    expect((await map(co, boss, own, quiet2)).error).toBeNull();
    expect(code(await map(co, boss, own, co.shop))).toBe(MOVED);
    // Unmap, set the rule there, map again: the last step is the one refused.
    expect((await map(co, boss, own, null)).error).toBeNull();
    expect((await set(co, co.hr.client, "rota", current.start, { site: quiet })).error).toBeNull();
    expect(code(await map(co, boss, own, quiet))).toBe(MOVED);
    // In bulk: their own row is the one refused, and nothing of the rest is a way round it.
    const bulk = await boss.client.rpc("bulk_map_workers", {
      p_organisation_id: co.owner.orgId,
      p_worker_ids: [own, mate],
      p_site_id: quiet,
      p_mode: "replace",
      p_dry_run: false,
    } as never);
    const at = await admin
      .from("worker_assignments")
      .select("site_id")
      .eq("worker_id", own)
      .is("effective_to", null)
      .maybeSingle();
    expect(at.data?.site_id ?? null).not.toBe(quiet);
    expect(JSON.stringify(bulk)).toMatch(/MLOR7|own pay/);
  }, 60_000);
});

describe("who can't approve the run it changes (security L1, L2)", () => {
  it("only those whose rule differs from what the last approved run of that place followed", async () => {
    const co = await company("authors");
    const w = await assistant(co, "Amina");
    await work(co, w, [...tueSat(current), tueSat(next)[0]!]);
    const runId = await create(co, current.start);
    expect(await authors(co, runId)).toEqual([]);
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    expect(await authors(co, runId)).toEqual([co.hr.id]);
    // Put back before any run used it: nobody is kept out.
    expect((await set(co, co.hr.client, "usual", current.start)).error).toBeNull();
    expect(await authors(co, runId)).toEqual([]);
    expect((await set(co, co.owner.client, "rota", current.start)).error).toBeNull();
    expect(await authors(co, runId)).toEqual([co.owner.id]);
    // A place nobody this run pays is based at reaches nobody.
    const empty = await office(co.owner.orgId, "Empty office");
    expect((await set(co, co.hr.client, "rota", current.start, { site: empty })).error).toBeNull();
    expect(await authors(co, runId)).toEqual([co.owner.id]);
  }, 60_000);

  it("a later approved run with nobody based there doesn't clear them", async () => {
    const co = await company("later");
    const elsewhere = await office(co.owner.orgId, "Yaba office");
    const w = await assistant(co, "Bello");
    await based(co, w, elsewhere, "2025-01-20");
    // The rule was set for last cycle, whose run was approved with everyone at another place.
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
           effective_from, created_by, created_at) values ($1, $2, 1, 'rota', $3, $4, now() - interval '1 day')`,
        [co.owner.orgId, co.shop, last.start, co.hr.id],
      );
    });
    const old = await create(co, last.start);
    await submit(co, old);
    await wait();
    await approve(co, old);
    await based(co, w, co.shop, current.start);
    const runId = await create(co, current.start);
    expect(await authors(co, runId)).toEqual([co.hr.id]);
  }, 60_000);
});

describe("who changed shifts (security L3)", () => {
  it("is shown to whoever approves, and stops nobody", async () => {
    const co = await company("editors");
    const w = await assistant(co, "Chika");
    await work(co, w, [...tueSat(current), tueSat(next)[0]!]);
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    await raw(async () => {
      await db.query(
        "update public.shift_assignments set assigned_by = $1, assigned_at = now() - interval '1 day' where worker_id = $2",
        [co.owner.id, w],
      );
    });
    const runId = await create(co, current.start);
    await submit(co, runId);
    const seen = (by: TestUser) => loadRotaEditors(by.client, co.owner.orgId, runId, by.id);
    expect(await seen(co.owner)).toMatchObject([{ place: "Ikeja shop", you: true }]);
    expect(await seen(co.finance)).toMatchObject([{ place: "Ikeja shop", you: false }]);
    await wait();
    await approve(co, runId, co.owner, "owner");
  }, 60_000);
});

describe("figures older than a shift (security L4, money M1)", () => {
  it("an approval checked before another connection's shift or mapping commits is refused", async () => {
    const co = await company("race");
    const w = await assistant(co, "Dauda");
    await work(co, w, tueSat(current).slice(0, 12)); // the rota stops there
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    const runId = await create(co, current.start);
    await submit(co, runId);
    await wait();
    const { data: run } = await admin.from("payroll_runs").select("*").eq("id", runId).single();
    const other = await pgClient();
    try {
      // A shift after the last one planned: it moves where the rota ends.
      const day = tueSat(current)[13]!;
      await other.query("begin");
      await other.query("set local session_replication_role = replica");
      await other.query(
        `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, null, $3, $4, $4::date + time '08:00', $4::date + time '16:00', 9)
         on conflict (post_id, shift_date) do nothing`,
        [co.owner.orgId, co.post, co.shop, day],
      );
      await other.query(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status)
         select $1, s.id, $3, $4, $5, s.starts_at, s.ends_at, 'assigned'
         from public.shifts s where s.post_id = $2 and s.shift_date = $4`,
        [co.owner.orgId, co.post, co.shop, day, w],
      );
      // The approver's own check doesn't see it yet, so it passes.
      await checkInputsForApproval(co.finance.client, co.owner.orgId, asRun(run!), co.finance.id);
      await other.query("commit");
    } finally {
      await other.end();
    }
    const done = await co.finance.client.rpc("approve_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
    } as never);
    expect(code(done)).toBe("MLPRF");
  }, 60_000);

  it("a deleted mapping leaves its trace for the same check", async () => {
    const co = await company("gone-map");
    const w = await assistant(co, "Esther");
    await work(co, w, tueSat(current));
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    // Only a move still ahead can be deleted; it decided the cycle's days all the same.
    await based(co, w, co.shop, addDays(next.start, 5));
    await db.query(
      "delete from public.worker_assignments where worker_id = $1 and effective_from = $2",
      [w, addDays(next.start, 5)],
    );
    const { rows } = await db.query(
      "select 1 from private.office_mapping_deletes where worker_id = $1",
      [w],
    );
    expect(rows).toHaveLength(1);
  });
});

function asRun(r: Record<string, unknown>) {
  return {
    id: r.id,
    kind: r.kind,
    periodStart: r.period_start,
    periodEnd: r.period_end,
    payDate: r.pay_date,
    inputsSha256: r.inputs_sha256,
    status: r.status,
    offCycleReason: r.off_cycle_reason,
  } as never;
}

describe("the places a pay run lists (security L5)", () => {
  it("says none, not an error, before the migration is there", async () => {
    const missing = {
      from: () => ({
        select: () => ({
          eq: () => ({
            order: () => ({
              limit: async () => ({ data: null, error: { code: "PGRST205" } }),
            }),
          }),
        }),
      }),
    };
    expect(await loadRotaOffices(missing as never, randomUUID(), current)).toEqual([]);
  });
});

describe("a gap in the rota (money H3)", () => {
  let co: Co;
  let peace: string;
  let starts: string;
  let runId: string;
  const saturday = () =>
    tueSat(current)
      .filter((d) => new Date(d).getUTCDay() === 6)
      .at(-1)!;
  const weekdays = () => {
    const out: string[] = [];
    for (let d = current.start; d <= current.end; d = addDays(d, 1))
      if (![0, 6].includes(new Date(d).getUTCDay())) out.push(d);
    return out;
  };

  beforeAll(async () => {
    co = await company("gap");
    peace = await assistant(co, "Peace");
    starts = await assistant(co, "Rukayat");
    // Worked her weekdays with no shift behind them, and the one Saturday with one.
    await work(co, peace, [...weekdays(), saturday()]);
    await withoutShift(co, peace, weekdays());
    await work(co, starts, [tueSat(next)[0]!]);
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    runId = await create(co, current.start);
  }, 60_000);

  it("someone whose first shift is next cycle is on their usual days, with a warning", async () => {
    const w = (await read(co, current.start)).find((x) => x.worker_id === starts)!;
    expect(w.rota_days).toMatchObject([{ nothing_planned: true }]);
    expect(await gross(runId, starts)).toBe(12_000_000n);
    expect(await flags(runId, starts)).toMatchObject([
      { code: "rota_nothing_planned", severity: "warning" },
    ]);
  });

  it("is put right by the owner or HR with a reason, and shown", async () => {
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      expect(code(await usual(co, await member(co, role), peace))).toBe("42501");
    }
    expect(code(await usual(co, co.finance, peace))).toBe("42501");
    expect(code(await usual(co, { ...co.owner, client: await withCard(co.owner) }, peace))).toBe(
      "MLOR0",
    );
    // What the approver reads: no links, long numbers or hidden characters (second review, L3).
    for (const reason of [
      " ",
      "See www.example.com for why",
      "Her number is 08031234567",
      "Not plan\u200Bned in time",
      "Not \u202Eplanned",
    ]) {
      expect(code(await usual(co, co.hr, peace, { reason })), reason).toBe("MLNP2");
    }
    expect(code(await usual(co, co.hr, peace, { start: addDays(current.start, 1) }))).toBe("MLOR2");
    expect(code(await usual(co, co.hr, peace, { start: next.start }))).toBe("MLOR2");
    expect(code(await usual(co, co.hr, peace, { start: months(current.start, -2) }))).toBe("MLOR2");
    expect(code(await usual(co, co.hr, peace, { yes: false }))).toBe("MLOR4");

    const count = async () =>
      (await co.hr.client.from("rota_pay_exceptions").select("id")).data!.length;
    expect((await usual(co, co.owner, peace, { dry: true })).data).toMatchObject({
      before: false,
      no_approver: false,
    });
    expect(await count()).toBe(0);
    const before = await gross(runId, peace);
    expect((await usual(co, co.owner, peace)).error).toBeNull();
    expect(await count()).toBe(1);
    await recalculate(co, runId);
    expect(await gross(runId, peace)).toBeLessThanOrEqual(before);
    expect(await gross(runId, peace)).toBe(12_600_000n); // the salary and one Saturday
    expect(await flags(runId, peace)).toEqual([]);
    expect(
      await loadRotaPayExceptions(co.finance.client, co.owner.orgId, current.start),
    ).toMatchObject([{ workerId: peace, reason: "Her shifts were never planned" }]);
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id")
      .eq("organisation_id", co.owner.orgId)
      .eq("action", "rota_pay_exception.set");
    expect(audit).toEqual([{ actor_id: co.owner.id }]);
  }, 60_000);

  it("is undone by another row, kept as written", async () => {
    expect(
      (await usual(co, co.owner, peace, { yes: false, reason: "Her rota was right" })).error,
    ).toBeNull();
    expect(await authors(co, runId)).toEqual([co.hr.id]);
    expect((await usual(co, co.owner, peace)).error).toBeNull();
    expect((await authors(co, runId)).sort()).toEqual([co.hr.id, co.owner.id].sort());
    for (const sql of [
      "update public.rota_pay_exceptions set reason = 'x y z' where worker_id = $1",
      "delete from public.rota_pay_exceptions where worker_id = $1",
    ]) {
      await expect(db.query(sql, [peace])).rejects.toMatchObject({ code: "MLOR1" });
    }
    await expect(db.query("truncate public.rota_pay_exceptions")).rejects.toThrow();
  });

  it("whoever did it can't approve, someone else can, and then it is closed", async () => {
    await recalculate(co, runId);
    await submit(co, runId);
    expect(code(await usual(co, co.hr, peace, { yes: false }))).toBe("MLOR3");
    await wait();
    await expect(approve(co, runId, co.owner, "owner")).rejects.toThrow(
      "a different person must approve it",
    );
    await approve(co, runId);
    expect(code(await usual(co, co.hr, peace, { yes: false }))).toBe("MLOR3");
  }, 60_000);

  it("never for oneself", async () => {
    const own = await company("gap-own");
    const { workerId } = await addPayrollWorker(admin, own.owner.orgId, { first_name: "Own" });
    await based(own, workerId, own.shop);
    expect((await set(own, own.owner.client, "rota", current.start)).error).toBeNull();
    await ownRecord(own, own.hr, workerId);
    expect(code(await usual(own, own.hr, workerId))).toBe(OWN);
    expect((await usual(own, own.owner, workerId)).error).toBeNull();
  });
});

describe("who can't approve after usual days are set or taken back (second review, L1, L2)", () => {
  it("whoever takes back someone else's change, never their own, and the run says so", async () => {
    const co = await company("undo");
    const second = await member(co, "hr");
    const [theirs, own] = [await assistant(co, "Bisi"), await assistant(co, "Chidi")];
    for (const w of [theirs, own]) await work(co, w, [tueSat(current)[0]!]);
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    const runId = await create(co, current.start);

    expect((await usual(co, second, own)).error).toBeNull();
    expect((await usual(co, second, own, { yes: false })).error).toBeNull();
    expect(await authors(co, runId)).toEqual([co.hr.id]);

    expect((await usual(co, co.owner, theirs)).error).toBeNull();
    expect((await authors(co, runId)).sort()).toEqual([co.hr.id, co.owner.id].sort());
    expect(
      (await usual(co, second, theirs, { yes: false, reason: "Her rota was right" })).error,
    ).toBeNull();
    expect((await authors(co, runId)).sort()).toEqual([co.hr.id, second.id].sort());

    const shown = await loadRotaPayExceptions(co.finance.client, co.owner.orgId, current.start);
    expect(shown.find((e) => e.workerId === theirs)).toMatchObject({
      putBack: true,
      reason: "Her rota was right",
    });
  }, 60_000);

  it("whoever set it for an earlier cycle, on the run that pays those days late", async () => {
    const co = await company("late");
    const second = await member(co, "hr");
    const w = await assistant(co, "Dayo");
    const days = tueSat(last);
    await work(co, w, days);
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
           effective_from, created_by, created_at) values ($1, $2, 1, 'rota', $3, $4, now() - interval '1 day')`,
        [co.owner.orgId, co.shop, last.start, co.hr.id],
      );
    });
    expect((await usual(co, second, w, { start: last.start })).error).toBeNull();
    // No run approved yet: this cycle's run would be the first to pay by it.
    const early = await create(co, current.start);
    expect(await authors(co, early)).toContain(second.id);
    const paid = await create(co, last.start);
    await submit(co, paid);
    await wait();
    await approve(co, paid);

    // Seen by that run already, so nobody is kept from the next one for it.
    await recalculate(co, early);
    expect(await authors(co, early)).not.toContain(second.id);
    // Until a day of that cycle is approved late and this run pays it.
    const sunday = addDays(
      days.find((d) => new Date(d).getUTCDay() === 6)!,
      1,
    );
    await work(co, w, [sunday]);
    await recalculate(co, early);
    const { data: late } = await admin
      .from("payslip_sources")
      .select("from_date")
      .eq("run_id", early)
      .eq("worker_id", w)
      .lt("from_date", current.start);
    expect(late).toEqual([{ from_date: sunday }]);
    expect(await authors(co, early)).toContain(second.id);
  }, 90_000);
});

describe("why someone came off a shift (second review, L4)", () => {
  it("is never the mark approved leave leaves, however it is typed", async () => {
    const co = await company("mark");
    await openPosts(co);
    const w = await assistant(co, "Efe");
    const day = addDays(next.start, 2);
    expect((await assign(co, co.owner, w, day)).error).toBeNull();
    const { data } = await admin
      .from("shift_assignments")
      .select("id")
      .eq("worker_id", w)
      .eq("shift_date", day)
      .single();
    const off = (reason: string) =>
      co.owner.client.rpc("remove_assignment", {
        p_organisation_id: co.owner.orgId,
        p_assignment_id: data!.id,
        p_reason: reason,
      });
    for (const reason of ["on_leave", "  On_Leave ", "ON_LEAVE"]) {
      expect(code(await off(reason)), reason).toBe("MLRS0");
    }
    expect((await off("On leave from Monday")).error).toBeNull();
  });
});

describe("a cycle already approved (money M2)", () => {
  it("keeps the last shift its own run used, whatever is planned since", async () => {
    const co = await company("posted");
    const w = await assistant(co, "Femi");
    const early = tueSat(last).slice(0, 10);
    await work(co, w, early);
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
           effective_from, created_by, created_at) values ($1, $2, 1, 'rota', $3, $4, now() - interval '1 day')`,
        [co.owner.orgId, co.shop, last.start, co.hr.id],
      );
      await db.query(
        "update public.shift_assignments set assigned_at = now() - interval '1 day', created_at = now() - interval '1 day' where worker_id = $1",
        [w],
      );
    });
    const runId = await create(co, last.start);
    await submit(co, runId);
    await wait();
    await approve(co, runId);
    await work(co, w, tueSat(current)); // planned since
    const { rows } = await db.query<{ s: string; l: string }>(
      `select cycle_start::text as s, last_rostered::text as l
       from private.office_rota_days($1, array[$2]::uuid[], $3, $4) order by 1`,
      [co.owner.orgId, w, last.start, current.end],
    );
    expect(rows).toEqual([
      { s: last.start, l: early.at(-1) },
      { s: current.start, l: tueSat(current).at(-1) },
    ]);
  }, 60_000);
});

describe("reading it", () => {
  it("is for payroll roles of the company only", async () => {
    const co = await company("read");
    const w = await assistant(co, "Grace");
    expect((await set(co, co.hr.client, "rota", current.start)).error).toBeNull();
    expect((await usual(co, co.hr, w)).error).toBeNull();
    const seen = async (u: TestUser) =>
      (
        await u.client
          .from("rota_pay_exceptions")
          .select("id")
          .eq("organisation_id", co.owner.orgId)
      ).data?.length;
    expect(await Promise.all([co.owner, co.hr, co.finance].map(seen))).toEqual([1, 1, 1]);
    for (const role of ["ops_manager", "line_manager"] as const) {
      expect(await seen(await member(co, role))).toBe(0);
    }
    // The activity log keeps it the same way (12.8, L1): owners and super admins, never an admin.
    const logged = async (u: TestUser) =>
      (
        await u.client
          .from("audit_log")
          .select("id")
          .eq("organisation_id", co.owner.orgId)
          .eq("entity", "rota_pay_exceptions")
      ).data?.length;
    expect(await logged(co.owner)).toBe(1);
    expect(await logged(await member(co, "super_admin"))).toBe(1);
    const reader = await member(co, "admin");
    expect(await logged(reader)).toBe(0);
    const other = await reader.client
      .from("audit_log")
      .select("id")
      .eq("organisation_id", co.owner.orgId)
      .limit(1);
    expect(other.data).toHaveLength(1);
  });
});
