/**
 * Slice PJ.S, simple projects (docs/PHASE_8.md "What PJ.S built"; migration
 * 20261217120000_simple_projects.sql), against the real database:
 * - The setting: a new company starts on Simple; an owner or a super admin changes it (audited),
 *   never an admin, an operations manager, another company or the Data API; the migration's
 *   backfill puts a company with any Advanced row on Advanced.
 * - While Simple, every Advanced write by a member is refused (MLJS1); reads of what exists stay.
 * - "Mark done and bill" (Simple only, MLJS2): one person (the project's manager, an owner, a super
 *   admin or an operations manager; MLJS4 for an admin, 42501 for Finance and another company);
 *   the stage's amount goes to Ready to bill once (MLJS3 the second time), and its invoice line equals
 *   the two-person 8.5 path's to the kobo (amount, VAT treatment, WHT, site).
 * - Advanced keeps 8.5's two people (MLMS9) and refuses "Mark done" (MLJS2).
 * - A client accepting by link is refused while Simple.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadMilestoneInputs } from "@/server/business/invoicing/milestones";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveProjectSpec } from "@/server/projects/projects";
import { setMilestoneSpec, stopMilestoneBillingSpec } from "@/server/projects/reviews";
import { markStageDoneSpec, setProjectToolsSpec } from "@/server/projects/simple";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

interface Company {
  owner: TenantUser;
  ops: TestUser;
  companyAdmin: TestUser;
  finance: TestUser;
  superAdmin: TestUser;
  seed: GoldenUnbilled;
  today: string;
  project: string;
}

let simple: Company;
let advanced: Company;
let other: TenantUser;

async function addMember(orgId: string, user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (c: Company, user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: c.owner.orgId,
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

async function addPhase(c: Company, name: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.project_phases (organisation_id, project_id, name, position)
     values ($1, $2, $3,
       coalesce((select max(position) from public.project_phases where project_id = $2), 0) + 1)
     returning id::text`,
    [c.owner.orgId, c.project, name],
  );
  return rows[0]!.id;
}

/** A phase with a ₦1,500,000 services milestone, set by the operations manager. */
async function billedPhase(c: Company, name: string): Promise<string> {
  const phase = await addPhase(c, name);
  await runMutation(ctxOf(c, c.ops, "ops_manager"), setMilestoneSpec, {
    projectId: c.project,
    phaseId: phase,
    amount: "1500000",
    serviceType: "services",
  });
  return phase;
}

const markDone = (c: Company, user: TestUser, phaseId: string, orgId = c.owner.orgId) =>
  user.client.rpc("mark_project_stage_done", {
    p_organisation_id: orgId,
    p_project_id: c.project,
    p_phase_id: phaseId,
  });

const toolsOf = async (orgId: string) =>
  (
    await db.query<{ t: string }>(
      "select project_tools as t from public.organisations where id = $1",
      [orgId],
    )
  ).rows[0]!.t;

async function company(label: string): Promise<Company> {
  const owner = await createTenantUser(`${label}-owner`, `${label} Org`);
  const ops = await createTestUser(`${label}-ops`);
  const companyAdmin = await createTestUser(`${label}-admin`);
  const finance = await createTestUser(`${label}-fin`);
  await addMember(owner.orgId, ops, "ops_manager");
  await addMember(owner.orgId, companyAdmin, "admin");
  await addMember(owner.orgId, finance, "finance");
  // A super admin is made by an owner, through the app (CR.2).
  const superAdmin = await createTestUser(`${label}-sa`);
  const { data: token, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: superAdmin.email,
    p_role: "super_admin",
  });
  expect(error).toBeNull();
  expect(
    (await superAdmin.client.rpc("accept_membership_invite", { p_token: token! })).error,
  ).toBeNull();
  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  const c: Company = {
    owner,
    ops,
    companyAdmin,
    finance,
    superAdmin,
    seed,
    today: rows[0]!.d,
    project: "",
  };
  // The owner adds the project; the operations manager is not its manager.
  ({ id: c.project } = await runMutation(
    { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
    saveProjectSpec,
    {
      name: "Warehouse fit-out",
      projectType: "client",
      kind: "physical",
      clientId: seed.coastline.clientId,
      contractId: seed.coastline.contractId,
      siteId: seed.coastline.siteId,
      status: "active",
    },
  ));
  return c;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  simple = await company("pjs-simple");
  advanced = await company("pjs-adv");
  other = await createTenantUser("pjs-other", "PJS Other Org");
  // The Advanced company switches in Settings, as its owner would.
  await runMutation(
    {
      supabase: advanced.owner.client,
      userId: advanced.owner.id,
      organisationId: advanced.owner.orgId,
      role: "owner",
    },
    setProjectToolsSpec,
    { mode: "advanced" },
  );
}, 300_000);

