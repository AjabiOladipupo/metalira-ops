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

import { ALL_MODULES_ON } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import { runMutation } from "@/server/identity/mutate";
import { canonicalJson, confirmCard, proposeCard, sha256Hex } from "@/server/lira/cards";
import type { LiraToolContext } from "@/server/lira/tools";
import { saveProjectSpec } from "@/server/projects/projects";
import type { CardStore } from "@/server/supabase/lira-cards";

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
});
