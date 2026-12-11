/**
 * Slice 8.1, phases and tasks, against the real database (migration
 * 20261211110000_project_tasks.sql):
 * - Who writes: project runners (owner, ops manager, the Projects pack) through the definers;
 *   Finance reads and is refused writes; another company reads nothing and is refused; a custom
 *   role hiding Projects is refused (MLAR1) and reads nothing. Nobody signed in writes a table.
 * - Rules: no loop in "waits for", even for the table owner (MLPT4); done waits for what it waits
 *   for (MLPT5); a task is never deleted (MLPT2); a cancelled project is read-only (MLPT7); the
 *   assignee is a project member or a worker of the company (MLPT3).
 * - Assignees: the manager a task is for moves its status (never cancels) and ticks its
 *   checklist; a worker marks their own task done or not done, reads it through my_project_tasks
 *   only (names, never the project's details), and nobody else's (MLPT6).
 * - Templates apply all or nothing; reminders are claimed once a task a day; rows are audited.
 */
import { randomBytes } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { findTemplate } from "@/lib/project-templates";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveProjectSpec, setProjectMemberSpec } from "@/server/projects/projects";
import {
  applyTemplateSpec,
  loadMyTasks,
  loadProjectPlan,
  saveTaskSpec,
  setDependencySpec,
} from "@/server/projects/tasks";
import type { Database } from "@/types/db";

