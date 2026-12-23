/**
 * Slice 12.9 "Time and attendance by group" (docs/PHASE_12.md 12.9) against the real database.
 * - One answer: a person's own setting, then their staff category, then their department (the
 *   nearest one above that says anything), then the office they are mapped to; dated, insert-only.
 * - Set by the owner, a super admin or HR; never through Lira, never on one's own record; a group
 *   one is in keeps oneself as one was, so a sole owner is never stuck. One's own staff category
 *   and one's own moves that would switch oneself are refused.
 * - Nobody paid by the day or hour is ever off, on any route or date: the setting, a move, a new
 *   person, a mapping, a rate now or later, a department moved under another. Only the owner, HR and
 *   Finance are told who and why; anyone else, and a Lira card, gets one neutral sentence.
 * - Booked shifts come off first; nobody who is off is put on one.
 * - The clock-in, the worker app's own answer, rotas, rotations and the pay inputs follow it.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createClient } from "@supabase/supabase-js";

import { addDays, lagosToday } from "@/lib/dates";
import { parsePayrollInputs } from "@/lib/payroll/inputs";
import { runMutation } from "@/server/identity/mutate";
import { attendanceSpec, checkAttendance, loadAttendanceOff } from "@/server/people/attendance";
import { addPayRateSpec, createWorkerSpec } from "@/server/people/workers";
import type { Database } from "@/types/db";

import { addPayrollWorker } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];
type Category = Database["public"]["Enums"]["worker_category"];
type Scope = "worker" | "category" | "department" | "site";

const TODAY = lagosToday();
const day = (n: number) => addDays(TODAY, n);
const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "admin" | "finance" | "ops_manager" | "line_manager", TestUser>;
let made = 0;

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

const code = (r: { error: { code: string } | null }) => r.error?.code ?? null;

const set = (
  by: Client,
  scope: Scope,
  target: string,
  attendance: "on" | "off" | "follow",
  from = TODAY,
  over: { orgId?: string; dryRun?: boolean } = {},
) =>
  by.rpc("set_attendance", {
    p_organisation_id: over.orgId ?? owner.orgId,
    p_scope: scope,
    p_target: target,
    p_attendance: attendance,
    p_effective_from: from,
    p_dry_run: over.dryRun ?? false,
  });

async function ok(call: PromiseLike<{ error: { code?: string; message: string } | null }>) {
  const { error } = await call;
  expect(error).toBeNull();
}

/** The person's own session, sending the card header as the app server does inside a Lira card. */
async function withCard(user: TestUser): Promise<Client> {
  const { data } = await user.client.auth.getSession();
  const env = loadLocalEnv();
  return createClient<Database>(env.apiUrl, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: {
        Authorization: `Bearer ${data.session!.access_token}`,
        "x-metalira-lira-card": randomUUID(),
      },
    },
  });
}

const NEUTRAL = "Someone here has to clock in, so this can't be saved. Ask the owner or HR.";

/** Someone who joined with a custom role of these packs, showing these parts of the app only. */
async function customRole(packs: Role[], areas: string[]): Promise<TestUser> {
  made += 1;
  const role = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: `Part view ${made}`,
    p_packs: packs,
    p_areas: areas,
  });
  expect(role.error).toBeNull();
  const user = await createTestUser(`ag-custom-${made}`);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: role.data!,
  });
  expect(error).toBeNull();
  await ok(user.client.rpc("accept_membership_invite", { p_token: token! }));
  return user;
}

/** Off or not, as the one database function answers it. */
async function off(workerId: string, date = TODAY, orgId = owner.orgId): Promise<boolean> {
  const { rows } = await db.query<{ off: boolean }>(
    "select private.attendance_off($1::uuid, $2::uuid, $3::date) as off",
    [orgId, workerId, date],
  );
  return rows[0]!.off;
}

async function person(
  name: string,
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
  orgId = owner.orgId,
): Promise<string> {
  const { workerId } = await addPayrollWorker(admin, orgId, {
    first_name: name,
    last_name: "Group",
    ...extra,
  });
  return workerId;
}

async function daily(
  name: string,
  extra: Partial<Database["public"]["Tables"]["workers"]["Insert"]> = {},
): Promise<string> {
  made += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `AG-${made}-${randomUUID().slice(0, 6)}`,
      first_name: name,
      last_name: "Daily",
      employment_type: "contract",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  await ok(rate(admin, data!.id, "daily", "2025-01-06"));
  return data!.id;
}

/** A new rate as the person page saves it: it closes the one before. */
const newRate = (by: Client, workerId: string, type: "daily" | "hourly", from: string) =>
  by.rpc("add_pay_rate", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
    p_rate: {
      pay_type: type,
      ...(type === "daily" ? { daily_rate_kobo: 700_000 } : { hourly_rate_kobo: 100_000 }),
      effective_from: from,
    },
  });

function rate(by: Client, workerId: string, type: "daily" | "hourly", from: string) {
  return by.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: workerId,
    pay_type: type,
    ...(type === "daily" ? { daily_rate_kobo: 700_000 } : { hourly_rate_kobo: 100_000 }),
    effective_from: from,
  } as never);
}

