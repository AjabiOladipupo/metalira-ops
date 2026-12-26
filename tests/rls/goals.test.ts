/**
 * Slice 5.1a, goals, against the real database (docs/PHASE_12_WAVE_5.md "5.1a"): off until switched on;
 * who sets, proposes, approves and reads; nobody decides their own; history is kept; another company;
 * support can take the part away.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const due = addDays(lagosToday(), 30);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "admin" | "finance" | "lineManager", TestUser>;
/** Musa has a login and reports to the line manager. Chidi has a login. */
const people = {} as Record<"musa" | "chidi", string>;
const logins = {} as Record<"musa" | "chidi", Client>;
let counter = 0;

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `GL-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerLogin(workerId: string): Promise<Client> {
  const email = `rls-gl-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return client;
}

const set = (as: Client, ids: string[], title = "On time every day") =>
  as.rpc("set_goal", {
    p_organisation_id: owner.orgId,
    p_worker_ids: ids,
    p_title: title,
    p_due_on: due,
  });
const propose = (as: Client, title: string) =>
  as.rpc("propose_goal", { p_organisation_id: owner.orgId, p_title: title, p_due_on: due });
const decide = (as: Client, goal: string, step: string, reason?: string) =>
  as.rpc("decide_goal", {
    p_organisation_id: owner.orgId,
    p_goal_id: goal,
    p_step: step,
    p_reason: reason,
  });
const progress = (as: Client, goal: string, value: number) =>
  as.rpc("record_goal_progress", {
    p_organisation_id: owner.orgId,
    p_goal_id: goal,
    p_progress: value,
    p_note: "Better",
  });