import {
  adminClient,
  anonClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let lineManager: TestUser;
let outsider: TestUser;
let hidden: TestUser;
let project = "";
let cancelledProject = "";
let me = "";
let colleague = "";
let meClient: Client;
let colleagueClient: Client;
const membershipOf = new Map<string, string>();

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

let counter = 0;
async function addWorker(): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PT-${String(counter).padStart(4, "0")}-${randomBytes(2).toString("hex")}`,
      first_name: "Ngozi",
      last_name: `Okafor ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerSession(workerId: string): Promise<Client> {
  const invite = await owner.client.rpc("create_worker_invites", {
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
  const accepted = await admin.rpc("accept_worker_invite", {
    p_token: invite.data![0]!.token,
    p_auth_user_id: login.data.user!.id,
    p_pin_hash: PIN_HASH,
  });
  expect(accepted.error).toBeNull();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  expect(link.error).toBeNull();
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  return client;
}

async function customRoleUser(label: string, packs: Role[], areas: string[]): Promise<TestUser> {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: `Tasks ${label}`,
    p_packs: packs,
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(label);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: made.data!,
  });
  expect(error).toBeNull();
  expect((await user.client.rpc("accept_membership_invite", { p_token: token! })).error).toBeNull();
  return user;
}

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

async function dbCode(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

const task = (user: { client: Client }, args: Record<string, unknown>) =>
  user.client.rpc("save_project_task", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    ...args,
  } as never);

const status = (client: Client, taskId: string, value: string) =>
  client.rpc("set_project_task_status", {
    p_organisation_id: owner.orgId,
    p_task_id: taskId,
    p_status: value,
  });

const waitsFor = (client: Client, taskId: string, on: string, remove = false) =>
  client.rpc("set_project_task_dependency", {
    p_organisation_id: owner.orgId,
    p_task_id: taskId,
    p_depends_on_task_id: on,
    p_remove: remove,
  });

const idOf = (data: unknown) => (data as { id: string }).id;

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tasks-owner", "Project Tasks Org");
  other = await createTenantUser("tasks-other", "Project Tasks Other Org");
  finance = await createTestUser("tasks-fin");
  ops = await createTestUser("tasks-ops");
  lineManager = await createTestUser("tasks-lm");
  outsider = await createTestUser("tasks-outsider");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(lineManager, "line_manager");
  await addMember(outsider, "line_manager");
  hidden = await customRoleUser("tasks-hidden", ["ops_manager"], ["attendance", "costs"]);
  const memberships = await db.query<{ id: string; user_id: string }>(
    `select id::text, user_id::text from public.memberships where organisation_id = $1`,
    [owner.orgId],
  );
  for (const m of memberships.rows) membershipOf.set(m.user_id, m.id);

  ({ id: project } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
    name: "Website rebuild",
    projectType: "internal",
    kind: "digital",
    startDate: "2026-11-02",
    status: "active",
  }));
  ({ id: cancelledProject } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
    name: "Shelved audit",
    projectType: "internal",
    kind: "digital",
    status: "planning",
  }));
  await runMutation(ctxOf(owner, "owner"), setProjectMemberSpec, {
    projectId: project,
    membershipId: membershipOf.get(lineManager.id)!,
  });
  me = await addWorker();
  colleague = await addWorker();
  meClient = await workerSession(me);
  colleagueClient = await workerSession(colleague);
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("who writes the plan", () => {
  let phase = "";

  it("lets runners add phases and tasks, and every row is audited", async () => {
    const saved = await owner.client.rpc("save_project_phase", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
      p_name: "Discovery",
    });
    expect(saved.error).toBeNull();
    phase = idOf(saved.data);
    const second = await ops.client.rpc("save_project_phase", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
      p_name: "Build",
    });
    expect(second.error).toBeNull();
    const { rows } = await db.query<{ name: string; position: number }>(
      `select name, position from public.project_phases where project_id = $1 order by position`,
      [project],
    );
    expect(rows).toEqual([
      { name: "Discovery", position: 1 },
      { name: "Build", position: 2 },
    ]);

    const { id } = await runMutation(ctxOf(ops, "ops_manager"), saveTaskSpec, {
      projectId: project,
      phaseId: phase,
      title: "Interview the client team",
      dueDate: "2026-11-10",
      priority: "high",
    });
    const audit = await db.query<{ action: string; actor_id: string }>(
      `select action, actor_id::text from public.audit_log where entity_id = $1`,
      [id],
    );
    expect(audit.rows).toEqual([{ action: "project_tasks.insert", actor_id: ops.id }]);
  });

  it("lets Finance read the plan but never write it", async () => {
    const read = await finance.client
      .from("project_tasks")
      .select("title")
      .eq("project_id", project);
    expect(read.data?.map((r) => r.title)).toContain("Interview the client team");
    expect((await task(finance, { p_title: "Finance task" })).error?.code).toBe("42501");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveTaskSpec, {
          projectId: project,
          title: "Finance task",
        }),
      ),
    ).toBe("forbidden");
  });

  it("refuses a role hiding Projects, and it reads nothing", async () => {
    expect((await task(hidden, { p_title: "Hidden task" })).error?.code).toBe("MLAR1");
    const read = await hidden.client.from("project_tasks").select("id").eq("project_id", project);
    expect(read.data).toEqual([]);
    const phases = await hidden.client
      .from("project_phases")
      .select("id")
      .eq("project_id", project);
    expect(phases.data).toEqual([]);
  });

  it("refuses another company, which reads nothing", async () => {
    expect((await task(other, { p_title: "Their task" })).error?.code).toBe("42501");
    for (const table of [
      "project_phases",
      "project_tasks",
      "project_task_dependencies",
      "project_task_checklist_items",
      "project_task_reminders",
    ] as const) {
      const read = await other.client.from(table).select("id").eq("organisation_id", owner.orgId);
      expect(read.data).toEqual([]);
    }
  });

  it("gives nobody signed in a write on the tables", async () => {
    const insert = await owner.client.from("project_tasks").insert({
      organisation_id: owner.orgId,
      project_id: project,
      title: "Direct insert",
    });
    expect(insert.error?.code).toBe("42501");
    const update = await owner.client
      .from("project_tasks")
      .update({ title: "Direct update" })
      .eq("project_id", project)
      .select("id");
    expect(update.error?.code ?? (update.data ?? []).length).toBeTruthy();
    const { rows } = await db.query(
      `select 1 from public.project_tasks where title = 'Direct update'`,
    );
    expect(rows).toEqual([]);
  });

  it("never deletes a task, even for the table owner", async () => {
    expect(await dbCode(`delete from public.project_tasks where project_id = $1`, [project])).toBe(
      "MLPT2",
    );
  });

  it("removes a phase only when it holds no task", async () => {
    expect(
      (
        await owner.client.rpc("remove_project_phase", {
          p_organisation_id: owner.orgId,
          p_phase_id: phase,
        })
      ).error?.code,
    ).toBe("MLPT1");
  });
});

