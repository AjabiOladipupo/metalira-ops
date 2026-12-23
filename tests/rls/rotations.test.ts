/**
 * Slice L2.19: rotation patterns and workers' rotations against the real database.
 * - Readers: owner, admin, ops_manager and HR; Finance, line managers and another company none.
 * - Writers: owner, admin and ops_manager; HR is refused.
 * - A pattern is never edited or removed, only archived once (MLRT1); names are unique (MLRT9).
 * - A worker's rotation is a dated version: a member starts one from tomorrow (MLRT2), a started
 *   version is never edited or removed, only its end set from today (MLRT1, MLRT2); a new one
 *   from a date closes the one before; versions never overlap.
 * - Posts: an open post at an active client site; a pattern with days and nights needs a night
 *   post, any other one post (MLRT4, MLRT5).
 * - Nobody sets, stops or removes their own (MLPOW, 12.8).
 * - rotation_plan_context: the roster editors only, at most 6 weeks, from tomorrow.
 * - payroll_rotation_days: payroll readers only (owner, HR, Finance), each rotation's days in
 *   the cycle.
 * - Every change writes an audit row; both tables are in CR.4's area map.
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
let dayPost: string;
let nightPost: string;
let worker: string;
let pattern: string;
let mixed: string;
const today = lagosToday();
const tomorrow = addDays(today, 1);

/** A live contract with two posts at an active client site, written with the secret key. */
async function livePosts(orgId: string): Promise<{ day: string; night: string }> {
  const client = await admin
    .from("clients")
    .insert({ organisation_id: orgId, name: "Greenfield Foods" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: orgId, client_id: client.data!.id, name: "Apapa Warehouse 1" })
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const contract = await admin
    .from("contracts")
    .insert({
      organisation_id: orgId,
      client_id: client.data!.id,
      reference: "",
      name: "Guarding",
      type: "manned_post",
      start_date: "2026-11-01",
    } as never)
    .select("id")
    .single();
  expect(contract.error).toBeNull();
  const link = await admin.from("contract_sites").insert({
    organisation_id: orgId,
    contract_id: contract.data!.id,
    site_id: site.data!.id,
  });
  expect(link.error).toBeNull();
  const live = await admin
    .from("contracts")
    .update({ status: "active", go_live_date: "2026-11-01" } as never)
    .eq("id", contract.data!.id);
  expect(live.error).toBeNull();
  const ids: string[] = [];
  for (const band of ["Day", "Night"]) {
    const post = await admin
      .from("posts")
      .insert({
        organisation_id: orgId,
        contract_id: contract.data!.id,
        site_id: site.data!.id,
        name: `Gate A · ${band}`,
        role: "Guard",
        band,
        unit: "shift",
        opened_on: "2026-11-01",
      })
      .select("id")
      .single();
    expect(post.error).toBeNull();
    const req = await admin.from("roster_requirements").insert({
      organisation_id: orgId,
      post_id: post.data!.id,
      contract_id: contract.data!.id,
      site_id: site.data!.id,
      effective_from: "2026-11-01",
      days_of_week: [1, 2, 3, 4, 5, 6, 7],
      start_time: band === "Day" ? "06:00" : "18:00",
      end_time: band === "Day" ? "18:00" : "06:00",
      required_count: 1,
    });
    expect(req.error).toBeNull();
    ids.push(post.data!.id);
  }
  return { day: ids[0]!, night: ids[1]! };
}

function setRotation(
  by: Client,
  from: string,
  extra: { pattern?: string; night?: string | null; org?: string; anchor?: string } = {},
) {
  return by.rpc("set_worker_rotation", {
    p_organisation_id: extra.org ?? owner.orgId,
    p_worker_id: worker,
    p_pattern_id: extra.pattern ?? pattern,
    p_post_id: dayPost,
    p_night_post_id: (extra.night ?? null) as string,
    p_anchor_date: extra.anchor ?? from,
    p_effective_from: from,
  });
}

