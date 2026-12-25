/**
 * Slice 4.4a against the real database (docs/PHASE_12_WAVE_4.md "4.4a"): who saves, reads, changes
 * and deletes a report's layout; and that a shared layout gives each person only the rows their own
 * role lets them read.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { DEFAULT_REPORT_FILTERS, type ReportLayout } from "@/lib/reports/builder";
import { loadReport } from "@/server/reports/builder-data";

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

const TODAY = "2027-01-15";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
let office: string;
let ada: string;
let bola: string;

const layoutRow = (name: string, extra: Record<string, unknown> = {}) => ({
  organisation_id: owner.orgId,
  name,
  source: "days",
  columns: ["name", "late_minutes"],
  ...extra,
});
const save = (client: Client, name: string, extra: Record<string, unknown> = {}) =>
  client.from("saved_reports").insert(layoutRow(name, extra)).select("id").single();
const names = async (client: Client) =>
  (await client.from("saved_reports").select("name").order("name")).data?.map((r) => r.name);

beforeAll(async () => {
  loadLocalEnv();
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sr-a", "Reports A");
  other = await createTenantUser("sr-b", "Reports B");
  for (const [key, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["ops", "ops_manager"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`sr-${key}`, "Ada Okafor");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  await db.query(
    "insert into public.leave_types (organisation_id, code, name) values ($1, 'hl', 'Test leave')",
    [owner.orgId],
  );
  office = (
    await db.query<{ id: string }>(
      `insert into public.sites (organisation_id, name, kind) values ($1, 'Ikeja', 'office') returning id`,
      [owner.orgId],
    )
  ).rows[0]!.id;
  const worker = async (staffId: string, first: string) =>
    (
      await db.query<{ id: string }>(
        `insert into public.workers
           (organisation_id, staff_id, first_name, last_name, employment_type, start_date, phone)
         values ($1, $2, $3, 'Eze', 'permanent', '2025-01-06', $4) returning id`,
        [owner.orgId, staffId, first, first === "Ada" ? "08030000001" : null],
      )
    ).rows[0]!.id;
  [ada, bola] = [await worker("SR-1", "Ada"), await worker("SR-2", "Bola")];
  // Days written as the table stores them, without building a roster behind each one.
  await db.query("set session_replication_role = replica");
  for (const [id, late] of [
    [ada, 20],
    [bola, 0],
  ] as const) {
    await db.query(
      `with t as (
         insert into public.timesheets (organisation_id, worker_id, period_start, period_end)
         values ($1, $2, '2026-11-20', private.timesheet_period_end('2026-11-20'))
         returning id
       )
       insert into public.timesheet_lines
         (organisation_id, timesheet_id, worker_id, work_date, shift_assignment_id, shift_id,
          post_id, site_id, scheduled_minutes, worked_minutes, late_minutes, exceptions)
       select $1, t.id, $2, '2026-12-07', gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
         $3, 480, $4, $5, $6::text[] from t`,
      [owner.orgId, id, office, 480 - late, late, late ? "{late}" : "{}"],
    );
  }
  await db.query("set session_replication_role = origin");
});

afterAll(async () => {
  await db.end();
});

describe("who saves a report", () => {
  it("lets each report builder save one, and every builder sees it", async () => {
    for (const [name, client] of [
      ["Owner", owner.client],
      ["Super admin", staff.superAdmin.client],
      ["HR", staff.hr.client],
      ["Admin", staff.admin.client],
      ["Ops", staff.ops.client],
      ["Finance", staff.finance.client],
    ] as const) {
      expect((await save(client, name)).error, name).toBeNull();
    }
    expect(await names(staff.finance.client)).toHaveLength(6);
  });

  it("gives a line manager and another company nothing", async () => {
    expect((await save(staff.lineManager.client, "Mine")).error?.code).toBe("42501");
    expect((await save(other.client, "Theirs")).error?.code).toBe("42501");
    expect(await names(staff.lineManager.client)).toEqual([]);
    expect(await names(other.client)).toEqual([]);
  });

  it("keeps changes to the person who saved it, an owner and a super admin", async () => {
    const { data } = await save(staff.hr.client, "HR's own");
    const rename = (client: Client, name: string) =>
      client.from("saved_reports").update({ name }).eq("id", data!.id).select("id");
    expect((await rename(staff.admin.client, "Taken")).data).toEqual([]);
    expect(
      (await staff.admin.client.from("saved_reports").delete().eq("id", data!.id).select("id"))
        .data,
    ).toEqual([]);
    expect((await rename(staff.hr.client, "Renamed")).data).toHaveLength(1);
    expect((await rename(staff.superAdmin.client, "By super admin")).data).toHaveLength(1);
    expect(
      (await owner.client.from("saved_reports").delete().eq("id", data!.id).select("id")).data,
    ).toHaveLength(1);
    const audit = await db.query(
      "select count(*)::int as n from public.audit_log where organisation_id = $1 and action like 'saved_reports.%'",
      [owner.orgId],
    );
    expect(audit.rows[0].n).toBeGreaterThanOrEqual(3);
  });

  it("refuses a layout or name that isn't one", async () => {
    expect((await save(owner.client, "Call 08030000001")).error?.code).toBe("23514");
    expect((await save(owner.client, "owner")).error?.code).toBe("23505");
    expect((await save(owner.client, "Bad", { columns: ["name; drop"] })).error?.code).toBe(
      "MLSV1",
    );
    expect((await save(owner.client, "Bad", { filters: { title: 1 } })).error?.code).toBe("MLSV1");
    expect((await save(owner.client, "Bad", { columns: [] })).error?.code).toBe("23514");
    expect((await save(owner.client, "Bad", { source: "payslips" })).error?.code).toBe("23514");
    expect((await save(owner.client, "Bad", { filters: { phone: "1" } })).error?.code).toBe(
      "MLSV1",
    );
    expect(
      (await save(owner.client, "Bad", { filters: { site: "08030000001" } })).error?.code,
    ).toBe("MLSV1");
    const fine = { from: "2026-12-01", group: "00000000-0000-4000-8000-000000000000" };
    expect((await save(owner.client, "Fine", { filters: fine })).error).toBeNull();
  });
});

describe("a shared layout", () => {
  const layout: ReportLayout = {
    source: "days",
    columns: ["name", "branch", "late_minutes"],
    filters: { ...DEFAULT_REPORT_FILTERS, period: "custom", from: "2026-12-01", to: "2026-12-31" },
    addUp: false,
  };
  const run = (
    client: Client,
    role: Parameters<typeof accessFromRole>[0],
    wanted: ReportLayout = layout,
  ) =>
    loadReport(
      {
        supabase: client,
        organisationId: owner.orgId,
        access: accessFromRole(role),
        today: TODAY,
        say: String,
      },
      wanted,
    );

  it("gives each person the rows their own role reads", async () => {
    expect((await run(staff.hr.client, "hr")).rows).toEqual([
      ["Ada Eze", "Ikeja", 20],
      ["Bola Eze", "Ikeja", 0],
    ]);
    // Finance reads only their own team's days: nobody here.
    expect((await run(staff.finance.client, "finance")).rows).toEqual([]);
    expect((await run(other.client, "owner")).rows).toEqual([]);
  });

  it("never carries a phone number, whatever columns are asked for", async () => {
    const all = await run(owner.client, "owner", {
      source: "people",
      columns: ["staff_id", "name", "job_title", "department", "branch", "line_manager"],
      filters: DEFAULT_REPORT_FILTERS,
      addUp: false,
    });
    expect(all.rows).toHaveLength(2);
    expect(JSON.stringify(all.rows)).not.toContain("8030000001");
  });

  it("never widens to everybody for a group that is gone or closed to the person", async () => {
    await expect(
      run(owner.client, "owner", {
        ...layout,
        filters: { ...layout.filters, group: "00000000-0000-4000-8000-000000000000" },
      }),
    ).rejects.toThrow(/saved group/);
  });

  const leaveLayout: ReportLayout = {
    source: "leave",
    columns: ["name", "from", "to"],
    filters: { ...DEFAULT_REPORT_FILTERS, period: "custom", from: "2026-01-01", to: "2026-12-31" },
    addUp: false,
  };
  const balances: ReportLayout = {
    source: "balances",
    columns: ["name", "leave_type", "left"],
    filters: DEFAULT_REPORT_FILTERS,
    addUp: false,
  };

  it("refuses balances to an operations manager, and years that aren't offered", async () => {
    await expect(run(staff.ops.client, "ops_manager", balances)).rejects.toThrow(/42501/);
    await expect(
      run(owner.client, "owner", {
        ...balances,
        filters: { ...DEFAULT_REPORT_FILTERS, year: "2019" },
      }),
    ).rejects.toThrow(/leave years/);
  });

  it("gives leavers their balances under Ended", async () => {
    await db.query(
      "update public.workers set status = 'ended', end_date = '2026-12-31' where id = $1",
      [bola],
    );
    const table = await run(owner.client, "owner", {
      ...balances,
      filters: { ...DEFAULT_REPORT_FILTERS, people: "ended" },
    });
    expect(table.rows.length).toBeGreaterThan(0);
    expect(new Set(table.rows.map((r) => r[0]))).toEqual(new Set(["Bola Eze"]));
  });

  it("never cuts the leave requests at the database's 500", async () => {
    // Written as stored, past the request screen's own rules: 1,101 requests in one year, 600 of
    // them on one day (split by status there).
    await db.query("set session_replication_role = replica");
    const type = await db.query<{ id: string }>(
      "select id from public.leave_types where organisation_id = $1 limit 1",
      [owner.orgId],
    );
    await db.query(
      `insert into public.leave_requests
         (organisation_id, worker_id, leave_type_id, start_date, end_date, leave_year, days,
          status, cancelled_at)
       select $1, $2, $3, d, d, 2026, 1,
         case when n % 2 = 0 then 'declined' else 'cancelled' end,
         case when n % 2 = 0 then null else now() end
       from generate_series(1, 1101) n,
         lateral (select case when n <= 600 then date '2026-03-02'
                              else date '2026-04-01' + (n % 200) end as d) x`,
      [owner.orgId, ada, type.rows[0]!.id],
    );
    await db.query("set session_replication_role = origin");
    expect((await run(owner.client, "owner", leaveLayout)).rows).toHaveLength(1101);
  });
});