describe("assignees", () => {
  it("takes a project member or a worker, never a manager off the project", async () => {
    expect(
      (
        await task(owner, {
          p_title: "Outsider task",
          p_assignee_membership_id: membershipOf.get(outsider.id),
        })
      ).error?.code,
    ).toBe("MLPT3");
    const otherWorker = await other.client
      .from("workers")
      .insert({
        organisation_id: other.orgId,
        staff_id: `PTO-${randomBytes(2).toString("hex")}`,
        first_name: "Other",
        last_name: "Worker",
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(
      (await task(owner, { p_title: "Foreign worker", p_assignee_worker_id: otherWorker.data?.id }))
        .error?.code,
    ).toMatch(/^(MLPT3|23503)$/);
  });

  it("lets the manager a task is for move it, never cancel it, and not someone else's", async () => {
    const mine = idOf(
      (
        await task(owner, {
          p_title: "Write the content plan",
          p_assignee_membership_id: membershipOf.get(lineManager.id),
        })
      ).data,
    );
    const notMine = idOf((await task(owner, { p_title: "Pick the hosting" })).data);
    expect((await status(lineManager.client, mine, "in_progress")).error).toBeNull();
    expect((await status(lineManager.client, mine, "cancelled")).error?.code).toBe("MLPT6");
    expect((await status(lineManager.client, notMine, "done")).error?.code).toBe("MLPT6");
    const item = await owner.client.rpc("save_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_task_id: mine,
      p_label: "Home page copy",
    });
    expect(item.error).toBeNull();
    const ticked = await lineManager.client.rpc("tick_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_item_id: idOf(item.data),
      p_done: true,
    });
    expect(ticked.error).toBeNull();
    const { rows } = await db.query<{ done_by: string }>(
      `select done_by::text from public.project_task_checklist_items where id = $1`,
      [idOf(item.data)],
    );
    expect(rows[0]!.done_by).toBe(lineManager.id);
    // A line manager isn't a runner: no other writes.
    expect((await task(lineManager, { p_title: "Line manager task" })).error?.code).toBe("42501");
  });

  it("lets a worker read their own tasks by name only and mark them done or not done", async () => {
    const mine = idOf(
      (
        await task(owner, {
          p_title: "Photograph the office",
          p_notes: "Front desk and meeting rooms",
          p_assignee_worker_id: me,
          p_due_date: "2026-11-20",
        })
      ).data,
    );
    const theirs = idOf(
      (await task(owner, { p_title: "Collect the badges", p_assignee_worker_id: colleague })).data,
    );
    // Workers never read the tables.
    expect((await meClient.from("project_tasks").select("id")).data).toEqual([]);
    expect((await meClient.from("project_phases").select("id")).data).toEqual([]);
    const listed = await meClient.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(listed.error).toBeNull();
    expect(listed.data!.map((t) => [t.title, t.project_name, t.as_worker])).toEqual([
      ["Photograph the office", "Website rebuild", true],
    ]);
    expect(Object.keys(listed.data![0]!).sort()).toEqual(
      [
        "as_worker",
        "checklist",
        "done_at",
        "due_date",
        "notes",
        "phase_name",
        "priority",
        "project_id",
        "project_name",
        "start_date",
        "status",
        "task_id",
        "title",
        "waiting_on",
      ].sort(),
    );

    expect((await status(meClient, mine, "in_progress")).error?.code).toBe("MLPT6");
    expect((await status(meClient, mine, "done")).error).toBeNull();
    expect((await status(meClient, mine, "todo")).error).toBeNull();
    expect((await status(meClient, theirs, "done")).error?.code).toBe("MLPT6");
    expect((await status(colleagueClient, mine, "done")).error?.code).toBe("MLPT6");
    expect(
      (
        await meClient.rpc("save_project_phase", {
          p_organisation_id: owner.orgId,
          p_project_id: project,
          p_name: "Worker phase",
        } as never)
      ).error?.code,
    ).toBe("42501");

    const viaServer = await loadMyTasks(meClient, owner.orgId);
    expect(viaServer.map((t) => t.title)).toEqual(["Photograph the office"]);
    const colleagueTasks = await loadMyTasks(colleagueClient, owner.orgId);
    expect(colleagueTasks.map((t) => t.title)).toEqual(["Collect the badges"]);
  });
});

