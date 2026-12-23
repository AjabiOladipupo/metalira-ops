/**
 * The Timesheets reads for a big company (docs/PHASE_4.md "Reading a big period", migration
 * 20270110120000): whose days someone may decide is asked once a read, never once a day.
 * - private.timesheet_decidable_worker_ids names exactly the people private.timesheet_can_decide says
 *   yes to, for every role, custom roles, linked managers and supervisors. Change the two together.
 * - Both reads give the same rows and columns, in the same order, as when each day was asked.
 * - The session is checked a handful of times however many days there are (counts, not seconds).
 * - "Export all" is the list its filters show, past the first 200 days.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { addDays, lagosToday } from "@/lib/dates";
import type { Role } from "@/lib/roles";
import { exportTimesheetsSpec } from "@/server/exports/specs";
import { runMutation } from "@/server/identity/mutate";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const DAY = addDays(lagosToday(), -3);
const FROM = addDays(DAY, -9);

let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
/** Everyone who asks, by what they are. */
const who: Record<string, TestUser> = {};
/** Records in the company, by name. */
const W: Record<string, string> = {};

async function aside(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addWorker(name: string, set: Record<string, string | null> = {}, orgId?: string) {
  const id = randomUUID();
  await db.query(
    `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, line_manager_membership_id, line_manager_worker_id)
     values ($1, $2, $3, $4, 'Speed', 'permanent', '2025-01-06', $5, $6)`,
    [
      id,
      orgId ?? owner.orgId,
      `TS-${id.slice(0, 8)}`,
      name,
      set.membership ?? null,
      set.worker ?? null,
    ],
  );
  W[name] = id;
  return id;
}

/** Ten days each: pending, clean and flagged, approved, rejected, disputed, corrected. */
async function addDaysFor(workerId: string, orgId: string, n = 10) {
  await db.query(
    `with sheet as (
       insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
       select $1, $2, p, private.timesheet_period_end(p)
       from private.timesheet_period_start($3::date, 20) p returning id
     ), made as (
       insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
         no_shift_punch_id, scheduled_minutes, worked_minutes, exceptions, needs_review, status, decided_at)
       select $1, sheet.id, $2, $3::date - (g % 10), gen_random_uuid(), 720, 720 - g % 5,
         case when g % 3 = 0 then array['late'] else '{}'::text[] end, g % 7 = 0,
         (array['pending', 'approved', 'rejected', 'disputed', 'pending'])[1 + g % 5],
         case when g % 5 in (1, 2) then now() end
       from sheet, generate_series(0, $4::int - 1) g
       returning id, organisation_id, worker_id, status, work_date
     ), decided as (
       insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision, reason,
         actor_id, scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes)
       select organisation_id, id, worker_id, status, 'Seen at the gate', gen_random_uuid(), 720, 720, 0, 0, 0
       from made where status <> 'pending'
     )
     insert into public.timesheet_corrections (organisation_id, line_id, worker_id, kind, minutes, reason, actor_id)
     select organisation_id, id, worker_id, 'set_minutes', 700, 'Gate book', gen_random_uuid()
     from made where work_date = $3::date`,
    [orgId, workerId, DAY, n],
  );
}

const sessionChecks = async () =>
  Number(
    (
      await db.query<{ n: string }>(
        "select coalesce(pg_stat_get_xact_function_calls('private.session_trusted()'::regprocedure), 0) as n",
      )
    ).rows[0]!.n,
  );

/** Runs `sql` with this person's sign-in, as `role`, and rolls back. */
async function as<T extends pg.QueryResultRow>(
  user: TestUser | null,
  sql: string,
  params: unknown[],
  role: "authenticated" | "postgres" = "authenticated",
  first?: string,
): Promise<{ rows: T[]; trusted: number }> {
  await db.query("begin");
  try {
    await db.query("set local track_functions = 'all'");
    if (first) await db.query(first);
    if (user) {
      const { data } = await user.client.auth.getSession();
      const claims = JSON.parse(
        Buffer.from(data.session!.access_token.split(".")[1]!, "base64url").toString("utf8"),
      ) as Record<string, unknown>;
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, claims),
      ]);
    }
    const asked = await sessionChecks();
    if (role === "authenticated") await db.query("set local role authenticated");
    const { rows } = await db.query<T>(sql, params);
    await db.query("reset role");
    // The counter runs on across this connection's transactions, so it is the difference that counts.
    return { rows, trusted: (await sessionChecks()) - asked };
  } finally {
    await db.query("rollback");
  }
}

