/**
 * Slice 11.5 (docs/PHASE_11.md "11.5"), against the real database (migration
 * 20261222100000_setup_checklist):
 * - private.setup_answers_plan equals planSetup in src/lib/setup/answers.ts for every industry,
 *   staff band, payroll answer and set of modules Metalira support removed.
 * - Slice 12.1 (20261229130000_organisation_types): the plan covers 8 kinds of organisation and the
 *   three-way question about other organisations; "no" switches Clients and billing, and Projects,
 *   off through set_company_sections, refused over a running contract (MLSW1) or waiting money
 *   (MLSW2) with nothing saved.
 * - save_setup_answers: owners, super admins and admins only (HR, Finance, an ops manager and
 *   another company's owner refused, MLSQ1), never through Lira (MLSQ0); a known industry
 *   (MLSQ2), staff band (MLSQ3) and two answered yes or no questions (MLSQ4); once, on the first
 *   day (MLSQ5: refused after setup is complete or answers exist). It stores the answers, sets the
 *   business type, the company's industry and the three module switches (a module support
 *   removed stays off), completes setup and audits all of it.
 * - company_setup_answers and setup_checklist_dismissals: insert-only for everyone, the table
 *   owner included (MLSQ6, MLSQ7, truncate MLTRN); answers read by every member of the company
 *   and never another company's; a dismissal read only by the person who made it.
 * - dismiss_setup_checklist: the same roles, never through Lira; once for each person.
 * - Slice 11.7 review: a custom role hiding Invoices or Payroll can't hide "bill" or "payroll"
 *   (MLAR1), and the read guard follows the key (one branch each: Settings, Invoices, Payroll).
 * - Through the server's spec: the company's name and head office state, then the answers.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  SETUP_INDUSTRIES,
  STAFF_BANDS,
  companyIndustryFor,
  planSetup,
  type SetupIndustry,
} from "@/lib/setup/answers";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveSetupAnswersSpec } from "@/server/setup/answers";
import { hasDismissed, loadSetupAnswers } from "@/server/setup/checklist";
import type { Database } from "@/types/db";

import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;

const ANSWERS = {
  industry: "security",
  staff_band: "11_50",
  has_clients: true,
  sends_invoices: true,
  runs_payroll: true,
} as const;

const answer = (user: TestUser, orgId: string, over: Record<string, unknown> = {}) =>
  user.client.rpc("save_setup_answers", {
    p_organisation_id: orgId,
    p_company_name: "Adebayo Facility Services",
    p_head_office_state: "Lagos",
    p_industry: ANSWERS.industry,
    p_staff_band: ANSWERS.staff_band,
    p_sends_invoices: ANSWERS.sends_invoices,
    p_runs_payroll: ANSWERS.runs_payroll,
    p_has_clients: ANSWERS.has_clients,
    ...over,
  } as never);

const dismiss = (user: TestUser, orgId: string) =>
  user.client.rpc("dismiss_setup_checklist", { p_organisation_id: orgId });

/** A company whose setup is not finished, with its owner. */
let counter = 0;
const freshOwner = () => createTenantUser(`setup-${++counter}`, `Setup Co ${counter}`);

async function member(orgId: string, role: Role, label = role): Promise<TestUser> {
  const user = await createTestUser(`setup-${label}-${++counter}`);
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
  return user;
}

async function company(orgId: string) {
  const { rows } = await db.query<{
    business_type: string;
    industry: string | null;
    shifts: boolean;
    people: boolean;
    payroll: boolean;
    billing: boolean;
    projects: boolean;
    done: boolean;
    step: number;
    name: string;
    state: string | null;
  }>(
    `select business_type, industry, shifts_enabled as shifts, people_enabled as people,
            payroll_enabled as payroll, billing_enabled as billing,
            projects_enabled as projects, setup_completed_at is not null as done, setup_step as step,
            name, head_office_state as state
     from public.organisations where id = $1`,
    [orgId],
  );
  return rows[0]!;
}