describe("waits for", () => {
  let a = "";
  let b = "";
  let c = "";

  beforeAll(async () => {
    a = idOf((await task(owner, { p_title: "Agree the sitemap" })).data);
    b = idOf((await task(owner, { p_title: "Design the pages" })).data);
    c = idOf((await task(owner, { p_title: "Build the pages" })).data);
  });

  it("refuses a loop through the definer and for the table owner", async () => {
    await runMutation(ctxOf(owner, "owner"), setDependencySpec, { taskId: b, dependsOnTaskId: a });
    expect((await waitsFor(owner.client, c, b)).error).toBeNull();
    expect((await waitsFor(owner.client, a, c)).error?.code).toBe("MLPT4");
    expect((await waitsFor(owner.client, a, a)).error?.code).toBe("MLPT4");
    expect(
      await dbCode(
        `insert into public.project_task_dependencies (organisation_id, project_id, task_id, depends_on_task_id)
         values ($1, $2, $3, $4)`,
        [owner.orgId, project, a, c],
      ),
    ).toBe("MLPT4");
    expect(
      await dbCode(
        `update public.project_task_dependencies set depends_on_task_id = $1 where task_id = $2`,
        [c, b],
      ),
    ).toBe("MLPTA");
  });

  it("refuses done while a task it waits for is open, and allows it once that is done", async () => {
    expect((await status(owner.client, c, "done")).error?.code).toBe("MLPT5");
    expect((await status(owner.client, a, "done")).error).toBeNull();
    expect((await status(owner.client, b, "cancelled")).error).toBeNull();
    expect((await status(owner.client, c, "done")).error).toBeNull();
    const plan = await loadProjectPlan(owner.client, owner.orgId, project);
    const built = plan.tasks.find((t) => t.id === c)!;
    expect(built.status).toBe("done");
    expect(built.waitsFor).toEqual([b]);
  });

  it("removes a dependency and audits it", async () => {
    expect((await waitsFor(owner.client, c, b, true)).error).toBeNull();
    const { rows } = await db.query<{ action: string }>(
      `select action from public.audit_log where organisation_id = $1
         and entity = 'project_task_dependencies' order by at`,
      [owner.orgId],
    );
    expect(rows.map((r) => r.action)).toEqual([
      "project_task_dependencies.insert",
      "project_task_dependencies.insert",
      "project_task_dependencies.delete",
    ]);
  });
});

describe("templates and cancelled projects", () => {
  it("applies a template all or nothing, dated from the project's start", async () => {
    const result = await runMutation(ctxOf(owner, "owner"), applyTemplateSpec, {
      projectId: project,
      template: "digital_delivery",
    });
    const template = findTemplate("digital_delivery")!;
    expect(result).toEqual({
      phases: template.phases.length,
      tasks: template.phases.reduce((n, p) => n + p.tasks.length, 0),
    });
    const bad = await owner.client.rpc("apply_project_template", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
      p_plan: [{ name: "Fine", tasks: [{ title: "x" }] }],
    });
    expect(bad.error).not.toBeNull();
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.project_phases where project_id = $1 and name = 'Fine'`,
      [project],
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("keeps a cancelled project read-only", async () => {
    const t = idOf(
      (await task(owner, { p_project_id: cancelledProject, p_title: "Before the cancel" })).data,
    );
    await db.query(`update public.projects set status = 'cancelled' where id = $1`, [
      cancelledProject,
    ]);
    expect(
      (await task(owner, { p_project_id: cancelledProject, p_title: "After the cancel" })).error
        ?.code,
    ).toBe("MLPT7");
    expect((await status(owner.client, t, "done")).error?.code).toBe("MLPT7");
  });
});

describe("overdue reminders", () => {
  it("claims a task once a day, for the secret key only", async () => {
    const overdue = idOf(
      (
        await task(owner, {
          p_title: "Renew the domain",
          p_assignee_worker_id: me,
          p_due_date: "2026-01-05",
        })
      ).data,
    );
    expect(
      (await owner.client.rpc("claim_project_task_reminders", { p_limit: 10 })).error?.code,
    ).toBe("42501");
    const first = await admin.rpc("claim_project_task_reminders", { p_limit: 500 });
    expect(first.error).toBeNull();
    const mine = (first.data ?? []).filter((r) => r.organisation_id === owner.orgId);
    expect(mine.map((r) => r.task_id)).toContain(overdue);
    expect(mine.find((r) => r.task_id === overdue)).toMatchObject({
      title: "Renew the domain",
      project_name: "Website rebuild",
      assignee_worker_id: me,
    });
    const again = await admin.rpc("claim_project_task_reminders", { p_limit: 500 });
    expect((again.data ?? []).map((r) => r.task_id)).not.toContain(overdue);
    expect(
      await dbCode(`delete from public.project_task_reminders where task_id = $1`, [overdue]),
    ).toBe("MLPTA");
    const read = await finance.client
      .from("project_task_reminders")
      .select("id")
      .eq("task_id", overdue);
    expect(read.data).toEqual([]);
    const ownerRead = await owner.client
      .from("project_task_reminders")
      .select("id")
      .eq("task_id", overdue);
    expect(ownerRead.data).toHaveLength(1);
  });
});