beforeAll(async () => {
  const admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tsr-owner", "Read Speed Org");
  other = await createTenantUser("tsr-other", "Other Read Org");
  who.owner = owner;
  who.stranger = other;
  const member: Record<string, string> = {};
  for (const [name, role] of [
    ["superAdmin", "super_admin"],
    ["admin", "admin"],
    ["hr", "hr"],
    ["ops", "ops_manager"],
    ["line", "line_manager"],
    ["finance", "finance"],
    ["financeLead", "finance"],
    ["hrLead", "hr"],
    ["linkedOps", "ops_manager"],
    ["linkedLine", "line_manager"],
    ["unlinkedOps", "ops_manager"],
  ] as const) {
    who[name] = await createTestUser(`tsr-${name}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: who[name]!.id,
      role,
    });
    expect(error, name).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, who[name]!.id],
    );
    member[name] = rows[0]!.id;
  }
  // Custom roles: Ops with People hidden, HR showing Timesheets only, and Ops hiding Timesheets.
  for (const [name, pack, areas] of [
    ["customOps", "ops_manager", ["timesheets", "roster"]],
    ["customHr", "hr", ["timesheets"]],
    ["hidesTimesheets", "ops_manager", ["roster", "people"]],
  ] as const) {
    who[name] = await createTestUser(`tsr-${name}`);
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Speed ${name}`,
      p_packs: [pack],
      p_areas: [...areas],
    });
    expect(role.error).toBeNull();
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: who[name]!.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    const joined = await who[name]!.client.rpc("accept_membership_invite", {
      p_token: invite.data!,
    });
    expect(joined.error).toBeNull();
  }
  for (const name of ["supervisor", "endedSupervisor", "worker"])
    who[name] = await createTestUser(`tsr-${name}`);

  await aside(async () => {
    await addWorker("Nobody");
    await addWorker("Lines", { membership: member.line! });
    await addWorker("Finances", { membership: member.financeLead! });
    await addWorker("Hrs", { membership: member.hrLead! });
    // Managers' own records: linked now, linked once, and a line manager who has reportees.
    await addWorker("LinkedOps");
    await addWorker("UnlinkedOps", { membership: member.line! });
    await addWorker("LinkedLine", { membership: member.linkedLine! });
    await addWorker("LinkedLines", { membership: member.linkedLine! });
    await addWorker("Supervisor");
    await addWorker("Crew", { worker: W.Supervisor! });
    await addWorker("EndedSupervisor");
    await addWorker("EndedCrew", { worker: W.EndedSupervisor! });
    await addWorker("Worker");
    for (const [name, worker] of [
      ["supervisor", "Supervisor"],
      ["endedSupervisor", "EndedSupervisor"],
      ["worker", "Worker"],
    ] as const) {
      await db.query(
        `insert into public.memberships (organisation_id, user_id, role, worker_id, packs)
         values ($1, $2, 'worker', $3, array['worker']::public.membership_role[])`,
        [owner.orgId, who[name]!.id, W[worker]],
      );
    }
    // Left the company; the login is still there, as it is until someone signs it out.
    await db.query(
      "update public.workers set status = 'ended', end_date = $2::date - 30 where id = $1",
      [W.EndedSupervisor, DAY],
    );
    for (const [name, worker, status] of [
      ["linkedOps", "LinkedOps", "accepted"],
      ["linkedLine", "LinkedLine", "accepted"],
      ["unlinkedOps", "UnlinkedOps", "unlinked"],
    ] as const) {
      const link = randomUUID();
      await db.query(
        `insert into public.manager_clock_links (id, organisation_id, worker_id, membership_id, manager_user_id, requested_by, expires_at)
         values ($1, $2, $3, $4, $5, $6, now() + interval '7 days')`,
        [link, owner.orgId, W[worker], member[name], who[name]!.id, owner.id],
      );
      await db.query(
        "update public.manager_clock_links set status = 'accepted', accepted_at = now() where id = $1",
        [link],
      );
      if (status === "unlinked") {
        await db.query(
          "update public.manager_clock_links set status = 'unlinked', closed_at = now(), closed_by = $2 where id = $1",
          [link, owner.id],
        );
      }
      if (status === "accepted") {
        await db.query("update public.memberships set worker_id = $2 where id = $1", [
          member[name],
          W[worker],
        ]);
      }
    }
    for (const id of Object.values(W)) await addDaysFor(id, owner.orgId);
    const theirs = await addWorker("Elsewhere", {}, other.orgId);
    await addDaysFor(theirs, other.orgId);
    delete W.Elsewhere;
  });
  // One login in two companies: a line manager here, the operations manager there.
  for (const [orgId, role] of [
    [owner.orgId, "line_manager"],
    [other.orgId, "ops_manager"],
  ] as const) {
    who.twoCompanies ??= await createTestUser("tsr-two");
    const { error } = await insertMembership(admin, {
      organisation_id: orgId,
      user_id: who.twoCompanies.id,
      role,
    });
    expect(error, role).toBeNull();
  }
  // A paid cycle over the first of the days, so some approved days can't be reopened.
  const rules = await db.query<{ id: string }>(
    "select private.ensure_tax_rule_set_core($1)::text as id",
    [owner.orgId],
  );
  await db.query("begin");
  try {
    const { rows } = await db.query<{ name: string; how: string }>(
      `select tgname as name, tgenabled as how from pg_trigger
       where tgrelid = 'public.payroll_runs'::regclass and not tgisinternal and tgenabled <> 'D'`,
    );
    await db.query("alter table public.payroll_runs disable trigger user");
    await db.query(
      `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end,
         pay_date, rule_set_id, prepared_by, inputs_sha256, calculated_at, calculated_by, submitted_at, submitted_by, approved_at, approved_by, released_at, released_by)
       values ($1, 'regular', 'released', $2, $3, $3, $4, $5, repeat('a', 64), now(), $5, now(), $5, now(), $6, now(), $6)`,
      [owner.orgId, addDays(DAY, -35), addDays(DAY, -5), rules.rows[0]!.id, who.hr!.id, owner.id],
    );
    for (const { name, how } of rows) {
      await db.query(
        `alter table public.payroll_runs enable ${how === "A" ? "always " : ""}trigger ${name}`,
      );
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
});

afterAll(async () => {
  await db?.end();
});

/** Whose days each may decide: the rule in words, so a change to both functions shows here. */
const DECIDES: Record<string, string[] | "all but" | string> = {
  finance: [],
  hr: [],
  customHr: [],
  worker: [],
  stranger: [],
  line: ["Lines", "UnlinkedOps"],
  financeLead: ["Finances"],
  hrLead: ["Hrs"],
  linkedLine: ["LinkedLines"],
  supervisor: ["Crew"],
  endedSupervisor: [],
  twoCompanies: [],
};

describe("whose days someone may decide", () => {
  it("is the same for everyone at once as one by one, for every role", async () => {
    for (const [name, user] of [...Object.entries(who), ["signedOut", null] as const]) {
      const { rows } = await as<{ id: string; one: boolean; all: boolean }>(
        user,
        `select w.id::text, private.timesheet_can_decide($1, w.id) as one,
           w.id in (select private.timesheet_decidable_worker_ids($1)) as all
         from public.workers w where w.organisation_id = $1`,
        [owner.orgId],
        "postgres",
      );
      expect(rows, name).toHaveLength(Object.keys(W).length);
      for (const row of rows) expect(row.all, `${name} ${row.id}`).toBe(row.one);
      const named = Object.keys(W)
        .filter((k) => rows.find((r) => r.id === W[k])!.all)
        .sort();
      const own = { linkedOps: "LinkedOps", unlinkedOps: "UnlinkedOps" }[name];
      const expected =
        name === "signedOut" ? [] : (DECIDES[name] ?? Object.keys(W).filter((k) => k !== own));
      expect(named, name).toEqual([...expected].sort());
    }
  });

  it("is the same with Shifts off, once signed out everywhere, and in the other of two companies", async () => {
    const ask = async (user: TestUser, orgId: string, first?: string) => {
      const { rows } = await as<{ one: boolean; all: boolean }>(
        user,
        `select private.timesheet_can_decide($1, w.id) as one,
           w.id in (select private.timesheet_decidable_worker_ids($1)) as all
         from public.workers w where w.organisation_id = $1`,
        [orgId],
        "postgres",
        first,
      );
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) expect(row.all).toBe(row.one);
      return rows.filter((r) => r.all).length;
    };
    const off = `update public.organisations set shifts_enabled = false where id = '${owner.orgId}'`;
    for (const [name, user] of Object.entries(who)) {
      const on = await ask(user, owner.orgId);
      // Only a supervisor's answer hangs on the switch here; the reads refuse everyone (below).
      expect(await ask(user, owner.orgId, off), name).toBe(name === "supervisor" ? 0 : on);
      const revoked = `delete from auth.sessions where user_id = '${user.id}'`;
      expect(await ask(user, owner.orgId, revoked), name).toBe(0);
    }
    expect(await ask(who.twoCompanies!, owner.orgId)).toBe(0);
    expect(await ask(who.twoCompanies!, other.orgId)).toBe(1);
  }, 60_000);

  it("names nobody of another company, whoever asks, and nobody may ask it directly", async () => {
    const { rows } = await as<{ id: string }>(
      owner,
      "select private.timesheet_decidable_worker_ids($1) as id",
      [other.orgId],
      "postgres",
    );
    expect(rows).toEqual([]);
    const { rows: may } = await db.query(
      `select r from unnest(array['anon', 'authenticated', 'service_role']) r
       where has_function_privilege(r, 'private.timesheet_decidable_worker_ids(uuid)', 'execute')`,
    );
    expect(may).toEqual([]);
  });
});

