/**
 * Slice 12.6 department levels, against the real database:
 * - a department sits under another in the same company only, never under itself or one of its own
 *   (MLDL1), and never on a fourth level counting what moves with it (MLDL2), for the signed-in
 *   person and for the secret key alike;
 * - two people moving departments at the same time can't make a loop or a fourth level between them;
 * - one with others under it can't be deleted, and a closed company's tree still goes in one go;
 * - department_subtree gives the department and everything under it, only to people who may read them;
 * - a form opened before someone else's change can't put the old place back;
 * - filters and bulk selections reach everyone underneath; a line manager's still reach nobody but
 *   their reportees; and heading a department, or one above it, opens nothing.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { EMPTY_FILTERS } from "@/lib/people-filters";
import { runMutation } from "@/server/identity/mutate";
import { updateDepartmentSpec } from "@/server/people/departments";
import { loadDepartments } from "@/server/people/people-data";
import { loadScopedPeople, selectPeople } from "@/server/people/people-scope";
import { resolveTeam } from "@/server/workforce/timesheet-fill";
import type { Json } from "@/types/db";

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

const TODAY = new Intl.DateTimeFormat("en-CA", { timeZone: "Africa/Lagos" }).format(new Date());

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let lineManager: TestUser;
let lineManagerMembership: string;
let made = 0;

async function department(
  name: string,
  parentId: string | null = null,
  by: Client = hr.client,
  org = owner.orgId,
) {
  made += 1;
  return await by
    .from("departments")
    .insert({ organisation_id: org, name: `${name} ${made}`, parent_id: parentId })
    .select("id")
    .single();
}

async function mustMake(name: string, parentId: string | null = null): Promise<string> {
  const { data, error } = await department(name, parentId);
  expect(error).toBeNull();
  return data!.id;
}

const move = (id: string, parentId: string | null, by: Client = hr.client) =>
  by.from("departments").update({ parent_id: parentId }).eq("id", id).select("id, parent_id");

async function parentOf(id: string): Promise<string | null> {
  const { rows } = await db.query<{ parent_id: string | null }>(
    "select parent_id from public.departments where id = $1::uuid",
    [id],
  );
  return rows[0]!.parent_id;
}

async function newWorker(fields: Record<string, Json>): Promise<string> {
  made += 1;
  const id = randomUUID();
  const { error } = await hr.client.rpc("create_worker", {
    p_worker: {
      id,
      organisation_id: owner.orgId,
      staff_id: `DL-${String(made).padStart(4, "0")}`,
      first_name: "Bola",
      last_name: `Level ${made}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    },
  });
  expect(error).toBeNull();
  return id;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("dl-owner", "Department Levels Org");
  other = await createTenantUser("dl-other", "Other Levels Org");
  hr = await createTestUser("dl-hr");
  lineManager = await createTestUser("dl-lm", "Kola Adebayo");
  await insertMembership(admin, { organisation_id: owner.orgId, user_id: hr.id, role: "hr" });
  const lm = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: lineManager.id, role: "line_manager" })
    .select("id")
    .single();
  expect(lm.error).toBeNull();
  lineManagerMembership = lm.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("where a department may sit", () => {
  it("takes 3 levels, and refuses a fourth however it is reached (MLDL2)", async () => {
    const operations = await mustMake("Operations");
    const warehouse = await mustMake("Warehouse", operations);
    const dispatch = await mustMake("Dispatch", warehouse);
    expect((await department("Night shift", dispatch)).error?.code).toBe("MLDL2");
    // The secret key is held to the same rule.
    expect((await department("Night shift", dispatch, admin)).error?.code).toBe("MLDL2");

    // Moving counts everything that moves: Warehouse brings Dispatch with it.
    const group = await mustMake("Group");
    const region = await mustMake("Region", group);
    expect((await move(warehouse, region)).error?.code).toBe("MLDL2");
    expect((await move(operations, group)).error?.code).toBe("MLDL2");
    expect(await parentOf(warehouse)).toBe(operations);
    const moved = await move(warehouse, group);
    expect(moved.error).toBeNull();
    expect(moved.data).toEqual([{ id: warehouse, parent_id: group }]);

    // Back to the top is always allowed, and a rename never re-checks anything.
    expect((await move(warehouse, null)).error).toBeNull();
    expect(await parentOf(warehouse)).toBeNull();
  });

  it("refuses a loop of one, two or three (MLDL1)", async () => {
    const a = await mustMake("A");
    const b = await mustMake("B", a);
    const c = await mustMake("C", b);
    for (const under of [a, b, c]) {
      expect((await move(a, under)).error?.code).toBe("MLDL1");
      expect((await move(a, under, admin)).error?.code).toBe("MLDL1");
    }
    // Swapped in one statement, each under the other.
    const d = await mustMake("D");
    const e = await mustMake("E");
    await expect(
      db.query(
        `update public.departments set parent_id = case id when $1::uuid then $2::uuid else $1::uuid end
         where id in ($1::uuid, $2::uuid)`,
        [d, e],
      ),
    ).rejects.toMatchObject({ code: "MLDL1" });
  });

  it("refuses another company's department", async () => {
    const theirs = await department("Theirs", null, other.client, other.orgId);
    expect(theirs.error).toBeNull();
    const mine = await mustMake("Mine");
    expect((await department("Under theirs", theirs.data!.id)).error?.code).toBe("23503");
    expect((await move(mine, theirs.data!.id)).error?.code).toBe("23503");
    expect((await move(mine, theirs.data!.id, admin)).error?.code).toBe("23503");
  });

  it("is judged with ordinary triggers off too", async () => {
    const a = await mustMake("Replica A");
    const b = await mustMake("Replica B", a);
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await expect(
        db.query("update public.departments set parent_id = $2::uuid where id = $1::uuid", [a, b]),
      ).rejects.toMatchObject({ code: "MLDL1" });
    } finally {
      await db.query("rollback");
    }
  });

  it("a page opened before someone else's move can't undo it (review L3)", async () => {
    const top = await mustMake("Stale top");
    const low = await mustMake("Stale low");
    const read = async () =>
      (await loadDepartments(hr.client, owner.orgId)).find((d) => d.id === low)!;
    const save = (from: { name: string; updatedAt: string }, parentId: string) =>
      runMutation(
        { supabase: hr.client, userId: hr.id, organisationId: owner.orgId, role: "hr" },
        updateDepartmentSpec,
        { departmentId: low, name: from.name, parentId, expectedUpdatedAt: from.updatedAt },
      );
    const opened = await read();
    await save(opened, top);
    await expect(save(opened, "")).rejects.toThrow("This department changed. Reload.");
    expect(await parentOf(low)).toBe(top);
    await save(await read(), "");
    expect(await parentOf(low)).toBeNull();
  });

  it("writes the move to the audit log", async () => {
    const top = await mustMake("Audit top");
    const low = await mustMake("Audit low");
    expect((await move(low, top)).error).toBeNull();
    const { rows } = await db.query<{ before: string | null; after: string | null; actor: string }>(
      `select before->>'parent_id' as before, after->>'parent_id' as after, actor_id::text as actor
       from public.audit_log
       where organisation_id = $1::uuid and entity_id = $2::uuid and after->>'parent_id' is not null`,
      [owner.orgId, low],
    );
    expect(rows).toEqual([{ before: null, after: top, actor: hr.id }]);
  });
});

describe("two people at once", () => {
  async function waiting(): Promise<boolean> {
    for (let i = 0; i < 100; i += 1) {
      await sleep(100);
      const { rows } = await db.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query like '%department levels race%'`,
      );
      if (rows[0]!.n > 0) return true;
    }
    return false;
  }

  const sql = `/* department levels race */
    update public.departments set parent_id = $2::uuid where id = $1::uuid`;

  /** The first move stays open while the second is made, then both finish. */
  async function race(first: [string, string], second: [string, string]) {
    const a = await pgClient();
    const b = await pgClient();
    try {
      await a.query("begin");
      await a.query(sql, first);
      const later = b.query(sql, second).then(
        () => null,
        (error: { code?: string }) => error.code,
      );
      expect(await waiting()).toBe(true);
      await a.query("commit");
      return await later;
    } finally {
      await a.query("rollback").catch(() => undefined);
      await a.end();
      await b.end();
    }
  }

  it("can't put each under the other", async () => {
    const a = await mustMake("Race A");
    const b = await mustMake("Race B");
    expect(await race([a, b], [b, a])).toBe("MLDL1");
    expect(await parentOf(a)).toBe(b);
    expect(await parentOf(b)).toBeNull();
  });

  it("can't build a fourth level between them", async () => {
    const top = await mustMake("Race top");
    const middle = await mustMake("Race middle");
    const low = await mustMake("Race low");
    await mustMake("Race lowest", low);
    expect(await race([low, middle], [middle, top])).toBe("MLDL2");
    expect(await parentOf(middle)).toBeNull();
  });
});

describe("removing a department", () => {
  it("is refused while others sit under it, and works once they have moved", async () => {
    const top = await mustMake("Closing");
    const low = await mustMake("Closing low", top);
    const remove = () => hr.client.from("departments").delete().eq("id", top).select("id");
    expect((await remove()).error?.code).toBe("23503");
    expect(await parentOf(low)).toBe(top);
    expect((await move(low, null)).error).toBeNull();
    expect((await remove()).data).toEqual([{ id: top }]);
  });

  it("doesn't stop a whole company's departments going in one statement (slice 9.2)", async () => {
    const top = await department("Leaving", null, other.client, other.orgId);
    const low = await department("Leaving low", top.data!.id, other.client, other.orgId);
    expect(low.error).toBeNull();
    await db.query("begin");
    try {
      const gone = await db.query(
        "delete from public.departments where organisation_id = $1::uuid",
        [other.orgId],
      );
      await db.query("set constraints all immediate");
      expect(gone.rowCount).toBeGreaterThanOrEqual(2);
    } finally {
      await db.query("rollback");
    }
  });
});

describe("this department and everything under it", () => {
  let operations: string;
  let warehouse: string;
  let dispatch: string;
  let accounts: string;
  let inOperations: string;
  let inDispatch: string;
  let inAccounts: string;

  beforeAll(async () => {
    operations = await mustMake("Tree operations");
    warehouse = await mustMake("Tree warehouse", operations);
    dispatch = await mustMake("Tree dispatch", warehouse);
    accounts = await mustMake("Tree accounts");
    inOperations = await newWorker({ department_id: operations });
    inDispatch = await newWorker({
      department_id: dispatch,
      line_manager_membership_id: lineManagerMembership,
    });
    inAccounts = await newWorker({ department_id: accounts });
  });

  const subtree = async (id: string, by: Client = hr.client, org = owner.orgId) => {
    const { data, error } = await by.rpc("department_subtree", {
      p_organisation_id: org,
      p_department_id: id,
    });
    expect(error).toBeNull();
    return [...(data ?? [])].sort();
  };

  it("department_subtree gives both, and nothing to another company", async () => {
    expect(await subtree(operations)).toEqual([operations, warehouse, dispatch].sort());
    expect(await subtree(warehouse)).toEqual([warehouse, dispatch].sort());
    expect(await subtree(dispatch)).toEqual([dispatch]);
    expect(await subtree(randomUUID())).toEqual([]);
    expect(await subtree(operations, other.client)).toEqual([]);
    expect(await subtree(operations, other.client, other.orgId)).toEqual([]);
  });

  it("filters and bulk selections reach everyone underneath", async () => {
    const people = await loadScopedPeople(hr.client, owner.orgId, accessFromRole("hr"), TODAY);
    const inside = (dept: string) =>
      selectPeople(people, { kind: "filters", filters: { ...EMPTY_FILTERS, dept } })
        .map((p) => p.id)
        .sort();
    expect(inside(operations)).toEqual([inOperations, inDispatch].sort());
    expect(inside(warehouse)).toEqual([inDispatch]);
    expect(inside(accounts)).toEqual([inAccounts]);
  });

  it("Lira's team is the department, by name or path, with everyone underneath", async () => {
    const ctx = { supabase: hr.client, organisationId: owner.orgId };
    const nameOf = async (id: string) =>
      (await loadDepartments(hr.client, owner.orgId)).find((d) => d.id === id)!.name;
    const [top, middle] = [await nameOf(operations), await nameOf(warehouse)];
    const team = await resolveTeam(ctx, top);
    expect(team.label).toBe(`${top} and 2 departments under it`);
    expect([...team.workerIds].sort()).toEqual([inOperations, inDispatch].sort());
    expect(await resolveTeam(ctx, `${top} > ${middle}`)).toEqual({
      label: `${middle} and 1 department under it`,
      workerIds: new Set([inDispatch]),
    });
    await expect(resolveTeam(ctx, `${middle} > ${top}`)).rejects.toThrow(/No team/);
  });

  it("a line manager's filter still reaches nobody but their reportees", async () => {
    const people = await loadScopedPeople(
      lineManager.client,
      owner.orgId,
      accessFromRole("line_manager"),
      TODAY,
    );
    const found = selectPeople(people, {
      kind: "filters",
      filters: { ...EMPTY_FILTERS, dept: operations },
    });
    expect(found.map((p) => p.id)).toEqual([inDispatch]);
    expect(found[0]!.departmentPath.map((d) => d.id)).toEqual([operations, warehouse, dispatch]);
  });

  it("heading a department opens nothing, there or below it", async () => {
    const head = await createTestUser("dl-head");
    const headWorker = await newWorker({ department_id: accounts });
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: head.id,
      role: "worker",
      worker_id: headWorker,
    });
    const seen = async () => ({
      workers: ((await head.client.from("workers").select("id")).data ?? []).map((w) => w.id),
      departments: ((await head.client.from("departments").select("id")).data ?? []).map(
        (d) => d.id,
      ),
      reportees: (
        (await head.client.rpc("my_reportees", { p_organisation_id: owner.orgId })).data ?? []
      ).length,
      subtree: await subtree(operations, head.client),
      moved: (await move(warehouse, null, head.client)).data ?? [],
    });
    const before = await seen();
    expect(before).toEqual({
      workers: [headWorker],
      departments: [accounts],
      reportees: 0,
      subtree: [],
      moved: [],
    });
    const { error } = await hr.client
      .from("departments")
      .update({ head_worker_id: headWorker })
      .in("id", [operations, warehouse]);
    expect(error).toBeNull();
    expect(await seen()).toEqual(before);
  });

  it("a line manager can't move departments", async () => {
    expect((await move(warehouse, null, lineManager.client)).data ?? []).toEqual([]);
    expect(await parentOf(warehouse)).toBe(operations);
  });
});