async function versions() {
  const { data, error } = await admin
    .from("worker_rotations")
    .select("id, effective_from, effective_to, pattern_id")
    .eq("worker_id", worker)
    .order("effective_from");
  expect(error).toBeNull();
  return data!;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rotation-owner", "Coastline Security");
  other = await createTenantUser("rotation-other", "Harbour Guards");
  const roles = {
    ops: "ops_manager",
    hr: "hr",
    finance: "finance",
    lineManager: "line_manager",
  } as const;
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`rotation-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  ({ day: dayPost, night: nightPost } = await livePosts(owner.orgId));
  const created = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "EMP-0101",
      first_name: "Bisi",
      last_name: "Ade",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(created.error).toBeNull();
  worker = created.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("rotation_patterns (slice L2.19)", () => {
  it("lets the roster editors add one, refuses HR, Finance and another company", async () => {
    const added = await staff.ops.client
      .from("rotation_patterns")
      .insert({ organisation_id: owner.orgId, name: "5 on, 2 off", cycle: "DDDDDOO" })
      .select("id, cycle_days")
      .single();
    expect(added.error).toBeNull();
    expect(added.data!.cycle_days).toBe(7);
    pattern = added.data!.id;
    const both = await owner.client
      .from("rotation_patterns")
      .insert({
        organisation_id: owner.orgId,
        name: "4 days, 4 nights, 4 off",
        cycle: "DDDDNNNNOOOO",
      })
      .select("id")
      .single();
    expect(both.error).toBeNull();
    mixed = both.data!.id;

    for (const who of [staff.hr, staff.finance, staff.lineManager]) {
      const refused = await who.client
        .from("rotation_patterns")
        .insert({ organisation_id: owner.orgId, name: "Planted", cycle: "DO" });
      expect(refused.error).not.toBeNull();
    }
    const outsider = await other.client
      .from("rotation_patterns")
      .insert({ organisation_id: owner.orgId, name: "Planted", cycle: "DO" });
    expect(outsider.error).not.toBeNull();
  });

  it("is read by owner, ops and HR only", async () => {
    for (const who of [owner, staff.ops, staff.hr]) {
      const { data } = await who.client.from("rotation_patterns").select("id").eq("id", pattern);
      expect(data).toHaveLength(1);
    }
    for (const who of [staff.finance, staff.lineManager, other]) {
      const { data } = await who.client.from("rotation_patterns").select("id").eq("id", pattern);
      expect(data ?? []).toHaveLength(0);
    }
  });

  it("refuses a bad cycle and a duplicate name", async () => {
    const bad = await owner.client
      .from("rotation_patterns")
      .insert({ organisation_id: owner.orgId, name: "All off", cycle: "OOO" });
    expect(bad.error).not.toBeNull();
    const twice = await owner.client
      .from("rotation_patterns")
      .insert({ organisation_id: owner.orgId, name: "5 ON, 2 OFF", cycle: "DDDDDOO" });
    expect(twice.error?.code).toBe("MLRT9");
  });

  it("is never edited or removed, and archived once", async () => {
    const edit = await owner.client
      .from("rotation_patterns")
      .update({ name: "Renamed" } as never)
      .eq("id", pattern);
    expect(edit.error).not.toBeNull();
    const removed = await db
      .query("delete from public.rotation_patterns where id = $1", [pattern])
      .catch((e: { code?: string }) => e);
    expect((removed as { code?: string }).code).toBe("MLRT1");
    const spare = await owner.client
      .from("rotation_patterns")
      .insert({
        organisation_id: owner.orgId,
        name: "14 on, 14 off",
        cycle: `${"D".repeat(14)}${"O".repeat(14)}`,
      })
      .select("id")
      .single();
    const archived = await staff.ops.client
      .from("rotation_patterns")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", spare.data!.id)
      .select("archived_at, archived_by")
      .single();
    expect(archived.error).toBeNull();
    expect(archived.data!.archived_by).toBe(staff.ops.id);
    const again = await staff.ops.client
      .from("rotation_patterns")
      .update({ archived_at: new Date().toISOString() })
      .eq("id", spare.data!.id);
    expect(again.error?.code).toBe("MLRT1");
    // No one starts an archived pattern.
    const onArchived = await setRotation(staff.ops.client, addDays(today, 3), {
      pattern: spare.data!.id,
    });
    expect(onArchived.error?.code).toBe("MLRT3");
  });
});

describe("worker_rotations (slice L2.19)", () => {
  it("starts from tomorrow for a member, never today", async () => {
    const now = await setRotation(staff.ops.client, today);
    expect(now.error?.code).toBe("MLRT2");
    const direct = await staff.ops.client.from("worker_rotations").insert({
      organisation_id: owner.orgId,
      worker_id: worker,
      pattern_id: pattern,
      post_id: dayPost,
      anchor_date: today,
      effective_from: today,
    });
    expect(direct.error?.code).toBe("MLRT2");
    const ok = await setRotation(staff.ops.client, tomorrow);
    expect(ok.error).toBeNull();
    expect(await versions()).toHaveLength(1);
  });

  it("refuses HR, Finance and another company", async () => {
    for (const who of [staff.hr, staff.finance, staff.lineManager]) {
      const refused = await setRotation(who.client, addDays(today, 5));
      expect(refused.error?.code).toBe("42501");
    }
    const outsider = await setRotation(other.client, addDays(today, 5));
    expect(outsider.error?.code).toBe("42501");
  });

  it("needs a night post exactly when the pattern has days and nights", async () => {
    const without = await setRotation(owner.client, addDays(today, 10), { pattern: mixed });
    expect(without.error?.code).toBe("MLRT4");
    const extra = await setRotation(owner.client, addDays(today, 10), { night: nightPost });
    expect(extra.error?.code).toBe("MLRT4");
  });

  it("closes the version before when a new one starts, and never overlaps", async () => {
    const next = await setRotation(owner.client, addDays(today, 8), {
      pattern: mixed,
      night: nightPost,
    });
    expect(next.error).toBeNull();
    const rows = await versions();
    expect(rows.map((r) => [r.effective_from, r.effective_to])).toEqual([
      [tomorrow, addDays(today, 7)],
      [addDays(today, 8), null],
    ]);
    const overlap = await admin.from("worker_rotations").insert({
      organisation_id: owner.orgId,
      worker_id: worker,
      pattern_id: pattern,
      post_id: dayPost,
      anchor_date: addDays(today, 9),
      effective_from: addDays(today, 9),
    });
    expect(overlap.error).not.toBeNull();
  });

  it("never edits a rotation, only its end", async () => {
    const [first] = await versions();
    const edit = await owner.client
      .from("worker_rotations")
      .update({ anchor_date: addDays(today, 2) } as never)
      .eq("id", first!.id);
    expect(edit.error).not.toBeNull();
  });

  it("stops from today at the earliest, removing versions not started", async () => {
    const past = await owner.client.rpc("stop_worker_rotation", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_last_day: addDays(today, -1),
    });
    expect(past.error?.code).toBe("MLRT2");
    const stopped = await staff.ops.client.rpc("stop_worker_rotation", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_last_day: addDays(today, 3),
    });
    expect(stopped.error).toBeNull();
    expect((await versions()).map((r) => [r.effective_from, r.effective_to])).toEqual([
      [tomorrow, addDays(today, 3)],
    ]);
    const none = await staff.ops.client.rpc("stop_worker_rotation", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_last_day: addDays(today, 3),
    });
    expect(none.error?.code).toBe("MLRT8");
  });

  it("never extends a stopped version (security S2)", async () => {
    const [stopped] = await versions();
    const longer = await owner.client
      .from("worker_rotations")
      .update({ effective_to: addDays(today, 5) } as never)
      .eq("id", stopped!.id);
    expect((longer.error as { code?: string } | null)?.code).toBe("MLRT1");
    const reopened = await owner.client
      .from("worker_rotations")
      .update({ effective_to: null } as never)
      .eq("id", stopped!.id);
    expect(reopened.error).not.toBeNull();
    expect((await versions())[0]!.effective_to).toBe(addDays(today, 3));
  });

  it("refuses a worker who has ended, even with a later last day (security S5)", async () => {
    const ended = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: "ROT-END",
        first_name: "Sade",
        last_name: "Left",
        employment_type: "permanent",
        start_date: "2025-01-06",
        status: "ended",
        end_date: addDays(today, 30),
      } as never)
      .select("id")
      .single();
    expect(ended.error).toBeNull();
    const refused = await owner.client.rpc("set_worker_rotation", {
      p_organisation_id: owner.orgId,
      p_worker_id: (ended.data as { id: string }).id,
      p_pattern_id: pattern,
      p_post_id: dayPost,
      p_night_post_id: null as unknown as string,
      p_anchor_date: tomorrow,
      p_effective_from: tomorrow,
    });
    expect(refused.error?.code).toBe("MLRT6");
  });

  it("is read by owner, ops and HR, not Finance, a line manager or another company", async () => {
    for (const who of [owner, staff.ops, staff.hr]) {
      const { data } = await who.client
        .from("worker_rotations")
        .select("id")
        .eq("worker_id", worker);
      expect(data!.length).toBeGreaterThan(0);
    }
    for (const who of [staff.finance, staff.lineManager, other]) {
      const { data } = await who.client
        .from("worker_rotations")
        .select("id")
        .eq("worker_id", worker);
      expect(data ?? []).toHaveLength(0);
    }
  });

  it("writes an audit row for each change", async () => {
    const { rows } = await db.query<{ action: string }>(
      `select action from public.audit_log
       where organisation_id = $1 and action like 'worker_rotation.%' or
             (organisation_id = $1 and action like 'rotation_pattern.%')
       order by at`,
      [owner.orgId],
    );
    const actions = new Set(rows.map((r) => r.action));
    for (const a of [
      "rotation_pattern.added",
      "rotation_pattern.archived",
      "worker_rotation.added",
      "worker_rotation.closed",
      "worker_rotation.cancelled",
    ]) {
      expect(actions, a).toContain(a);
    }
  });
});

describe("one's own rotation (12.8, security check M1)", () => {
  it("is set and stopped by someone else: it can decide unpaid leave days", async () => {
    // A company of its own: the ops manager's login is linked to an employee record.
    const co = await createTenantUser("rotation-own", "Lekki Patrol");
    const ops = await createTestUser("rotation-own-ops");
    const made = await insertMembership(admin, {
      organisation_id: co.orgId,
      user_id: ops.id,
      role: "ops_manager",
    });
    expect(made.error).toBeNull();
    const { day } = await livePosts(co.orgId);
    const person = async (staffId: string) => {
      const { data, error } = await admin
        .from("workers")
        .insert({
          organisation_id: co.orgId,
          staff_id: staffId,
          first_name: "Ngozi",
          last_name: "Eze",
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      return data!.id;
    };
    const [mine, theirs] = [await person("EMP-0201"), await person("EMP-0202")];
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id,
         manager_user_id, status, requested_by, requested_at, expires_at)
       select m.organisation_id, $1, m.id, m.user_id, 'pending', $4, now(),
         now() + interval '7 days'
       from public.memberships m where m.organisation_id = $2 and m.user_id = $3`,
      [mine, co.orgId, ops.id, co.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [mine],
    );
    await db.query(
      "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
      [mine, co.orgId, ops.id],
    );
    await db.query("commit");
    const pat = await admin
      .from("rotation_patterns")
      .insert({ organisation_id: co.orgId, name: "5 on, 2 off", cycle: "DDDDDOO" })
      .select("id")
      .single();
    expect(pat.error).toBeNull();
    const set = (by: Client, workerId: string, from: string) =>
      by.rpc("set_worker_rotation", {
        p_organisation_id: co.orgId,
        p_worker_id: workerId,
        p_pattern_id: pat.data!.id,
        p_post_id: day,
        p_night_post_id: null as unknown as string,
        p_anchor_date: from,
        p_effective_from: from,
      });
    const stop = (by: Client, workerId: string) =>
      by.rpc("stop_worker_rotation", {
        p_organisation_id: co.orgId,
        p_worker_id: workerId,
        p_last_day: today,
      });
    const held = async () =>
      (await admin.from("worker_rotations").select("effective_from").eq("worker_id", mine)).data!;

    expect((await set(ops.client, mine, tomorrow)).error?.code).toBe("MLPOW");
    // Not through the table either.
    const direct = await ops.client.from("worker_rotations").insert({
      organisation_id: co.orgId,
      worker_id: mine,
      pattern_id: pat.data!.id,
      post_id: day,
      anchor_date: tomorrow,
      effective_from: tomorrow,
    });
    expect(direct.error?.code).toBe("MLPOW");
    expect(await held()).toEqual([]);
    // For someone else, as before; and the owner sets theirs.
    expect((await set(ops.client, theirs, tomorrow)).error).toBeNull();
    expect((await set(co.client, mine, tomorrow)).error).toBeNull();
    // They can't take it off, stop it, or put another over it.
    expect((await stop(ops.client, mine)).error?.code).toBe("MLPOW");
    expect((await set(ops.client, mine, addDays(today, 3))).error?.code).toBe("MLPOW");
    await ops.client.from("worker_rotations").delete().eq("worker_id", mine);
    expect(await held()).toEqual([{ effective_from: tomorrow }]);
    expect((await stop(co.client, mine)).error).toBeNull();
    expect(await held()).toEqual([]);
  });
});