/** The function's text with each day asked again, under another name. */
async function before(name: string, args: string, parts: [now: string, was: string][]) {
  const { rows } = await db.query<{ def: string }>(
    "select pg_get_functiondef($1::regprocedure) as def",
    [`private.${name}(${args})`],
  );
  let def = rows[0]!.def.replace(`private.${name}(`, `private.${name}_before(`);
  for (const [now, was] of parts) {
    expect(def.split(now), now).toHaveLength(2);
    def = def.replace(now, () => was);
  }
  return `${def}; grant execute on function private.${name}_before(${args}) to authenticated`;
}

describe("the reads", () => {
  it("give every role the same days, columns and order as asking for each day", async () => {
    const old = await before("timesheet_review_days", "uuid, date, date", [
      [
        "      l.worker_id in (select dc.worker_id from decides dc),\n",
        "      private.timesheet_can_decide(p_organisation_id, l.worker_id),\n",
      ],
      [
        "v_reopen and l.worker_id in (select dc.worker_id from decides dc)\n",
        "v_reopen and private.timesheet_can_decide(p_organisation_id, l.worker_id)\n",
      ],
    ]);
    const seen: Record<string, number> = {};
    for (const [name, user] of Object.entries(who)) {
      const read = async (fn: string) => {
        try {
          const { rows } = await as<{ t: string; reopen: boolean }>(
            user,
            `select t::text as t, can_reopen as reopen from private.${fn}($1, $2, $3) t`,
            [owner.orgId, FROM, DAY],
            "authenticated",
            old,
          );
          return rows;
        } catch (error) {
          return (error as { code?: string }).code;
        }
      };
      const now = await read("timesheet_review_days");
      expect(now, name).toEqual(await read("timesheet_review_days_before"));
      seen[name] = Array.isArray(now) ? now.length : -1;
      if (name === "owner" && Array.isArray(now)) {
        // Approved days in and out of the paid cycle: the comparison covers both answers.
        expect(new Set(now.map((r) => r.reopen)).size).toBe(2);
      }
    }
    const all = Object.keys(W).length * 10;
    expect(seen).toMatchObject({
      owner: all,
      admin: all,
      hr: all,
      ops: all,
      superAdmin: all,
      customOps: all,
      customHr: all,
      linkedOps: all,
      line: 20,
      financeLead: 10,
      linkedLine: 20,
      finance: -1,
      worker: -1,
      supervisor: -1,
      endedSupervisor: -1,
      stranger: -1,
    });
  });

  it("give a supervisor and a line manager the same My team days", async () => {
    const old = await before("crew_timesheet_days", "uuid", [
      [
        "l.worker_id in (select dc.worker_id from decides dc)",
        "private.timesheet_can_decide(p_organisation_id, l.worker_id)",
      ],
    ]);
    for (const [name, count] of [
      ["supervisor", 6],
      ["line", 12],
      ["linkedLine", 6],
      ["worker", 0],
    ] as const) {
      const read = async (fn: string) =>
        (
          await as<{ t: string }>(
            who[name]!,
            `select t::text as t from private.${fn}($1) t`,
            [owner.orgId],
            "authenticated",
            old,
          )
        ).rows;
      const now = await read("crew_timesheet_days");
      expect(now, name).toEqual(await read("crew_timesheet_days_before"));
      expect(now, name).toHaveLength(count);
    }
  });

  it("check the session a handful of times, for 10 days as for 1,000", async () => {
    const busy = await createTenantUser("tsr-busy", "Busy Read Org");
    who.busyHr = await createTestUser("tsr-busy-hr");
    const hr = await insertMembership(adminClient(), {
      organisation_id: busy.orgId,
      user_id: who.busyHr.id,
      role: "hr",
    });
    expect(hr.error).toBeNull();
    await aside(async () => {
      for (let i = 0; i < 20; i += 1) {
        const id = await addWorker(`Busy${i}`, {}, busy.orgId);
        delete W[`Busy${i}`];
        await addDaysFor(id, busy.orgId, 50);
      }
    });
    for (const user of [busy, who.busyHr]) {
      const calls: number[] = [];
      for (const [from, days] of [
        [DAY, 100],
        [FROM, 1000],
      ] as const) {
        const { rows, trusted } = await as<{ n: string }>(
          user,
          "select count(*) as n from public.timesheet_review_days($1, $2, $3)",
          [busy.orgId, from, DAY],
        );
        expect(Number(rows[0]!.n)).toBe(days);
        calls.push(trusted);
      }
      expect(calls[0]).toBeGreaterThan(0);
      // Ten times the days, not one more check.
      expect(calls[1]).toBe(calls[0]);
      expect(calls[1]).toBeLessThan(40);
    }
    delete who.busyHr;
  }, 60_000);
});

