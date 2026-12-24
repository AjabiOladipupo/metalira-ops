/**
 * Slice 2.5: the org chart (docs/PHASE_12_WAVE_2.md "2.5"). Names, job titles and departments of
 * people who work here now, drawn from line managers, for managers only.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { chartTree } from "@/lib/own-fields";
import { loadOrgChart } from "@/server/people/own-fields";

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
const staff = {} as Record<"admin" | "hr" | "finance" | "ops_manager" | "line_manager", TestUser>;
/** The line manager's own record, with a boss above and two people below. */
const ids = {} as Record<"boss" | "lead" | "ngozi" | "tunde" | "below" | "gone" | "alone", string>;

async function addWorker(
  orgId: string,
  first: string,
  extra: Record<string, unknown> = {},
): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `OC-${randomUUID().slice(0, 8)}`,
      first_name: first,
      last_name: "Chart",
      phone: "08030000000",
      email: `${randomUUID()}@example.test`,
      job_title: `${first} title`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    } as never)
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function membershipOf(userId: string): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", userId)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

/** Someone's line manager named by login. The app sets that before a login has a record of its own. */
async function reportsToLogin(workerId: string, membershipId: string): Promise<void> {
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
    workerId,
    membershipId,
  ]);
  await db.query("commit");
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("chart-owner", "Org Chart Org");
  other = await createTenantUser("chart-other", "Other Chart Org");
  const { data: department } = await admin
    .from("departments")
    .insert({ organisation_id: owner.orgId, name: "Operations" })
    .select("id")
    .single();
  ids.boss = await addWorker(owner.orgId, "Boss");
  ids.lead = await addWorker(owner.orgId, "Lead", { line_manager_worker_id: ids.boss });
  for (const role of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`chart-${role}`, `${role} name`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
      worker_id: role === "line_manager" ? ids.lead : null,
    });
    expect(error).toBeNull();
  }
  ids.ngozi = await addWorker(owner.orgId, "Ngozi", {
    line_manager_worker_id: ids.lead,
    department_id: department!.id,
  });
  // The same person named by their login instead of their record: one person on the chart, not two.
  ids.tunde = await addWorker(owner.orgId, "Tunde");
  await reportsToLogin(ids.tunde, await membershipOf(staff.line_manager.id));
  ids.below = await addWorker(owner.orgId, "Below", { line_manager_worker_id: ids.ngozi });
  ids.gone = await addWorker(owner.orgId, "Gone", { line_manager_worker_id: ids.boss });
  ids.alone = await addWorker(owner.orgId, "Alone", { line_manager_worker_id: ids.gone });
  await db.query(
    "update public.workers set status = 'ended', end_date = current_date where id = $1",
    [ids.gone],
  );
  // The boss reports to HR, who isn't on the employee list.
  await reportsToLogin(ids.boss, await membershipOf(staff.hr.id));
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("the org chart", () => {
  it("shows owners, admins, HR and ops managers everyone who works here", async () => {
    for (const user of [owner, staff.admin, staff.hr, staff.ops_manager]) {
      const chart = await loadOrgChart(user.client, owner.orgId);
      expect(chart.scope).toBe("all");
      const by = new Map(chart.nodes.map((n) => [n.name, n]));
      expect([...by.keys()].sort()).toEqual([
        "Alone Chart",
        "Below Chart",
        "Boss Chart",
        "Lead Chart",
        "Ngozi Chart",
        "Tunde Chart",
        "hr name",
      ]);
      expect(by.get("hr name")).toMatchObject({ title: null, department: null, parent: null });
      expect(by.get("Boss Chart")!.parent).toBe(by.get("hr name")!.id);
      expect(by.get("Tunde Chart")!.parent).toBe(`w:${ids.lead}`);
      expect(by.get("Alone Chart")!.parent).toBeNull();
      expect(by.get("Ngozi Chart")).toEqual({
        id: `w:${ids.ngozi}`,
        name: "Ngozi Chart",
        title: "Ngozi title",
        department: "Operations",
        parent: `w:${ids.lead}`,
      });
    }
  });

  it("returns names, titles and departments and nothing else", async () => {
    const { data } = await owner.client.rpc("org_chart", { p_organisation_id: owner.orgId });
    const page = data as { rows: object[] };
    expect(Object.keys(page).sort()).toEqual(["me", "next", "rows", "scope", "total"]);
    for (const row of page.rows) {
      expect(Object.keys(row).sort()).toEqual(["department", "id", "name", "parent", "title"]);
    }
    expect(JSON.stringify(data)).not.toMatch(/0803|@|OC-/);
  });

  it("shows a line manager their team, themselves, and the people above by name", async () => {
    const chart = await loadOrgChart(staff.line_manager.client, owner.orgId);
    expect(chart).toMatchObject({ scope: "team", me: `w:${ids.lead}` });
    const seen = Object.fromEntries(chart.nodes.map((n) => [n.name, n.title]));
    expect(seen).toEqual({
      "hr name": null,
      "Boss Chart": null,
      "Lead Chart": "Lead title",
      "Ngozi Chart": "Ngozi title",
      "Tunde Chart": "Tunde title",
    });
    expect(chart.nodes.find((n) => n.name === "Boss Chart")!.department).toBeNull();
  });

  it("refuses Finance, workers and other companies", async () => {
    const worker = await createTestUser("chart-worker");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: worker.id,
      role: "worker",
      worker_id: ids.ngozi,
    });
    for (const user of [staff.finance, worker, other]) {
      const { error } = await user.client.rpc("org_chart", { p_organisation_id: owner.orgId });
      expect(error?.code).toBe("42501");
    }
  });

  it("ends when a manager's login is later linked to a record under them", async () => {
    const company = await createTenantUser("chart-loop", "Loop Chart Org");
    const top = await addWorker(company.orgId, "Top");
    const mid = await addWorker(company.orgId, "Mid", { line_manager_worker_id: top });
    const midLogin = await createTestUser("chart-loop-mid");
    await insertMembership(admin, {
      organisation_id: company.orgId,
      user_id: midLogin.id,
      role: "admin",
      worker_id: mid,
    });
    const { data: membership } = await admin
      .from("memberships")
      .select("id")
      .eq("user_id", midLogin.id)
      .single();
    await reportsToLogin(top, membership!.id);
    const lead = await createTestUser("chart-loop-lead");
    await insertMembership(admin, {
      organisation_id: company.orgId,
      user_id: lead.id,
      role: "line_manager",
      worker_id: top,
    });
    for (const client of [company.client, lead.client]) {
      const chart = await loadOrgChart(client, company.orgId);
      const tree = chartTree(chart.nodes);
      expect(chart.nodes).toHaveLength(2);
      expect(tree.roots).toHaveLength(1);
    }
  });

  it("reads 2,000 people in pages of 500 quickly, with and without fresh statistics", async () => {
    const company = await createTenantUser("chart-big", "Big Chart Org");
    await db.query(
      `insert into public.workers
         (organisation_id, staff_id, first_name, last_name, job_title, employment_type, start_date)
       select $1, 'C' || n, 'Person', n::text, 'Guard', 'permanent', '2025-01-06'
       from generate_series(1, 2000) n`,
      [company.orgId],
    );
    // Each person reports to the one 8 places before a tenth of their number: about 4 levels.
    await db.query(
      `update public.workers w set line_manager_worker_id = m.id
       from public.workers m
       where w.organisation_id = $1 and m.organisation_id = $1
         and w.staff_id <> 'C1' and m.staff_id = 'C' || greatest(1, substr(w.staff_id, 2)::int / 10)
         and m.id <> w.id`,
      [company.orgId],
    );
    // Half of them have a login, as in a company that uses the worker app.
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, worker_id, packs)
       select $1, gen_random_uuid(), 'worker', w.id, '{worker}' from public.workers w
       where w.organisation_id = $1 and substr(w.staff_id, 2)::int % 2 = 0`,
      [company.orgId],
    );
    await db.query("commit");
    for (const fresh of [false, true]) {
      if (fresh) await db.query("analyze public.workers");
      const started = Date.now();
      const chart = await loadOrgChart(company.client, company.orgId);
      const took = Date.now() - started;
      expect(chart.nodes).toHaveLength(2000);
      expect(new Set(chart.nodes.map((n) => n.id)).size).toBe(2000);
      expect(chartTree(chart.nodes).roots).toHaveLength(1);
      console.log(`org chart, 2,000 people, ${fresh ? "fresh" : "stale"} statistics: ${took} ms`);
      expect(took).toBeLessThan(3_000);
    }
  }, 120_000);
});
