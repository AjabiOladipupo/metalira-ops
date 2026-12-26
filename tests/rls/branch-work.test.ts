/**
 * Slice 4.3c: what a manager limited to branches can do, and that none of it reaches another
 * branch's people: rota (see, add, take off, publish), today, hours, leave, choosing branches,
 * files and email.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

import { sendBranchLimitNotices } from "@/server/identity/owner-notices";

const addDays = (date: string, n: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());
/** A Monday at least a week ahead. */
const WEEK = addDays(TODAY, 14 - ((new Date(`${TODAY}T00:00:00Z`).getUTCDay() + 6) % 7));
const PAST = addDays(TODAY, -3);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let limited: TestUser;
let unlimited: TestUser;
let membershipId: string;
let ikeja: string;
let lekki: string;
let ikejaPost: string;
let lekkiPost: string;
/** Mapped to Ikeja. */
let amina: string;
/** Mapped to Lekki only. */
let bola: string;
/** The limited manager's own record, mapped to Ikeja. */
let self: string;
let leaveType: string;

async function site(name: string) {
  const { rows } = await db.query<{ id: string }>(
    "insert into public.sites (organisation_id, name, kind) values ($1, $2, 'office') returning id",
    [owner.orgId, name],
  );
  return rows[0]!.id;
}

async function post(siteId: string) {
  const { data, error } = await owner.client.rpc("add_office_post", {
    p_organisation_id: owner.orgId,
    p_site_id: siteId,
    p_name: "Desk",
    p_from: TODAY,
    p_days: [1, 2, 3, 4, 5, 6, 7],
    p_start: "08:00",
    p_end: "17:00",
    p_count: 3,
  });
  expect(error).toBeNull();
  return (data as { post_id: string }).post_id;
}

async function worker(first: string, siteId: string) {
  const id = randomUUID();
  const { error } = await owner.client.rpc("create_worker", {
    p_worker: {
      id,
      organisation_id: owner.orgId,
      staff_id: `BW-${first}`,
      first_name: first,
      last_name: "Worker",
      employment_type: "permanent",
      start_date: "2026-01-05",
    },
  });
  expect(error).toBeNull();
  await db.query(
    `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
     values ($1, $2, $3, $4)`,
    [owner.orgId, id, siteId, addDays(TODAY, -40)],
  );
  return id;
}

/** Seeds past facts with ordinary triggers off, as the other suites do. */
async function seedRaw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const result = await db.query<{ id: string }>(sql, params);
    await db.query("commit");
    return result.rows[0]?.id as string;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function workedDay(workerId: string, siteId: string, date: string, flags = "{no_shift}") {
  for (const [kind, hour] of [
    ["in", "08"],
    ["out", "16"],
  ]) {
    await seedRaw(
      `insert into public.punches (organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
         site_id, device_time, received_at, recorded_at, time_source, clock_drift_seconds, geofence_result,
         flags, payload_hash, created_at)
       values ($1, $2, $3, 'self', gen_random_uuid(), gen_random_uuid(), $4, $5, $5, $5, 'elapsed', 0,
         'inside', $6, md5(gen_random_uuid()::text), $5) returning id`,
      [owner.orgId, workerId, kind, siteId, `${date}T${hour}:00:00+01:00`, flags],
    );
  }
}

async function leave(workerId: string) {
  return seedRaw(
    `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
       start_date, end_date, days, status)
     values ($1, $2, $3, $4, $5::date, $5::date + 1, 2, 'pending_line_manager') returning id`,
    [owner.orgId, workerId, leaveType, Number(WEEK.slice(0, 4)), WEEK],
  );
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("bw-owner", "Branch Work Co");
  limited = await createTestUser("bw-limited");
  unlimited = await createTestUser("bw-ops");
  for (const user of [limited, unlimited]) {
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
  }
  membershipId = (
    await db.query<{ id: string }>("select id from public.memberships where user_id = $1", [
      limited.id,
    ])
  ).rows[0]!.id;
  ikeja = await site("Ikeja");
  lekki = await site("Lekki");
  ikejaPost = await post(ikeja);
  lekkiPost = await post(lekki);
  amina = await worker("Amina", ikeja);
  bola = await worker("Bola", lekki);
  self = await worker("Self", ikeja);
  await seedRaw("update public.memberships set worker_id = $2 where id = $1", [membershipId, self]);
  leaveType = await seedRaw(
    `insert into public.leave_types (organisation_id, code, name) values ($1, 'annual', 'Annual') returning id`,
    [owner.orgId],
  );
  const set = await owner.client.rpc("set_branch_limit", {
    p_organisation_id: owner.orgId,
    p_membership_id: membershipId,
    p_limited: true,
    p_site_ids: [ikeja],
  });
  expect(set.error).toBeNull();
}, 180_000);

