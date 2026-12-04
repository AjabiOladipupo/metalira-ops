/**
 * Slice L2.11: a site's patrol rounds (`patrol_schedules`) against the real database.
 * - Readers: owner, admin, HR, ops_manager and line managers read a site's rounds; Finance and
 *   another company read none.
 * - Writers: owner, admin and ops_manager, through set_patrol_schedule and stop_patrol_schedule
 *   (or a direct insert that passes the guard); HR, Finance and line managers are refused.
 * - Versions are insert-only: a started version is never edited or removed (MLPT1); only its
 *   end may be set, from today on (MLPT2); versions of a site never overlap.
 * - Security review L1: a member starts rounds from tomorrow at the earliest and stops them from
 *   today, through the functions and the guard alike (MLPT2), so tonight's rounds never change.
 * - Security review L2: the area guard itself refuses a role hiding Clients (MLAR1), and a
 *   Settings-only role reads no rounds of a client's site.
 * - Checkpoints must be the site's own active ones (MLPT4).
 * - Every change writes an audit row (added, cancelled, closed).
 * - The table is in CR.4's area map with its write guard.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"ops" | "hr" | "finance" | "lineManager", TestUser>;
let site: string;
let secondSite: string;
let otherSite: string;
let gate: string;
let tower: string;
let farGate: string;
const today = lagosToday();

async function addSite(orgId: string, name: string): Promise<string> {
  const client = await admin
    .from("clients")
    .insert({ organisation_id: orgId, name: `${name} client` })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const created = await admin
    .from("sites")
    .insert({ organisation_id: orgId, client_id: client.data!.id, name })
    .select("id")
    .single();
  expect(created.error).toBeNull();
  return created.data!.id;
}

async function addCheckpoint(orgId: string, siteId: string, name: string): Promise<string> {
  const { data, error } = await admin
    .from("site_checkpoints")
    .insert({ organisation_id: orgId, site_id: siteId, name })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

function setRounds(
  by: Client,
  siteId: string,
  from: string,
  extra: { checkpoints?: string[] | null; every?: number; org?: string } = {},
) {
  return by.rpc("set_patrol_schedule", {
    p_organisation_id: extra.org ?? owner.orgId,
    p_site_id: siteId,
    p_effective_from: from,
    p_days_of_week: [1, 2, 3, 4, 5, 6, 7],
    p_start_time: "22:00",
    p_end_time: "06:00",
    p_every_minutes: extra.every ?? 120,
    p_grace_minutes: 15,
    p_checkpoint_ids: (extra.checkpoints ?? null) as string[],
  });
}

/** A custom role holding the ops_manager pack that shows only `areas` (CR.3, CR.4). */
async function customRole(name: string, areas: string[]): Promise<string> {
  const { data, error } = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
    p_packs: ["ops_manager"],
    p_areas: areas,
  });
  expect(error).toBeNull();
  return data!;
}

/** A new member of the owner's company on the custom role, through an invite. */
async function joinCustom(label: string, customRoleId: string): Promise<TestUser> {
  const user = await createTestUser(label);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: customRoleId,
  });
  expect(error).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
  return user;
}

