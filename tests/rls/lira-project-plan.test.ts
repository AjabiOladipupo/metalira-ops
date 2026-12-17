/**
 * Slice 8.6 (docs/PHASE_8.md "What 8.6 built") against the real database: Lira's project plan
 * pick card reads the project as the person under their own row-level security, and Confirm
 * creates exactly the ticked items through the 8.1, 8.2 and 8.3 definers as that person. Unticked
 * items are never written; a task whose new phase was unticked is added without a phase; a reading
 * whose new KPI was unticked is not written. Finance is never offered the card, another company's
 * project is not found, and a plan changed since it was shown writes nothing.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { canUseLira, type Access } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { loadMemberships } from "@/server/identity/session";
import {
  canonicalJson,
  confirmCard,
  createProposeTools,
  proposeCard,
  sha256Hex,
} from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import { projectPlanSpec } from "@/server/projects/lira-plan";
import { saveProjectSpec } from "@/server/projects/projects";
import { liraCardStore, type CardStore } from "@/server/supabase/lira-cards";
import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  useAdvancedProjectTools,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const CARD = "00000000-0000-4000-8000-0000000008c6";
const TOKEN = `${CARD}.${"A".repeat(43)}`;
const NAME = "projects.plan";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let project = "";

type Row = Record<string, unknown>;

function ctx(user: TestUser, orgId: string, role: ManagerRole): LiraToolContext {
  return {
    supabase: user.client as LiraToolContext["supabase"],
    userId: user.id,
    organisationId: orgId,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
  };
}

async function propose(user: TestUser, orgId: string, role: ManagerRole, input: Row) {
  let stored: Row | undefined;
  const store: CardStore = {
    issue: async (card) => {
      stored = (card as unknown as { input: Row }).input;
      return { ok: true, id: CARD };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async () => {},
  };
  const out = await proposeCard(ctx(user, orgId, role), findCapability(NAME)!, input, store);
  return { out, stored };
}

async function confirm(
  user: TestUser,
  orgId: string,
  role: ManagerRole,
  stored: Row,
  selected: string[],
) {
  const store: CardStore = {
    issue: async () => ({ ok: false, reason: "failed" }) as never,
    take: async () => ({
      ok: true,
      capability: NAME,
      input: stored,
      inputSha256: sha256Hex(canonicalJson(stored)),
    }),
    finish: async () => {},
  };
  return confirmCard(
    { userId: user.id, organisationId: orgId, role },
    TOKEN,
    {
      store,
      run: (spec, input) =>
        runMutation(
          { supabase: user.client, userId: user.id, organisationId: orgId, role },
          spec,
          input,
        ),
    },
    selected,
  );
}

async function counts(projectId: string) {
  const { rows } = await db.query<Record<string, string>>(
    `select
       (select count(*) from public.project_scope_versions where project_id = $1)::text as scope,
       (select count(*) from public.project_phases where project_id = $1)::text as phases,
       (select count(*) from public.project_tasks where project_id = $1)::text as tasks,
       (select count(*) from public.project_kpis where project_id = $1)::text as kpis,
       (select count(*) from public.project_kpi_measurements where project_id = $1)::text as readings,
       (select count(*) from public.project_risks where project_id = $1)::text as risks`,
    [projectId],
  );
  return Object.fromEntries(Object.entries(rows[0]!).map(([k, v]) => [k, Number(v)]));
}

const PLAN = {
  project: "Lekki office fit-out",
  scope: [
    { part: "deliverable", text: "Fitted open-plan office for 40 desks" },
    { part: "out of scope", text: "Furniture" },
  ],
  phases: [{ name: "Design" }, { name: "Build" }],
  tasks: [
    { title: "Draw the floor plan", phase: "Design", priority: "high" },
    { title: "Lay the floor cables", phase: "Build" },
  ],
  kpis: [{ name: "Desks fitted", unit: "desks", direction: "higher", target: 40, amber: 30 }],
  metrics: [{ kpi: "Desks fitted", value: 12 }],
  risks: [
    {
      kind: "risk",
      title: "Partition boards arrive late",
      likelihood: "medium",
      impact: "high",
      mitigation: "Order two weeks early",
    },
  ],
};

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("p86-owner", "Lekki Builders");
  other = await createTenantUser("p86-other", "Another Builder");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(other.orgId);
  finance = await createTestUser("p86-finance");
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: finance.id,
    role: "finance",
  });
  expect(error).toBeNull();
  ({ id: project } = await runMutation(
    { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
    saveProjectSpec,
    {
      name: "Lekki office fit-out",
      projectType: "internal",
      kind: "physical",
      startDate: "2026-11-02",
      status: "active",
    },
  ));
});

afterAll(async () => {
  await db?.end();
});

describe("Lira's project plan card on the real database", () => {
  it("is not offered to Finance, and another company's project is not found", async () => {
    const fin = await propose(finance, owner.orgId, "finance", PLAN);
    expect(fin.stored).toBeUndefined();
    expect(fin.out).toMatchObject({ ok: false });
    const stranger = await propose(other, other.orgId, "owner", PLAN);
    expect(stranger.stored).toBeUndefined();
    expect(await counts(project)).toEqual({
      scope: 0,
      phases: 0,
      tasks: 0,
      kpis: 0,
      readings: 0,
      risks: 0,
    });
  });

  it("creates exactly the ticked items, as the person, and nothing else", async () => {
    const { out, stored } = await propose(owner, owner.orgId, "owner", PLAN);
    expect(out).toMatchObject({ ok: true });
    const rows = (stored as { rows: { key: string; kind: string }[] }).rows;
    expect(rows.map((r) => `${r.key}:${r.kind}`)).toEqual([
      "p1:scope",
      "p2:scope",
      "p3:phase",
      "p4:phase",
      "p5:task",
      "p6:task",
      "p7:kpi",
      "p8:reading",
      "p9:risk",
    ]);
    expect(JSON.stringify(stored)).not.toMatch(/kobo|amount|budget|assignee/i);

    // Leave out of scope (p2), the Build phase (p4) and the reading (p8).
    const done = await confirm(owner, owner.orgId, "owner", stored!, [
      "p1",
      "p3",
      "p5",
      "p6",
      "p7",
      "p9",
    ]);
    expect(done).toMatchObject({ ok: true });
    expect(await counts(project)).toEqual({
      scope: 1,
      phases: 1,
      tasks: 2,
      kpis: 1,
      readings: 0,
      risks: 1,
    });

    const scope = await db.query<{
      deliverables: string;
      out_of_scope: string | null;
      created_by: string;
    }>(
      "select deliverables, out_of_scope, created_by from public.project_scope_versions where project_id = $1",
      [project],
    );
    expect(scope.rows).toEqual([
      {
        deliverables: "Fitted open-plan office for 40 desks",
        out_of_scope: null,
        created_by: owner.id,
      },
    ]);
    const phases = await db.query<{ name: string }>(
      "select name from public.project_phases where project_id = $1",
      [project],
    );
    expect(phases.rows.map((r) => r.name)).toEqual(["Design"]);
    const tasks = await db.query<{ title: string; phase: string | null }>(
      `select t.title, p.name as phase from public.project_tasks t
         left join public.project_phases p on p.id = t.phase_id
        where t.project_id = $1 order by t.title`,
      [project],
    );
    expect(tasks.rows).toEqual([
      { title: "Draw the floor plan", phase: "Design" },
      { title: "Lay the floor cables", phase: null },
    ]);
    const audit = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
        where organisation_id = $1 and action = 'projects.lira_plan_run' and actor_id = $2`,
      [owner.orgId, owner.id],
    );
    expect(Number(audit.rows[0]!.n)).toBe(1);
  });

  it("writes nothing when the plan changed since the card was shown", async () => {
    const before = await counts(project);
    const { stored } = await propose(owner, owner.orgId, "owner", {
      project: "Lekki office fit-out",
      tasks: [{ title: "Hang the ceiling boards", phase: "Design" }],
    });
    expect(stored).toBeDefined();
    // Someone renames the phase on screen after the card was shown.
    await db.query("update public.project_phases set name = 'Planning' where project_id = $1", [
      project,
    ]);
    const done = await confirm(owner, owner.orgId, "owner", stored!, ["p1"]);
    expect(done).toMatchObject({
      ok: true,
      message: expect.stringContaining("0 items added"),
      rows: [
        {
          label: "Task: Hang the ceiling boards",
          after: expect.stringContaining("changed since the card was made"),
        },
      ],
    });
    expect(await counts(project)).toEqual(before);
  });

  // 8.7 sign-off, done-when 2: every kind ticked at once (the reading too, on its new KPI), and
  // nothing with an amount is written anywhere on the project.
  it("done-when 2: ticking every row writes each kind and no amounts", async () => {
    const { id: fresh } = await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      saveProjectSpec,
      {
        name: "Lekki reception refit",
        projectType: "internal",
        kind: "physical",
        startDate: "2026-11-02",
        status: "active",
      },
    );
    const { out, stored } = await propose(owner, owner.orgId, "owner", {
      ...PLAN,
      project: "Lekki reception refit",
    });
    expect(out).toMatchObject({ ok: true });
    const done = await confirm(owner, owner.orgId, "owner", stored!, [
      "p1",
      "p2",
      "p3",
      "p4",
      "p5",
      "p6",
      "p7",
      "p8",
      "p9",
    ]);
    expect(done).toMatchObject({ ok: true, message: expect.stringContaining("9 items added") });
    expect(await counts(fresh)).toEqual({
      scope: 1,
      phases: 2,
      tasks: 2,
      kpis: 1,
      readings: 1,
      risks: 1,
    });
    const kpi = await db.query<{ target: string; amber: string; value: string; status: string }>(
      `select k.target_milli::text as target, k.amber_milli::text as amber,
              m.value_milli::text as value, m.status
         from public.project_kpis k join public.project_kpi_measurements m on m.kpi_id = k.id
        where k.project_id = $1`,
      [fresh],
    );
    expect(kpi.rows).toEqual([{ target: "40000", amber: "30000", value: "12000", status: "red" }]);
    const money = await db.query<Record<string, string>>(
      `select
         (select count(*) from public.project_budget_lines where project_id = $1)::text as budget,
         (select count(*) from public.project_milestones where project_id = $1)::text as milestones,
         (select count(*) from public.cost_entries where project_id = $1)::text as costs,
         (select count(*) from public.stock_movements where project_id = $1)::text as stock`,
      [fresh],
    );
    expect(money.rows[0]).toEqual({ budget: "0", milestones: "0", costs: "0", stock: "0" });
  });
});

// ---------------------------------------------------------------------------
// Review L3 (11 Dec 2026): a custom role through the real card store, a tampered Confirm, and a
// card naming another company's project.
// ---------------------------------------------------------------------------

type Kind = Database["public"]["Enums"]["membership_role"];

describe("a custom role with the Projects pack, through the real card store", () => {
  let lead: TestUser;
  let hidden: TestUser;
  let liraOff: TestUser;
  let site = "";

  async function customRole(
    label: string,
    packs: Kind[],
    areas: string[],
    lira: boolean,
  ): Promise<TestUser> {
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Plan ${label}`,
      p_packs: packs,
      p_areas: areas,
      p_lira_enabled: lira,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser(`p86-${label}`);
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
    return user;
  }

  /** The person's access as the app's session reads it from the database. */
  async function accessOf(user: TestUser): Promise<Access> {
    const ms = await loadMemberships(user.client, user.id);
    const m = ms.find((x) => x.organisationId === owner.orgId);
    expect(m).toBeDefined();
    expect(m!.access).toBeDefined();
    return m!.access!;
  }

  function customCtx(user: TestUser, access: Access): LiraToolContext {
    return { ...ctx(user, owner.orgId, "custom"), access };
  }

  const offered = (user: TestUser, access: Access) =>
    Object.keys(createProposeTools(customCtx(user, access), liraCardStore).tools);

  async function realConfirm(user: TestUser, access: Access, token: string, selected: unknown) {
    return confirmCard(
      { userId: user.id, organisationId: owner.orgId, role: "custom", access },
      token,
      {
        store: liraCardStore,
        run: (spec, input) =>
          runMutation(
            {
              supabase: user.client,
              userId: user.id,
              organisationId: owner.orgId,
              role: "custom",
              access,
            },
            spec,
            input,
          ),
      },
      selected,
    );
  }

  const SITE_PLAN = {
    project: "Ikoyi gatehouse",
    phases: [{ name: "Survey" }],
    tasks: [{ title: "Measure the gate posts", phase: "Survey" }],
  };

  beforeAll(async () => {
    const on = await owner.client.rpc("set_company_lira", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
    // The Projects pack is added beside another pack (8.0); a line manager alone gets no card.
    lead = await customRole("lead", ["line_manager", "projects"], ["timesheets", "projects"], true);
    hidden = await customRole("hidden", ["line_manager", "projects"], ["timesheets"], true);
    liraOff = await customRole(
      "off",
      ["line_manager", "projects"],
      ["timesheets", "projects"],
      false,
    );
    ({ id: site } = await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      saveProjectSpec,
      {
        name: "Ikoyi gatehouse",
        projectType: "internal",
        kind: "physical",
        status: "planning",
      },
    ));
  });

  afterAll(async () => {
    await db?.query("delete from private.lira_cards where organisation_id = $1", [owner.orgId]);
  });

  it("is offered the card, refused a Confirm with a key the card doesn't have, and writes the ticked rows", async () => {
    const access = await accessOf(lead);
    expect(canUseLira(access)).toBe(true);
    expect(offered(lead, access)).toContain("propose__projects__plan");

    const first = await proposeCard(
      customCtx(lead, access),
      findCapability(NAME)!,
      SITE_PLAN,
      liraCardStore,
    );
    expect(first.ok).toBe(true);
    if (!first.ok) return;
    const tampered = await realConfirm(lead, access, first.card.token, ["p1", "p99"]);
    expect(tampered).toMatchObject({ ok: false });
    expect(await counts(site)).toMatchObject({ phases: 0, tasks: 0 });

    const second = await proposeCard(
      customCtx(lead, access),
      findCapability(NAME)!,
      SITE_PLAN,
      liraCardStore,
    );
    expect(second.ok).toBe(true);
    if (!second.ok) return;
    const done = await realConfirm(lead, access, second.card.token, ["p1", "p2"]);
    expect(done).toMatchObject({ ok: true, message: expect.stringContaining("2 items added") });
    expect(await counts(site)).toMatchObject({ phases: 1, tasks: 1 });
    const audit = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
        where organisation_id = $1 and action = 'projects.lira_plan_run' and actor_id = $2`,
      [owner.orgId, lead.id],
    );
    expect(Number(audit.rows[0]!.n)).toBe(1);
  });

  it("gets nothing with Projects hidden, and the database refuses the plan's writes", async () => {
    const access = await accessOf(hidden);
    expect(offered(hidden, access)).not.toContain("propose__projects__plan");
    const out = await proposeCard(
      customCtx(hidden, access),
      findCapability(NAME)!,
      { project: "Ikoyi gatehouse", tasks: [{ title: "Order the gate" }] },
      liraCardStore,
    );
    expect(out.ok).toBe(false);
    // Even a well-formed card, made for someone else, runs nothing for this role.
    const { stored } = await propose(owner, owner.orgId, "owner", {
      project: "Ikoyi gatehouse",
      tasks: [{ title: "Order the gate" }],
    });
    const before = await counts(site);
    const code = await runMutation(
      {
        supabase: hidden.client,
        userId: hidden.id,
        organisationId: owner.orgId,
        role: "custom",
        access,
      },
      projectPlanSpec,
      { ...stored!, selected: ["p1"] },
    ).then(
      () => undefined,
      (e: unknown) => (e instanceof MutationError ? e.code : "thrown"),
    );
    expect(code).toBeDefined();
    expect(await counts(site)).toEqual(before);
  });

  it("gets nothing with the role's Lira switch off: no card is issued", async () => {
    const access = await accessOf(liraOff);
    expect(canUseLira(access)).toBe(false);
    const out = await proposeCard(
      customCtx(liraOff, access),
      findCapability(NAME)!,
      { project: "Ikoyi gatehouse", tasks: [{ title: "Order the gate" }] },
      liraCardStore,
    );
    expect(out.ok).toBe(false);
    const { rows } = await db.query<{ n: string }>(
      "select count(*)::text as n from private.lira_cards where organisation_id = $1 and user_id = $2",
      [owner.orgId, liraOff.id],
    );
    expect(Number(rows[0]!.n)).toBe(0);
  });

  it("writes nothing when a stored card names another company's project", async () => {
    const { stored } = await propose(owner, owner.orgId, "owner", {
      project: "Ikoyi gatehouse",
      tasks: [{ title: "Paint the gate" }],
    });
    expect(stored).toBeDefined();
    const before = await counts(site);
    const done = await confirm(other, other.orgId, "owner", stored!, ["p1"]);
    expect(done).not.toMatchObject({ message: expect.stringContaining("1 item added") });
    expect(await counts(site)).toEqual(before);
  });
});