afterAll(async () => {
  await db?.end();
});

const org = () => ({ p_organisation_id: owner.orgId });
const assign = (postId: string, workerId: string, date = WEEK) =>
  limited.client.rpc("branch_assign_shift", {
    ...org(),
    p_post_id: postId,
    p_shift_date: date,
    p_worker_id: workerId,
  });

describe("choosing branches", () => {
  const set = (as: Client, membership: string) =>
    as.rpc("set_branch_limit", {
      ...org(),
      p_membership_id: membership,
      p_limited: true,
      p_site_ids: [ikeja],
    });

  it("is for an owner or super admin, never oneself, a platform admin or through a manager", async () => {
    const theirs = (
      await db.query<{ id: string }>("select id from public.memberships where user_id = $1", [
        unlimited.id,
      ])
    ).rows[0]!.id;
    expect((await set(unlimited.client, theirs)).error?.code).toBe("42501");
    // The limited manager is stopped by the wall before anything.
    expect((await set(limited.client, theirs)).error?.code).toBe("MLBH1");
    await db.query("begin");
    await db.query("insert into private.platform_admins (user_id, role) values ($1, 'support')", [
      unlimited.id,
    ]);
    await db.query("commit");
    expect((await set(owner.client, theirs)).error).toMatchObject({ code: "MLBH8" });
    await db.query(
      "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where user_id = $1",
      [unlimited.id],
    );
  });
});

describe("rota", () => {
  it("adds only branch people to branch shifts, never themselves", async () => {
    expect((await assign(ikejaPost, amina)).error).toBeNull();
    expect((await assign(ikejaPost, bola)).error?.code).toBe("P0002");
    expect((await assign(lekkiPost, amina, addDays(WEEK, 1))).error?.code).toBe("P0002");
    expect((await assign(ikejaPost, self)).error?.code).toBe("42501");
  });

  it("shows another branch's person only as a number, and leaves them alone", async () => {
    const theirs = await owner.client.rpc("assign_worker_to_shift", {
      ...org(),
      p_post_id: ikejaPost,
      p_shift_date: WEEK,
      p_worker_id: bola,
    });
    expect(theirs.error).toBeNull();
    const rota = await limited.client.rpc("branch_rota", {
      ...org(),
      p_site_id: ikeja,
      p_week_start: WEEK,
    });
    expect(rota.error).toBeNull();
    expect(JSON.stringify(rota.data)).not.toContain(bola);
    expect(JSON.stringify(rota.data)).not.toContain("Bola");
    expect(JSON.stringify(rota.data)).toContain("Amina");
    const day = (rota.data as { slots: { date: string; others: number }[] }).slots.find(
      (s) => s.date === WEEK,
    );
    expect(day?.others).toBe(1);
    const lek = await limited.client.rpc("branch_rota", {
      ...org(),
      p_site_id: lekki,
      p_week_start: WEEK,
    });
    expect(lek.error?.code).toBe("P0002");
    const assignment = (theirs.data as { assignment_id: string }).assignment_id;
    const off = await limited.client.rpc("branch_remove_shift", {
      ...org(),
      p_assignment_id: assignment,
    });
    expect(off.error?.code).toBe("P0002");

    // A week with someone from outside is someone else's to publish.
    const publish = () =>
      limited.client.rpc("branch_publish_rota", { ...org(), p_site_id: ikeja, p_week_start: WEEK });
    expect((await publish()).error?.code).toBe("MLBH7");
    expect(
      (await owner.client.rpc("remove_assignment", { ...org(), p_assignment_id: assignment }))
        .error,
    ).toBeNull();
    const published = await publish();
    expect(published.error).toBeNull();
    expect(JSON.stringify(published.data)).not.toContain(bola);
    const elsewhere = await limited.client.rpc("branch_publish_rota", {
      ...org(),
      p_site_id: lekki,
      p_week_start: WEEK,
    });
    expect(elsewhere.error?.code).toBe("P0002");
  });

  it("takes a branch person off, and writes the audit row under their name", async () => {
    const added = await assign(ikejaPost, amina, addDays(WEEK, 2));
    const id = (added.data as { assignment_id: string }).assignment_id;
    const off = await limited.client.rpc("branch_remove_shift", { ...org(), p_assignment_id: id });
    expect(off.error).toBeNull();
    const { rows } = await db.query(
      "select 1 from public.audit_log where entity_id = $1 and actor_id = $2",
      [id, limited.id],
    );
    expect(rows.length).toBeGreaterThan(0);
  });

  it("keeps the screens' own functions closed, whatever the person", async () => {
    const direct = await limited.client.rpc("assign_worker_to_shift", {
      ...org(),
      p_post_id: ikejaPost,
      p_shift_date: WEEK,
      p_worker_id: amina,
    });
    expect(direct.error?.code).toBe("MLBH1");
  });

  it("gives an unlimited manager and the owner nothing from the branch functions", async () => {
    for (const as of [unlimited.client, owner.client]) {
      const rota = await as.rpc("branch_rota", { ...org(), p_site_id: ikeja, p_week_start: WEEK });
      expect(rota.error?.code).toBe("42501");
      expect((await as.rpc("branch_leave", org())).error?.code).toBe("42501");
      const today = await as.rpc("branch_today", org());
      expect(today.error?.code).toBe("42501");
    }
  });
});

