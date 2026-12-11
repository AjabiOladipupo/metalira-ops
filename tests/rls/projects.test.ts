/**
 * Slice 8.0, projects core, against the real database (migrations 20261211090000 and
 * 20261211100000_projects_core), through the server's own specs:
 * - Who: owner, super admin, admin, the operations manager and the Projects pack run projects
 *   (save_project, set_project_member, set_project_work); Finance reads them and is refused
 *   writes; HR and line managers keep reading them for mapping, as before; another company reads
 *   nothing and is refused (42501). A custom role hiding Projects is refused (MLAR1) and reads
 *   nothing; the Projects pack never stands alone on a role.
 * - Rules: a project's client and type never change (MLPJ1, even for the table owner); the
 *   contract is the client's (MLPJ2); the site is the client's, an office for an internal
 *   project, none for a digital one (MLPJ3); the manager runs projects (MLPJ4); dates (MLPJ6);
 *   names (MLPJ7).
 * - Members: added once, removed once, never edited or deleted (MLPJ5, MLPJA), audited.
 * - Work: approved Work Units at the project's site in a date range are tagged (only untagged
 *   ones) and untagged (only this project's); nothing else about a unit changes, and outside
 *   set_project_work the tag never changes (MLTA0). The summary is days and minutes, never pay.
 * - Costs and stock: a cost or an issue names a project (never a cancelled one, MLPJ8); a
 *   reversal keeps its original's project; a purchase names none (MLSK7).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AppArea } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  loadProjectPeople,
  loadProjectWorkSummary,
  saveProjectSpec,
  setProjectMemberSpec,
  setProjectWorkSpec,
} from "@/server/projects/projects";
import { logCostSpec } from "@/server/revenue/costs";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let lineManager: TestUser;
let runner: TestUser;
let hidden: TestUser;
let seed: GoldenUnbilled;
let officeId = "";
let clientProject = "";
let internalProject = "";
const membershipOf = new Map<string, string>();

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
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

/** The "Site projects" custom role's access, as the session would read it. */
const runnerCtx = () => ({
  ...ctxOf(runner, "custom"),
  access: {
    kind: "custom" as const,
    packs: new Set<Role>(["line_manager", "projects"]),
    customRole: { id: "custom", name: "Site projects" },
    areas: new Set<AppArea>(["timesheets", "projects", "costs"]),
    lira: false,
    label: "Site projects",
  },
});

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