describe("Export all", () => {
  it("holds every day the filters show, past the first 200, and only those the person reads", async () => {
    const big = await createTenantUser("tsr-export", "Export Read Org");
    await aside(async () => {
      for (const name of ["Ada", "Bola"]) {
        const id = await addWorker(name, {}, big.orgId);
        delete W[name];
        await addDaysFor(id, big.orgId, 150);
      }
    });
    const run = (user: TestUser, orgId: string, data: object) =>
      exportTimesheetsSpec.run({
        supabase: user.client,
        organisationId: orgId,
        userId: user.id,
        role: "owner",
        access: accessFromRole("owner"),
        data: { list: "timesheets", period: DAY, ...data } as never,
      } as never);
    const list = await big.client.rpc("timesheet_review_days", {
      p_organisation_id: big.orgId,
      p_from: addDays(DAY, -31),
      p_to: addDays(DAY, 31),
    });
    expect(list.data).toHaveLength(300);
    const { data: org } = await adminClient()
      .from("organisations")
      .select("pay_cycle_start_day")
      .eq("id", big.orgId)
      .single();
    const { periodFor } = await import("@/lib/timesheets/minutes");
    const period = periodFor(DAY, org!.pay_cycle_start_day);
    const inPeriod = list.data!.filter(
      (d) => d.work_date >= period.start && d.work_date <= period.end,
    );
    const everyone = await run(big, big.orgId, { all: true, filters: "" });
    expect(everyone.count).toBe(inPeriod.length);
    const some = await run(big, big.orgId, {
      all: true,
      filters: `q=Ada&day=pending&from=${DAY}&to=${DAY}`,
    });
    expect(some.count).toBe(
      inPeriod.filter(
        (d) => d.worker_name === "Ada Speed" && d.status === "pending" && d.work_date === DAY,
      ).length,
    );
    expect(some.csv).not.toContain("Bola");
    await expect(run(big, big.orgId, { all: true, filters: "q=Nobody+here" })).rejects.toThrow(
      "Nothing to export.",
    );
    await expect(run(who.line!, big.orgId, { all: true, filters: "" })).rejects.toThrow();
  }, 60_000);

  it("refuses a finance user who line-manages, and logs one row holding only the count", async () => {
    const asked = { list: "timesheets", period: DAY, all: true, filters: "" };
    const logged = async () =>
      (
        await db.query<Record<string, unknown>>(
          `select actor_id::text, entity, entity_id, before, after, reason from public.audit_log
           where organisation_id = $1 and action = 'timesheets.exported'`,
          [owner.orgId],
        )
      ).rows;
    const call = (user: TestUser, role: Role, input: object = asked) =>
      runMutation(
        { supabase: user.client, organisationId: owner.orgId, userId: user.id, role },
        exportTimesheetsSpec,
        input,
      );
    await expect(call(who.financeLead!, "finance")).rejects.toMatchObject({ code: "forbidden" });
    await expect(call(owner, "owner", { ...asked, filters: "q=Nobody+here" })).rejects.toThrow(
      "Nothing to export.",
    );
    expect(await logged()).toEqual([]);

    const file = await call(owner, "owner");
    expect(file.count).toBeGreaterThan(0);
    const rows = await logged();
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      actor_id: owner.id,
      entity: "timesheet_lines",
      entity_id: null,
      before: null,
      after: { count: file.count },
      reason: null,
    });
    expect(Object.keys(rows[0]!.after as object)).toEqual(["count"]);
  }, 60_000);
});
