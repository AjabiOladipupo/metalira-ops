/**
 * Slice 5.3a, the headcount plan, against the real database (docs/PHASE_12_WAVE_5.md "5.3a"):
 * off until switched on; only owner, super admin and HR read or write it; planned against actual by
 * branch and by department (with those under it) and job title; dated changes; nothing rewritten.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addMonths } from "../../src/lib/headcount-plan";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
let ikeja: string;
let sales: string;
let tills: string;
let now: string;
let counter = 0;

async function addWorker(fields: Record<string, unknown>, site?: string): Promise<void> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `HC-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  if (site) {
    await db.query(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
       values ($1, $2, $3, '2025-01-06')`,
      [owner.orgId, data!.id, site],
    );
  }
}

const set = (
  client: Client,
  args: { site?: string; department?: string; title?: string; month: string; planned?: number },
  org = owner.orgId,
) =>
  client.rpc("set_headcount_plan", {
    p_organisation_id: org,
    p_site_id: args.site,
    p_department_id: args.department,
    p_job_title: args.title,
    p_from_month: args.month,
    p_planned: args.planned,
  });

interface Line {
  place: string;
  jobTitle: string | null;
  months: { month: string; planned: number | null; actual: number }[];
  changes: { month: string; planned: number | null }[];
}

const view = async (client: Client = owner.client, months = 4): Promise<Line[]> => {
  const { data, error } = await client.rpc("headcount_view", {
    p_organisation_id: owner.orgId,
    p_first_month: now,
    p_months: months,
  });
  expect(error).toBeNull();
  return data as unknown as Line[];
};

beforeAll(async () => {
  loadLocalEnv();
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("hc-a", "Headcount A");
  other = await createTenantUser("hc-b", "Headcount B");
  for (const [key, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["ops", "ops_manager"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`hc-${key}`, "Ada Okafor");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  ikeja = (
    await db.query<{ id: string }>(
      "insert into public.sites (organisation_id, name, kind) values ($1, 'Ikeja', 'office') returning id",
      [owner.orgId],
    )
  ).rows[0]!.id;
  const dept = async (name: string, parent: string | null) =>
    (
      await db.query<{ id: string }>(
        "insert into public.departments (organisation_id, name, parent_id) values ($1, $2, $3) returning id",
        [owner.orgId, name, parent],
      )
    ).rows[0]!.id;
  sales = await dept("Sales", null);
  tills = await dept("Tills", sales);
  now = (
    await db.query<{ m: string }>(
      "select to_char(date_trunc('month', private.org_today($1)), 'YYYY-MM-DD') as m",
      [owner.orgId],
    )
  ).rows[0]!.m;

  await addWorker({ job_title: "Cashier", department_id: tills }, ikeja);
  await addWorker({ job_title: " cashier ", department_id: sales }, ikeja);
  await addWorker({ job_title: "Driver" }, ikeja);
  // Gone, so never counted.
  await addWorker({ job_title: "Cashier", status: "ended", end_date: "2025-03-01" }, ikeja);
  // Leaves at the end of this month, so counted this month and not the next.
  const lastDay = new Date(`${addMonths(now, 1)}T00:00:00Z`);
  lastDay.setUTCDate(0);
  await addWorker({ job_title: "Cashier", end_date: lastDay.toISOString().slice(0, 10) }, ikeja);
});

afterAll(async () => {
  await db.end();
});

describe("the switch", () => {
  it("is off until an owner turns it on, and nothing can be read or written before", async () => {
    const write = await set(owner.client, { site: ikeja, month: now, planned: 3 });
    expect(write.error?.code).toBe("MLAR1");
    const read = await owner.client.rpc("headcount_view", {
      p_organisation_id: owner.orgId,
      p_first_month: now,
      p_months: 3,
    });
    expect(read.error?.code).toBe("MLAR1");
    const hr = await staff.hr.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "headcount",
      p_enabled: true,
    });
    expect(hr.error?.code).toBe("42501");
    const on = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "headcount",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });
});

describe("who", () => {
  it("lets owners, super admins and HR write and read, and nobody else", async () => {
    for (const client of [owner.client, staff.superAdmin.client, staff.hr.client]) {
      const r = await set(client, { site: ikeja, month: now, planned: 3 });
      expect(r.error).toBeNull();
    }
    for (const key of ["admin", "ops", "finance", "lineManager"] as const) {
      const client = staff[key].client;
      expect((await set(client, { site: ikeja, month: now, planned: 3 })).error?.code, key).toBe(
        "42501",
      );
      const read = await client.rpc("headcount_view", {
        p_organisation_id: owner.orgId,
        p_first_month: now,
        p_months: 3,
      });
      expect(read.error?.code, key).toBe("42501");
      const rows = await client.from("headcount_plan_entries").select("id");
      expect(rows.data, key).toEqual([]);
    }
    expect((await set(other.client, { site: ikeja, month: now, planned: 1 })).error?.code).toBe(
      "42501",
    );
  });

  it("refuses a direct write and any change to an entry", async () => {
    const insert = await owner.client
      .from("headcount_plan_entries")
      .insert({ organisation_id: owner.orgId, site_id: ikeja, from_month: now, planned: 1 });
    expect(insert.error).not.toBeNull();
    await expect(
      db.query("update public.headcount_plan_entries set planned = 9 where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLNH4" });
    await expect(
      db.query("delete from public.headcount_plan_entries where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLNH4" });
  });

  it("refuses what can't be used", async () => {
    const bad = [
      { month: addMonths(now, -1), site: ikeja, planned: 1 },
      { month: addMonths(now, 37), site: ikeja, planned: 1 },
      { month: now, site: ikeja, planned: -1 },
      { month: now, planned: 1 },
      { month: now, site: ikeja, department: sales, planned: 1 },
      { month: now, site: "00000000-0000-4000-8000-000000000000", planned: 1 },
      { month: now, site: ikeja, title: "Call 08031234567", planned: 1 },
    ];
    for (const args of bad) {
      expect((await set(owner.client, args)).error?.code, JSON.stringify(args)).toBe("MLNH1");
    }
  });
});

describe("planned against actual", () => {
  it("counts a branch by job title, ignoring case and spacing, with dated changes", async () => {
    await set(owner.client, { site: ikeja, title: "Cashier", month: now, planned: 5 });
    await set(owner.client, {
      site: ikeja,
      title: "cashier",
      month: addMonths(now, 2),
      planned: 12,
    });
    // A correction of the same month: the newest counts.
    await set(owner.client, { site: ikeja, title: "Cashier", month: now, planned: 4 });
    const line = (await view()).find((l) => l.jobTitle?.toLowerCase() === "cashier")!;
    expect(line.place).toBe("Ikeja");
    expect(line.months.map((m) => [m.planned, m.actual])).toEqual([
      [4, 3],
      [4, 2],
      [12, 2],
      [12, 2],
    ]);
    expect(line.changes.map((c) => c.planned)).toEqual([4, 12]);
  });

  it("counts everyone at a branch, and a department with those under it", async () => {
    await set(owner.client, { department: sales, month: addMonths(now, 1), planned: 2 });
    const lines = await view();
    const branch = lines.find((l) => l.place === "Ikeja" && l.jobTitle === null)!;
    expect(branch.months[0]).toMatchObject({ planned: 3, actual: 4 });
    const department = lines.find((l) => l.place === "Sales")!;
    expect(department.months[0]).toMatchObject({ planned: null, actual: 2 });
    expect(department.months[1]).toMatchObject({ planned: 2, actual: 2 });
  });

  it("drops a line from the month its plan stops, and keeps the history", async () => {
    await set(owner.client, { department: sales, month: now });
    await set(owner.client, { department: sales, month: addMonths(now, 1) });
    expect((await view()).some((l) => l.place === "Sales")).toBe(false);
  });

  it("logs each entry, hidden from admins", async () => {
    const mine = await db.query<{ n: number }>(
      "select count(*)::int as n from public.audit_log where organisation_id = $1 and entity = 'headcount_plan_entries'",
      [owner.orgId],
    );
    expect(mine.rows[0]!.n).toBeGreaterThan(5);
    const seen = await staff.admin.client
      .from("audit_log")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("entity", "headcount_plan_entries");
    expect(seen.data).toEqual([]);
  });

  it("keeps everything when switched off, and shows nothing", async () => {
    await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "headcount",
      p_enabled: false,
    });
    expect((await set(owner.client, { site: ikeja, month: now, planned: 1 })).error?.code).toBe(
      "MLAR1",
    );
    const rows = await owner.client.from("headcount_plan_entries").select("id");
    expect(rows.data).toEqual([]);
  });
});