/** A custom role made by the owner, given to a new user who accepts the invite. */
async function customRoleUser(
  label: string,
  name: string,
  packs: Role[],
  areas: string[],
): Promise<TestUser> {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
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

const rpcSave = (user: TestUser, args: Record<string, unknown>) =>
  user.client.rpc("save_project", {
    p_organisation_id: owner.orgId,
    p_name: `Refused ${randomUUID().slice(0, 6)}`,
    p_project_type: "internal",
    ...args,
  } as never);

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("projects-owner", "Projects Org");
  other = await createTenantUser("projects-other", "Projects Other Org");
  finance = await createTestUser("projects-fin");
  ops = await createTestUser("projects-ops");
  hr = await createTestUser("projects-hr");
  companyAdmin = await createTestUser("projects-admin");
  lineManager = await createTestUser("projects-lm");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  await addMember(lineManager, "line_manager");
  runner = await customRoleUser(
    "projects-runner",
    "Site projects",
    ["line_manager", "projects"],
    ["timesheets", "projects", "costs"],
  );
  hidden = await customRoleUser(
    "projects-hidden",
    "Operations without projects",
    ["ops_manager"],
    // CR.4: projects are read by every area that names them (mapping, billing); this role shows
    // none of them, so it reads no project and project members.
    ["attendance", "costs"],
  );
  seed = await seedGoldenUnbilled(owner.orgId);
  const office = await db.query<{ id: string }>(
    `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
    [owner.orgId],
  );
  officeId = office.rows[0]!.id;
  const memberships = await db.query<{ id: string; user_id: string }>(
    `select id::text, user_id::text from public.memberships where organisation_id = $1`,
    [owner.orgId],
  );
  for (const m of memberships.rows) membershipOf.set(m.user_id, m.id);
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the Projects pack", () => {
  it("never stands alone on a custom role, and is never a membership kind", async () => {
    const alone = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Projects only",
      p_packs: ["projects"],
      p_areas: ["projects"],
    });
    expect(alone.error?.code).toBe("22023");
    expect(
      await dbCode(
        `insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'projects')`,
        [owner.orgId, (await createTestUser("projects-kind")).id],
      ),
    ).toBe("23514");
    const { rows } = await db.query<{ packs: string[] }>(
      `select packs::text[] as packs from public.memberships where organisation_id = $1 and user_id = $2`,
      [owner.orgId, runner.id],
    );
    expect(rows[0]!.packs).toEqual(["line_manager", "projects"]);
  });
});

describe("adding and editing projects", () => {
  it("lets runners add client and internal projects, with the actor as manager by default", async () => {
    ({ id: clientProject } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      name: "Coastline refit",
      projectType: "client",
      kind: "physical",
      clientId: seed.coastline.clientId,
      contractId: seed.coastline.contractId,
      siteId: seed.coastline.siteId,
      startDate: "2026-10-01",
      targetDate: "2026-12-01",
      status: "active",
    }));
    ({ id: internalProject } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
      name: "Head office move",
      projectType: "internal",
      kind: "physical",
      siteId: officeId,
      status: "planning",
    }));
    const digital = await runMutation(runnerCtx(), saveProjectSpec, {
      name: "New website",
      projectType: "internal",
      kind: "digital",
      status: "planning",
    });
    await runMutation(ctxOf(companyAdmin, "admin"), saveProjectSpec, {
      name: "Marina audit",
      projectType: "client",
      kind: "digital",
      clientId: seed.marina.clientId,
      status: "planning",
    });
    const { rows } = await db.query(
      `select name, project_type, kind, client_id::text, site_id::text, status,
              manager_membership_id::text
       from public.projects where id = any($1::uuid[]) order by name`,
      [[clientProject, internalProject, digital.id]],
    );
    expect(rows).toEqual([
      {
        name: "Coastline refit",
        project_type: "client",
        kind: "physical",
        client_id: seed.coastline.clientId,
        site_id: seed.coastline.siteId,
        status: "active",
        manager_membership_id: membershipOf.get(owner.id),
      },
      {
        name: "Head office move",
        project_type: "internal",
        kind: "physical",
        client_id: null,
        site_id: officeId,
        status: "planning",
        manager_membership_id: membershipOf.get(ops.id),
      },
      {
        name: "New website",
        project_type: "internal",
        kind: "digital",
        client_id: null,
        site_id: null,
        status: "planning",
        manager_membership_id: membershipOf.get(runner.id),
      },
    ]);
  });

  it("refuses Finance, HR, line managers and another company; a hidden area is MLAR1", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveProjectSpec, {
          name: "Refused",
          projectType: "internal",
          kind: "physical",
          status: "planning",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await rpcSave(user, {})).error?.code).toBe(DENIED);
    }
    expect((await rpcSave(hidden, {})).error?.code).toBe("MLAR1");
    for (const user of [hidden, other]) {
      const { data } = await user.client
        .from("projects")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
    }
    // Finance reads; HR and line managers still read for mapping (as before 8.0).
    for (const user of [finance, hr, lineManager, runner, companyAdmin]) {
      const { data } = await user.client
        .from("projects")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect((data ?? []).length).toBeGreaterThanOrEqual(4);
    }
  });

  it("checks the client, contract, site, manager, dates and name", async () => {
    const save = (args: Record<string, unknown>) => rpcSave(owner, args);
    // MLPJ2: another client's contract; an internal project has none.
    expect(
      (
        await save({
          p_project_type: "client",
          p_client_id: seed.coastline.clientId,
          p_contract_id: seed.marina.contractId,
        })
      ).error?.code,
    ).toBe("MLPJ2");
    expect((await save({ p_contract_id: seed.marina.contractId })).error?.code).toBe("MLPJ2");
    // MLPJ3: another client's site, a client site on an internal project, a digital one's site.
    expect(
      (
        await save({
          p_project_type: "client",
          p_client_id: seed.coastline.clientId,
          p_site_id: seed.marina.siteId,
        })
      ).error?.code,
    ).toBe("MLPJ3");
    expect((await save({ p_site_id: seed.marina.siteId })).error?.code).toBe("MLPJ3");
    expect((await save({ p_kind: "digital", p_site_id: officeId })).error?.code).toBe("MLPJ3");
    // MLPJ4: the manager runs projects (HR doesn't).
    expect((await save({ p_manager_membership_id: membershipOf.get(hr.id) })).error?.code).toBe(
      "MLPJ4",
    );
    // MLPJ6: dates and status.
    expect(
      (await save({ p_start_date: "2026-12-10", p_target_date: "2026-12-01" })).error?.code,
    ).toBe("MLPJ6");
    expect((await save({ p_status: "closed" })).error?.code).toBe("MLPJ6");
    // MLPJ7: an internal project's name is the company's once.
    expect((await save({ p_name: "head office MOVE" })).error?.code).toBe("MLPJ7");
  });

  it("edits a project but never its client or type, even for the table owner (MLPJ1)", async () => {
    await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
      projectId: clientProject,
      name: "Coastline refit, phase 1",
      kind: "physical",
      contractId: seed.coastline.contractId,
      siteId: seed.coastline.siteId,
      managerMembershipId: membershipOf.get(runner.id),
      status: "active",
      startDate: "2026-10-01",
      targetDate: "2026-12-15",
    });
    const { rows } = await db.query(
      `select name, manager_membership_id::text as manager, target_date::text as target
       from public.projects where id = $1`,
      [clientProject],
    );
    expect(rows[0]).toEqual({
      name: "Coastline refit, phase 1",
      manager: membershipOf.get(runner.id),
      target: "2026-12-15",
    });
    expect(
      await dbCode(`update public.projects set client_id = $2 where id = $1`, [
        clientProject,
        seed.marina.clientId,
      ]),
    ).toBe("MLPJ1");
    expect(
      await dbCode(
        `update public.projects set project_type = 'internal', client_id = null where id = $1`,
        [clientProject],
      ),
    ).toBe("MLPJ1");
    const audit = await db.query<{ action: string }>(
      `select action from public.audit_log
       where organisation_id = $1 and entity = 'projects' and entity_id = $2 order by at`,
      [owner.orgId, clientProject],
    );
    expect(audit.rows.map((r) => r.action)).toEqual(["projects.insert", "projects.update"]);
  });

  it("lists managers by name for the pickers, never their contact details", async () => {
    const people = await loadProjectPeople(finance.client, owner.orgId);
    expect(people.find((p) => p.membershipId === membershipOf.get(runner.id))?.runsProjects).toBe(
      true,
    );
    expect(people.find((p) => p.membershipId === membershipOf.get(hr.id))?.runsProjects).toBe(
      false,
    );
    expect(JSON.stringify(people)).not.toContain("@");
    expect(await loadProjectPeople(other.client, owner.orgId)).toEqual([]);
    expect(
      (await hr.client.rpc("project_people", { p_organisation_id: owner.orgId })).error?.code,
    ).toBe(DENIED);
  });
});

describe("direct writes (review L4)", () => {
  it("renames only through save_project; a direct insert takes save_project's name rule", async () => {
    const rename = await hr.client
      .from("projects")
      .update({ name: "Renamed" } as never)
      .eq("id", clientProject);
    expect(rename.error?.code).toBe(DENIED);
    const direct = (name: string) =>
      hr.client
        .from("projects")
        .insert({ organisation_id: owner.orgId, client_id: seed.marina.clientId, name })
        .select("id");
    // The people import inserts new client projects as the person committing it.
    expect((await direct("Night patrol")).error).toBeNull();
    expect((await direct("X")).error?.code).toBe("22023");
    expect((await direct("Pay 0123456789 at the bank")).error?.code).toBe("22023");
    expect(
      await dbCode(`update public.projects set name = 'Y' where id = $1`, [clientProject]),
    ).toBe("22023");
  });
});

describe("members", () => {
  it("adds a manager once, removes them once, never edits or deletes a row", async () => {
    const add = (user: TestUser, remove = false) =>
      runMutation(ctxOf(owner, "owner"), setProjectMemberSpec, {
        projectId: clientProject,
        membershipId: membershipOf.get(user.id),
        remove,
      });
    await add(ops);
    await add(finance);
    expect(await refusedCode(() => add(ops))).toBe("invalid");
    expect((await add(finance, true)).removed).toBe(true);
    expect(await refusedCode(() => add(finance, true))).toBe("invalid");
    await add(finance);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), setProjectMemberSpec, {
          projectId: clientProject,
          membershipId: membershipOf.get(hr.id),
        }),
      ),
    ).toBe("forbidden");
    const { data } = await finance.client
      .from("project_members")
      .select("membership_id, removed_at")
      .eq("project_id", clientProject)
      .order("added_at");
    expect(data?.map((r) => [r.membership_id, r.removed_at === null])).toEqual([
      [membershipOf.get(ops.id), true],
      [membershipOf.get(finance.id), false],
      [membershipOf.get(finance.id), true],
    ]);
    const { data: none } = await hidden.client
      .from("project_members")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(none ?? []).toEqual([]);
    const row = await db.query<{ id: string }>(
      `select id::text from public.project_members where project_id = $1 and removed_at is not null`,
      [clientProject],
    );
    expect(
      await dbCode(`update public.project_members set removed_at = now() where id = $1`, [
        row.rows[0]!.id,
      ]),
    ).toBe("MLPJA");
    expect(
      await dbCode(`delete from public.project_members where id = $1`, [row.rows[0]!.id]),
    ).toBe("MLPJA");
    expect(
      (
        await finance.client.from("project_members").insert({
          organisation_id: owner.orgId,
          project_id: clientProject,
          membership_id: membershipOf.get(hr.id)!,
        } as never)
      ).error?.code,
    ).toBe(DENIED);
    const audit = await db.query<{ action: string; n: string }>(
      `select action, count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'project_members' group by action`,
      [owner.orgId],
    );
    expect(Object.fromEntries(audit.rows.map((r) => [r.action, Number(r.n)]))).toEqual({
      "project_members.insert": 3,
      "project_members.update": 1,
    });
  });
});

describe("tagging work", () => {
  it("tags the approved work at the project's site, only untagged, and untags only its own", async () => {
    const tag = (args: Record<string, unknown>) =>
      runMutation(runnerCtx(), setProjectWorkSpec, {
        projectId: clientProject,
        from: "2026-10-01",
        to: "2026-10-31",
        ...args,
      });
    expect(await tag({})).toEqual({ count: 42, untagged: false, skipped: 0 });
    expect((await tag({})).count).toBe(0);
    expect(await loadProjectWorkSummary(finance.client, owner.orgId, clientProject)).toEqual({
      units: 42,
      days: 22,
      workers: 42,
      minutes: 42 * 720,
      otMinutes: 6 * 120,
      jobs: 0,
      first: "2026-10-01",
      last: "2026-10-22",
    });
    expect(await tag({ untag: true, from: "2026-10-21", to: "2026-10-22" })).toEqual({
      count: 2,
      untagged: true,
      skipped: 0,
    });
    expect((await tag({ from: "2026-10-21", to: "2026-10-22" })).count).toBe(2);
    // Marina's work stays untagged.
    const { rows } = await db.query<{ site: string; n: string }>(
      `select site_id::text as site, count(*)::text as n from public.work_units
       where organisation_id = $1 and project_id = $2 group by site_id`,
      [owner.orgId, clientProject],
    );
    expect(rows).toEqual([{ site: seed.coastline.siteId, n: "42" }]);
  });

  it("refuses readers, long ranges, the future and a project with no site or contract", async () => {
    expect(
      (
        await finance.client.rpc("set_project_work", {
          p_organisation_id: owner.orgId,
          p_project_id: clientProject,
          p_from: "2026-10-01",
          p_to: "2026-10-31",
        })
      ).error?.code,
    ).toBe(DENIED);
    const rpc = (project: string, from: string, to: string) =>
      owner.client.rpc("set_project_work", {
        p_organisation_id: owner.orgId,
        p_project_id: project,
        p_from: from,
        p_to: to,
      });
    expect((await rpc(clientProject, "2025-09-30", "2026-10-01")).error?.code).toBe("MLPJ9");
    expect((await rpc(clientProject, lagosToday(), "2100-01-01")).error?.code).toBe("MLPJ9");
    const digital = await db.query<{ id: string }>(
      `select id::text from public.projects where organisation_id = $1 and name = 'New website'`,
      [owner.orgId],
    );
    expect((await rpc(digital.rows[0]!.id, "2026-10-01", "2026-10-31")).error?.code).toBe("MLPJ9");
    expect(
      (
        await hidden.client.rpc("project_work_summary", {
          p_organisation_id: owner.orgId,
          p_project_id: clientProject,
        })
      ).error?.code,
    ).toBe("MLAR1");
  });

  it("never lets two tag calls for different projects at one site overwrite each other (L1)", async () => {
    const { id: rival } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      name: "Coastline rival",
      projectType: "client",
      kind: "physical",
      clientId: seed.coastline.clientId,
      siteId: seed.coastline.siteId,
      status: "active",
    });
    expect(
      await runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
        projectId: clientProject,
        from: "2026-10-01",
        to: "2026-10-05",
        untag: true,
      }),
    ).toEqual({ count: 10, untagged: true, skipped: 0 });
    const a = await pgClient();
    const b = await pgClient();
    const claims = { sub: owner.id, role: "authenticated", amr: [{ method: "otp" }] };
    const call = (client: pg.Client, project: string) =>
      client.query<{ r: { count: number } }>(
        "select public.set_project_work($1, $2, '2026-10-01', '2026-10-05') as r",
        [owner.orgId, project],
      );
    try {
      for (const c of [a, b]) {
        await c.query("begin");
        await c.query("select set_config('request.jwt.claims', $1, true)", [
          await liveClaims(c, claims),
        ]);
      }
      expect((await call(a, clientProject)).rows[0]!.r.count).toBe(10);
      // B saw the units untagged, then waits on A's row locks and re-reads them.
      const waiting = call(b, rival);
      await new Promise((resolve) => setTimeout(resolve, 300));
      await a.query("commit");
      expect((await waiting).rows[0]!.r.count).toBe(0);
      await b.query("commit");
    } finally {
      await a.end();
      await b.end();
    }
    const { rows } = await db.query<{ project: string; n: string }>(
      `select project_id::text as project, count(*)::text as n from public.work_units
       where organisation_id = $1 and site_id = $2 and work_date between '2026-10-01' and '2026-10-05'
       group by project_id`,
      [owner.orgId, seed.coastline.siteId],
    );
    expect(rows).toEqual([{ project: clientProject, n: "10" }]);
  });

  it("untags a project's work wherever it is, after its site changes (L2)", async () => {
    const { id: marinaProject } = await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      name: "Marina hours",
      projectType: "client",
      kind: "physical",
      clientId: seed.marina.clientId,
      siteId: seed.marina.siteId,
      status: "active",
    });
    const work = (untag: boolean) =>
      runMutation(ctxOf(owner, "owner"), setProjectWorkSpec, {
        projectId: marinaProject,
        from: "2026-10-01",
        to: "2026-10-31",
        untag,
      });
    expect(await work(false)).toEqual({ count: 19, untagged: false, skipped: 0 });
    // The site comes off; the contract stays, so the project can still be found.
    await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      projectId: marinaProject,
      name: "Marina hours",
      kind: "physical",
      contractId: seed.marina.contractId,
      status: "active",
    });
    expect(await work(true)).toEqual({ count: 19, untagged: true, skipped: 0 });
    const { rows } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.work_units where project_id = $1`,
      [marinaProject],
    );
    expect(rows[0]!.n).toBe("0");
  });

  it("never changes a Work Unit's tag, or anything else, outside set_project_work", async () => {
    const unit = await db.query<{ id: string }>(
      `select id::text from public.work_units where organisation_id = $1 and project_id = $2 limit 1`,
      [owner.orgId, clientProject],
    );
    const id = unit.rows[0]!.id;
    expect(await dbCode(`update public.work_units set project_id = null where id = $1`, [id])).toBe(
      "MLTA0",
    );
    // With the flag but another column changed too.
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.project_work_tag', 'on', true)");
      expect(
        await dbCode(
          `update public.work_units set project_id = null, quantity_minutes = 1 where id = $1`,
          [id],
        ),
      ).toBe("MLTA0");
    } finally {
      await db.query("rollback");
    }
  });
});