async function actions(orgId: string): Promise<string[]> {
  const { rows } = await db.query<{ action: string }>(
    "select action from public.audit_log where organisation_id = $1 order by at, id",
    [orgId],
  );
  return rows.map((r) => r.action);
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("what the answers change", () => {
  it("is the same in the database and in src/lib/setup/answers.ts for every combination", async () => {
    const locks: string[][] = [
      [],
      ["people"],
      ["shifts"],
      ["payroll"],
      ["shifts", "payroll"],
      ["people", "shifts", "payroll"],
      ["billing"],
      ["projects"],
      ["billing", "projects", "payroll"],
    ];
    for (const locked of locks) {
      const { rows } = await db.query<{
        industry: string;
        band: string;
        payroll: boolean;
        clients: boolean | null;
        plan: {
          business_type: string;
          people: boolean;
          shifts: boolean;
          payroll: boolean;
          billing: boolean;
          projects: boolean;
        };
      }>(
        `select i as industry, b as band, p as payroll, c as clients,
                private.setup_answers_plan(i, b, p, c, $3::text[]) as plan
         from unnest($1::text[]) i cross join unnest($2::text[]) b cross join unnest(array[true, false]) p
         cross join unnest(array[true, false, null]) c`,
        [SETUP_INDUSTRIES.map((x) => x.id), STAFF_BANDS.map((x) => x.id), locked],
      );
      expect(rows).toHaveLength(SETUP_INDUSTRIES.length * STAFF_BANDS.length * 2 * 3);
      for (const r of rows) {
        const ts = planSetup(
          {
            industry: r.industry as SetupIndustry,
            staffBand: r.band as (typeof STAFF_BANDS)[number]["id"],
            runsPayroll: r.payroll,
            hasClients: r.clients,
          },
          locked,
        );
        expect(
          {
            business_type: r.plan.business_type,
            shifts: r.plan.shifts,
            people: r.plan.people,
            payroll: r.plan.payroll,
            billing: r.plan.billing,
            projects: r.plan.projects,
          },
          `${r.industry} ${r.band} ${r.payroll} ${r.clients} locked ${locked.join(",")}`,
        ).toEqual({
          business_type: ts.businessType,
          shifts: ts.modules.shifts,
          people: ts.modules.people,
          payroll: ts.modules.payroll,
          billing: ts.sections.billing,
          projects: ts.sections.projects,
        });
      }
    }
  });
});

describe("save_setup_answers: who and what", () => {
  it("is refused to HR, Finance, an ops manager and another company's owner", async () => {
    const owner = await freshOwner();
    const other = await freshOwner();
    for (const role of ["hr", "finance", "ops_manager", "line_manager"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect((await answer(user, owner.orgId)).error?.code, role).toBe("MLSQ1");
    }
    expect((await answer(other, owner.orgId)).error?.code).toBe("MLSQ1");
    expect((await company(owner.orgId)).done).toBe(false);
    const { rows } = await db.query(
      "select 1 from public.company_setup_answers where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toEqual([]);
  });

  it("refuses an unknown industry or staff band and an unanswered yes or no", async () => {
    const owner = await freshOwner();
    expect((await answer(owner, owner.orgId, { p_industry: "mining" })).error?.code).toBe("MLSQ2");
    expect((await answer(owner, owner.orgId, { p_staff_band: "1000" })).error?.code).toBe("MLSQ3");
    expect((await answer(owner, owner.orgId, { p_sends_invoices: null })).error?.code).toBe(
      "MLSQ4",
    );
    expect((await answer(owner, owner.orgId, { p_runs_payroll: null })).error?.code).toBe("MLSQ4");
    expect((await answer(owner, owner.orgId, { p_company_name: "   " })).error?.code).toBe("MLSQ8");
    expect((await answer(owner, owner.orgId, { p_head_office_state: null })).error?.code).toBe(
      "MLSQ9",
    );
    expect(
      (await answer(owner, owner.orgId, { p_has_clients: false, p_sends_invoices: true })).error
        ?.code,
    ).toBe("MLSQB");
    expect((await company(owner.orgId)).done).toBe(false);
  });

  it("is never made through Lira", async () => {
    const owner = await freshOwner();
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      // A refusal aborts the transaction, so each call gets its own savepoint.
      await db.query("savepoint first_call");
      await expect(
        db.query(
          "select public.save_setup_answers($1, 'Adebayo Facility Services', 'Lagos', 'security', '11_50', true, true, true)",
          [owner.orgId],
        ),
      ).rejects.toMatchObject({ code: "MLSQ0" });
      await db.query("rollback to savepoint first_call");
      await expect(
        db.query("select public.dismiss_setup_checklist($1)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLSQ0" });
    } finally {
      await db.query("rollback");
    }
  });

  it("stores the answers, switches the parts on, completes setup and audits it, for an owner", async () => {
    const owner = await freshOwner();
    const { data, error } = await answer(owner, owner.orgId);
    expect(error).toBeNull();
    expect(data).toMatchObject({
      business_type: "workforce",
      shifts: true,
      people: true,
      payroll: true,
    });
    expect(await company(owner.orgId)).toMatchObject({
      business_type: "workforce",
      industry: "security_facility",
      shifts: true,
      people: true,
      payroll: true,
      done: true,
      step: 6,
      name: "Adebayo Facility Services",
      state: "Lagos",
    });
    const { rows } = await db.query<{
      industry: string;
      staff_band: string;
      sends_invoices: boolean;
      runs_payroll: boolean;
      created_by: string;
    }>(
      `select industry, staff_band, sends_invoices, runs_payroll, created_by::text
       from public.company_setup_answers where organisation_id = $1`,
      [owner.orgId],
    );
    expect(rows).toEqual([
      {
        industry: "security",
        staff_band: "11_50",
        sends_invoices: true,
        runs_payroll: true,
        created_by: owner.id,
      },
    ]);
    const log = await actions(owner.orgId);
    expect(log).toContain("company_setup_answers.insert");
    expect(log).toContain("company.setup_answers_saved");
  });

  it("turns off what the answers leave out, and the module change is audited too", async () => {
    const owner = await freshOwner();
    const { error } = await answer(owner, owner.orgId, {
      p_industry: "other",
      p_staff_band: "none",
      p_runs_payroll: false,
    });
    expect(error).toBeNull();
    expect(await company(owner.orgId)).toMatchObject({
      business_type: "services",
      shifts: false,
      people: false,
      payroll: false,
      done: true,
    });
    expect(await actions(owner.orgId)).toContain("company.modules_changed");
  });

  it("works for an admin and a super admin of their own company", async () => {
    for (const role of ["admin", "super_admin"] as Role[]) {
      const owner = await freshOwner();
      const user = await member(owner.orgId, role);
      const { data, error } = await answer(user, owner.orgId, {
        p_staff_band: "1_10",
        p_runs_payroll: false,
      });
      expect(error, role).toBeNull();
      expect(data, role).toMatchObject({ shifts: true, people: true, payroll: false });
      expect((await company(owner.orgId)).done).toBe(true);
    }
  });

  it("sets the company's industry as the app does, and Other keeps one the list has no answer for", async () => {
    const cases: [string, string | null][] = [
      ["charity", "charity"],
      ["retail", "retail"],
      ["factory", "factory"],
      ["office", "professional_services"],
      ["security", "security_facility"],
      ["facility", "security_facility"],
      ["cleaning", "cleaning"],
      ["other", "other"],
    ];
    for (const [industry, expected] of cases) {
      const owner = await freshOwner();
      expect((await answer(owner, owner.orgId, { p_industry: industry })).error).toBeNull();
      expect((await company(owner.orgId)).industry).toBe(expected);
      expect(companyIndustryFor(industry as SetupIndustry, null)).toBe(expected);
    }
    // A company part way through the older wizard already has an industry.
    const kept: [SetupIndustry, string, string][] = [
      ["other", "logistics", "logistics"],
      ["other", "cleaning", "other"],
      ["office", "digital_services", "digital_services"],
    ];
    for (const [industry, before, expected] of kept) {
      const owner = await freshOwner();
      await db.query("update public.organisations set industry = $2 where id = $1", [
        owner.orgId,
        before,
      ]);
      expect((await answer(owner, owner.orgId, { p_industry: industry })).error).toBeNull();
      expect((await company(owner.orgId)).industry).toBe(expected);
      expect(companyIndustryFor(industry, before)).toBe(expected);
    }
  });

  it("leaves off a module Metalira support removed", async () => {
    const owner = await freshOwner();
    await db.query("update public.organisations set modules_locked = '{payroll}' where id = $1", [
      owner.orgId,
    ]);
    const { data, error } = await answer(owner, owner.orgId);
    expect(error).toBeNull();
    expect(data).toMatchObject({ shifts: true, people: true, payroll: false });
    expect(await company(owner.orgId)).toMatchObject({
      shifts: true,
      people: true,
      payroll: false,
    });

    const noPeople = await freshOwner();
    await db.query("update public.organisations set modules_locked = '{people}' where id = $1", [
      noPeople.orgId,
    ]);
    expect((await answer(noPeople, noPeople.orgId)).error).toBeNull();
    expect(await company(noPeople.orgId)).toMatchObject({
      business_type: "workforce",
      shifts: false,
      people: false,
      payroll: false,
    });
  });

  it("is answered once: a second call, and a company whose setup is already complete, are refused", async () => {
    const owner = await freshOwner();
    expect((await answer(owner, owner.orgId)).error).toBeNull();
    expect((await answer(owner, owner.orgId, { p_industry: "cleaning" })).error?.code).toBe(
      "MLSQ5",
    );
    expect((await company(owner.orgId)).industry).toBe("security_facility");
    // A second call changes nothing, the company's name included.
    expect(
      (
        await answer(owner, owner.orgId, {
          p_company_name: "Renamed Ltd",
          p_head_office_state: "Rivers",
        })
      ).error?.code,
    ).toBe("MLSQ5");
    expect(await company(owner.orgId)).toMatchObject({
      name: "Adebayo Facility Services",
      state: "Lagos",
    });

    const finished = await freshOwner();
    const done = await finished.client.rpc("complete_company_setup", {
      p_organisation_id: finished.orgId,
    });
    expect(done.error).toBeNull();
    expect((await answer(finished, finished.orgId)).error?.code).toBe("MLSQ5");
    // Its modules were never touched.
    expect(await company(finished.orgId)).toMatchObject({
      shifts: true,
      people: true,
      payroll: true,
    });
  });

  it("gives two answers at once one win and one refusal", async () => {
    const owner = await freshOwner();
    const results = await Promise.all([
      answer(owner, owner.orgId),
      answer(owner, owner.orgId, { p_industry: "cleaning" }),
    ]);
    // Which call wins is not fixed: one succeeds and the other is refused.
    const codes = results.map((r) => r.error?.code ?? "ok").sort();
    expect(codes).toEqual(["MLSQ5", "ok"]);
    const { rows } = await db.query(
      "select 1 from public.company_setup_answers where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toHaveLength(1);
  });
});

describe("whether the company works for other organisations (slice 12.1)", () => {
  const NO = { p_industry: "retail", p_has_clients: false, p_sends_invoices: false };

  /** A client with one contract, as an older company part way through setup may have. */
  async function seedContract(orgId: string, status: "draft" | "active" | "ended") {
    const { data: clientId, error } = await admin.rpc("create_client", {
      p_organisation_id: orgId,
      p_name: "Coastline Logistics",
      p_contact_name: "Ngozi Eze",
      p_contact_email: "accounts@coastline.example",
    });
    expect(error).toBeNull();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.contracts
           (organisation_id, client_id, reference, name, type, start_date, end_date, go_live_date,
            vat_applies, status)
         values ($1, $2, 'CTR-0001', 'Cleaning', 'fixed_monthly', current_date - 90, current_date - 5 + $4::int,
           case when $3 <> 'draft' then current_date - 90 end, true, $3)`,
        [orgId, clientId, status, status === "ended" ? 0 : 300],
      );
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
  }

  it("no switches Clients and billing, and Projects, off through 12.0's function, audited", async () => {
    const owner = await freshOwner();
    const { data, error } = await answer(owner, owner.orgId, NO);
    expect(error).toBeNull();
    expect(data).toMatchObject({ shifts: true, people: true, billing: false, projects: false });
    expect(await company(owner.orgId)).toMatchObject({
      industry: "retail",
      business_type: "workforce",
      billing: false,
      projects: false,
      done: true,
    });
    const log = await actions(owner.orgId);
    expect(log).toContain("company.sections_changed");
    expect(log).toContain("company.setup_answers_saved");

    // The way back, in Settings: the stored answers stay and both parts are on again.
    const back = await owner.client.rpc("set_company_sections", {
      p_organisation_id: owner.orgId,
      p_billing_enabled: true,
      p_projects_enabled: true,
    });
    expect(back.error).toBeNull();
    expect(await company(owner.orgId)).toMatchObject({ billing: true, projects: true });
    const read = await loadSetupAnswers(owner.client, owner.orgId);
    expect(read).toMatchObject({ industry: "retail", hasClients: false, sendsInvoices: false });
  });

  it("both other answers leave both parts on, and nothing is audited as switched", async () => {
    for (const p_sends_invoices of [true, false]) {
      const owner = await freshOwner();
      expect((await answer(owner, owner.orgId, { p_sends_invoices })).error).toBeNull();
      expect(await company(owner.orgId)).toMatchObject({ billing: true, projects: true });
      expect(await actions(owner.orgId)).not.toContain("company.sections_changed");
    }
  });

  it("a yes never switches a part on: what was set up without, or turned off since, stays off", async () => {
    // Metalira support provisioned the company without Projects.
    const provisioned = await freshOwner();
    await db.query("update public.organisations set projects_enabled = false where id = $1", [
      provisioned.orgId,
    ]);
    const { data, error } = await answer(provisioned, provisioned.orgId);
    expect(error).toBeNull();
    expect(data).toMatchObject({ billing: true, projects: false });
    expect(await company(provisioned.orgId)).toMatchObject({ billing: true, projects: false });
    expect(await actions(provisioned.orgId)).not.toContain("company.sections_changed");

    // The owner switched both off before answering.
    const owner = await freshOwner();
    const off = await owner.client.rpc("set_company_sections", {
      p_organisation_id: owner.orgId,
      p_billing_enabled: false,
      p_projects_enabled: false,
    });
    expect(off.error).toBeNull();
    expect((await answer(owner, owner.orgId, { p_sends_invoices: false })).error).toBeNull();
    expect(await company(owner.orgId)).toMatchObject({ billing: false, projects: false });
  });

  it("no switches Projects off with a project still open, and deletes nothing", async () => {
    const owner = await freshOwner();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "insert into public.projects (organisation_id, name, project_type, kind) values ($1, 'New shop', 'internal', 'physical')",
        [owner.orgId],
      );
      await db.query("commit");
    } catch (e) {
      await db.query("rollback");
      throw e;
    }
    expect((await answer(owner, owner.orgId, NO)).error).toBeNull();
    expect((await company(owner.orgId)).projects).toBe(false);
    const { rows } = await db.query("select 1 from public.projects where organisation_id = $1", [
      owner.orgId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("leaves the switches alone for a caller from before the question existed", async () => {
    const owner = await freshOwner();
    expect((await answer(owner, owner.orgId, { p_has_clients: undefined })).error).toBeNull();
    expect(await company(owner.orgId)).toMatchObject({ billing: true, projects: true });
    expect(await loadSetupAnswers(owner.client, owner.orgId)).toMatchObject({ hasClients: null });
  });

  it("keeps off a part Metalira support locked, whatever is answered", async () => {
    for (const p_has_clients of [true, false]) {
      const owner = await freshOwner();
      await db.query(
        "update public.organisations set modules_locked = '{billing}', billing_enabled = false where id = $1",
        [owner.orgId],
      );
      const { error } = await answer(owner, owner.orgId, {
        p_has_clients,
        p_sends_invoices: p_has_clients,
      });
      expect(error).toBeNull();
      expect(await company(owner.orgId)).toMatchObject({
        billing: false,
        projects: p_has_clients,
      });
    }
  });

  it("a running contract keeps billing on: no is refused, nothing is saved, yes still works", async () => {
    const owner = await freshOwner();
    await seedContract(owner.orgId, "active");
    const refused = await answer(owner, owner.orgId, NO);
    expect(refused.error?.code).toBe("MLSW1");
    expect(refused.error?.message).toContain("1 contract is active");
    expect(await company(owner.orgId)).toMatchObject({
      billing: true,
      projects: true,
      done: false,
      industry: null,
    });
    const { rows } = await db.query(
      "select 1 from public.company_setup_answers where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toEqual([]);

    // The screen says what is in the way, under its question.
    const shown = (await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      saveSetupAnswersSpec,
      {
        companyName: "Suya Kitchens",
        headOfficeState: "Lagos",
        industry: "retail",
        staffBand: "11_50",
        clients: "no",
        runsPayroll: "yes",
      },
    ).catch((e: unknown) => e)) as MutationError;
    expect(shown).toBeInstanceOf(MutationError);
    expect(shown.message).toContain("1 contract is active. End it first.");
    expect(shown.fieldErrors.clients).toBeTruthy();

    expect((await answer(owner, owner.orgId, { p_sends_invoices: false })).error).toBeNull();
    expect(await company(owner.orgId)).toMatchObject({ billing: true, done: true });
  });

  it("work or money waiting keeps billing on until someone has seen the list in Settings", async () => {
    const owner = await freshOwner();
    // An ended monthly contract whose months were never invoiced.
    await seedContract(owner.orgId, "ended");
    expect((await answer(owner, owner.orgId, NO)).error?.code).toBe("MLSW2");
    expect(await company(owner.orgId)).toMatchObject({ billing: true, done: false });
  });

  it("a client with nothing running or waiting doesn't stand in the way, and is kept", async () => {
    const owner = await freshOwner();
    await seedContract(owner.orgId, "draft");
    expect((await answer(owner, owner.orgId, NO)).error).toBeNull();
    expect((await company(owner.orgId)).billing).toBe(false);
    const { rows } = await db.query("select 1 from public.clients where organisation_id = $1", [
      owner.orgId,
    ]);
    expect(rows).toHaveLength(1);
  });

  it("a kind changed in Settings is followed, and moves no switch", async () => {
    const owner = await freshOwner();
    expect((await answer(owner, owner.orgId)).error).toBeNull();
    const before = await company(owner.orgId);
    const changed = await owner.client
      .from("organisations")
      .update({ industry: "factory" })
      .eq("id", owner.orgId)
      .select("id");
    expect(changed.error).toBeNull();
    expect(changed.data).toHaveLength(1);
    expect(await company(owner.orgId)).toEqual({ ...before, industry: "factory" });
    expect((await loadSetupAnswers(owner.client, owner.orgId))?.industry).toBe("factory");
    const { rows } = await db.query<{ industry: string }>(
      "select industry from public.company_setup_answers where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toEqual([{ industry: "security" }]);
  });
});

describe("the answers are kept as given", () => {
  let owner: TenantUser;
  let other: TenantUser;
  let hr: TestUser;

  beforeAll(async () => {
    owner = await freshOwner();
    other = await freshOwner();
    hr = await member(owner.orgId, "hr");
    expect((await answer(owner, owner.orgId)).error).toBeNull();
  });

  it("are read by every member of the company, never another company's", async () => {
    for (const user of [owner, hr]) {
      const { data, error } = await user.client
        .from("company_setup_answers")
        .select("industry, staff_band")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data).toEqual([{ industry: "security", staff_band: "11_50" }]);
    }
    const { data } = await other.client
      .from("company_setup_answers")
      .select("industry")
      .eq("organisation_id", owner.orgId);
    expect(data ?? []).toEqual([]);
  });

  it("can't be written, changed or removed by anyone, the table owner included", async () => {
    const insert = await owner.client.from("company_setup_answers").insert({
      organisation_id: owner.orgId,
      industry: "other",
      staff_band: "none",
      sends_invoices: false,
      runs_payroll: false,
      created_by: owner.id,
    } as never);
    expect(insert.error).not.toBeNull();
    const update = await owner.client
      .from("company_setup_answers")
      .update({ staff_band: "none" } as never)
      .eq("organisation_id", owner.orgId)
      .select("id");
    expect(update.data ?? []).toEqual([]);
    await expect(
      db.query(
        "update public.company_setup_answers set staff_band = 'none' where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLSQ6" });
    await expect(
      db.query("delete from public.company_setup_answers where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLSQ6" });
    await expect(db.query("truncate public.company_setup_answers")).rejects.toMatchObject({
      code: "MLTRN",
    });
  });

  it("have the check constraints the database promises", async () => {
    await expect(
      db.query(
        `insert into public.company_setup_answers
           (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
         values ($1, 'mining', 'none', true, true, $2)`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await expect(
      db.query(
        `insert into public.company_setup_answers
           (organisation_id, industry, staff_band, sends_invoices, runs_payroll, created_by)
         values ($1, 'other', '5000', true, true, $2)`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    // Slice 12.1: nobody to invoice.
    await expect(
      db.query(
        `insert into public.company_setup_answers
           (organisation_id, industry, staff_band, has_clients, sends_invoices, runs_payroll, created_by)
         values ($1, 'retail', 'none', false, true, true, $2)`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("hiding the checklist", () => {
  it("is refused to HR, Finance and another company's owner, and never through Lira", async () => {
    const owner = await freshOwner();
    const other = await freshOwner();
    for (const role of ["hr", "finance", "ops_manager"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect((await dismiss(user, owner.orgId)).error?.code, role).toBe("MLSQ1");
    }
    expect((await dismiss(other, owner.orgId)).error?.code).toBe("MLSQ1");
  });

  it("is recorded once for each person, audited, and read only by that person", async () => {
    const owner = await freshOwner();
    const companyAdmin = await member(owner.orgId, "admin");
    const first = await dismiss(owner, owner.orgId);
    expect(first.error).toBeNull();
    expect(first.data).toEqual({ dismissed: true, already: false });
    const again = await dismiss(owner, owner.orgId);
    expect(again.data).toEqual({ dismissed: true, already: true });
    const { rows } = await db.query(
      "select 1 from public.setup_checklist_dismissals where organisation_id = $1 and user_id = $2",
      [owner.orgId, owner.id],
    );
    expect(rows).toHaveLength(1);
    expect(await actions(owner.orgId)).toContain("setup_checklist_dismissals.insert");

    // The owner's choice never hides the admin's checklist.
    const mine = await owner.client.from("setup_checklist_dismissals").select("user_id");
    expect(mine.data).toEqual([{ user_id: owner.id }]);
    const theirs = await companyAdmin.client.from("setup_checklist_dismissals").select("user_id");
    expect(theirs.data ?? []).toEqual([]);
    expect((await dismiss(companyAdmin, owner.orgId)).data).toEqual({
      dismissed: true,
      already: false,
    });
    const both = await db.query(
      "select count(*)::int as n from public.setup_checklist_dismissals where organisation_id = $1",
      [owner.orgId],
    );
    expect(both.rows[0].n).toBe(2);
    // Another company never sees either.
    const stranger = await freshOwner();
    const nothing = await stranger.client
      .from("setup_checklist_dismissals")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(nothing.data ?? []).toEqual([]);
  });

  it("is kept: no member writes it, and even the table owner can't change it", async () => {
    const owner = await freshOwner();
    expect((await dismiss(owner, owner.orgId)).error).toBeNull();
    const insert = await owner.client
      .from("setup_checklist_dismissals")
      .insert({ organisation_id: owner.orgId, user_id: owner.id } as never);
    expect(insert.error).not.toBeNull();
    await expect(
      db.query(
        "update public.setup_checklist_dismissals set dismissed_at = now() where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLSQ7" });
    await expect(
      db.query("delete from public.setup_checklist_dismissals where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLSQ7" });
    await expect(db.query("truncate public.setup_checklist_dismissals")).rejects.toMatchObject({
      code: "MLTRN",
    });
  });
});

const dismissKey = (user: TestUser, orgId: string, key: string) =>
  user.client.rpc("dismiss_company_checklist", {
    p_organisation_id: orgId,
    p_checklist_key: key,
  });

describe("hiding Get ready to bill and Get ready for payroll (slice 11.7)", () => {
  it("is refused to a role that doesn't use that checklist, and to another company's owner", async () => {
    const owner = await freshOwner();
    const other = await freshOwner();
    for (const role of ["hr", "ops_manager", "line_manager"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect((await dismissKey(user, owner.orgId, "bill")).error?.code, role).toBe("MLSQA");
    }
    for (const role of ["admin", "finance", "ops_manager", "line_manager"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect((await dismissKey(user, owner.orgId, "payroll")).error?.code, role).toBe("MLSQA");
    }
    expect((await dismissKey(other, owner.orgId, "bill")).error?.code).toBe("MLSQA");
    expect((await dismissKey(other, owner.orgId, "payroll")).error?.code).toBe("MLSQA");
  });

  it("lets owners, admins and Finance hide bill, and owners and HR hide payroll", async () => {
    const owner = await freshOwner();
    for (const role of ["admin", "finance"] as Role[]) {
      const user = await member(owner.orgId, role);
      expect((await dismissKey(user, owner.orgId, "bill")).data, role).toEqual({
        dismissed: true,
        already: false,
      });
    }
    const hr = await member(owner.orgId, "hr");
    expect((await dismissKey(hr, owner.orgId, "payroll")).data).toEqual({
      dismissed: true,
      already: false,
    });
    expect((await dismissKey(owner, owner.orgId, "bill")).data).toEqual({
      dismissed: true,
      already: false,
    });
    expect((await dismissKey(owner, owner.orgId, "payroll")).data).toEqual({
      dismissed: true,
      already: false,
    });
  });

  it("each checklist is hidden on its own, once for each person, and audited", async () => {
    const owner = await freshOwner();
    expect((await dismissKey(owner, owner.orgId, "bill")).error).toBeNull();
    expect((await dismissKey(owner, owner.orgId, "bill")).data).toEqual({
      dismissed: true,
      already: true,
    });
    // Hiding bill hides neither the setup checklist nor payroll.
    const afterBill = await owner.client
      .from("setup_checklist_dismissals" as never)
      .select("checklist_key");
    expect(afterBill.data).toEqual([{ checklist_key: "bill" }]);
    expect((await dismiss(owner, owner.orgId)).data).toEqual({ dismissed: true, already: false });
    expect((await dismissKey(owner, owner.orgId, "payroll")).data).toEqual({
      dismissed: true,
      already: false,
    });
    const { rows } = await db.query<{ checklist_key: string }>(
      `select checklist_key from public.setup_checklist_dismissals
       where organisation_id = $1 and user_id = $2 order by checklist_key`,
      [owner.orgId, owner.id],
    );
    expect(rows.map((r) => r.checklist_key)).toEqual(["bill", "payroll", "setup"]);
    expect(
      (await actions(owner.orgId)).filter((a) => a === "setup_checklist_dismissals.insert"),
    ).toHaveLength(3);
  });

  it("is read only by the person who hid it", async () => {
    const owner = await freshOwner();
    const companyAdmin = await member(owner.orgId, "admin");
    expect((await dismissKey(owner, owner.orgId, "bill")).error).toBeNull();
    const theirs = await companyAdmin.client
      .from("setup_checklist_dismissals" as never)
      .select("checklist_key");
    expect(theirs.data ?? []).toEqual([]);
  });

  it("refuses a key that isn't bill or payroll (setup has its own function)", async () => {
    const owner = await freshOwner();
    for (const key of ["setup", "revenue", "", "BILL"]) {
      expect((await dismissKey(owner, owner.orgId, key)).error?.code, key).toBe("22023");
    }
  });

  it("the table only holds the three keys, one row for each person, company and key", async () => {
    const owner = await freshOwner();
    await expect(
      db.query(
        `insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
         values ($1, $2, 'revenue')`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    await db.query(
      `insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
       values ($1, $2, 'payroll')`,
      [owner.orgId, owner.id],
    );
    await expect(
      db.query(
        `insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
         values ($1, $2, 'payroll')`,
        [owner.orgId, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23505" });
    // The key can't be changed afterwards (insert-only).
    await expect(
      db.query(
        "update public.setup_checklist_dismissals set checklist_key = 'bill' where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLSQ7" });
  });

  /** A member whose custom role carries `packs` and shows every part of the app but `hidden`. */
  async function customMember(
    owner: TenantUser,
    packs: Role[],
    hidden: string[],
    label: string,
  ): Promise<TestUser> {
    const { rows } = await db.query<{ area: string }>("select unnest(private.app_areas()) as area");
    const areas = rows.map((r) => r.area).filter((a) => !hidden.includes(a));
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Role ${label}`,
      p_packs: packs,
      p_areas: areas,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser(`setup-custom-${label}-${++counter}`);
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

  it("is refused to a custom role that hides Invoices (bill) or Payroll (payroll): MLAR1", async () => {
    const owner = await freshOwner();
    const noInvoices = await customMember(owner, ["finance"], ["invoices"], "noinv");
    expect((await dismissKey(noInvoices, owner.orgId, "bill")).error?.code).toBe("MLAR1");
    const noPayroll = await customMember(owner, ["hr"], ["payroll"], "nopay");
    expect((await dismissKey(noPayroll, owner.orgId, "payroll")).error?.code).toBe("MLAR1");
    // Showing the part again is all it takes: a role that shows both hides them without trouble.
    const shows = await customMember(owner, ["finance"], [], "shows");
    expect((await dismissKey(shows, owner.orgId, "bill")).data).toEqual({
      dismissed: true,
      already: false,
    });
  });

  it("is read back only for a part the role still shows: the read guard follows the key", async () => {
    const owner = await freshOwner();
    // A custom role with Finance and HR packs showing Settings and Payroll but not Invoices.
    const noInvoices = await customMember(owner, ["finance", "hr"], ["invoices"], "keyed");
    // The rows exist (made as the table owner, as the person would have made them earlier).
    for (const key of ["setup", "bill", "payroll"]) {
      await db.query(
        `insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
         values ($1, $2, $3)`,
        [owner.orgId, noInvoices.id, key],
      );
    }
    const seen = await noInvoices.client
      .from("setup_checklist_dismissals" as never)
      .select("checklist_key");
    expect(
      ((seen.data ?? []) as { checklist_key: string }[]).map((r) => r.checklist_key).sort(),
    ).toEqual(["payroll", "setup"]);
    // The server's own read answers the same way: hidden Invoices reads as "nothing hidden".
    expect(await hasDismissed(noInvoices.client, owner.orgId, noInvoices.id, "bill")).toBe(false);
    expect(await hasDismissed(noInvoices.client, owner.orgId, noInvoices.id, "payroll")).toBe(true);
    expect(await hasDismissed(noInvoices.client, owner.orgId, noInvoices.id, "setup")).toBe(true);

    // Hiding Settings hides only the setup row; hiding Payroll only the payroll row.
    const noSettings = await customMember(owner, ["finance", "hr"], ["settings"], "nosettings");
    const noPayroll = await customMember(owner, ["finance", "hr"], ["payroll"], "nopayroll");
    for (const u of [noSettings, noPayroll]) {
      for (const key of ["setup", "bill", "payroll"]) {
        await db.query(
          `insert into public.setup_checklist_dismissals (organisation_id, user_id, checklist_key)
           values ($1, $2, $3)`,
          [owner.orgId, u.id, key],
        );
      }
    }
    const keysOf = async (u: TestUser) =>
      (
        ((await u.client.from("setup_checklist_dismissals" as never).select("checklist_key"))
          .data ?? []) as { checklist_key: string }[]
      )
        .map((r) => r.checklist_key)
        .sort();
    expect(await keysOf(noSettings)).toEqual(["bill", "payroll"]);
    expect(await keysOf(noPayroll)).toEqual(["bill", "setup"]);
  });

  it("is never made through Lira", async () => {
    const owner = await freshOwner();
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.dismiss_company_checklist($1, 'bill')", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLSQ0" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("the first-day screen's spec", () => {
  it("saves the company name and head office state, then the answers", async () => {
    const owner = await freshOwner();
    const result = await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      saveSetupAnswersSpec,
      {
        companyName: "Adebayo Facility Services",
        headOfficeState: "Lagos",
        industry: "cleaning",
        staffBand: "51_200",
        clients: "sites",
        runsPayroll: "yes",
      },
    );
    expect(result.plan).toEqual({
      businessType: "workforce",
      modules: { shifts: true, people: true, payroll: true },
      sections: { billing: true, projects: true },
    });
    const { rows } = await db.query<{
      name: string;
      trading_name: string;
      head_office_state: string;
      industry: string;
    }>(
      "select name, trading_name, head_office_state, industry from public.organisations where id = $1",
      [owner.orgId],
    );
    expect(rows[0]).toEqual({
      name: "Adebayo Facility Services",
      trading_name: "Adebayo Facility Services",
      head_office_state: "Lagos",
      industry: "cleaning",
    });
    // Asking again is refused in plain words and changes nothing.
    const again = (await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      saveSetupAnswersSpec,
      {
        companyName: "Another Name",
        headOfficeState: "Lagos",
        industry: "cleaning",
        staffBand: "51_200",
        clients: "sites",
        runsPayroll: "yes",
      },
    ).catch((e: unknown) => e)) as MutationError;
    expect(again).toBeInstanceOf(MutationError);
    expect(again.message).toContain("answered once");
  });

  it("is refused to HR before the database", async () => {
    const owner = await freshOwner();
    const hr = await member(owner.orgId, "hr");
    await expect(
      runMutation(
        { supabase: hr.client, userId: hr.id, organisationId: owner.orgId, role: "hr" },
        saveSetupAnswersSpec,
        {
          companyName: "Whatever Ltd",
          headOfficeState: "Lagos",
          industry: "security",
          staffBand: "none",
          clients: "invoice",
          runsPayroll: "no",
        },
      ),
    ).rejects.toBeInstanceOf(MutationError);
    expect((await company(owner.orgId)).done).toBe(false);
  });
});