describe("the readers (slice L2.19)", () => {
  it("gives the roster editors the plan context, at most 6 weeks from tomorrow", async () => {
    const plan = await staff.ops.client.rpc("rotation_plan_context", {
      p_organisation_id: owner.orgId,
      p_from: tomorrow,
      p_to: addDays(tomorrow, 13),
    });
    expect(plan.error).toBeNull();
    const body = plan.data as { versions: { worker_id: string }[]; post_days: unknown[] };
    expect(body.versions.map((v) => v.worker_id)).toContain(worker);
    expect(body.post_days.length).toBeGreaterThan(0);
    const long = await staff.ops.client.rpc("rotation_plan_context", {
      p_organisation_id: owner.orgId,
      p_from: tomorrow,
      p_to: addDays(tomorrow, 42),
    });
    expect(long.error?.code).toBe("22023");
    const now = await staff.ops.client.rpc("rotation_plan_context", {
      p_organisation_id: owner.orgId,
      p_from: today,
      p_to: addDays(today, 6),
    });
    expect(now.error?.code).toBe("22023");
    for (const who of [staff.hr, staff.finance, other]) {
      const refused = await who.client.rpc("rotation_plan_context", {
        p_organisation_id: owner.orgId,
        p_from: tomorrow,
        p_to: addDays(tomorrow, 6),
      });
      expect(refused.error).not.toBeNull();
    }
  });

  it("gives payroll readers each rotation's days, and refuses the rest", async () => {
    const { rows } = await db.query<{ start: string }>(
      `select to_char(p.period_start, 'YYYY-MM-DD') as start
       from private.payroll_period_for($1, $2::date) p`,
      [owner.orgId, tomorrow],
    );
    const start = rows[0]!.start;
    for (const who of [owner, staff.hr, staff.finance]) {
      const read = await who.client.rpc("payroll_rotation_days", {
        p_organisation_id: owner.orgId,
        p_period_start: start,
        p_worker_ids: [worker],
      });
      expect(read.error).toBeNull();
      const body = read.data as { version: number; workers: { worker_id: string }[] };
      expect(body.version).toBe(1);
      expect(body.workers.map((w) => w.worker_id)).toEqual([worker]);
    }
    for (const who of [staff.ops, other]) {
      const refused = await who.client.rpc("payroll_rotation_days", {
        p_organisation_id: owner.orgId,
        p_period_start: start,
      });
      expect(refused.error).not.toBeNull();
    }
  });

  it("puts both tables in CR.4's area map", async () => {
    const { rows } = await db.query<{ table_name: string }>(
      `select table_name from private.area_tables
       where table_name in ('rotation_patterns', 'worker_rotations') order by table_name`,
    );
    expect(rows.map((r) => r.table_name)).toEqual(["rotation_patterns", "worker_rotations"]);
  });
});
