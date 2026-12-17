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
  useAdvancedProjectTools,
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

type Claimed = Database["public"]["Functions"]["claim_project_task_reminders"]["Returns"];

/** Claims every reminder due in the database now (other test companies' too), in batches. */
async function claimAll(): Promise<Claimed> {
  const all: Claimed = [];
  for (let i = 0; i < 50; i += 1) {
    const { data, error } = await admin.rpc("claim_project_task_reminders", { p_assignees: 100 });
    expect(error).toBeNull();
    all.push(...(data ?? []));
    if ((data ?? []).length === 0) break;
  }
  return all;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tasks-owner", "Project Tasks Org");
  other = await createTenantUser("tasks-other", "Project Tasks Other Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(other.orgId);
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
      (await owner.client.rpc("claim_project_task_reminders", { p_assignees: 10 })).error?.code,
    ).toBe("42501");
    const mine = (await claimAll()).filter((r) => r.organisation_id === owner.orgId);
    expect(mine.map((r) => r.task_id)).toContain(overdue);
    expect(mine.find((r) => r.task_id === overdue)).toMatchObject({
      title: "Renew the domain",
      project_name: "Website rebuild",
      assignee_worker_id: me,
    });
    expect((await claimAll()).map((r) => r.task_id)).not.toContain(overdue);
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

describe("review fixes (11 Dec 2026)", () => {
  it("L1: an ended worker reads no task and can't change one or tick it", async () => {
    const leaver = await addWorker();
    const leaverClient = await workerSession(leaver);
    const t = idOf(
      (await task(owner, { p_title: "Return the laptop", p_assignee_worker_id: leaver })).data,
    );
    const item = await owner.client.rpc("save_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_task_id: t,
      p_label: "Charger",
    });
    expect(item.error).toBeNull();
    const before = await leaverClient.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(before.data?.map((r) => r.title)).toEqual(["Return the laptop"]);

    await db.query(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [leaver],
    );
    const after = await leaverClient.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(after.data ?? []).toEqual([]);
    expect(["MLPT6", "42501"]).toContain((await status(leaverClient, t, "done")).error?.code);
    const tick = await leaverClient.rpc("tick_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_item_id: idOf(item.data),
      p_done: true,
    });
    expect(["MLPT6", "42501"]).toContain(tick.error?.code);
  });

  it("L3: a manager taken off the project keeps no task of it until added back", async () => {
    const helper = await createTestUser("tasks-helper");
    await addMember(helper, "line_manager");
    const membership = await db.query<{ id: string }>(
      "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, helper.id],
    );
    const helperMembership = membership.rows[0]!.id;
    await runMutation(ctxOf(owner, "owner"), setProjectMemberSpec, {
      projectId: project,
      membershipId: helperMembership,
    });
    const t = idOf(
      (
        await task(owner, {
          p_title: "Order the signage",
          p_assignee_membership_id: helperMembership,
          p_due_date: "2026-01-02",
        })
      ).data,
    );
    const item = await owner.client.rpc("save_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_task_id: t,
      p_label: "Proof approved",
    });
    expect(item.error).toBeNull();
    const seen = await helper.client.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(seen.data?.map((r) => r.title)).toEqual(["Order the signage"]);

    await runMutation(ctxOf(owner, "owner"), setProjectMemberSpec, {
      projectId: project,
      membershipId: helperMembership,
      remove: true,
    });
    const gone = await helper.client.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(gone.data ?? []).toEqual([]);
    expect((await status(helper.client, t, "in_progress")).error?.code).toBe("MLPT6");
    const tick = await helper.client.rpc("tick_project_checklist_item", {
      p_organisation_id: owner.orgId,
      p_item_id: idOf(item.data),
      p_done: true,
    });
    expect(tick.error?.code).toBe("MLPT6");
    expect((await claimAll()).map((r) => r.task_id)).not.toContain(t);
  });

  it("L4: claims people in turns across companies, each with all their tasks, once a day", async () => {
    const otherProject = await db.query<{ id: string }>(
      `insert into public.projects (organisation_id, name, project_type, client_id, status)
       values ($1, 'Fair turns', 'internal', null, 'active') returning id::text`,
      [other.orgId],
    );
    const fair = await db.query<{ id: string }>(
      `insert into public.projects (organisation_id, name, project_type, client_id, status)
       values ($1, 'Fair turns here', 'internal', null, 'active') returning id::text`,
      [owner.orgId],
    );
    const worker = async (orgId: string) => {
      const { data, error } = await admin
        .from("workers")
        .insert({
          organisation_id: orgId,
          staff_id: `PTF-${randomBytes(3).toString("hex")}`,
          first_name: "Turn",
          last_name: "Taker",
          employment_type: "permanent",
          start_date: "2025-01-06",
        })
        .select("id")
        .single();
      expect(error).toBeNull();
      return data!.id;
    };
    const addDue = async (orgId: string, projectId: string, workerId: string, due: string) =>
      (
        await db.query<{ id: string }>(
          `insert into public.project_tasks (organisation_id, project_id, title, assignee_worker_id, due_date)
           values ($1, $2, 'Old task', $3, $4) returning id::text`,
          [orgId, projectId, workerId, due],
        )
      ).rows[0]!.id;
    const a1 = await worker(owner.orgId);
    const a2 = await worker(owner.orgId);
    const b1 = await worker(other.orgId);
    // The oldest deadlines in the database, so these people come first in their turns.
    const a1First = await addDue(owner.orgId, fair.rows[0]!.id, a1, "2000-01-01");
    const a1Second = await addDue(owner.orgId, fair.rows[0]!.id, a1, "2000-01-05");
    const a2Task = await addDue(owner.orgId, fair.rows[0]!.id, a2, "2000-01-02");
    const b1Task = await addDue(other.orgId, otherProject.rows[0]!.id, b1, "2000-01-03");

    const first = await admin.rpc("claim_project_task_reminders", { p_assignees: 2 });
    expect(first.error).toBeNull();
    // Each company's first person, not this company's first two; all of a person's tasks.
    expect(new Set(first.data!.map((r) => r.task_id))).toEqual(
      new Set([a1First, a1Second, b1Task]),
    );
    const second = await admin.rpc("claim_project_task_reminders", { p_assignees: 1 });
    expect(second.data!.map((r) => r.task_id)).toEqual([a2Task]);

    // A person already reminded today isn't claimed again today, even for a new overdue task.
    const late = await addDue(owner.orgId, fair.rows[0]!.id, a1, "2000-01-04");
    expect((await claimAll()).map((r) => r.task_id)).not.toContain(late);
    expect(
      (await admin.rpc("claim_project_task_reminders", { p_assignees: 101 })).error?.code,
    ).toBe("22023");
  });

  it("L5: the SQL and TypeScript personal-number rules agree on other digit forms", async () => {
    const { hasPersonalNumber } = await import("@/lib/personal-number");
    for (const text of [
      "０８０３１２３４５６",
      "\u{1d7ce}\u{1d7cf}\u{1d7d0}\u{1d7d1}\u{1d7d2}\u{1d7d3}\u{1d7d4}\u{1d7d5}\u{1d7d6}\u{1d7d7}",
      "٠٨٠٣١٢٣٤٥٦",
      "۰۸۰۳۱۲۳۴۵۶",
      "PEN１２３４５６７８９０１２",
      "1234567890",
      "12 34 56 78 90",
      "Room １２, floor ３",
      "ops@example.test",
      "",
    ]) {
      const { rows } = await db.query<{ has: boolean }>(
        "select private.has_personal_number($1) as has",
        [text],
      );
      expect(rows[0]!.has, text).toBe(hasPersonalNumber(text));
    }
    expect((await task(owner, { p_title: "Call ０８０３１２３４５６" })).error?.code).toBe("22023");
  });

  it("L6a: a done task can't start waiting for an open one", async () => {
    const finished = idOf((await task(owner, { p_title: "Draft the brief" })).data);
    const open = idOf((await task(owner, { p_title: "Collect the logos" })).data);
    expect((await status(owner.client, finished, "done")).error).toBeNull();
    expect((await waitsFor(owner.client, finished, open)).error?.code).toBe("MLPTB");
    expect(
      await dbCode(
        `insert into public.project_task_dependencies (organisation_id, project_id, task_id, depends_on_task_id)
         values ($1, $2, $3, $4)`,
        [owner.orgId, project, finished, open],
      ),
    ).toBe("MLPTB");
    expect((await waitsFor(owner.client, open, finished)).error).toBeNull();
  });

  it("L6b: an edit saves only the task as the form showed it", async () => {
    const t = idOf(
      (
        await task(owner, {
          p_title: "Check the backups",
          p_assignee_membership_id: membershipOf.get(lineManager.id),
        })
      ).data,
    );
    const shown = await db.query<{ updated_at: string }>(
      "select updated_at::text from public.project_tasks where id = $1",
      [t],
    );
    // The assignee moves it on after the runner opened the edit form.
    expect((await status(lineManager.client, t, "in_progress")).error).toBeNull();
    const stale = await task(owner, {
      p_task_id: t,
      p_title: "Check the backups",
      p_status: "todo",
      p_expected_updated_at: shown.rows[0]!.updated_at,
    });
    expect(stale.error?.code).toBe("MLPTC");
    expect((await task(owner, { p_task_id: t, p_title: "Check the backups" })).error?.code).toBe(
      "MLPTC",
    );
    const plan = await loadProjectPlan(owner.client, owner.orgId, project);
    const current = plan.tasks.find((x) => x.id === t)!;
    expect(current.status).toBe("in_progress");
    const { id } = await runMutation(ctxOf(owner, "owner"), saveTaskSpec, {
      projectId: project,
      taskId: t,
      title: "Check the nightly backups",
      assignee: `m:${membershipOf.get(lineManager.id)}`,
      status: current.status,
      expectedUpdatedAt: current.updatedAt,
    });
    expect(id).toBe(t);
  });
});