describe("project tags on costs and stock", () => {
  let categoryId = "";

  it("logs a cost on a project, and its reversal keeps the project", async () => {
    const made = await owner.client.rpc("save_cost_category", {
      p_organisation_id: owner.orgId,
      p_name: "Site supplies",
      p_kind: "direct",
    });
    expect(made.error).toBeNull();
    categoryId = String((made.data as { id: string }).id);
    // The runner's role holds no Costs writer pack, so Costs refuses them.
    const cost = {
      categoryId,
      amount: "45,000",
      entryDate: "2026-10-15",
      schedule: "one_off",
      tagKind: "site",
      tagId: seed.coastline.siteId,
      description: "Scaffold hire",
      projectId: clientProject,
    };
    expect(await refusedCode(() => runMutation(runnerCtx(), logCostSpec, cost))).toBe("forbidden");
    const { id } = await runMutation(ctxOf(owner, "owner"), logCostSpec, cost);
    const reversed = await owner.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: id,
      p_reason: "Logged twice",
    });
    expect(reversed.error).toBeNull();
    const { rows } = await db.query<{ amount: string; project: string | null }>(
      `select amount_kobo::text as amount, project_id::text as project from public.cost_entries
       where organisation_id = $1 and (id = $2 or reverses_id = $2) order by amount_kobo desc`,
      [owner.orgId, id],
    );
    expect(rows).toEqual([
      { amount: "4500000", project: clientProject },
      { amount: "-4500000", project: clientProject },
    ]);
    // Another company's project, or none, is refused.
    const log = (project: string) =>
      owner.client.rpc("log_cost_entry", {
        p_organisation_id: owner.orgId,
        p_category_id: categoryId,
        p_amount_kobo: "1000",
        p_entry_date: "2026-10-15",
        p_schedule: "one_off",
        p_tag_kind: "site",
        p_tag_id: seed.coastline.siteId,
        p_description: "Refused",
        p_project_id: project,
      } as never);
    expect((await log(randomUUID())).error?.code).toBe("MLPJ8");
    expect(
      (
        await hidden.client.rpc("log_cost_entry", {
          p_organisation_id: owner.orgId,
          p_category_id: categoryId,
          p_amount_kobo: "1000",
          p_entry_date: "2026-10-15",
          p_schedule: "one_off",
          p_tag_kind: "site",
          p_tag_id: seed.coastline.siteId,
          p_description: "Refused",
          p_project_id: clientProject,
        } as never)
      ).error?.code,
    ).toBe("MLAR1");
  });

  it("issues stock to a project, never on a purchase, never to a cancelled project", async () => {
    await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
      owner.orgId,
    ]);
    expect(
      (await owner.client.rpc("seed_stock_items", { p_organisation_id: owner.orgId })).error,
    ).toBeNull();
    const item = await db.query<{ id: string }>(
      `select id::text from public.items where organisation_id = $1 and name = 'Bleach'`,
      [owner.orgId],
    );
    const itemId = item.rows[0]!.id;
    const store = await owner.client.rpc("save_store", {
      p_organisation_id: owner.orgId,
      p_name: "Main store",
      p_site_id: officeId,
    });
    expect(store.error).toBeNull();
    const storeId = String((store.data as { id: string }).id);
    const move = (args: Record<string, unknown>) =>
      owner.client.rpc("record_stock_movement", {
        p_organisation_id: owner.orgId,
        p_store_id: storeId,
        p_item_id: itemId,
        p_qty_milli: "1000",
        p_movement_date: lagosToday(),
        ...args,
      } as never);
    expect(
      (await move({ p_kind: "purchase", p_total_kobo: "500000", p_project_id: clientProject }))
        .error?.code,
    ).toBe("MLSK7");
    expect(
      (await move({ p_kind: "purchase", p_qty_milli: "10000", p_total_kobo: "500000" })).error,
    ).toBeNull();
    expect(
      (
        await move({
          p_kind: "issue",
          p_site_id: seed.coastline.siteId,
          p_project_id: clientProject,
        })
      ).error,
    ).toBeNull();
    await runMutation(ctxOf(owner, "owner"), saveProjectSpec, {
      projectId: internalProject,
      name: "Head office move",
      kind: "physical",
      siteId: officeId,
      status: "cancelled",
    });
    expect(
      (await move({ p_kind: "issue", p_site_id: officeId, p_project_id: internalProject })).error
        ?.code,
    ).toBe("MLPJ8");
    const { data } = await finance.client
      .from("stock_movements")
      .select("kind, project_id")
      .eq("organisation_id", owner.orgId)
      .eq("project_id", clientProject);
    expect(data).toEqual([{ kind: "issue", project_id: clientProject }]);
    expect(
      await dbCode(
        `update public.stock_movements set project_id = null where organisation_id = $1 and project_id = $2`,
        [owner.orgId, clientProject],
      ),
    ).toMatch(/^ML/);
  });
});