describe("hours", () => {
  it("shows and decides only branch people's days at their branches", async () => {
    await workedDay(amina, ikeja, PAST);
    await workedDay(bola, lekki, PAST);
    // Amina also worked a day at Lekki: not this manager's.
    await workedDay(amina, lekki, addDays(PAST, -1));
    await workedDay(self, ikeja, PAST);
    const list = await limited.client.rpc("branch_hours", {
      ...org(),
      p_from: addDays(TODAY, -20),
      p_to: TODAY,
    });
    expect(list.error).toBeNull();
    const days = list.data as { id: string; name: string; date: string; mine: boolean }[];
    expect(days.map((d) => `${d.name} ${d.date}`).sort()).toEqual(
      [`Amina Worker ${PAST}`, `Self Worker ${PAST}`].sort(),
    );
    const decide = (line: string, decision = "approved") =>
      limited.client.rpc("branch_decide_hours", {
        ...org(),
        p_line_id: line,
        p_decision: decision,
        p_reason: "Checked",
      });
    const lines = await db.query<{ id: string; worker_id: string; site_id: string }>(
      "select id, worker_id, site_id from public.timesheet_lines where organisation_id = $1",
      [owner.orgId],
    );
    await owner.client.rpc("refresh_timesheet_lines", {
      ...org(),
      p_from: addDays(TODAY, -20),
      p_to: TODAY,
    });
    const all = await db.query<{ id: string; worker_id: string; site_id: string }>(
      "select id, worker_id, site_id from public.timesheet_lines where organisation_id = $1",
      [owner.orgId],
    );
    expect(all.rows.length).toBeGreaterThanOrEqual(lines.rows.length);
    for (const line of all.rows.filter((l) => l.worker_id === bola || l.site_id === lekki)) {
      expect((await decide(line.id)).error?.code).toBe("P0002");
    }
    const own = days.find((d) => d.mine)!;
    expect((await decide(own.id)).error?.code).toBe("MLTA1");
    const theirs = days.find((d) => !d.mine)!;
    expect((await decide(theirs.id)).error).toBeNull();
    const { rows } = await db.query<{ status: string; actor_id: string }>(
      `select l.status, d.actor_id from public.timesheet_lines l
       join public.timesheet_decisions d on d.line_id = l.id where l.id = $1`,
      [theirs.id],
    );
    expect(rows).toEqual([{ status: "approved", actor_id: limited.id }]);
    const direct = await limited.client.rpc("approve_timesheet_line", {
      ...org(),
      p_line_id: theirs.id,
      p_reason: "x",
    });
    expect(direct.error?.code).toBe("MLBH1");
  });
});