afterAll(async () => {
  await db?.end();
});

describe("the setting", () => {
  it("starts on Simple, and an owner switches it, audited", async () => {
    expect(await toolsOf(simple.owner.orgId)).toBe("simple");
    expect(await toolsOf(advanced.owner.orgId)).toBe("advanced");
    const { rows } = await db.query<{ before: unknown; after: unknown }>(
      `select before, after from public.audit_log
       where organisation_id = $1 and action = 'company.project_tools_changed'`,
      [advanced.owner.orgId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toEqual({
      before: { project_tools: "simple" },
      after: { project_tools: "advanced" },
    });
  });

  it("a super admin switches it too; nothing changes when it is already so", async () => {
    const set = (user: TestUser, mode: string) =>
      user.client.rpc("set_project_tools", { p_organisation_id: simple.owner.orgId, p_mode: mode });
    const same = await set(simple.superAdmin, "simple");
    expect(same.error).toBeNull();
    expect(same.data).toMatchObject({ changed: false });
    expect((await set(simple.superAdmin, "advanced")).data).toMatchObject({ changed: true });
    expect((await set(simple.owner, "simple")).data).toMatchObject({ changed: true });
    expect(await toolsOf(simple.owner.orgId)).toBe("simple");
    expect((await set(simple.owner, "basic")).error?.code).toBe("22023");
  });

  it("an admin, an operations manager, Finance and another company are refused", async () => {
    for (const user of [simple.companyAdmin, simple.ops, simple.finance, other]) {
      const { error } = await user.client.rpc("set_project_tools", {
        p_organisation_id: simple.owner.orgId,
        p_mode: "advanced",
      });
      expect(error?.code, user.email).toBe(DENIED);
    }
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(simple, simple.ops, "ops_manager"), setProjectToolsSpec, {
          mode: "advanced",
        }),
      ),
    ).toBe("forbidden");
    expect(await toolsOf(simple.owner.orgId)).toBe("simple");
  });

  it("is never written over the Data API", async () => {
    await simple.owner.client
      .from("organisations")
      .update({ project_tools: "advanced" } as never)
      .eq("id", simple.owner.orgId);
    expect(await toolsOf(simple.owner.orgId)).toBe("simple");
  });

  it("the migration's backfill puts a company with an Advanced row on Advanced, and no other", async () => {
    const sql = readFileSync(
      join(process.cwd(), "supabase/migrations/20261217120000_simple_projects.sql"),
      "utf8",
    );
    const backfill = sql.match(
      /update public\.organisations o\s+set project_tools = 'advanced'[\s\S]*?;/,
    );
    expect(backfill).not.toBeNull();
    const fresh = await createTenantUser("pjs-backfill", "PJS Backfill Org");
    const plain = await createTenantUser("pjs-plain", "PJS Plain Org");
    await db.query("begin");
    try {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, status)
         values ($1, 'Old KPI project', 'internal', 'active') returning id::text`,
        [fresh.orgId],
      );
      await db.query(
        `insert into public.project_risks (organisation_id, project_id, kind, title, created_by)
         values ($1, $2, 'risk', 'Late boards', $3)`,
        [fresh.orgId, rows[0]!.id, fresh.id],
      );
      await db.query(backfill![0]);
      expect(await toolsOf(fresh.orgId)).toBe("advanced");
      expect(await toolsOf(plain.orgId)).toBe("simple");
    } finally {
      await db.query("rollback");
    }
  });
});

describe("Advanced tools while Simple", () => {
  it("refuses every Advanced write (MLJS1) and keeps Simple's writes", async () => {
    const o = simple.owner;
    const orgId = o.orgId;
    const project = simple.project;
    const phase = await addPhase(simple, "Refusals stage");
    const { rows: tasks } = await db.query<{ id: string }>(
      `insert into public.project_tasks (organisation_id, project_id, title)
       values ($1, $2, 'Task one'), ($1, $2, 'Task two') returning id::text`,
      [orgId, project],
    );
    const calls: [string, Record<string, unknown>][] = [
      [
        "save_project_kpi",
        {
          p_project_id: project,
          p_name: "Snags closed",
          p_unit: "%",
          p_direction: "higher",
          p_target: "95",
        },
      ],
      [
        "log_project_risk",
        {
          p_project_id: project,
          p_kind: "risk",
          p_title: "Late boards",
          p_likelihood: "medium",
          p_impact: "high",
        },
      ],
      ["set_project_scope", { p_project_id: project, p_deliverables: "Fitted reception" }],
      [
        "save_project_budget_line",
        {
          p_project_id: project,
          p_category: "labour",
          p_description: "Crew",
          p_amount_kobo: "100000",
        },
      ],
      [
        "request_project_phase_review",
        { p_project_id: project, p_phase_id: phase, p_note: "Walls painted" },
      ],
      [
        "set_project_task_dependency",
        { p_task_id: tasks[0]!.id, p_depends_on_task_id: tasks[1]!.id },
      ],
      ["save_project_checklist_item", { p_task_id: tasks[0]!.id, p_label: "Check the paint" }],
    ];
    for (const [fn, args] of calls) {
      const { error } = await o.client.rpc(
        fn as never,
        { p_organisation_id: orgId, ...args } as never,
      );
      expect(error?.code, fn).toBe("MLJS1");
    }
    // Tasks, stages and amounts still work.
    const { error } = await o.client.rpc("save_project_task", {
      p_organisation_id: orgId,
      p_project_id: project,
      p_title: "Order boards",
    });
    expect(error).toBeNull();
  });

  it("keeps what was written on Advanced readable after switching back", async () => {
    const orgId = advanced.owner.orgId;
    const { error } = await advanced.owner.client.rpc("save_project_kpi", {
      p_organisation_id: orgId,
      p_project_id: advanced.project,
      p_name: "Snags closed",
      p_unit: "%",
      p_direction: "higher",
      p_target: "95",
    } as never);
    expect(error).toBeNull();
    const set = (mode: string) =>
      advanced.owner.client.rpc("set_project_tools", { p_organisation_id: orgId, p_mode: mode });
    expect((await set("simple")).error).toBeNull();
    try {
      const { data, error: readError } = await advanced.owner.client
        .from("project_kpis")
        .select("name")
        .eq("organisation_id", orgId);
      expect(readError).toBeNull();
      expect((data ?? []).map((k) => k.name)).toContain("Snags closed");
      const overview = await advanced.finance.client.rpc("project_kpi_overview", {
        p_organisation_id: orgId,
        p_project_id: advanced.project,
      });
      expect(overview.error).toBeNull();
      const retire = await advanced.owner.client
        .from("project_kpis")
        .select("id")
        .eq("organisation_id", orgId)
        .single();
      const refused = await advanced.owner.client.rpc("retire_project_kpi", {
        p_organisation_id: orgId,
        p_kpi_id: retire.data!.id,
      });
      expect(refused.error?.code).toBe("MLJS1");
    } finally {
      expect((await set("advanced")).error).toBeNull();
    }
  });

  it("refuses a client's acceptance by link while Simple", async () => {
    const phase = await billedPhase(simple, "Link stage");
    // A review asked for while the company was Advanced, with a link.
    await db.query("update public.organisations set project_tools = 'advanced' where id = $1", [
      simple.owner.orgId,
    ]);
    const review = await simple.ops.client.rpc("request_project_phase_review", {
      p_organisation_id: simple.owner.orgId,
      p_project_id: simple.project,
      p_phase_id: phase,
      p_note: "Handover pack sent",
    });
    expect(review.error).toBeNull();
    const reviewId = (review.data as { id: string }).id;
    const { rows } = await db.query<{ id: string }>(
      `insert into public.project_review_links (id, organisation_id, project_id, review_id, token_hash, expires_at, created_by)
       values (gen_random_uuid(), $1, $2, $3, decode(repeat('ab', 32), 'hex'), now() + interval '1 day', $4)
       returning id::text`,
      [simple.owner.orgId, simple.project, reviewId, simple.owner.id],
    );
    await db.query("update public.organisations set project_tools = 'simple' where id = $1", [
      simple.owner.orgId,
    ]);
    const code = await db
      .query(
        `insert into public.project_phase_review_decisions
           (organisation_id, project_id, review_id, decision, route, link_id, decided_on, bill_description)
         values ($1, $2, $3, 'approved', 'client_link', $4, current_date, 'Stage')`,
        [simple.owner.orgId, simple.project, reviewId, rows[0]!.id],
      )
      .then(
        () => undefined,
        (e: { code?: string }) => e.code,
      );
    expect(code).toBe("MLJS1");
    // "Mark done" refuses a stage with a check waiting, plainly.
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS3");
  });
});

describe("mark done and bill", () => {
  it("is one person: the project's manager, an owner, a super admin or an operations manager", async () => {
    const phase = await billedPhase(simple, "Roles stage");
    expect((await markDone(simple, simple.companyAdmin, phase)).error?.code).toBe("MLJS4");
    expect((await markDone(simple, simple.finance, phase)).error?.code).toBe(DENIED);
    expect((await markDone(simple, other, phase, simple.owner.orgId)).error?.code).toBe(DENIED);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(simple, simple.finance, "finance"), markStageDoneSpec, {
          projectId: simple.project,
          phaseId: phase,
        }),
      ),
    ).toBe("forbidden");
    const done = await markDone(simple, simple.ops, phase);
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ billed: true });
    // Once only.
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS3");
    expect((await markDone(simple, simple.superAdmin, phase)).error?.code).toBe("MLJS3");
    const { rows } = await db.query<{ status: string; n: number; audit: number }>(
      `select ph.status,
         (select count(*)::int from public.project_phase_review_decisions d
          join public.project_phase_reviews r on r.id = d.review_id
          where r.phase_id = ph.id and d.decision = 'approved') as n,
         (select count(*)::int from public.audit_log a
          where a.organisation_id = ph.organisation_id and a.action = 'project_stage.marked_done'
            and a.entity_id = ph.id) as audit
       from public.project_phases ph where ph.id = $1`,
      [phase],
    );
    expect(rows[0]).toEqual({ status: "done", n: 1, audit: 1 });
  });

  it("the project's manager marks it done; a stage with no amount is done and bills nothing", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.memberships where organisation_id = $1 and user_id = $2",
      [simple.owner.orgId, simple.companyAdmin.id],
    );
    // The admin becomes the project's manager.
    await db.query("update public.projects set manager_membership_id = $2 where id = $1", [
      simple.project,
      rows[0]!.id,
    ]);
    try {
      const phase = await addPhase(simple, "No amount stage");
      const done = await markDone(simple, simple.companyAdmin, phase);
      expect(done.error).toBeNull();
      expect(done.data).toMatchObject({ billed: false });
    } finally {
      await db.query("update public.projects set manager_membership_id = null where id = $1", [
        simple.project,
      ]);
    }
  });

  it("is refused on Advanced, which keeps the two-person check", async () => {
    const phase = await billedPhase(advanced, "Advanced stage");
    expect((await markDone(advanced, advanced.owner, phase)).error?.code).toBe("MLJS2");
    const review = await advanced.ops.client.rpc("request_project_phase_review", {
      p_organisation_id: advanced.owner.orgId,
      p_project_id: advanced.project,
      p_phase_id: phase,
      p_note: "Walls painted and snag list closed",
    });
    expect(review.error).toBeNull();
    const reviewId = (review.data as { id: string }).id;
    const decide = (user: TestUser) =>
      user.client.rpc("decide_project_phase_review", {
        p_organisation_id: advanced.owner.orgId,
        p_review_id: reviewId,
        p_decision: "approved",
      });
    expect((await decide(advanced.ops)).error?.code).toBe("MLMS9");
    expect((await decide(advanced.owner)).error).toBeNull();
  });

  it("bills exactly as the two-person path: one Unbilled item, the same invoice line", async () => {
    const simplePhase = await billedPhase(simple, "Billing stage");
    expect((await markDone(simple, simple.owner, simplePhase)).error).toBeNull();

    const queued = async (c: Company) =>
      (await loadMilestoneInputs(c.finance.client, c.owner.orgId, { upTo: c.today })).milestones;
    const simpleItems = await queued(simple);
    const advancedItems = await queued(advanced);
    const simpleItem = simpleItems.find((m) => m.phaseId === simplePhase);
    const advancedItem = advancedItems.find((m) =>
      m.description.startsWith("Milestone: Advanced stage"),
    );
    expect(simpleItem).toBeDefined();
    expect(advancedItem).toBeDefined();
    for (const key of ["amountKobo", "serviceType", "whtRateBps", "waitingReason"] as const) {
      expect(simpleItem![key], key).toEqual(advancedItem![key]);
    }
    // Each on its own company's site (the project's site, on the contract).
    expect(simpleItem!.siteId).toBe(simple.seed.coastline.siteId);
    expect(advancedItem!.siteId).toBe(advanced.seed.coastline.siteId);

    const lineOf = async (c: Company) => {
      await runMutation(ctxOf(c, c.finance, "finance"), createDraftsSpec, {
        upTo: c.today,
        billToToday: "on",
        reason: "Stage done",
        clientIds: c.seed.coastline.clientId,
      });
      const { rows } = await db.query<{
        amount: string;
        unit: string;
        vatable: boolean;
        wht: string;
        site: string;
        n: number;
      }>(
        `select l.amount_kobo::text as amount, l.unit, l.vatable,
           l.expected_wht_kobo::text as wht, l.site_id::text as site,
           count(*) over ()::int as n
         from public.invoice_lines l
         join public.invoice_line_sources s on s.line_id = l.id and s.stands
         join public.invoices i on i.id = l.invoice_id
         where i.organisation_id = $1 and i.lifecycle = 'draft' and l.kind = 'milestone'`,
        [c.owner.orgId],
      );
      return rows;
    };
    const simpleLines = await lineOf(simple);
    const advancedLines = await lineOf(advanced);
    // The Simple company has two stages done with amounts (Roles stage and Billing stage).
    expect(simpleLines.length).toBeGreaterThanOrEqual(1);
    expect(advancedLines).toHaveLength(1);
    const pick = (r: (typeof simpleLines)[number]) => ({
      amount: r.amount,
      unit: r.unit,
      vatable: r.vatable,
      wht: r.wht,
    });
    for (const line of simpleLines) expect(pick(line)).toEqual(pick(advancedLines[0]!));
    for (const line of simpleLines) expect(line.site).toBe(simple.seed.coastline.siteId);
    expect(advancedLines[0]!.site).toBe(advanced.seed.coastline.siteId);

    // Billed once: a stage's review stands on one line only.
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.invoice_line_sources s
       join public.project_phase_reviews r on r.id = s.phase_review_id
       where r.phase_id = $1 and s.stands`,
      [simplePhase],
    );
    expect(rows[0]!.n).toBe(1);
    expect((await queued(simple)).find((m) => m.phaseId === simplePhase)).toBeUndefined();
  });
});