async function versionsOf(siteId: string) {
  const { data, error } = await admin
    .from("patrol_schedules")
    .select("id, effective_from, effective_to, every_minutes, checkpoint_ids")
    .eq("site_id", siteId)
    .order("effective_from");
  expect(error).toBeNull();
  return data!;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("patrol-owner", "Coastline Security");
  other = await createTenantUser("patrol-other", "Harbour Guards");
  const roles = {
    ops: "ops_manager",
    hr: "hr",
    finance: "finance",
    lineManager: "line_manager",
  } as const;
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`patrol-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  site = await addSite(owner.orgId, "Apapa Warehouse 3");
  secondSite = await addSite(owner.orgId, "Lekki Estate");
  otherSite = await addSite(other.orgId, "Harbour gate");
  gate = await addCheckpoint(owner.orgId, site, "Gate A");
  tower = await addCheckpoint(owner.orgId, site, "Water tower");
  farGate = await addCheckpoint(owner.orgId, secondSite, "Main gate");
  await addCheckpoint(other.orgId, otherSite, "Harbour gate");
});

afterAll(async () => {
  await db?.end();
});

describe("patrol_schedules (slice L2.11)", () => {
  it("lets owner and ops_manager set rounds from tomorrow, and nobody else", async () => {
    const tomorrow = addDays(today, 1);
    for (const who of ["hr", "finance", "lineManager"] as const) {
      const refused = await setRounds(staff[who].client, site, tomorrow);
      expect(refused.error?.code, who).toBe("42501");
      const direct = await staff[who].client.from("patrol_schedules").insert({
        organisation_id: owner.orgId,
        site_id: site,
        effective_from: tomorrow,
        days_of_week: [1],
        start_time: "22:00",
        end_time: "06:00",
        every_minutes: 120,
      });
      expect(direct.error, who).not.toBeNull();
    }
    const set = await setRounds(staff.ops.client, site, tomorrow, { checkpoints: [tower, gate] });
    expect(set.error).toBeNull();
    const [v] = await versionsOf(site);
    expect(v).toMatchObject({ effective_from: tomorrow, effective_to: null });
    // Sorted by the guard.
    expect(v!.checkpoint_ids).toEqual([gate, tower].sort());
  });

  it("lets owner, HR, ops_manager and line managers read; not Finance or another company", async () => {
    for (const who of ["ops", "hr", "lineManager"] as const) {
      const { data, error } = await staff[who].client
        .from("patrol_schedules")
        .select("id")
        .eq("site_id", site);
      expect(error, who).toBeNull();
      expect(data?.length, who).toBe(1);
    }
    const own = await owner.client.from("patrol_schedules").select("id").eq("site_id", site);
    expect(own.data?.length).toBe(1);
    const finance = await staff.finance.client.from("patrol_schedules").select("id");
    expect(finance.data ?? []).toEqual([]);
    const outsider = await other.client.from("patrol_schedules").select("id").eq("site_id", site);
    expect(outsider.data ?? []).toEqual([]);
    const attack = await setRounds(other.client, site, addDays(today, 1), { org: owner.orgId });
    expect(attack.error?.code).toBe("42501");
  });

  it("refuses a member starting rounds in the past, and checkpoints of another site", async () => {
    const past = await setRounds(owner.client, secondSite, addDays(today, -1));
    expect(past.error?.code).toBe("MLPT2");
    const tomorrow = addDays(today, 1);
    const wrong = await setRounds(owner.client, secondSite, tomorrow, { checkpoints: [gate] });
    expect(wrong.error?.code).toBe("MLPT4");
    const theirs = await setRounds(owner.client, otherSite, tomorrow);
    expect(theirs.error).not.toBeNull();
  });

  it("L1: never lets a member change tonight's rounds once the day has begun", async () => {
    // set_patrol_schedule takes tomorrow at the earliest.
    const tonight = await setRounds(owner.client, secondSite, today);
    expect(tonight.error?.code).toBe("MLPT2");
    // The guard refuses a direct insert from today, too.
    const direct = await owner.client.from("patrol_schedules").insert({
      organisation_id: owner.orgId,
      site_id: secondSite,
      effective_from: today,
      days_of_week: [1, 2, 3, 4, 5, 6, 7],
      start_time: "22:00",
      end_time: "06:00",
      every_minutes: 120,
    });
    expect(direct.error?.code).toBe("MLPT2");
    expect(await versionsOf(secondSite)).toEqual([]);
  });

  it("keeps a started version insert-only and never lets two overlap", async () => {
    const started = await admin
      .from("patrol_schedules")
      .insert({
        organisation_id: owner.orgId,
        site_id: secondSite,
        effective_from: addDays(today, -10),
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        start_time: "20:00",
        end_time: "04:00",
        every_minutes: 60,
        checkpoint_ids: [farGate],
      })
      .select("id")
      .single();
    expect(started.error).toBeNull();
    const id = started.data!.id;

    const edit = await owner.client
      .from("patrol_schedules")
      .update({ every_minutes: 30 } as never)
      .eq("id", id);
    expect(edit.error).not.toBeNull();
    const removed = await owner.client.from("patrol_schedules").delete().eq("id", id).select("id");
    expect(removed.error?.code).toBe("MLPT1");
    const backdated = await owner.client
      .from("patrol_schedules")
      .update({ effective_to: addDays(today, -5) })
      .eq("id", id)
      .select("id");
    expect(backdated.error?.code).toBe("MLPT2");
    // L1: the guard closes a version from today at the earliest, never last night.
    const lastNight = await owner.client
      .from("patrol_schedules")
      .update({ effective_to: addDays(today, -1) })
      .eq("id", id)
      .select("id");
    expect(lastNight.error?.code).toBe("MLPT2");

    const overlap = await owner.client.from("patrol_schedules").insert({
      organisation_id: owner.orgId,
      site_id: secondSite,
      effective_from: addDays(today, 3),
      days_of_week: [1],
      start_time: "22:00",
      end_time: "06:00",
      every_minutes: 120,
    });
    expect(overlap.error?.code).toBe("23P01");

    // New rounds close the started version the night before and add a new one.
    const set = await setRounds(owner.client, secondSite, addDays(today, 2), { every: 90 });
    expect(set.error).toBeNull();
    const versions = await versionsOf(secondSite);
    expect(versions.map((v) => [v.effective_from, v.effective_to, v.every_minutes])).toEqual([
      [addDays(today, -10), addDays(today, 1), 60],
      [addDays(today, 2), null, 90],
    ]);

    // Setting again from the same day replaces the planned version, never the started one.
    const again = await setRounds(owner.client, secondSite, addDays(today, 2), { every: 120 });
    expect(again.error).toBeNull();
    expect((await versionsOf(secondSite)).map((v) => v.every_minutes)).toEqual([60, 120]);
  });

  it("stops rounds after a last day, removing planned ones, and refuses nothing to stop", async () => {
    // L1: the last night is today at the earliest.
    const yesterday = await staff.ops.client.rpc("stop_patrol_schedule", {
      p_organisation_id: owner.orgId,
      p_site_id: secondSite,
      p_last_day: addDays(today, -1),
    });
    expect(yesterday.error?.code).toBe("MLPT2");
    const stopped = await staff.ops.client.rpc("stop_patrol_schedule", {
      p_organisation_id: owner.orgId,
      p_site_id: secondSite,
      p_last_day: today,
    });
    expect(stopped.error).toBeNull();
    const versions = await versionsOf(secondSite);
    expect(versions.map((v) => [v.effective_from, v.effective_to])).toEqual([
      [addDays(today, -10), today],
    ]);
    const again = await staff.ops.client.rpc("stop_patrol_schedule", {
      p_organisation_id: owner.orgId,
      p_site_id: secondSite,
      p_last_day: today,
    });
    expect(again.error?.code).toBe("MLPT6");
    const hr = await staff.hr.client.rpc("stop_patrol_schedule", {
      p_organisation_id: owner.orgId,
      p_site_id: site,
      p_last_day: today,
    });
    expect(hr.error?.code).toBe("42501");
  });

  it("writes an audit row for each version added, cancelled and closed", async () => {
    const { rows } = await db.query<{ action: string; n: string }>(
      `select action, count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'patrol_schedules'
       group by action order by action`,
      [owner.orgId],
    );
    const counts = Object.fromEntries(rows.map((r) => [r.action, Number(r.n)]));
    expect(counts["patrol_schedule.added"]).toBeGreaterThanOrEqual(3);
    expect(counts["patrol_schedule.cancelled"]).toBeGreaterThanOrEqual(2);
    expect(counts["patrol_schedule.closed"]).toBeGreaterThanOrEqual(2);
  });

  it("L2: a role hiding Clients can't write a client site's rounds (MLAR1)", async () => {
    const roleId = await customRole("Offices only rounds", ["settings", "attendance"]);
    const member = await joinCustom("patrol-offices", roleId);
    // A client's site with no rounds yet, so nothing else (an overlap) refuses first.
    const fresh = await addSite(owner.orgId, "Ikeja Depot");
    await addCheckpoint(owner.orgId, fresh, "Front gate");
    const viaFunction = await setRounds(member.client, fresh, addDays(today, 5));
    expect(viaFunction.error?.code).toBe("MLAR1");
    const direct = await member.client.from("patrol_schedules").insert({
      organisation_id: owner.orgId,
      site_id: fresh,
      effective_from: addDays(today, 5),
      days_of_week: [1],
      start_time: "22:00",
      end_time: "06:00",
      every_minutes: 120,
    });
    expect(direct.error?.code).toBe("MLAR1");
  });

  it("L2: a Settings-only role reads no rounds of a client's site", async () => {
    const roleId = await customRole("Settings only rounds", ["settings"]);
    const member = await joinCustom("patrol-settings", roleId);
    // The owner reads the client site's rounds; the Settings-only member reads none.
    const own = await owner.client.from("patrol_schedules").select("id").eq("site_id", site);
    expect(own.data?.length).toBeGreaterThan(0);
    const { data, error } = await member.client
      .from("patrol_schedules")
      .select("id")
      .eq("site_id", site);
    expect(error).toBeNull();
    expect(data ?? []).toEqual([]);
  });

  it("is in CR.4's area map with its write guards", async () => {
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from private.area_tables where table_name = 'patrol_schedules'",
    );
    expect(rows[0]!.n).toBe("1");
    const triggers = await db.query<{ tgname: string; tgenabled: string }>(
      `select tgname, tgenabled from pg_trigger
       where tgrelid = 'public.patrol_schedules'::regclass and tgname like '%area%'
       order by tgname`,
    );
    expect(triggers.rows.length).toBe(3);
    for (const t of triggers.rows) expect(t.tgenabled, t.tgname).toBe("A");
  });
});
