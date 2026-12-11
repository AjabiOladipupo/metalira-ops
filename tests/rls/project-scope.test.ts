/**
 * Slice 8.2, scope and change control, against the real database (migration
 * 20261211120000_project_scope.sql), through the server's own specs and the functions:
 * - Who: the runners (owner, super admin, admin, ops manager, the Projects pack) set the first
 *   statement and raise requests; the project's manager, an owner or a super admin decides,
 *   never the person who raised it (MLSC4, MLSC5); only the raiser withdraws (MLSCA). Finance
 *   reads and is refused writes; HR, line managers and another company read nothing (42501). A
 *   custom role hiding Projects is refused (MLAR1) and reads nothing.
 * - Rules: the first statement is set once (MLSC2); a request is raised against the version in
 *   force (MLSC7) and changes something (MLSC8); no amounts (MLSC9); a cancelled project takes
 *   no scope (MLSC3); a request is decided once (MLSC6); approval inserts the next version from
 *   the request, only while its base is still in force (MLSC7).
 * - Insert-only, whoever writes (MLSC1, the table owner included); every row audited.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveProjectSpec } from "@/server/projects/projects";
import {
  decideScopeChangeSpec,
  loadProjectScope,
  raiseScopeChangeSpec,
  setProjectScopeSpec,
} from "@/server/projects/scope";
import type { Database } from "@/types/db";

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
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let ops2: TestUser;
let finance: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let companyAdmin: TestUser;
let superAdmin: TestUser;
let hidden: TestUser;
let project = "";
let emptyProject = "";
let v1 = "";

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

const STATEMENT = {
  p_deliverables: "New company website\nStaff handbook pages",
  p_in_scope: "Design, build and content upload",
  p_out_of_scope: "Hosting and domain renewals",
  p_acceptance_criteria: "The owner signs off every page",
};

const setScope = (user: TestUser, projectId: string, args: Record<string, unknown> = {}) =>
  user.client.rpc("set_project_scope", {
    p_organisation_id: owner.orgId,
    p_project_id: projectId,
    ...STATEMENT,
    ...args,
  } as never);

const raise = (user: TestUser, args: Record<string, unknown> = {}) =>
  user.client.rpc("raise_project_scope_change", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    p_base_version_id: v1,
    p_summary: "Add a careers page",
    p_reason: "The client asked for it at the kick-off",
    p_impact: "About a week more of design work",
    ...STATEMENT,
    p_deliverables: `${STATEMENT.p_deliverables}\nCareers page`,
    ...args,
  } as never);

const decide = (user: TestUser, changeId: string, decision: string, reason?: string) =>
  user.client.rpc("decide_project_scope_change", {
    p_organisation_id: owner.orgId,
    p_change_id: changeId,
    p_decision: decision,
    p_reason: reason,
  } as never);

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

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("scope-owner", "Scope Org");
  other = await createTenantUser("scope-other", "Scope Other Org");
  ops = await createTestUser("scope-ops");
  ops2 = await createTestUser("scope-ops2");
  finance = await createTestUser("scope-fin");
  hr = await createTestUser("scope-hr");
  lineManager = await createTestUser("scope-lm");
  companyAdmin = await createTestUser("scope-admin");
  superAdmin = await createTestUser("scope-super");
  await addMember(ops, "ops_manager");
  await addMember(ops2, "ops_manager");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  await addMember(companyAdmin, "admin");
  await addMember(superAdmin, "super_admin");
  hidden = await customRoleUser(
    "scope-hidden",
    "Operations without projects",
    ["ops_manager"],
    ["attendance", "costs"],
  );
  // The ops manager adds the project, so they are its manager.
  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Website rebuild",
    projectType: "internal",
    kind: "digital",
    status: "active",
  }));
  ({ id: emptyProject } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Office move",
    projectType: "internal",
    kind: "physical",
    status: "planning",
  }));
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the first statement", () => {
  it("is refused to readers, other roles, another company and a role hiding Projects", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), setProjectScopeSpec, {
          projectId: project,
          deliverables: "Refused",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await setScope(user, project)).error?.code).toBe(DENIED);
    }
    expect((await setScope(hidden, project)).error?.code).toBe("MLAR1");
  });

  it("refuses amounts, web addresses, personal numbers and an empty list of deliverables", async () => {
    expect(
      (await setScope(ops, project, { p_in_scope: "Design for ₦2,000,000" })).error?.code,
    ).toBe("MLSC9");
    expect(
      (await setScope(ops, project, { p_out_of_scope: "Hosting (NGN 50k)" })).error?.code,
    ).toBe("MLSC9");
    expect(
      (await setScope(ops, project, { p_deliverables: "See www.example.com" })).error?.code,
    ).toBe("22023");
    expect((await setScope(ops, project, { p_deliverables: "Call 08031234567" })).error?.code).toBe(
      "22023",
    );
    expect((await setScope(ops, project, { p_deliverables: " \n " })).error?.code).toBe("22023");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), setProjectScopeSpec, {
          projectId: project,
          deliverables: "Pages for 500 naira each",
        }),
      ),
    ).toBe("invalid");
  });

  it("is saved once as version 1 by a runner, then changes only through a request (MLSC2)", async () => {
    const saved = await runMutation(ctxOf(ops, "ops_manager"), setProjectScopeSpec, {
      projectId: project,
      deliverables: "New company website\r\n\r\n\r\nStaff handbook   pages  ",
      inScope: "Design, build and content upload",
      outOfScope: "Hosting and domain renewals",
      acceptanceCriteria: "The owner signs off every page",
    });
    expect(saved.version).toBe(1);
    v1 = saved.id;
    const { rows } = await db.query(
      `select version, deliverables, in_scope, change_id from public.project_scope_versions
       where project_id = $1`,
      [project],
    );
    expect(rows).toEqual([
      {
        version: 1,
        deliverables: "New company website\n\nStaff handbook pages",
        in_scope: "Design, build and content upload",
        change_id: null,
      },
    ]);
    expect((await setScope(companyAdmin, project)).error?.code).toBe("MLSC2");
  });
});

describe("change requests", () => {
  let first = "";
  let stale = "";

  it("needs a scope first, the version in force and a real change", async () => {
    expect((await raise(ops, { p_project_id: emptyProject })).error?.code).toBe("MLSC2");
    expect((await raise(companyAdmin, { p_base_version_id: randomUUID() })).error?.code).toBe(
      "MLSC7",
    );
    // The same statement as version 1 (after normalising) changes nothing.
    expect(
      (
        await raise(companyAdmin, {
          p_deliverables: "New company website\n\nStaff handbook pages",
        })
      ).error?.code,
    ).toBe("MLSC8");
    expect((await raise(companyAdmin, { p_impact: "Costs ₦300,000 more" })).error?.code).toBe(
      "MLSC9",
    );
    expect((await raise(companyAdmin, { p_reason: "" })).error?.code).toBe("22023");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await raise(user)).error?.code).toBe(DENIED);
    }
    expect((await raise(hidden)).error?.code).toBe("MLAR1");
  });

  it("is raised by a runner who isn't the manager, and decided only by someone else who may", async () => {
    ({ id: first } = await runMutation(ctxOf(companyAdmin, "admin"), raiseScopeChangeSpec, {
      projectId: project,
      baseVersionId: v1,
      summary: "Add a careers page",
      reason: "The client asked for it at the kick-off",
      impact: "About a week more of design work",
      deliverables: "New company website\n\nStaff handbook pages\nCareers page",
      inScope: "Design, build and content upload",
      outOfScope: "Hosting and domain renewals",
      acceptanceCriteria: "The owner signs off every page",
    }));
    ({ data: { id: stale } = { id: "" } } = (await raise(ops2, {
      p_summary: "Drop the handbook pages",
      p_deliverables: "New company website",
    })) as { data: { id: string } });
    expect(stale).not.toBe("");

    // Nobody decides their own; a runner who isn't the manager, an owner or a super admin can't.
    expect((await decide(companyAdmin, first, "approved")).error?.code).toBe("MLSC4");
    expect((await decide(ops2, first, "approved")).error?.code).toBe("MLSC5");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await decide(user, first, "approved")).error?.code).toBe(DENIED);
    }
    expect((await decide(hidden, first, "approved")).error?.code).toBe("MLAR1");
    // Only the person who raised it withdraws it.
    expect((await decide(ops, first, "withdrawn")).error?.code).toBe("MLSCA");
    // A rejection says why.
    expect((await decide(ops, first, "rejected")).error?.code).toBe("22023");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), decideScopeChangeSpec, {
          projectId: project,
          changeId: first,
          decision: "rejected",
        }),
      ),
    ).toBe("invalid");
    expect(
      await db.query(`select 1 from public.project_scope_decisions where project_id = $1`, [
        project,
      ]),
    ).toMatchObject({ rowCount: 0 });
  });

  it("approved by the project's manager inserts version 2 from the request, once (MLSC6)", async () => {
    const result = await runMutation(ctxOf(ops, "ops_manager"), decideScopeChangeSpec, {
      projectId: project,
      changeId: first,
      decision: "approved",
    });
    expect(result).toEqual({ decision: "approved", version: 2 });
    const { rows } = await db.query(
      `select v.version, v.deliverables, v.change_id::text, d.decision, d.version_id = v.id as linked
       from public.project_scope_versions v
       join public.project_scope_decisions d on d.change_id = v.change_id
       where v.project_id = $1`,
      [project],
    );
    expect(rows).toEqual([
      {
        version: 2,
        deliverables: "New company website\n\nStaff handbook pages\nCareers page",
        change_id: first,
        decision: "approved",
        linked: true,
      },
    ]);
    expect((await decide(ops, first, "rejected", "Too late")).error?.code).toBe("MLSC6");
    // Version 1 is still there as it was.
    const old = await db.query(
      `select deliverables from public.project_scope_versions where id = $1`,
      [v1],
    );
    expect(old.rows[0]).toEqual({ deliverables: "New company website\n\nStaff handbook pages" });
  });

  it("refuses to approve a request raised against an older version (MLSC7); it is rejected instead", async () => {
    expect((await decide(ops, stale, "approved")).error?.code).toBe("MLSC7");
    expect((await decide(ops, stale, "rejected", "Raised against version 1")).error).toBeNull();
    const { rows } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.project_scope_versions where project_id = $1`,
      [project],
    );
    expect(rows[0]!.n).toBe("2");
  });

  it("lets an owner or a super admin decide the manager's own request, and the raiser withdraw", async () => {
    const v2 = (
      await db.query<{ id: string }>(
        `select id::text from public.project_scope_versions where project_id = $1 and version = 2`,
        [project],
      )
    ).rows[0]!.id;
    const mine = await raise(ops, {
      p_base_version_id: v2,
      p_summary: "Add a contact form",
      p_deliverables: "New company website\n\nStaff handbook pages\nCareers page\nContact form",
    });
    expect(mine.error).toBeNull();
    const mineId = (mine.data as { id: string }).id;
    expect((await decide(ops, mineId, "approved")).error?.code).toBe("MLSC4");
    expect((await decide(owner, mineId, "approved", "Fine by me")).error).toBeNull();

    const v3 = (
      await db.query<{ id: string }>(
        `select id::text from public.project_scope_versions where project_id = $1 and version = 3`,
        [project],
      )
    ).rows[0]!.id;
    const next = await raise(companyAdmin, {
      p_base_version_id: v3,
      p_summary: "Acceptance by the client too",
      p_acceptance_criteria: "The owner and the client sign off every page",
      p_deliverables: "New company website\n\nStaff handbook pages\nCareers page\nContact form",
    });
    expect(next.error).toBeNull();
    expect(
      (await decide(superAdmin, (next.data as { id: string }).id, "approved")).error,
    ).toBeNull();

    const withdrawn = await raise(ops2, {
      p_base_version_id: (
        await db.query<{ id: string }>(
          `select id::text from public.project_scope_versions where project_id = $1 and version = 4`,
          [project],
        )
      ).rows[0]!.id,
      p_summary: "Remove the contact form",
      p_deliverables: "New company website\n\nStaff handbook pages\nCareers page",
      p_acceptance_criteria: "The owner and the client sign off every page",
    });
    expect(withdrawn.error).toBeNull();
    expect(
      (await decide(ops2, (withdrawn.data as { id: string }).id, "withdrawn")).error,
    ).toBeNull();
  });

  it("refuses scope on a cancelled project (MLSC3)", async () => {
    await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
      projectId: emptyProject,
      name: "Office move",
      kind: "physical",
      status: "cancelled",
    });
    expect((await setScope(ops, emptyProject)).error?.code).toBe("MLSC3");
  });
});

describe("reading the history", () => {
  it("shows versions and requests with names to readers, and who decides", async () => {
    const forOps = await loadProjectScope(ops.client, owner.orgId, project);
    expect(forOps?.versions.map((v) => v.version)).toEqual([4, 3, 2, 1]);
    expect(forOps?.youDecide).toBe(true);
    expect(forOps?.changes.map((c) => c.decision)).toEqual([
      "withdrawn",
      "approved",
      "approved",
      "rejected",
      "approved",
    ]);
    expect(forOps?.changes.find((c) => c.summary === "Add a contact form")?.raisedByYou).toBe(true);
    expect(forOps?.changes.find((c) => c.summary === "Add a careers page")?.newVersion).toBe(2);
    expect(JSON.stringify(forOps)).not.toContain("@");

    for (const [user, decides] of [
      [owner, true],
      [superAdmin, true],
      [companyAdmin, false],
      [ops2, false],
      [finance, false],
    ] as const) {
      const scope = await loadProjectScope(user.client, owner.orgId, project);
      expect(scope?.versions).toHaveLength(4);
      expect(scope?.youDecide).toBe(decides);
    }
    for (const user of [hr, lineManager, other, hidden]) {
      expect(await loadProjectScope(user.client, owner.orgId, project)).toBeNull();
    }
  });

  it("reads the tables under RLS: readers yes; HR, line managers, another company and a hidden role no", async () => {
    for (const table of [
      "project_scope_versions",
      "project_scope_changes",
      "project_scope_decisions",
    ] as const) {
      const { data: seen } = await finance.client
        .from(table)
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect((seen ?? []).length).toBeGreaterThan(0);
      for (const user of [hr, lineManager, other, hidden]) {
        const { data } = await user.client
          .from(table)
          .select("id")
          .eq("organisation_id", owner.orgId);
        expect(data ?? []).toEqual([]);
      }
    }
  });
});

describe("insert-only and audited", () => {
  it("never edits or deletes a row, even for the table owner (MLSC1), and members can't insert", async () => {
    for (const table of [
      "project_scope_versions",
      "project_scope_changes",
      "project_scope_decisions",
    ]) {
      expect(await dbCode(`delete from public.${table} where project_id = $1`, [project])).toBe(
        "MLSC1",
      );
      expect(await dbCode(`truncate public.${table} cascade`, [])).toBe("MLSC1");
    }
    expect(
      await dbCode(`update public.project_scope_versions set deliverables = 'x' where id = $1`, [
        v1,
      ]),
    ).toBe("MLSC1");
    expect(
      await dbCode(`update public.project_scope_changes set reason = 'x' where project_id = $1`, [
        project,
      ]),
    ).toBe("MLSC1");
    expect(
      await dbCode(`update public.project_scope_decisions set reason = 'x' where project_id = $1`, [
        project,
      ]),
    ).toBe("MLSC1");
    // A later version always comes from a change request.
    expect(
      await dbCode(
        `insert into public.project_scope_versions
           (organisation_id, project_id, version, deliverables, created_by)
         values ($1, $2, 9, 'Sneaked in', $3)`,
        [owner.orgId, project, owner.id],
      ),
    ).toBe("23514");
    const { error } = await ops.client.from("project_scope_versions").insert({
      organisation_id: owner.orgId,
      project_id: project,
      version: 9,
      deliverables: "Sneaked in",
      created_by: ops.id,
    } as never);
    expect(error?.code).toBe(DENIED);
  });

  it("writes an audit row for every version, request and decision", async () => {
    const { rows } = await db.query<{ entity: string; n: string }>(
      `select entity, count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity like 'project_scope_%' and action like '%.insert'
       group by entity order by entity`,
      [owner.orgId],
    );
    expect(rows).toEqual([
      { entity: "project_scope_changes", n: "5" },
      { entity: "project_scope_decisions", n: "5" },
      { entity: "project_scope_versions", n: "4" },
    ]);
  });
});