describe("review fixes (17 Dec 2026)", () => {
  /** Runs `sql` as `user` in one transaction, optionally as Lira's channel. */
  async function asUser(user: TestUser, sql: string, params: unknown[], lira = false) {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: user.id, role: "authenticated", aal: "aal1" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      if (lira) await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await db.query(sql, params);
      await db.query("commit");
      return undefined;
    } catch (error) {
      await db.query("rollback");
      return (error as { code?: string }).code;
    }
  }

  // First in this group: the draft made above is current until another stage is marked done.
  it("names where each done stage's amount stands: drafted, billed, returned, stopped", async () => {
    const states = async () => {
      const { data, error } = await simple.finance.client.rpc("project_stage_billing", {
        p_organisation_id: simple.owner.orgId,
        p_project_id: simple.project,
      });
      expect(error).toBeNull();
      return new Map(
        (data as { phase_id: string; state: string; review_id: string }[]).map((r) => [
          r.phase_id,
          r,
        ]),
      );
    };
    const { rows: drafts } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and lifecycle = 'draft' and exists (
         select 1 from public.invoice_lines l where l.invoice_id = invoices.id and l.kind = 'milestone')`,
      [simple.owner.orgId],
    );
    expect(drafts).toHaveLength(1);
    const { rows: onDraft } = await db.query<{ phase: string }>(
      `select r.phase_id::text as phase from public.invoice_line_sources s
       join public.project_phase_reviews r on r.id = s.phase_review_id
       where s.invoice_id = $1 and s.stands`,
      [drafts[0]!.id],
    );
    const phase = onDraft[0]!.phase;
    expect((await states()).get(phase)?.state).toBe("drafted");
    const fin = ctxOf(simple, simple.finance, "finance");
    await runMutation(fin, postInvoiceSpec, {
      invoiceId: drafts[0]!.id,
      expectedSha: drafts[0]!.sha,
      issueDate: simple.today,
    });
    expect((await states()).get(phase)?.state).toBe("billed");
    const note = { invoiceId: drafts[0]!.id, reason: "Billed in the wrong month", whole: "on" };
    const preview = await previewPostCreditNote(fin, postCreditNoteSchema.parse(note));
    await runMutation(fin, postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
    const returned = (await states()).get(phase)!;
    expect(returned.state).toBe("returned");
    // A returned stage is done: it can't be marked again.
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS3");
    await runMutation(fin, stopMilestoneBillingSpec, {
      reviewId: returned.review_id,
      reason: "Client agreed it was free",
    });
    expect((await states()).get(phase)?.state).toBe("stopped");
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS3");
    // Another company reads nothing.
    const { error } = await other.client.rpc("project_stage_billing", {
      p_organisation_id: simple.owner.orgId,
      p_project_id: simple.project,
    });
    expect(error?.code).toBe(DENIED);
  });

  it("never through Lira: switching, marking done or adding a stage (MLJS0)", async () => {
    const phase = await billedPhase(simple, "Lira stage");
    expect(
      await asUser(
        simple.owner,
        "select public.set_project_tools($1, 'advanced')",
        [simple.owner.orgId],
        true,
      ),
    ).toBe("MLJS0");
    expect(
      await asUser(
        simple.owner,
        "select public.mark_project_stage_done($1, $2, $3)",
        [simple.owner.orgId, simple.project, phase],
        true,
      ),
    ).toBe("MLJS0");
    expect(
      await asUser(
        simple.owner,
        "select public.add_project_stage($1, $2, 'Lira stage two', '100000')",
        [simple.owner.orgId, simple.project],
        true,
      ),
    ).toBe("MLJS0");
    // The same calls without Lira's channel work.
    expect(
      await asUser(simple.owner, "select public.mark_project_stage_done($1, $2, $3)", [
        simple.owner.orgId,
        simple.project,
        phase,
      ]),
    ).toBeUndefined();
    expect(await toolsOf(simple.owner.orgId)).toBe("simple");
  });

  it("refuses a stage amount set under another contract (MLMSF) and a cancelled project (MLMS2)", async () => {
    const phase = await billedPhase(simple, "Contract stage");
    await db.query("update public.projects set contract_id = null where id = $1", [simple.project]);
    try {
      expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLMSF");
    } finally {
      await db.query("update public.projects set contract_id = $2 where id = $1", [
        simple.project,
        simple.seed.coastline.contractId,
      ]);
    }
    await db.query("update public.projects set status = 'cancelled' where id = $1", [
      simple.project,
    ]);
    try {
      expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLMS2");
    } finally {
      await db.query("update public.projects set status = 'active' where id = $1", [
        simple.project,
      ]);
    }
    expect((await markDone(simple, simple.owner, phase)).error).toBeNull();
  });

  it("Simple, Advanced, Simple: each mode's rules hold after every switch, nothing is lost", async () => {
    const set = (mode: string) =>
      simple.owner.client.rpc("set_project_tools", {
        p_organisation_id: simple.owner.orgId,
        p_mode: mode,
      });
    const phase = await billedPhase(simple, "Switch stage");
    expect((await set("advanced")).error).toBeNull();
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS2");
    const kpi = await simple.owner.client.rpc("save_project_kpi", {
      p_organisation_id: simple.owner.orgId,
      p_project_id: simple.project,
      p_name: "Walls finished",
      p_unit: "%",
      p_direction: "higher",
      p_target: "100",
    } as never);
    expect(kpi.error).toBeNull();
    expect((await set("simple")).error).toBeNull();
    const { data } = await simple.owner.client
      .from("project_kpis")
      .select("name")
      .eq("organisation_id", simple.owner.orgId);
    expect((data ?? []).map((k) => k.name)).toContain("Walls finished");
    expect((await markDone(simple, simple.owner, phase)).error).toBeNull();
    expect((await set("advanced")).error).toBeNull();
    expect((await set("simple")).error).toBeNull();
    expect((await markDone(simple, simple.owner, phase)).error?.code).toBe("MLJS3");
  });

  it("two people marking the same stage at once: one succeeds, the other is refused", async () => {
    const phase = await billedPhase(simple, "Race stage");
    const [a, b] = await Promise.all([
      markDone(simple, simple.owner, phase),
      markDone(simple, simple.ops, phase),
    ]);
    const codes = [a.error?.code ?? "ok", b.error?.code ?? "ok"].sort();
    expect(codes).toEqual(["MLJS3", "ok"]);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.project_phase_review_decisions d
       join public.project_phase_reviews r on r.id = d.review_id where r.phase_id = $1`,
      [phase],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("adds a stage and its amount together, or neither (add_project_stage)", async () => {
    const count = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::int as n from public.project_phases where project_id = $1",
          [simple.project],
        )
      ).rows[0]!.n;
    const before = await count();
    const bad = await simple.owner.client.rpc("add_project_stage", {
      p_organisation_id: simple.owner.orgId,
      p_project_id: simple.project,
      p_name: "Bad amount stage",
      p_amount_kobo: "0",
    });
    expect(bad.error?.code).toBe("MLMS4");
    expect(await count()).toBe(before);
    const good = await simple.owner.client.rpc("add_project_stage", {
      p_organisation_id: simple.owner.orgId,
      p_project_id: simple.project,
      p_name: "Good stage",
      p_amount_kobo: "50000000",
    });
    expect(good.error).toBeNull();
    const id = (good.data as { id: string }).id;
    const { rows } = await db.query<{ amount: string; bps: number }>(
      `select amount_kobo::text as amount, wht_rate_bps as bps from public.project_milestones
       where phase_id = $1`,
      [id],
    );
    expect(rows).toEqual([{ amount: "50000000", bps: 200 }]);
    expect(
      (
        await simple.finance.client.rpc("add_project_stage", {
          p_organisation_id: simple.owner.orgId,
          p_project_id: simple.project,
          p_name: "Finance stage",
        })
      ).error?.code,
    ).toBe(DENIED);
  });

  it("keeps a checklist tick and a dependency removal working while Simple; adding stays Advanced", async () => {
    const orgId = simple.owner.orgId;
    const { rows: tasks } = await db.query<{ id: string }>(
      `insert into public.project_tasks (organisation_id, project_id, title)
       values ($1, $2, 'Left from Advanced'), ($1, $2, 'Its first step') returning id::text`,
      [orgId, simple.project],
    );
    const { rows: items } = await db.query<{ id: string }>(
      `insert into public.project_task_checklist_items (organisation_id, project_id, task_id, label, position)
       values ($1, $2, $3, 'Two quotes', 1) returning id::text`,
      [orgId, simple.project, tasks[0]!.id],
    );
    await db.query(
      `insert into public.project_task_dependencies (organisation_id, project_id, task_id, depends_on_task_id)
       values ($1, $2, $3, $4)`,
      [orgId, simple.project, tasks[0]!.id, tasks[1]!.id],
    );
    const tick = await simple.owner.client.rpc("tick_project_checklist_item", {
      p_organisation_id: orgId,
      p_item_id: items[0]!.id,
      p_done: true,
    });
    expect(tick.error).toBeNull();
    const rename = await simple.owner.client.rpc("save_project_checklist_item", {
      p_organisation_id: orgId,
      p_task_id: tasks[0]!.id,
      p_item_id: items[0]!.id,
      p_label: "Three quotes",
    });
    expect(rename.error?.code).toBe("MLJS1");
    const done = await simple.owner.client.rpc("set_project_task_status", {
      p_organisation_id: orgId,
      p_task_id: tasks[0]!.id,
      p_status: "done",
    });
    expect(done.error?.code).toBe("MLPT5");
    const removed = await simple.owner.client.rpc("set_project_task_dependency", {
      p_organisation_id: orgId,
      p_task_id: tasks[0]!.id,
      p_depends_on_task_id: tasks[1]!.id,
      p_remove: true,
    });
    expect(removed.error).toBeNull();
    const doneNow = await simple.owner.client.rpc("set_project_task_status", {
      p_organisation_id: orgId,
      p_task_id: tasks[0]!.id,
      p_status: "done",
    });
    expect(doneNow.error).toBeNull();
  });
});