const readable = async (as: Client, worker: string) =>
  (await as.from("goals").select("id").eq("worker_id", worker)).data?.length ?? 0;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("gl-owner", "Goals Company");
  other = await createTenantUser("gl-other", "Other Goals Company");
  for (const [key, role] of [
    ["hr", "hr"],
    ["admin", "admin"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`gl-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  const manager = (
    await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, staff.lineManager.id],
    )
  ).rows[0]!.id;
  people.musa = await addWorker(owner.orgId, { line_manager_membership_id: manager });
  people.chidi = await addWorker(owner.orgId);
  logins.musa = await workerLogin(people.musa);
  logins.chidi = await workerLogin(people.chidi);
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("goals", () => {
  it("is off until the company turns it on", async () => {
    expect((await set(owner.client, [people.musa])).error).not.toBeNull();
    expect((await propose(logins.musa, "Learn the till")).error).not.toBeNull();
    const on = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "goals",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("lets owner, HR and a line manager for their team set goals, and nobody else", async () => {
    expect((await set(staff.hr.client, [people.chidi])).data).toEqual({ added: 1, skipped: 0 });
    // Chidi is not in the line manager's team.
    expect((await set(staff.lineManager.client, [people.musa, people.chidi])).data).toEqual({
      added: 1,
      skipped: 1,
    });
    for (const refused of [staff.admin.client, staff.finance.client, logins.musa, other.client]) {
      expect((await set(refused, [people.musa])).error).not.toBeNull();
    }
  });

  it("shows each goal to the owner, HR, their line manager and the person only", async () => {
    expect(await readable(owner.client, people.musa)).toBe(1);
    expect(await readable(staff.hr.client, people.musa)).toBe(1);
    expect(await readable(staff.lineManager.client, people.musa)).toBe(1);
    expect(await readable(staff.lineManager.client, people.chidi)).toBe(0);
    expect(await readable(logins.musa, people.musa)).toBe(1);
    expect(await readable(logins.musa, people.chidi)).toBe(0);
    for (const none of [staff.admin.client, staff.finance.client, other.client]) {
      expect(await readable(none, people.musa)).toBe(0);
    }
  });

  it("holds a proposal until somebody else approves it", async () => {
    const goal = (await propose(logins.musa, "Learn the till")).data!;
    expect(goal).toBeTruthy();
    expect((await progress(logins.musa, goal, 10)).error?.code).toBe("MLGL3");
    for (const refused of [logins.musa, logins.chidi, staff.admin.client, other.client]) {
      expect((await decide(refused, goal, "approve")).error).not.toBeNull();
    }
    expect((await decide(staff.lineManager.client, goal, "approve")).error).toBeNull();
    expect((await progress(logins.musa, goal, 100)).error).toBeNull();
    // 100% doesn't close it, and the person can't.
    expect((await decide(logins.musa, goal, "done")).error).not.toBeNull();
    expect((await progress(logins.chidi, goal, 1)).error).not.toBeNull();
    expect((await decide(staff.hr.client, goal, "done")).error).toBeNull();
    expect((await progress(logins.musa, goal, 50)).error?.code).toBe("MLGL3");
    const rows = await logins.musa.from("goal_updates").select("progress").eq("goal_id", goal);
    expect(rows.data).toEqual([{ progress: 100 }]);
  });

  it("counts progress notes as the person's own records for their data copy", async () => {
    const found = await db.query<{ columns: string[] }>(
      "select worker_columns as columns from private.data_export_tables() where table_name = 'goal_updates'",
    );
    expect(found.rows[0]?.columns).toContain("worker_id");
  });

  it("lets the person take back only a proposal nobody has decided", async () => {
    const goal = (await propose(logins.chidi, "Fewer returns")).data!;
    const take = (as: Client) =>
      as.rpc("withdraw_goal", { p_organisation_id: owner.orgId, p_goal_id: goal });
    expect((await take(logins.musa)).error?.code).toBe("MLGL3");
    expect((await take(logins.chidi)).error).toBeNull();
    expect((await decide(owner.client, goal, "approve")).error?.code).toBe("MLGL3");
  });

  it("refuses one's own for any writer, phone numbers, and changed history", async () => {
    const goal = (await propose(logins.musa, "Arrive early")).data!;
    const login = (
      await db.query<{ user_id: string }>(
        "select user_id from public.memberships where worker_id = $1",
        [people.musa],
      )
    ).rows[0]!.user_id;
    await expect(
      db.query(
        "update public.goals set status = 'active', decided_by = $2, decided_at = now() where id = $1",
        [goal, login],
      ),
    ).rejects.toMatchObject({ code: "MLGL4" });
    await expect(db.query("delete from public.goals where id = $1", [goal])).rejects.toMatchObject({
      code: "MLGL3",
    });
    await expect(db.query("update public.goal_updates set progress = 1")).rejects.toMatchObject({
      code: "MLGL3",
    });
    expect((await set(owner.client, [people.musa], "Call 08031234567")).error?.code).toBe("23514");
  });

  it("keeps the words of a goal's notice from admins, limited logins and hidden People", async () => {
    const read = async (as: Client) => ({
      inbox: (await as.from("inbox_items").select("title, body").eq("kind", "goal")).data ?? [],
      log: JSON.stringify(
        (
          await as
            .from("audit_log")
            .select("before, after")
            .eq("organisation_id", owner.orgId)
            .limit(1000)
        ).data ?? [],
      ),
    });
    // The owner reads both, so the empty answers below mean something.
    const seen = await read(owner.client);
    expect(seen.inbox.length).toBeGreaterThan(0);
    expect(seen.log).toContain("On time every day");

    const limited = await createTestUser("gl-limited");
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: limited.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
    const membership = (
      await db.query<{ id: string }>(
        "select id from public.memberships where organisation_id = $1 and user_id = $2",
        [owner.orgId, limited.id],
      )
    ).rows[0]!.id;
    const limit = await owner.client.rpc("set_branch_limit", {
      p_organisation_id: owner.orgId,
      p_membership_id: membership,
      p_limited: true,
      p_site_ids: [],
    });
    expect(limit.error).toBeNull();

    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "HR without People",
      p_packs: ["hr", "admin"],
      p_areas: ["settings"],
    });
    expect(role.error).toBeNull();
    const hidden = await createTestUser("gl-hidden");
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: hidden.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    const joined = await hidden.client.rpc("accept_membership_invite", { p_token: invite.data! });
    expect(joined.error).toBeNull();

    for (const none of [staff.admin.client, limited.client, hidden.client]) {
      const got = await read(none);
      expect(got.inbox).toEqual([]);
      expect(got.log).not.toContain("On time every day");
    }
  });

  it("hides everything when Metalira support or the company switches Goals off", async () => {
    const off = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "goals",
      p_enabled: false,
    });
    expect(off.error).toBeNull();
    expect(await readable(owner.client, people.musa)).toBe(0);
    expect(await readable(logins.musa, people.musa)).toBe(0);
    expect((await set(owner.client, [people.musa])).error).not.toBeNull();
  });
});