describe("leave", () => {
  it("decides step 1 for branch people with no line manager, never their own or another branch's", async () => {
    const hers = await leave(amina);
    const his = await leave(bola);
    const own = await leave(self);
    const list = await limited.client.rpc("branch_leave", org());
    expect(list.error).toBeNull();
    const rows = list.data as { id: string; can_decide: boolean }[];
    expect(rows.map((r) => r.id).sort()).toEqual([hers, own].sort());
    expect(rows.find((r) => r.id === own)!.can_decide).toBe(false);
    const decide = (id: string) =>
      limited.client.rpc("branch_decide_leave", {
        ...org(),
        p_request_id: id,
        p_decision: "approved",
      });
    expect((await decide(his)).error?.code).toBe("P0002");
    expect((await decide(own)).error?.code).toBe("MLLQ6");
    const done = await decide(hers);
    expect(done.error).toBeNull();
    expect((done.data as { status: string }).status).toBe("pending_hr");
    // Step 2 and the extra step stay closed.
    for (const call of [
      limited.client.rpc("decide_leave_hr", {
        ...org(),
        p_request_id: hers,
        p_decision: "approved",
      }),
      limited.client.rpc("decide_extra_approval", {
        ...org(),
        p_kind: "leave",
        p_id: hers,
        p_approve: true,
      } as never),
    ]) {
      expect((await call).error?.code).toBe("MLBH1");
    }
  });

  it("leaves a worker with a line manager to that line manager", async () => {
    const boss = (
      await db.query<{ id: string }>("select id from public.memberships where user_id = $1", [
        unlimited.id,
      ])
    ).rows[0]!.id;
    await db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
      amina,
      boss,
    ]);
    const id = await seedRaw(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, status)
       values ($1, $2, $3, $4, $5::date + 7, $5::date + 7, 1, 'pending_line_manager') returning id`,
      [owner.orgId, amina, leaveType, Number(WEEK.slice(0, 4)), WEEK],
    );
    const done = await limited.client.rpc("branch_decide_leave", {
      ...org(),
      p_request_id: id,
      p_decision: "approved",
    });
    expect(done.error?.code).toBe("42501");
    await db.query("update public.workers set line_manager_membership_id = null where id = $1", [
      amina,
    ]);
  });
});

describe("a limited manager who is someone's line manager", () => {
  const limit = async (on: boolean) => {
    const set = await owner.client.rpc("set_branch_limit", {
      ...org(),
      p_membership_id: membershipId,
      p_limited: on,
      p_site_ids: on ? [ikeja] : [],
    });
    expect(set.error).toBeNull();
  };
  const waiting = (week: number) =>
    seedRaw(
      `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
         start_date, end_date, days, status)
       values ($1, $2, $3, $4, $5::date + $6::int, $5::date + $6::int, 1, 'pending_line_manager')
       returning id`,
      [owner.orgId, amina, leaveType, Number(WEEK.slice(0, 4)), WEEK, week * 7],
    );

  it("doesn't leave their leave stuck, for a request that was already waiting too", async () => {
    await limit(false);
    await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
      amina,
      self,
    ]);
    const first = await waiting(2);
    const second = await waiting(3);
    await limit(true);
    const list = await limited.client.rpc("branch_leave", org());
    const rows = list.data as { id: string; can_decide: boolean }[];
    expect(rows.find((r) => r.id === first)!.can_decide).toBe(true);
    const own = await limited.client.rpc("branch_decide_leave", {
      ...org(),
      p_request_id: first,
      p_decision: "approved",
    });
    expect(own.error).toBeNull();
    const other = await unlimited.client.rpc("decide_leave_line_manager", {
      ...org(),
      p_request_id: second,
      p_decision: "approved",
    });
    expect(other.error).toBeNull();
    await db.query("update public.workers set line_manager_worker_id = null where id = $1", [
      amina,
    ]);
  });

  it("reads as an owner or super admin when they were the named extra approver", async () => {
    await limit(false);
    const set = await owner.client.rpc("set_approval_extra_step", {
      ...org(),
      p_kind: "leave",
      p_enabled: true,
      p_membership_id: membershipId,
    });
    expect(set.error).toBeNull();
    await limit(true);
    const setup = await owner.client.rpc("approval_extra_setup", org());
    const data = setup.data as {
      rules: { kind: string; label: string }[];
      people: { id: string }[];
    };
    expect(data.rules.find((r) => r.kind === "leave")!.label).toBe("an owner or super admin");
    expect(data.people.map((p) => p.id)).not.toContain(membershipId);
    await owner.client.rpc("set_approval_extra_step", {
      ...org(),
      p_kind: "leave",
      p_enabled: false,
    });
  });
});

describe("files and email", () => {
  it("closes every file to a limited login, their own record's too", async () => {
    const path = `${owner.orgId}/${self}/own.pdf`;
    const stored = await admin.storage
      .from("certificates")
      .upload(path, new Blob(["%PDF-1.4"], { type: "application/pdf" }));
    expect(stored.error).toBeNull();
    const read = await limited.client.storage.from("certificates").download(path);
    expect(read.data).toBeNull();
    const listed = await limited.client.storage.from("certificates").list(owner.orgId);
    expect(listed.data ?? []).toEqual([]);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_policies
       where policyname = 'branch_limit_closed' and permissive = 'RESTRICTIVE'
         and schemaname in ('storage', 'realtime')`,
    );
    expect(rows[0]!.n).toBe(2);
  });

  it("names a branch's limited managers for its people only", async () => {
    const at = async (workerId: string) =>
      (await admin.rpc("branch_leave_deciders", { ...org(), p_worker_id: workerId })).data;
    expect((await at(amina))!.map((r) => r.email)).toEqual([limited.email]);
    expect(await at(bola)).toEqual([]);
    // Never about themselves.
    expect(await at(self)).toEqual([]);
    const direct = await owner.client.rpc("branch_leave_deciders", {
      ...org(),
      p_worker_id: amina,
    });
    expect(direct.error).not.toBeNull();
  });

  it("closes the linked record's address too", async () => {
    await db.query("update public.workers set email = 'own.other@example.test' where id = $1", [
      self,
    ]);
    const closed = await admin.rpc("email_closed_to", { p_email: "Own.Other@example.test" });
    expect(closed.data).toBe(true);
  });

  it("keeps the check before every request in place", async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from pg_db_role_setting s join pg_roles r on r.oid = s.setrole
       where r.rolname = 'authenticator'
         and 'pgrst.db_pre_request=public.request_gate' = any (s.setconfig)`,
    );
    expect(rows[0]!.n).toBe(1);
  });
});

describe("review fixes", () => {
  const hours = () =>
    limited.client.rpc("branch_hours", { ...org(), p_from: addDays(TODAY, -20), p_to: TODAY });
  const decide = (line: string) =>
    limited.client.rpc("branch_decide_hours", {
      ...org(),
      p_line_id: line,
      p_decision: "rejected",
      p_reason: "Checked",
    });

  it("needs the Shifts part for hours, shown or decided", async () => {
    await db.query("update public.organisations set shifts_enabled = false where id = $1", [
      owner.orgId,
    ]);
    try {
      expect((await hours()).error?.code).toBe("MLAR1");
      expect((await decide(randomUUID())).error?.code).toBe("MLAR1");
    } finally {
      await db.query("update public.organisations set shifts_enabled = true where id = $1", [
        owner.orgId,
      ]);
    }
  });

  it("leaves a disputed day, and one that needs a look, to the Timesheets screen", async () => {
    const disputed = await worker("Dayo", ikeja);
    const unclear = await worker("Uche", ikeja);
    await workedDay(disputed, ikeja, PAST);
    await workedDay(unclear, ikeja, PAST, "{time_unverified}");
    const first = await hours();
    expect(first.error).toBeNull();
    const days = first.data as { id: string; name: string; needs_review: boolean }[];
    const theirs = days.find((d) => d.name === "Dayo Worker")!;
    const review = days.find((d) => d.name === "Uche Worker")!;
    expect(review.needs_review).toBe(true);
    await seedRaw("update public.timesheet_lines set status = 'disputed' where id = $1", [
      theirs.id,
    ]);
    for (const id of [theirs.id, review.id]) {
      expect((await decide(id)).error?.code).toBe("42501");
    }
  });

  it("adds someone only for a day they are at these branches", async () => {
    const leaving = await worker("Lami", ikeja);
    await db.query("update public.worker_assignments set effective_to = $2 where worker_id = $1", [
      leaving,
      addDays(WEEK, 4),
    ]);
    expect((await assign(ikejaPost, leaving, addDays(WEEK, 3))).error).toBeNull();
    expect((await assign(ikejaPost, leaving, addDays(WEEK, 4))).error?.code).toBe("22023");
  });

  it("says nothing about the other shift in an overlap", async () => {
    const day = addDays(WEEK, 5);
    const there = await owner.client.rpc("assign_worker_to_shift", {
      ...org(),
      p_post_id: lekkiPost,
      p_shift_date: day,
      p_worker_id: amina,
    });
    expect(there.error).toBeNull();
    const here = await assign(ikejaPost, amina, day);
    expect(here.error).toMatchObject({
      code: "MLRS5",
      message: "That person is already on another shift then.",
    });
  });

  it("counts an unlinked record with their sign-in address as their own", async () => {
    const twin = await worker("Twin", ikeja);
    await db.query("update public.workers set email = $2 where id = $1", [twin, limited.email]);
    expect((await assign(ikejaPost, twin, addDays(WEEK, 6))).error?.code).toBe("42501");
    await workedDay(twin, ikeja, PAST);
    const list = await hours();
    const day = (list.data as { id: string; name: string; mine: boolean }[]).find(
      (d) => d.name === "Twin Worker",
    )!;
    expect(day.mine).toBe(true);
    expect((await decide(day.id)).error?.code).toBe("MLTA1");
    const own = await leave(twin);
    const rows = (await limited.client.rpc("branch_leave", org())).data as {
      id: string;
      can_decide: boolean;
    }[];
    expect(rows.find((r) => r.id === own)!.can_decide).toBe(false);
    const decided = await limited.client.rpc("branch_decide_leave", {
      ...org(),
      p_request_id: own,
      p_decision: "approved",
    });
    expect(decided.error?.code).toBe("MLLQ6");
    const deciders = await admin.rpc("branch_leave_deciders", { ...org(), p_worker_id: twin });
    expect(deciders.data).toEqual([]);
  });

  it("closes client documents for the sending company only", async () => {
    const closed = async (organisationId?: string) =>
      (
        await admin.rpc("email_closed_to", {
          p_email: limited.email,
          ...(organisationId ? { p_organisation_id: organisationId } : {}),
        })
      ).data;
    expect(await closed(owner.orgId)).toBe(true);
    expect(await closed(randomUUID())).toBe(false);
    expect(await closed()).toBe(true);
  });

  it("marks a direct change of the limit for the owners' email, and clears it once sent", async () => {
    const set = await owner.client.rpc("set_branch_limit", {
      ...org(),
      p_membership_id: membershipId,
      p_limited: true,
      p_site_ids: [ikeja],
    });
    expect(set.error).toBeNull();
    const marked = () =>
      db.query<{ branch_notice_at: Date | null; branch_notice_by: string | null }>(
        "select branch_notice_at, branch_notice_by from public.memberships where id = $1",
        [membershipId],
      );
    expect((await marked()).rows[0]).toMatchObject({ branch_notice_by: owner.id });
    expect((await marked()).rows[0]!.branch_notice_at).not.toBeNull();
    const send = vi.fn().mockResolvedValue({ status: "sent", id: "1" });
    await sendBranchLimitNotices({ admin, send });
    const told = send.mock.calls.map(([m]) => m).find((m) => m.to === owner.email);
    expect(told).toMatchObject({ event: "branch_limit" });
    expect(told!.summary).toContain("Ikeja");
    expect((await marked()).rows[0]!.branch_notice_at).toBeNull();
  });
});
