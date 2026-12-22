/**
 * Slice 13.13: what project_totals and project_task_totals add to project_budget's money (compared figure by figure in
 * project-budget.test.ts and project-labour-engine.test.ts): task counts past the API's 1,000-row
 * cap, targets off track, a role that shows Projects only, and who may call it.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { recordReadingSpec, retireKpiSpec, saveKpiSpec } from "@/server/projects/kpis";
import { loadProjectChoices, loadProjects, saveProjectSpec } from "@/server/projects/projects";
import { loadProjectTotals, loadProjectWork } from "@/server/projects/totals";

import { expectTotalsMatchBudgets } from "./helpers/project-totals";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  useAdvancedProjectTools,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const READS = ["project_totals", "project_task_totals"] as const;

let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let project = "";
let otherProject = "";
let me = "";

const ctx = (user: TenantUser) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: user.orgId,
  role: "owner" as const,
});

const addProject = async (user: TenantUser, name: string) =>
  (
    await runMutation(ctx(user), saveProjectSpec, {
      name,
      projectType: "internal",
      kind: "digital",
      status: "active",
    })
  ).id;

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  db = await pgClient();
  owner = await createTenantUser("totals-owner", "Totals Org");
  other = await createTenantUser("totals-other", "Totals Other Org");
  await useAdvancedProjectTools(owner.orgId);
  project = await addProject(owner, "Big fit-out");
  otherProject = await addProject(other, "Someone else's job");
  const membership = await db.query<{ id: string }>(
    "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, owner.id],
  );
  me = membership.rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await db?.end();
});

/** Tasks written straight to the table (the screens stop at 500 a project). */
async function addTasks(
  count: number,
  status: string,
  dueInDays: number | null,
  assignee?: string,
) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.project_tasks
         (organisation_id, project_id, title, status, due_date, assignee_membership_id)
       select $1, $2, 'Task ' || n, $3, private.org_today($1) + $4::int, $5
       from generate_series(1, $6::int) n`,
      [owner.orgId, project, status, dueInDays, assignee ?? null, count],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

describe("project_totals", () => {
  it("counts every task past the API's 1,000 rows", async () => {
    await addTasks(700, "done", -30);
    await addTasks(600, "todo", -1);
    await addTasks(40, "blocked", 0, me);
    await addTasks(30, "in_progress", 5);
    await addTasks(20, "cancelled", -90);
    const { data } = await owner.client.from("project_tasks").select("id").limit(20_000);
    expect(data).toHaveLength(1000);
    const { rows } = await db.query<{ yesterday: string }>(
      "select (private.org_today($1) - 1)::text as yesterday",
      [owner.orgId],
    );
    const work = await loadProjectWork(owner.client, owner.orgId);
    expect(work.get(project)!.tasks).toEqual({
      todo: 600,
      in_progress: 30,
      blocked: 40,
      done: 700,
      // Due today isn't overdue; done and cancelled tasks never are.
      overdue: 600,
      nextDue: rows[0]!.yesterday,
      mine: true,
    });
  });

  it("reads the project list past 1,000 projects, newest first", async () => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.projects (organisation_id, name, project_type, kind, status, created_at)
       select $1, 'Old job ' || n, 'internal', 'digital', 'cancelled', now() - n * interval '1 day'
       from generate_series(1, 1005) n`,
      [owner.orgId],
    );
    await db.query("commit");
    const list = await loadProjects(owner.client, owner.orgId);
    expect(list).toHaveLength(1006);
    expect(list.slice(0, 3).map((p) => p.name)).toEqual(["Big fit-out", "Old job 1", "Old job 2"]);
    expect((await loadProjectTotals(owner.client, owner.orgId)).projects.size).toBe(1006);
    expect((await loadProjectWork(owner.client, owner.orgId)).size).toBe(1006);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "delete from public.projects where organisation_id = $1 and name like 'Old job %'",
      [owner.orgId],
    );
    await db.query("commit");
  });

  it("offers every client, contract and site to a project, past 1,000", async () => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (organisation_id, name)
       select $1, 'Client ' || lpad(n::text, 4, '0') from generate_series(1, 1005) n`,
      [owner.orgId],
    );
    await db.query(
      `insert into public.sites (organisation_id, name, kind)
       select $1, 'Branch ' || lpad(n::text, 4, '0'), 'office' from generate_series(1, 1005) n`,
      [owner.orgId],
    );
    await db.query("commit");
    const choices = await loadProjectChoices(owner.client, owner.orgId);
    expect(choices.clients).toHaveLength(1005);
    const branches = choices.sites.filter((s) => s.label.startsWith("Branch "));
    expect(branches).toHaveLength(1005);
    expect(choices.clients.at(-1)!.label).toBe("Client 1005");
    expect(branches[0]!.label).toBe("Branch 0001 (office)");
  });

  it("counts a target as off track by its reading in force, and never a retired one", async () => {
    const off = async () =>
      (await loadProjectWork(owner.client, owner.orgId)).get(project)!.targetsOffTrack;
    const { id: kpi } = await runMutation(ctx(owner), saveKpiSpec, {
      projectId: project,
      name: "Rooms handed over",
      unit: "%",
      direction: "higher",
      target: "95",
      amber: "80",
    });
    expect(await off(), "no reading yet").toBe(0);
    const day = async (ago: number) =>
      (
        await db.query<{ d: string }>("select (private.org_today($1) - $2::int)::text as d", [
          owner.orgId,
          ago,
        ])
      ).rows[0]!.d;
    const record = (value: string, measuredOn: string, more: Record<string, string> = {}) =>
      runMutation(ctx(owner), recordReadingSpec, {
        projectId: project,
        kpiId: kpi,
        value,
        measuredOn,
        ...more,
      });
    await record("40", await day(9));
    expect(await off()).toBe(1);
    await record("85", await day(5));
    expect(await off(), "at risk isn't off track").toBe(0);
    const { id: wrong } = await record("50", await day(2));
    expect(await off()).toBe(1);
    await record("97", await day(2), { correctsId: wrong, note: "Read the wrong floor" });
    expect(await off(), "the corrected reading no longer counts").toBe(0);
    await record("10", await day(0));
    expect(await off()).toBe(1);
    await runMutation(ctx(owner), retireKpiSpec, { projectId: project, kpiId: kpi });
    expect(await off()).toBe(0);
  });

  it("gives a role that shows Projects only the budget, tasks and labour, never costs or stock", async () => {
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Projects and nothing else",
      p_packs: ["line_manager", "projects"],
      p_areas: ["projects"],
    });
    expect(made.error).toBeNull();
    const user: TestUser = await createTestUser("totals-pm");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    const totals = await loadProjectTotals(user.client, owner.orgId);
    expect(totals.seen).toEqual({ costs: false, materials: false, labour: true });
    expect(totals.projects.get(project)).toMatchObject({ costsKobo: null, materialsKobo: null });
    const work = await loadProjectWork(user.client, owner.orgId);
    expect(work.get(project)!.tasks.mine, "the owner's tasks aren't theirs").toBe(false);
    expect(await expectTotalsMatchBudgets(user.client, db, owner.orgId)).toBe(1);
  });

  it("answers only for a company the caller belongs to, and never signed out or by secret key", async () => {
    const own = await loadProjectTotals(other.client, other.orgId);
    expect([...own.projects.keys()]).toEqual([otherProject]);
    expect([...(await loadProjectWork(other.client, other.orgId)).keys()]).toEqual([otherProject]);
    for (const read of READS) {
      for (const client of [other.client, anonClient(), adminClient()]) {
        const { data, error } = await client.rpc(read, { p_organisation_id: owner.orgId });
        expect(data).toBeNull();
        expect(error?.code).toBe("42501");
      }
      const { data, error } = await owner.client.rpc(read, { p_organisation_id: randomUUID() });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
    }
  });

  it("follows the parts Metalira support switches off for the company, as project_budget does", async () => {
    const set = (column: "projects_enabled" | "costs_enabled" | "stores_enabled", on: boolean) =>
      db.query(`update public.organisations set ${column} = $2 where id = $1`, [owner.orgId, on]);
    const totals = async () => (await loadProjectTotals(owner.client, owner.orgId)).seen;
    try {
      await set("costs_enabled", false);
      expect(await totals()).toEqual({ costs: false, materials: false, labour: true });
      await expectTotalsMatchBudgets(owner.client, db, owner.orgId);
      await set("costs_enabled", true);

      await set("stores_enabled", false);
      expect(await totals()).toEqual({ costs: true, materials: false, labour: true });
      await expectTotalsMatchBudgets(owner.client, db, owner.orgId);
      await set("stores_enabled", true);

      await set("projects_enabled", false);
      for (const read of READS) {
        const { data, error } = await owner.client.rpc(read, { p_organisation_id: owner.orgId });
        expect(data).toBeNull();
        expect(error).not.toBeNull();
      }
    } finally {
      await set("costs_enabled", true);
      await set("stores_enabled", true);
      await set("projects_enabled", true);
    }
    expect(await totals()).toEqual({ costs: true, materials: true, labour: true });
  });

  it("refuses a session that has ended", async () => {
    await db.query("delete from auth.sessions where user_id = $1", [other.id]);
    for (const read of READS) {
      const { data, error } = await other.client.rpc(read, { p_organisation_id: other.orgId });
      expect(data).toBeNull();
      expect(error?.code).toBe("42501");
    }
  });
});