async function department(name: string, parentId: string | null = null): Promise<string> {
  made += 1;
  const { data, error } = await staff.hr.client
    .from("departments")
    .insert({ organisation_id: owner.orgId, name: `${name} ${made}`, parent_id: parentId })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function office(name: string): Promise<string> {
  made += 1;
  const { data, error } = await staff.ops_manager.client
    .from("sites")
    .insert({ organisation_id: owner.orgId, kind: "office", name: `${name} ${made}` })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

const map = (by: Client, workerId: string, siteId: string, from = TODAY) =>
  by.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: workerId,
    site_id: siteId,
    effective_from: from,
  });

const patch = (
  by: Client,
  workerId: string,
  values: Database["public"]["Tables"]["workers"]["Update"],
) => by.from("workers").update(values).eq("id", workerId).select("id").single();

async function post(siteId: string): Promise<string> {
  made += 1;
  const { data, error } = await staff.hr.client.rpc("add_office_post", {
    p_organisation_id: owner.orgId,
    p_site_id: siteId,
    p_name: `Desk ${made}`,
    p_from: TODAY,
    p_days: [1, 2, 3, 4, 5, 6, 7],
    p_start: "08:00",
    p_end: "17:00",
    p_count: 3,
  });
  expect(error).toBeNull();
  return (data as { post_id: string }).post_id;
}

const assign = (by: Client, postId: string, date: string, workerId: string) =>
  by.rpc("assign_worker_to_shift", {
    p_organisation_id: owner.orgId,
    p_post_id: postId,
    p_shift_date: date,
    p_worker_id: workerId,
  });

/** Makes `workerId` the login's own record, as an accepted link would. */
async function ownRecord(user: TestUser, workerId: string): Promise<void> {
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
    [workerId, owner.orgId, user.id],
  );
  await db.query("commit");
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ag-owner", "Attendance Groups Org");
  other = await createTenantUser("ag-other", "Other Attendance Org");
  for (const role of ["hr", "admin", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`ag-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
    });
    expect(error).toBeNull();
  }
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the one answer", () => {
  it("is on for everyone until someone says otherwise", async () => {
    const id = await person("Nobody");
    expect(await off(id)).toBe(false);
    const { data } = await owner.client.rpc("attendance_off_people", {
      p_organisation_id: owner.orgId,
      p_from: TODAY,
      p_to: day(30),
    });
    expect(data).toEqual([]);
  });

  it("takes the person's own, then category, the nearest department, then the office", async () => {
    const hq = await office("HQ");
    const top = await department("Top");
    const middle = await department("Middle", top);
    const unit = await department("Unit", middle);
    const id = await person("Order", { department_id: unit });
    await ok(map(staff.hr.client, id, hq));

    await ok(set(staff.hr.client, "site", hq, "off"));
    expect(await off(id)).toBe(true);
    // Any department above says so before the office does.
    await ok(set(staff.hr.client, "department", top, "on"));
    expect(await off(id)).toBe(false);
    await ok(set(staff.hr.client, "department", middle, "off"));
    expect(await off(id)).toBe(true);
    await ok(set(staff.hr.client, "department", unit, "on"));
    expect(await off(id)).toBe(false);
    // The category wins over departments.
    await ok(patch(staff.hr.client, id, { category: "board" as Category }));
    await ok(set(staff.hr.client, "category", "board", "off"));
    expect(await off(id)).toBe(true);
    // The person's own wins over all of them.
    await ok(set(owner.client, "worker", id, "on"));
    expect(await off(id)).toBe(false);
    // Taking one away falls back to the next.
    await ok(set(owner.client, "worker", id, "follow"));
    expect(await off(id)).toBe(true);
    await ok(set(owner.client, "category", "board", "follow"));
    expect(await off(id)).toBe(false);
    const { data } = await staff.ops_manager.client.rpc("person_attendance", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
    });
    expect(data).toEqual([{ from_date: TODAY, off: false, source: "department", source_id: unit }]);
  });

  it("is listed only for a role showing People, Roster or Payroll (security review L1)", async () => {
    const id = await person("Listed");
    await ok(set(owner.client, "worker", id, "off"));
    const list = (user: TestUser) =>
      user.client.rpc("attendance_off_people", {
        p_organisation_id: owner.orgId,
        p_from: TODAY,
        p_to: day(5),
      });
    const hidden = await list(await customRole(["ops_manager"], ["clients", "timesheets"]));
    expect(hidden.data).toBeNull();
    // The area code, as every area check gives.
    expect(hidden.error?.code).toBe("MLAR1");
    const roster = await list(await customRole(["ops_manager"], ["roster"]));
    expect(roster.error).toBeNull();
    expect(roster.data!.map((r) => r.worker_id)).toContain(id);
  });

  it("is dated: the days before a start, between two changes and after them", async () => {
    const dept = await department("Dated");
    const id = await person("Dated", { department_id: dept });
    await ok(set(staff.hr.client, "department", dept, "off", day(10)));
    await ok(set(staff.hr.client, "department", dept, "on", day(20)));
    expect([await off(id, day(9)), await off(id, day(10)), await off(id, day(19))]).toEqual([
      false,
      true,
      true,
    ]);
    expect(await off(id, day(20))).toBe(false);
    const spans = await loadAttendanceOff(staff.hr.client, owner.orgId, TODAY, day(60));
    expect(spans.filter((s) => s.workerId === id)).toEqual([
      { workerId: id, from: day(10), to: day(19) },
    ]);
    // A newer change from an earlier day replaces the ones after it.
    const next = await set(staff.hr.client, "department", dept, "off", day(5));
    expect(next.error).toBeNull();
    expect(next.data).toMatchObject({
      cancels: [
        { attendance: "off", from: day(10) },
        { attendance: "on", from: day(20) },
      ],
    });
    expect(await off(id, day(25))).toBe(true);
    expect(code(await set(staff.hr.client, "department", dept, "off", day(6)))).toBe("MLTG8");
  });

  it("answers past days as they stood, after a move and after a department is deleted", async () => {
    const quiet = await department("Quiet");
    const loud = await department("Loud");
    const id = await person("Mover", { department_id: quiet });
    await ok(set(staff.hr.client, "department", quiet, "off"));
    // Written as if it all began ten days ago.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "alter table public.attendance_settings disable trigger attendance_settings_stamp",
    );
    await db.query(
      "update public.attendance_settings set effective_from = $1 where department_id = $2",
      [day(-10), quiet],
    );
    await db.query(
      "alter table public.attendance_settings enable always trigger attendance_settings_stamp",
    );
    await db.query("commit");
    await ok(patch(staff.hr.client, id, { department_id: loud }));
    expect(await off(id, day(-1))).toBe(true);
    expect(await off(id)).toBe(false);
    await ok(staff.hr.client.from("departments").delete().eq("id", quiet));
    expect(await off(id, day(-1))).toBe(true);
    const { data } = await staff.hr.client
      .from("attendance_settings")
      .select("department_name")
      .eq("department_id", quiet);
    expect(data![0]!.department_name).toMatch(/^Quiet/);
  });

  it("follows the company's Shifts switch first", async () => {
    const id = await person("Switch");
    const ask = async () =>
      (
        await db.query<{ ok: boolean }>("select private.clocks_in($1, $2, $3::date) as ok", [
          owner.orgId,
          id,
          TODAY,
        ])
      ).rows[0]!.ok;
    expect(await ask()).toBe(true);
    await ok(set(staff.hr.client, "worker", id, "off"));
    expect(await ask()).toBe(false);
  });
});

describe("who sets it", () => {
  it("is the owner, a super admin or HR; the others are refused, and another company", async () => {
    const id = await person("Setter");
    for (const by of [staff.admin, staff.finance, staff.ops_manager, staff.line_manager, other]) {
      expect(code(await set(by.client, "worker", id, "off"))).toBe("42501");
    }
    expect(code(await set(other.client, "worker", id, "off", TODAY, { orgId: other.orgId }))).toBe(
      "MLTG4",
    );
    await ok(set(owner.client, "worker", id, "off"));
    await ok(set(staff.hr.client, "worker", id, "on"));
  });

  it("starts today or later, within a year, for something that exists", async () => {
    const id = await person("Range");
    expect(code(await set(owner.client, "worker", id, "off", day(-1)))).toBe("MLTG4");
    expect(code(await set(owner.client, "worker", id, "off", day(367)))).toBe("MLTG4");
    expect(code(await set(owner.client, "worker", randomUUID(), "off"))).toBe("MLTG4");
    expect(code(await set(owner.client, "category", "wizard", "off"))).toBe("MLTG4");
    expect(code(await set(owner.client, "department", "'; drop", "off"))).toBe("MLTG4");
  });

  it("is refused through Lira", async () => {
    const id = await person("Lira");
    // The header every request of a confirmed card carries, for each role that may set it.
    for (const user of [owner, staff.hr]) {
      const card = await withCard(user);
      expect(code(await set(card, "worker", id, "off"))).toBe("MLTG0");
      expect(code(await set(card, "worker", id, "off", TODAY, { dryRun: true }))).toBe("MLTG0");
    }
    // Headers nobody can read count as a card (fail closed); none at all doesn't.
    for (const [headers, expected] of [
      ["not json", true],
      ['{"x-metalira-lira-card":""}', true],
      ['{"accept":"*/*"}', false],
      ["", false],
    ] as const) {
      await db.query("begin");
      await db.query("select set_config('request.headers', $1, true)", [headers]);
      const { rows } = await db.query("select private.from_lira_card() as card");
      await db.query("rollback");
      expect(rows[0]).toEqual({ card: expected });
    }
    expect(await off(id)).toBe(false);
  });

  it("is never written, changed or deleted directly, and is audited", async () => {
    const id = await person("Direct");
    await ok(set(staff.hr.client, "worker", id, "off"));
    for (const by of [owner.client, admin]) {
      const row = {
        organisation_id: owner.orgId,
        version: 99_999,
        scope: "worker",
        worker_id: id,
        attendance: "on",
        effective_from: TODAY,
        created_by: owner.id,
      };
      expect(code(await by.from("attendance_settings").insert(row))).toBe("42501");
      expect(
        code(await by.from("attendance_settings").update({ attendance: "on" }).eq("worker_id", id)),
      ).toBe("42501");
      expect(code(await by.from("attendance_settings").delete().eq("worker_id", id))).toBe("42501");
    }
    await expect(
      db.query("delete from public.attendance_settings where worker_id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLTG1" });
    const { data } = await owner.client
      .from("audit_log")
      .select("actor_id, before, after")
      .eq("action", "attendance.set")
      .contains("after", { target: id });
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({
      actor_id: staff.hr.id,
      before: { attendance: "follow" },
      after: { attendance: "off", effective_from: TODAY, people_changed: 1 },
    });
  });

  it("is read by the people roles only, inside their own company", async () => {
    for (const [by, seen] of [
      [owner, true],
      [staff.admin, true],
      [staff.ops_manager, true],
      [staff.finance, false],
      [staff.line_manager, false],
      [other, false],
    ] as const) {
      const { data, error } = await by.client
        .from("attendance_settings")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data!.length > 0).toBe(seen);
    }
    for (const by of [other, await createTestUser("ag-stranger")]) {
      const r = await by.client.rpc("attendance_off_people", {
        p_organisation_id: owner.orgId,
        p_from: TODAY,
        p_to: TODAY,
      });
      expect(code(r)).toBe("42501");
    }
  });

  it("gives a line manager their own team only", async () => {
    const { data: m } = await admin
      .from("memberships")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("user_id", staff.line_manager.id)
      .single();
    const mine = await person("Mine", { line_manager_membership_id: m!.id });
    const notMine = await person("NotMine");
    await ok(set(owner.client, "worker", mine, "off"));
    await ok(set(owner.client, "worker", notMine, "off"));
    const spans = await loadAttendanceOff(staff.line_manager.client, owner.orgId, TODAY, day(3));
    expect(spans.map((s) => s.workerId)).toEqual([mine]);
  });
});

describe("one's own attendance", () => {
  it("is refused on one's own record, and stays as it was when one's group changes", async () => {
    const dept = await department("OwnGroup");
    const mine = await person("OwnHr", { department_id: dept });
    const mate = await person("Mate", { department_id: dept });
    await ownRecord(staff.hr, mine);
    try {
      expect(code(await set(staff.hr.client, "worker", mine, "off"))).toBe("MLTG5");
      const done = await set(staff.hr.client, "department", dept, "off", day(3));
      expect(done.error).toBeNull();
      expect(done.data).toMatchObject({ kept_own: true, changed: { count: 1 } });
      expect([await off(mate, day(3)), await off(mine, day(3))]).toEqual([true, false]);
      const { data } = await owner.client
        .from("attendance_settings")
        .select("attendance, effective_from, keeps_own")
        .eq("worker_id", mine);
      expect(data).toEqual([{ attendance: "on", effective_from: day(3), keeps_own: true }]);
      // Someone else can switch them.
      await ok(set(owner.client, "worker", mine, "follow", day(3)));
      expect(await off(mine, day(3))).toBe(true);
      // Now turning the group on again leaves HR off, as the owner left them.
      await ok(set(staff.hr.client, "department", dept, "on", day(3)));
      expect([await off(mate, day(3)), await off(mine, day(3))]).toEqual([false, true]);
    } finally {
      await ownRecord(staff.hr, null as unknown as string);
    }
  });

  it("refuses one's own staff category and moves that would switch oneself", async () => {
    const quiet = await department("OwnQuiet");
    const plain = await department("OwnPlain");
    const also = await department("OwnAlso");
    const under = await department("OwnUnder");
    const branch = await office("OwnBranch");
    await ok(set(owner.client, "department", quiet, "off"));
    await ok(set(owner.client, "site", branch, "off"));
    const mine = await person("OwnMove");
    await ownRecord(staff.hr, mine);
    try {
      expect(code(await patch(staff.hr.client, mine, { category: "intern" as Category }))).toBe(
        "MLTG6",
      );
      expect(code(await patch(staff.hr.client, mine, { department_id: quiet }))).toBe("MLTG7");
      expect(code(await map(staff.hr.client, mine, branch))).toBe("MLTG7");
      const bulk = await staff.hr.client.rpc("bulk_set_department", {
        p_organisation_id: owner.orgId,
        p_worker_ids: [mine],
        p_department_id: quiet,
      });
      expect(code(bulk)).toBe("MLTG7");
      // A move that changes nothing for them is theirs to make, as before.
      await ok(patch(staff.hr.client, mine, { department_id: plain }));
      await ok(patch(staff.hr.client, mine, { department_id: under }));
      const tree = await staff.hr.client
        .from("departments")
        .update({ parent_id: quiet })
        .eq("id", under)
        .select("id")
        .single();
      expect(code(tree)).toBe("MLTG7");
      await ok(
        staff.hr.client
          .from("departments")
          .update({ parent_id: also })
          .eq("id", under)
          .select("id")
          .single(),
      );
      // Someone else moves them.
      await ok(patch(owner.client, mine, { department_id: quiet, category: "intern" as Category }));
      expect(await off(mine)).toBe(true);
    } finally {
      await ownRecord(staff.hr, null as unknown as string);
    }
  });
});

describe("nobody paid by the day or hour is off, on any route", () => {
  it("refuses the setting, naming them, for each kind of group and the person", async () => {
    const dept = await department("PaidDaily");
    const sub = await department("PaidDailySub", dept);
    const branch = await office("PaidBranch");
    const id = await daily("Bola", { department_id: sub, category: "volunteer" as Category });
    await ok(map(staff.hr.client, id, branch));
    for (const [scope, target] of [
      ["worker", id],
      ["category", "volunteer"],
      ["department", dept],
      ["site", branch],
    ] as const) {
      const r = await set(staff.hr.client, scope, target, "off", day(2));
      expect(code(r)).toBe("MLTG2");
      expect(r.error!.message).toContain("Bola Daily");
    }
    expect(await off(id, day(2))).toBe(false);
    // The preview lists them and saves nothing.
    const { blocked, preview } = await checkAttendance(ctxOf(staff.hr, "hr"), {
      scope: "department",
      target: dept,
      attendance: "off",
      effectiveFrom: day(2),
      noApproverKnown: false,
    });
    expect(blocked).toBe(true);
    expect(JSON.stringify(preview)).toContain("Bola Daily");
    // On for them, off for the rest.
    await ok(set(staff.hr.client, "worker", id, "on"));
    await ok(set(staff.hr.client, "department", dept, "off", day(2)));
    // And taking that away again is the same refusal.
    expect(code(await set(staff.hr.client, "worker", id, "follow", day(4)))).toBe("MLTG2");
  });

  it("refuses moving someone in: department, category, office, one or many", async () => {
    const quiet = await department("In");
    const branch = await office("InBranch");
    await ok(set(owner.client, "department", quiet, "off", day(5)));
    await ok(set(owner.client, "site", branch, "off", day(5)));
    await ok(set(owner.client, "category", "consultant", "off", day(5)));
    const id = await daily("Chuka");
    expect(code(await patch(staff.hr.client, id, { department_id: quiet }))).toBe("MLTG2");
    expect(code(await patch(staff.admin.client, id, { category: "consultant" as Category }))).toBe(
      "MLTG2",
    );
    expect(code(await map(staff.hr.client, id, branch))).toBe("MLTG2");
    // A mapping that only starts later, too.
    expect(code(await map(staff.hr.client, id, branch, day(30)))).toBe("MLTG2");
    const bulk = await staff.hr.client.rpc("bulk_set_department", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [id],
      p_department_id: quiet,
    });
    expect(code(bulk)).toBe("MLTG2");
    const bulkMap = await staff.hr.client.rpc("bulk_map_workers", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [id],
      p_site_id: branch,
      p_project_ids: [],
      p_mode: "replace",
      p_dry_run: false,
    });
    expect(code(bulkMap)).toBe("MLBM2");
    expect(await off(id, day(6))).toBe(false);
  });

  it("tells the owner and HR who, and everyone else nothing (security review M1)", async () => {
    const quiet = await department("Told");
    await ok(set(owner.client, "department", quiet, "off", day(5)));
    const id = await daily("Halima");
    const move = { department_id: quiet };
    for (const by of [owner.client, staff.hr.client]) {
      const { error } = await patch(by, id, move);
      expect(error).toMatchObject({ code: "MLTG2" });
      expect(error!.message).toContain("Halima Daily");
    }
    // An admin edits people but never sees pay; a Lira card is never told, whoever confirms it.
    for (const by of [staff.admin.client, await withCard(staff.hr), await withCard(owner)]) {
      expect((await patch(by, id, move)).error).toMatchObject({ code: "MLTG2", message: NEUTRAL });
      const bulk = await by.rpc("bulk_set_department", {
        p_organisation_id: owner.orgId,
        p_worker_ids: [id],
        p_department_id: quiet,
      });
      expect(bulk.error).toMatchObject({ code: "MLTG2", message: NEUTRAL, details: null });
    }
    // Finance sees pay on screen, but only while its role shows it.
    // Each is a real session's own claims, so a "false" is about the role, not a missing sign-in.
    const asked = async (user: TestUser) => {
      const { data } = await user.client.auth.getSession();
      const claims = Buffer.from(data.session!.access_token.split(".")[1]!, "base64url").toString();
      await db.query("begin");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
        const { rows } = await db.query<{ uid: string | null; named: boolean }>(
          "select private.session_uid() as uid, private.may_name_pay_type($1) as named",
          [owner.orgId],
        );
        expect(rows[0]!.uid).toBe(user.id);
        return rows[0]!.named;
      } finally {
        await db.query("rollback");
      }
    };
    expect(await asked(owner)).toBe(true);
    expect(await asked(staff.hr)).toBe(true);
    expect(await asked(staff.finance)).toBe(true);
    expect(await asked(await customRole(["finance"], ["payroll", "settings"]))).toBe(true);
    expect(await asked(await customRole(["finance"], ["invoices", "settings"]))).toBe(false);
    expect(await asked(staff.admin)).toBe(false);
    expect(await asked(staff.ops_manager)).toBe(false);
    expect(await asked(other)).toBe(false);
  });

  it("shows who can't be moved in the bulk preview (security review L2)", async () => {
    const branch = await office("Preview");
    await ok(set(owner.client, "site", branch, "off"));
    const fine = await person("Preview");
    const paidDaily = await daily("Sade");
    const booked = await person("Booked");
    const desk = await post(await office("Elsewhere"));
    await ok(assign(owner.client, desk, day(3), booked));
    const ids = [paidDaily, fine, booked];
    const run = (dry: boolean, workers: string[], by = staff.hr.client) =>
      by.rpc("bulk_map_workers", {
        p_organisation_id: owner.orgId,
        p_worker_ids: workers,
        p_site_id: branch,
        p_project_ids: [],
        p_mode: "replace",
        p_dry_run: dry,
      });
    const preview = await run(true, ids);
    expect(preview.error).toBeNull();
    const seen = preview.data as unknown as {
      refusals: { worker_id: string; reason: string }[];
      people: { worker_id: string }[];
    };
    expect(seen.people.map((p) => p.worker_id)).toEqual([fine]);
    const why = new Map(seen.refusals.map((r) => [r.worker_id, r.reason]));
    expect(why.get(paidDaily)).toBe(
      "Can't go there while clocking in is off there. Ask the owner or HR.",
    );
    expect(why.get(booked)).toMatch(/shift/);
    // An admin, or a card, gets the general reason: nothing about how anyone is paid.
    for (const by of [staff.admin.client, await withCard(staff.hr)]) {
      const general = (await run(true, ids, by)).data as unknown as typeof seen;
      expect(general.refusals.find((r) => r.worker_id === paidDaily)!.reason).toBe(
        "Their mapping couldn't be changed here. Open their page to map them.",
      );
    }
    expect(code(await run(false, ids))).toBe("MLBM2");
    await ok(run(false, [fine]));
    expect(await off(fine, day(1))).toBe(true);
  });

  it("refuses adding a person who would be off and paid by the hour", async () => {
    const quiet = await department("New");
    await ok(set(owner.client, "department", quiet, "off", day(5)));
    await expect(
      runMutation(ctxOf(staff.hr, "hr"), createWorkerSpec, {
        firstName: "Dupe",
        lastName: "Hourly",
        phone: "08031249911",
        employmentType: "contract",
        departmentId: quiet,
        startDate: TODAY,
        payType: "hourly",
        hourlyRate: "1000",
      } as never),
    ).rejects.toThrow(/Dupe Hourly/);
    const { data } = await admin
      .from("workers")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("first_name", "Dupe");
    expect(data).toEqual([]);
  });

  it("refuses a daily or hourly rate now or later, and only while they are off", async () => {
    const id = await person("Efe");
    await ok(set(owner.client, "worker", id, "off", day(10)));
    await ok(set(owner.client, "worker", id, "on", day(40)));
    expect(code(await newRate(staff.hr.client, id, "daily", day(20)))).toBe("MLTG2");
    expect(code(await newRate(staff.hr.client, id, "hourly", day(1)))).toBe("MLTG2");
    await expect(
      runMutation(ctxOf(staff.hr, "hr"), addPayRateSpec, {
        workerId: id,
        payType: "daily",
        dailyRate: "7000",
        effectiveFrom: day(20),
      } as never),
    ).rejects.toThrow(/clocking in can't be off/);
    await ok(newRate(staff.hr.client, id, "daily", day(40)));
    // The rate is there now, so the setting that would meet it is refused.
    expect(code(await set(owner.client, "worker", id, "off", day(30)))).toBe("MLTG2");
  });

  it("refuses cancelling a move to monthly pay while they are off after it", async () => {
    const id = await daily("Tunde");
    const monthly = await owner.client.rpc("add_pay_rate", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_rate: {
        pay_type: "monthly",
        basic_kobo: 6_000_000,
        housing_kobo: 3_600_000,
        transport_kobo: 2_400_000,
        other_allowances_kobo: 0,
        effective_from: day(10),
      },
    });
    expect(monthly.error).toBeNull();
    expect(code(await set(owner.client, "worker", id, "off", day(9)))).toBe("MLTG2");
    await ok(set(owner.client, "worker", id, "off", day(10)));
    const cancelled = await owner.client.rpc("cancel_pay_rate", {
      p_organisation_id: owner.orgId,
      p_pay_rate_id: monthly.data!,
    });
    expect(code(cancelled)).toBe("MLTG2");
  });

  it("refuses a department moved under one that is off", async () => {
    const quiet = await department("Above");
    const team = await department("Team");
    await ok(set(owner.client, "department", quiet, "off", day(5)));
    await daily("Femi", { department_id: team });
    const moved = await staff.hr.client
      .from("departments")
      .update({ parent_id: quiet })
      .eq("id", team)
      .select("id")
      .single();
    expect(code(moved)).toBe("MLTG2");
    expect(moved.error!.message).toContain("Femi Daily");
  });

  it("refuses the second of two changes made at once that are each fine alone", async () => {
    const quiet = await department("Race");
    const id = await person("Race");
    await ok(set(owner.client, "department", quiet, "off", day(5)));
    const results = await Promise.all([
      patch(staff.hr.client, id, { department_id: quiet }),
      newRate(owner.client, id, "daily", day(6)),
    ]);
    const codes = results.map(code);
    expect(codes.filter((c) => c === null)).toHaveLength(1);
    expect(codes).toContain("MLTG2");
  });
});

describe("shifts", () => {
  it("lists booked shifts and refuses until they come off; then refuses new ones", async () => {
    const branch = await office("Shifts");
    const desk = await post(branch);
    const id = await person("Gozie");
    await ok(assign(staff.hr.client, desk, day(7), id));
    await ok(assign(staff.hr.client, desk, day(8), id));
    const refused = await set(owner.client, "worker", id, "off", day(8));
    expect(code(refused)).toBe("MLTG3");
    expect(refused.error!.message).toContain("Gozie Group");
    const dry = await set(owner.client, "worker", id, "off", day(7), { dryRun: true });
    expect(dry.error).toBeNull();
    expect(dry.data).toMatchObject({ booked: [{ worker_id: id, first: day(7), shifts: 2 }] });
    expect(await off(id, day(7))).toBe(false);
    // From the day after the last one, they stand.
    await ok(set(owner.client, "worker", id, "off", day(9)));
    expect(code(await assign(staff.hr.client, desk, day(9), id))).toBe("MLTG9");
    await ok(assign(staff.hr.client, desk, day(6), id));
  });

  it("refuses moving someone with shifts ahead into a group that is off", async () => {
    const branch = await office("MoveShifts");
    const desk = await post(branch);
    const quiet = await department("MoveShifts");
    await ok(set(owner.client, "department", quiet, "off"));
    const id = await person("Halima");
    await ok(assign(staff.hr.client, desk, day(4), id));
    expect(code(await patch(staff.hr.client, id, { department_id: quiet }))).toBe("MLTG3");
  });
});

describe("clocking in", () => {
  async function signIn(workerId: string, location = true): Promise<Client> {
    const invite = await staff.hr.client.rpc("create_worker_invites", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [workerId],
      p_sent_via: "print",
    });
    expect(invite.error).toBeNull();
    const email = `w-${workerId}@workers.metalira.invalid`;
    const login = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    expect(login.error).toBeNull();
    await ok(
      admin.rpc("accept_worker_invite", {
        p_token: invite.data![0]!.token,
        p_auth_user_id: login.data.user!.id,
        p_pin_hash: PIN_HASH,
      }),
    );
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const client = anonClient();
    const verified = await client.auth.verifyOtp({
      type: "email",
      token_hash: link.data.properties!.hashed_token,
    });
    expect(verified.error).toBeNull();
    if (!location) return client;
    await ok(
      client.rpc("accept_worker_consent", {
        p_organisation_id: owner.orgId,
        p_kind: "location",
        p_notice_version: "1.0",
      }),
    );
    return client;
  }

  const punch = (client: Client, workerId: string, kind: "in" | "out", at = new Date()) =>
    client.rpc("record_punch", {
      p_expected_organisation_id: owner.orgId,
      p_expected_worker_id: workerId,
      p_client_event_id: randomUUID(),
      p_kind: kind,
      p_device_time: at.toISOString(),
      p_sent_device_time: new Date().toISOString(),
      p_elapsed_ms: 0,
      p_site_id: null as unknown as string,
      p_latitude: null as unknown as number,
      p_longitude: null as unknown as number,
      p_accuracy_m: null as unknown as number,
      p_outside_reason: null as unknown as string,
      p_outside_note: null as unknown as string,
      p_has_selfie: false,
    });

  const mine = async (client: Client) =>
    (await client.rpc("my_attendance", { p_organisation_id: owner.orgId })).data;

  it("closes an open clock-in, then refuses, and the app hides the clock", async () => {
    const id = await person("Ify");
    const client = await signIn(id);
    expect(await mine(client)).toEqual({ off: false, clock: true, hours: true });
    await ok(punch(client, id, "in"));
    await ok(set(owner.client, "worker", id, "off"));
    expect(await mine(client)).toMatchObject({ off: true, clock: true });
    await ok(punch(client, id, "out"));
    expect(await mine(client)).toMatchObject({ off: true, clock: false });
    const refused = await punch(client, id, "in");
    expect(code(refused)).toBe("MLTGA");
    const { data } = await client.rpc("my_clock_context", { p_organisation_id: owner.orgId });
    expect(data).toMatchObject({ attendance: { off: true, clock: false } });
    // On again: they clock in again.
    await ok(set(owner.client, "worker", id, "on"));
    await ok(punch(client, id, "in"));
  });

  it("isn't asked to share location first (security review L4)", async () => {
    const id = await person("Tayo");
    const client = await signIn(id, false);
    expect(code(await punch(client, id, "in"))).not.toBe("MLTGA");
    await ok(set(owner.client, "worker", id, "off"));
    expect(code(await punch(client, id, "in"))).toBe("MLTGA");
    expect(code(await punch(client, id, "out"))).toBe("MLTGA");
  });

  it("doesn't count another person's setting", async () => {
    const id = await person("Jide");
    const client = await signIn(id);
    await ok(set(owner.client, "worker", await person("Kemi"), "off"));
    expect(await mine(client)).toEqual({ off: false, clock: true, hours: true });
    // Nor does a worker read the settings.
    expect((await client.from("attendance_settings").select("id")).data).toEqual([]);
  });
});

describe("pay", () => {
  it("adds the days to the inputs of the person who is off, and nothing for anyone else", async () => {
    const hr = await createTestUser("ag-pay-hr");
    const payOrg = await createTenantUser("ag-pay-owner", "Attendance Pay Org");
    await ok(
      insertMembership(admin, { organisation_id: payOrg.orgId, user_id: hr.id, role: "hr" }),
    );
    const stays = await person("Lola", {}, payOrg.orgId);
    const goes = await person("Musa", {}, payOrg.orgId);
    const period = await payOrg.client.rpc("payroll_period", {
      p_organisation_id: payOrg.orgId,
      p_date: TODAY,
    });
    const start = period.data![0]!.period_start;
    const end = period.data![0]!.period_end;
    const read = async () => {
      const { data, error } = await hr.client.rpc("payroll_inputs", {
        p_organisation_id: payOrg.orgId,
        p_period_start: start,
      });
      expect(error).toBeNull();
      return data as unknown as { workers: ({ worker_id: string } & Record<string, unknown>)[] };
    };
    const before = await read();
    expect(JSON.stringify(before)).not.toContain("attendance_off");
    await ok(set(hr.client, "worker", goes, "off", end, { orgId: payOrg.orgId }));
    const after = await read();
    const of = (doc: typeof before, id: string) => doc.workers.find((w) => w.worker_id === id)!;
    expect(of(after, stays)).toEqual(of(before, stays));
    expect(of(after, goes)).toEqual({
      ...of(before, goes),
      attendance_off: [{ from: end, to: end }],
    });
    const parsed = parsePayrollInputs(after as never);
    expect(parsed.workers.find((w) => w.workerId === goes)!.attendanceOff).toEqual([
      { from: end, to: end },
    ]);
    // The other company is untouched by all of the above.
    expect(await off(stays, end, payOrg.orgId)).toBe(false);
  });

  const extras = async (id: string, from: string, to: string) =>
    (
      await db.query<{ x: Record<string, unknown> }>(
        "select private.payroll_attendance_extras($1, array[$2::uuid], $3, $4) as x",
        [owner.orgId, id, from, to],
      )
    ).rows[0]!.x;

  it("keeps a day they still hold a shift as a rostered day (money review M1)", async () => {
    const id = await person("Ladi");
    const desk = await post(await office("Handover"));
    await ok(assign(owner.client, desk, TODAY, id));
    await ok(set(owner.client, "category", "corps_member", "off"));
    // Moved today: today's shift stays theirs, and off starts tomorrow for pay.
    await ok(patch(staff.hr.client, id, { category: "corps_member" as Category }));
    expect(await off(id)).toBe(true);
    expect(await extras(id, day(-10), day(10))).toEqual({
      [id]: { attendance_off: [{ from: day(1), to: day(10) }], last_rostered: TODAY },
    });
    expect(await extras(id, day(-10), TODAY)).toEqual({});
  });

  it("counts leave on the usual days while off, whatever is booked after (M3)", async () => {
    const id = await person("Ada", { usual_work_days: [1, 2, 3, 4, 5, 6, 7] });
    const desk = await post(await office("Back"));
    await ok(set(owner.client, "worker", id, "off", day(3)));
    await ok(set(owner.client, "worker", id, "on", day(20)));
    const count = async (from: number, to: number) =>
      (
        await db.query<{ days: number }>(
          "select days from private.leave_count_days($1, $2, 'working_days', $3, $4)",
          [owner.orgId, id, day(from), day(to)],
        )
      ).rows[0]!.days;
    expect(await count(8, 12)).toBe(5);
    await ok(assign(owner.client, desk, day(20), id));
    expect(await count(8, 12)).toBe(5);
    // Before they are off, a day with no shift has no week of its own to go by, so their usual days
    // count (slice 12.10). Until that rule starts for a company: no shift, no working day.
    expect(await count(1, 4)).toBe(4);
    await db.query(
      "insert into private.leave_no_shift_starts (organisation_id, starts_on) values ($1, $2)",
      [owner.orgId, day(60)],
    );
    try {
      expect(await count(1, 4)).toBe(2);
      expect(await count(8, 12)).toBe(5);
    } finally {
      await db.query("delete from private.leave_no_shift_starts where organisation_id = $1", [
        owner.orgId,
      ]);
    }
  });
});

describe("the screen's own path", () => {
  it("saves through the server spec and words a refusal", async () => {
    const id = await person("Nkem");
    await runMutation(ctxOf(staff.hr, "hr"), attendanceSpec, {
      scope: "worker",
      target: id,
      attendance: "off",
      effectiveFrom: TODAY,
    });
    expect(await off(id)).toBe(true);
    await expect(
      runMutation(ctxOf(staff.hr, "hr"), attendanceSpec, {
        scope: "worker",
        target: id,
        attendance: "off",
        effectiveFrom: TODAY,
      }),
    ).rejects.toThrow(/already how it is/);
    await expect(
      runMutation(ctxOf(staff.ops_manager, "ops_manager"), attendanceSpec, {
        scope: "worker",
        target: id,
        attendance: "on",
        effectiveFrom: TODAY,
      }),
    ).rejects.toThrow();
  });
});
