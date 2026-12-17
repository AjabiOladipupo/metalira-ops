/**
 * Slice 8.3, KPIs, metrics and the risks and issues log, against the real database (migration
 * 20261211130000_project_kpis_risks.sql), through the server's own specs and the functions:
 * - Who: the runners (owner, super admin, admin, ops manager, the Projects pack) write; Finance
 *   reads and is refused writes; HR, line managers and another company read nothing (42501); a
 *   custom role hiding Projects is refused (MLAR1) and reads nothing.
 * - KPIs: no amounts in a name or unit (MLKPC), the amber side (MLKP4), one name a project
 *   (MLKPE), unit and direction fixed (MLKP2), edits only as opened (MLKP6) and changing
 *   something (MLKPB), retired once and then closed (MLKP5).
 * - Readings: the status is the rule's (the same cases as the unit test), dated today or earlier
 *   (MLKPD), corrections name one of the KPI's readings once, with a reason (MLKPA).
 * - Risks and issues: ratings by kind (MLKP7), an owner on the project (MLKP8), every change a
 *   new update with a reason, as opened (MLKP6), changing something (MLKPB).
 * - A cancelled project takes nothing (MLKP3). Insert-only, whoever writes (MLKP1, the table
 *   owner included); every row audited.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { AppArea } from "@/lib/access";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  latestReading,
  loadProjectKpis,
  loadProjectRisks,
  loadRiskOwnerIds,
  logRiskSpec,
  recordReadingSpec,
  retireKpiSpec,
  saveKpiSpec,
  updateRiskSpec,
} from "@/server/projects/kpis";
import { saveProjectSpec, setProjectMemberSpec } from "@/server/projects/projects";
import type { Database } from "@/types/db";

import {
  adminClient,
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
import { KPI_NUMBER_CASES, KPI_STATUS_CASES } from "../unit/projects/kpi-status-cases";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let finance: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let companyAdmin: TestUser;
let runner: TestUser;
let hidden: TestUser;
let project = "";
let cancelledProject = "";
let kpi = "";
let lowerKpi = "";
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

/** The "KPI project manager" custom role's access, as the session would read it. */
const runnerCtx = () => ({
  ...ctxOf(runner, "custom"),
  access: {
    kind: "custom" as const,
    packs: new Set<Role>(["line_manager", "projects"]),
    customRole: { id: "custom", name: "KPI project manager" },
    areas: new Set<AppArea>(["timesheets", "projects"]),
    lira: false,
    label: "KPI project manager",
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

const saveKpi = (user: TestUser, args: Record<string, unknown> = {}) =>
  user.client.rpc("save_project_kpi", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    p_name: "Doors hung",
    p_unit: "doors",
    p_direction: "higher",
    p_target: "40",
    ...args,
  } as never);

const record = (user: TestUser, args: Record<string, unknown> = {}) =>
  user.client.rpc("record_project_kpi_measurement", {
    p_organisation_id: owner.orgId,
    p_kpi_id: kpi,
    p_measured_on: "2026-12-01",
    p_value: "97",
    ...args,
  } as never);

const logRisk = (user: TestUser, args: Record<string, unknown> = {}) =>
  user.client.rpc("log_project_risk", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    p_kind: "risk",
    p_title: "Lift access not confirmed",
    p_likelihood: "medium",
    p_impact: "high",
    ...args,
  } as never);

const updateRisk = (user: TestUser, riskId: string, args: Record<string, unknown> = {}) =>
  user.client.rpc("update_project_risk", {
    p_organisation_id: owner.orgId,
    p_risk_id: riskId,
    p_expected_seq: 1,
    p_status: "in_progress",
    p_reason: "Building manager called",
    p_likelihood: "medium",
    p_impact: "high",
    ...args,
  } as never);

async function kpiUpdatedAt(id: string): Promise<string> {
  const { rows } = await db.query<{ t: string }>(
    `select to_json(updated_at)#>>'{}' as t from public.project_kpis where id = $1`,
    [id],
  );
  return rows[0]!.t;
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

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("kpi-owner", "KPI Org");
  other = await createTenantUser("kpi-other", "KPI Other Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(other.orgId);
  ops = await createTestUser("kpi-ops");
  finance = await createTestUser("kpi-fin");
  hr = await createTestUser("kpi-hr");
  lineManager = await createTestUser("kpi-lm");
  companyAdmin = await createTestUser("kpi-admin");
  await addMember(ops, "ops_manager");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  await addMember(companyAdmin, "admin");
  runner = await customRoleUser(
    "kpi-runner",
    "KPI project manager",
    ["line_manager", "projects"],
    ["timesheets", "projects"],
  );
  hidden = await customRoleUser(
    "kpi-hidden",
    "Operations without projects",
    ["ops_manager"],
    ["attendance", "costs"],
  );
  const memberships = await db.query<{ id: string; user_id: string }>(
    `select id::text, user_id::text from public.memberships where organisation_id = $1`,
    [owner.orgId],
  );
  for (const m of memberships.rows) membershipOf.set(m.user_id, m.id);
  // The ops manager adds the project, so they are its manager.
  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Tower refit clean",
    projectType: "internal",
    kind: "physical",
    status: "active",
  }));
  ({ id: cancelledProject } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Cancelled refit",
    projectType: "internal",
    kind: "physical",
    status: "cancelled",
  }));
  // The Projects-pack runner is a member, so they may own a risk.
  await runMutation(ctxOf(ops, "ops_manager"), setProjectMemberSpec, {
    projectId: project,
    membershipId: membershipOf.get(runner.id)!,
  });
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("the status rule", () => {
  it("is the same in the database as in src/lib/project-kpis.ts, case by case", async () => {
    for (const c of KPI_STATUS_CASES) {
      const { rows } = await db.query<{ s: string }>(
        `select private.project_kpi_status($1, $2::bigint, $3::bigint, $4::bigint) as s`,
        [c.direction, c.target.toString(), c.amber?.toString() ?? null, c.value.toString()],
      );
      expect(rows[0]!.s, c.name).toBe(c.status);
    }
  });

  it("reads typed numbers as src/lib/project-kpis.ts does, case by case (review L1)", async () => {
    for (const c of KPI_NUMBER_CASES) {
      if (c.milli === null) {
        expect(
          await dbCode(`select private.project_kpi_milli($1, 'Refused')`, [c.text]),
          c.text,
        ).toBe("22023");
      } else {
        const { rows } = await db.query<{ v: string }>(
          `select private.project_kpi_milli($1, 'Refused')::text as v`,
          [c.text],
        );
        expect(rows[0]!.v, c.text).toBe(c.milli.toString());
      }
    }
  });
});

describe("KPIs", () => {
  it("are refused to readers, other roles, another company and a role hiding Projects", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveKpiSpec, {
          projectId: project,
          name: "Refused",
          unit: "%",
          direction: "higher",
          target: "1",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await saveKpi(user)).error?.code).toBe(DENIED);
    }
    expect((await saveKpi(hidden)).error?.code).toBe("MLAR1");
  });

  it("are added by a runner, with no amounts and the amber band between red and green", async () => {
    ({ id: kpi } = await runMutation(ctxOf(ops, "ops_manager"), saveKpiSpec, {
      projectId: project,
      name: "First-pass   inspection",
      unit: "%",
      direction: "higher",
      target: "95",
      amber: "90",
    }));
    ({ id: lowerKpi } = await runMutation(runnerCtx(), saveKpiSpec, {
      projectId: project,
      name: "Client sign-off time",
      unit: "days",
      direction: "lower",
      target: "2",
    }));
    const { rows } = await db.query(
      `select name, unit, direction, target_milli::text as target, amber_milli::text as amber
       from public.project_kpis where id = $1`,
      [kpi],
    );
    expect(rows).toEqual([
      {
        name: "First-pass inspection",
        unit: "%",
        direction: "higher",
        target: "95000",
        amber: "90000",
      },
    ]);
    expect((await saveKpi(companyAdmin, { p_unit: "NGN" })).error?.code).toBe("MLKPC");
    expect((await saveKpi(companyAdmin, { p_name: "Spend in naira" })).error?.code).toBe("MLKPC");
    expect((await saveKpi(companyAdmin, { p_amber: "40" })).error?.code).toBe("MLKP4");
    expect((await saveKpi(companyAdmin, { p_direction: "lower", p_amber: "39" })).error?.code).toBe(
      "MLKP4",
    );
    expect((await saveKpi(companyAdmin, { p_name: "first-pass inspection" })).error?.code).toBe(
      "MLKPE",
    );
    expect((await saveKpi(companyAdmin, { p_target: "about 40" })).error?.code).toBe("22023");
    expect((await saveKpi(companyAdmin, { p_name: "Call 08031234567" })).error?.code).toBe("22023");
    expect((await saveKpi(companyAdmin, { p_direction: "sideways" })).error?.code).toBe("22023");
  });

  it("change name, target and threshold only as opened; unit and direction stay", async () => {
    const opened = await kpiUpdatedAt(kpi);
    expect(
      (
        await saveKpi(ops, {
          p_kpi_id: kpi,
          p_name: "First-pass inspection",
          p_target: "95",
          p_amber: "90",
          p_unit: null,
          p_direction: null,
          p_expected_updated_at: opened,
        })
      ).error?.code,
    ).toBe("MLKPB");
    expect(
      (
        await saveKpi(ops, {
          p_kpi_id: kpi,
          p_name: "First-pass inspection",
          p_target: "96",
          p_unit: "days",
          p_direction: null,
          p_expected_updated_at: opened,
        })
      ).error?.code,
    ).toBe("MLKP2");
    expect(
      (
        await saveKpi(ops, {
          p_kpi_id: kpi,
          p_name: "First-pass inspection",
          p_target: "96",
          p_unit: null,
          p_direction: null,
          p_expected_updated_at: "2020-01-01T00:00:00Z",
        })
      ).error?.code,
    ).toBe("MLKP6");
    await runMutation(ctxOf(companyAdmin, "admin"), saveKpiSpec, {
      projectId: project,
      kpiId: kpi,
      name: "First-pass inspection",
      direction: "higher",
      target: "96",
      amber: "90",
      expectedUpdatedAt: opened,
    });
    const { rows } = await db.query<{ t: string }>(
      `select target_milli::text as t from public.project_kpis where id = $1`,
      [kpi],
    );
    expect(rows[0]!.t).toBe("96000");
    // The page that was open before is now stale.
    expect(
      (
        await saveKpi(ops, {
          p_kpi_id: kpi,
          p_name: "First-pass inspection",
          p_target: "95",
          p_unit: null,
          p_direction: null,
          p_expected_updated_at: opened,
        })
      ).error?.code,
    ).toBe("MLKP6");
  });
});

describe("readings", () => {
  let first = "";

  it("are refused to readers, other roles, another company and a role hiding Projects", async () => {
    for (const user of [finance, hr, lineManager, other]) {
      expect((await record(user)).error?.code).toBe(DENIED);
    }
    expect((await record(hidden)).error?.code).toBe("MLAR1");
  });

  it("carry the status worked out from the target in force, and copy it", async () => {
    const green = await runMutation(ctxOf(ops, "ops_manager"), recordReadingSpec, {
      projectId: project,
      kpiId: kpi,
      measuredOn: "2026-12-01",
      value: "97",
    });
    expect(green.status).toBe("green");
    first = green.id;
    expect(((await record(runner, { p_value: "92.5" })).data as { status: string }).status).toBe(
      "amber",
    );
    expect(
      ((await record(companyAdmin, { p_value: "89.999" })).data as { status: string }).status,
    ).toBe("red");
    const { rows } = await db.query(
      `select value_milli::text as v, target_milli::text as t, amber_milli::text as a, status
       from public.project_kpi_measurements where id = $1`,
      [first],
    );
    expect(rows).toEqual([{ v: "97000", t: "96000", a: "90000", status: "green" }]);
  });

  it("are dated today or earlier, and take a number", async () => {
    expect((await record(ops, { p_measured_on: "2099-01-01" })).error?.code).toBe("MLKPD");
    expect((await record(ops, { p_value: "97%" })).error?.code).toBe("22023");
    expect((await record(ops, { p_note: "See www.example.com" })).error?.code).toBe("22023");
  });

  it("are corrected by a new reading naming one of this KPI's, once, with a reason", async () => {
    expect((await record(ops, { p_corrects_id: first, p_value: "96.5" })).error?.code).toBe(
      "22023",
    );
    expect(
      (await record(ops, { p_kpi_id: lowerKpi, p_corrects_id: first, p_note: "Wrong KPI" })).error
        ?.code,
    ).toBe("MLKPA");
    expect(
      (await record(ops, { p_corrects_id: randomUUID(), p_note: "Nothing to correct" })).error
        ?.code,
    ).toBe("MLKPA");
    await runMutation(ctxOf(ops, "ops_manager"), recordReadingSpec, {
      projectId: project,
      kpiId: kpi,
      measuredOn: "2026-12-01",
      value: "96.5",
      note: "Two rooms were counted twice",
      correctsId: first,
    });
    expect((await record(ops, { p_corrects_id: first, p_note: "Again" })).error?.code).toBe(
      "MLKPA",
    );
  });

  it("are read by Finance and the runners, never by HR, line managers or a role hiding Projects", async () => {
    const read = await loadProjectKpis(finance.client, owner.orgId, project);
    const found = read?.find((k) => k.id === kpi);
    expect(found?.readingCount).toBe(4);
    expect(found?.readings.find((r) => r.id === first)?.corrected).toBe(true);
    // The newest reading not corrected is the one in force.
    expect(latestReading(found!)?.status).toBeDefined();
    for (const user of [hr, lineManager, hidden]) {
      expect(await loadProjectKpis(user.client, owner.orgId, project)).toBeNull();
      const { data } = await user.client.from("project_kpi_measurements").select("id");
      expect(data ?? []).toEqual([]);
    }
    expect(await loadProjectKpis(other.client, owner.orgId, project)).toBeNull();
  });
});

describe("corrections (review M1)", () => {
  it("keep the corrected reading's date and target, so they never become a newer reading in force", async () => {
    const { id: rooms } = await runMutation(ctxOf(ops, "ops_manager"), saveKpiSpec, {
      projectId: project,
      name: "Rooms cleaned",
      unit: "%",
      direction: "higher",
      target: "90",
      amber: "80",
    });
    const nov = await runMutation(ctxOf(ops, "ops_manager"), recordReadingSpec, {
      projectId: project,
      kpiId: rooms,
      measuredOn: "2026-11-15",
      value: "70",
    });
    expect(nov.status).toBe("red");
    // The target goes up after November's reading.
    await runMutation(ctxOf(ops, "ops_manager"), saveKpiSpec, {
      projectId: project,
      kpiId: rooms,
      name: "Rooms cleaned",
      direction: "higher",
      target: "95",
      amber: "80",
      expectedUpdatedAt: await kpiUpdatedAt(rooms),
    });
    const dec = await runMutation(ctxOf(ops, "ops_manager"), recordReadingSpec, {
      projectId: project,
      kpiId: rooms,
      measuredOn: "2026-12-05",
      value: "96",
    });
    expect(dec.status).toBe("green");
    expect(
      (
        await record(ops, {
          p_kpi_id: rooms,
          p_corrects_id: nov.id,
          p_measured_on: "2026-12-10",
          p_value: "85",
          p_note: "Recount",
        })
      ).error?.code,
    ).toBe("MLKPF");
    const fixed = await runMutation(ctxOf(ops, "ops_manager"), recordReadingSpec, {
      projectId: project,
      kpiId: rooms,
      measuredOn: "2026-11-15",
      value: "85",
      note: "Two floors were missed in the count",
      correctsId: nov.id,
    });
    // Judged against November's target (90, amber 80), not today's (95).
    expect(fixed.status).toBe("amber");
    const { rows } = await db.query(
      `select to_char(measured_on, 'YYYY-MM-DD') as on, target_milli::text as t, status
       from public.project_kpi_measurements where id = $1`,
      [fixed.id],
    );
    expect(rows).toEqual([{ on: "2026-11-15", t: "90000", status: "amber" }]);
    const read = await loadProjectKpis(ops.client, owner.orgId, project);
    const found = read?.find((k) => k.id === rooms);
    expect(latestReading(found!)?.id).toBe(dec.id);
    // Whoever writes: a correction with another date or target is refused by the table.
    expect(
      await dbCode(
        `insert into public.project_kpi_measurements
           (organisation_id, project_id, kpi_id, measured_on, value_milli, direction,
            target_milli, amber_milli, status, note, corrects_id, recorded_by)
         values ($1, $2, $3, date '2026-12-10', 96000, 'higher', 95000, 80000, 'green',
            'Moved', $4, $5)`,
        [owner.orgId, project, rooms, dec.id, owner.id],
      ),
    ).toBe("MLKPF");
  });
});

describe("retiring", () => {
  it("closes the KPI for good: no readings, no changes, not twice", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), retireKpiSpec, {
          projectId: project,
          kpiId: lowerKpi,
        }),
      ),
    ).toBe("forbidden");
    await runMutation(runnerCtx(), retireKpiSpec, {
      projectId: project,
      kpiId: lowerKpi,
    });
    expect((await record(ops, { p_kpi_id: lowerKpi, p_value: "1" })).error?.code).toBe("MLKP5");
    expect(
      (
        await ops.client.rpc("retire_project_kpi", {
          p_organisation_id: owner.orgId,
          p_kpi_id: lowerKpi,
        })
      ).error?.code,
    ).toBe("MLKP5");
    expect(
      (
        await saveKpi(ops, {
          p_kpi_id: lowerKpi,
          p_name: "Again",
          p_target: "3",
          p_unit: null,
          p_direction: null,
          p_expected_updated_at: await kpiUpdatedAt(lowerKpi),
        })
      ).error?.code,
    ).toBe("MLKP5");
    // Its name is free again.
    expect(
      (
        await saveKpi(ops, {
          p_name: "Client sign-off time",
          p_unit: "days",
          p_direction: "lower",
          p_target: "1",
        })
      ).error,
    ).toBeNull();
  });
});

describe("risks and issues", () => {
  let riskId = "";
  let issueId = "";

  it("are refused to readers, other roles, another company and a role hiding Projects", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), logRiskSpec, {
          projectId: project,
          kind: "issue",
          title: "Refused",
          severity: "low",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await logRisk(user)).error?.code).toBe(DENIED);
    }
    expect((await logRisk(hidden)).error?.code).toBe("MLAR1");
  });

  it("offer as owners exactly the members the database accepts (review L5)", async () => {
    const ids = await loadRiskOwnerIds(finance.client, owner.orgId, project);
    expect(ids).toEqual(new Set([membershipOf.get(ops.id), membershipOf.get(runner.id)]));
    expect((await loadRiskOwnerIds(hr.client, owner.orgId, project)).size).toBe(0);
  });

  it("take ratings by kind and an owner on the project", async () => {
    expect((await logRisk(ops, { p_severity: "high" })).error?.code).toBe("MLKP7");
    expect(
      (await logRisk(ops, { p_kind: "issue", p_likelihood: null, p_impact: null })).error?.code,
    ).toBe("MLKP7");
    expect((await logRisk(ops, { p_likelihood: "extreme" })).error?.code).toBe("MLKP7");
    // Finance isn't on the project; HR isn't a project member either.
    expect(
      (await logRisk(ops, { p_owner_membership_id: membershipOf.get(finance.id) })).error?.code,
    ).toBe("MLKP8");
    expect(
      (await logRisk(ops, { p_owner_membership_id: membershipOf.get(hr.id) })).error?.code,
    ).toBe("MLKP8");
    expect((await logRisk(ops, { p_title: "Call 08031234567" })).error?.code).toBe("22023");
    ({ id: riskId } = await runMutation(ctxOf(ops, "ops_manager"), logRiskSpec, {
      projectId: project,
      kind: "risk",
      title: "Lift access not confirmed",
      description: "The building manager hasn't confirmed\n\nthe service lift for Saturday.",
      likelihood: "medium",
      impact: "high",
      ownerMembershipId: membershipOf.get(runner.id),
      mitigation: "Book the stairs crew as a fallback",
    }));
    ({ id: issueId } = await runMutation(runnerCtx(), logRiskSpec, {
      projectId: project,
      kind: "issue",
      title: "Generator failed on floor 12",
      severity: "high",
      // The project's manager owns it.
      ownerMembershipId: membershipOf.get(ops.id),
    }));
    const { rows } = await db.query(
      `select seq, status, likelihood, impact, severity, reason from public.project_risk_updates
       where risk_id = $1`,
      [riskId],
    );
    expect(rows).toEqual([
      {
        seq: 1,
        status: "open",
        likelihood: "medium",
        impact: "high",
        severity: null,
        reason: null,
      },
    ]);
  });

  it("change only by a new update with a reason, as opened, changing something", async () => {
    expect((await updateRisk(ops, riskId, { p_reason: null })).error?.code).toBe("22023");
    expect((await updateRisk(ops, riskId, { p_expected_seq: 2 })).error?.code).toBe("MLKP6");
    expect(
      (
        await updateRisk(ops, riskId, {
          p_status: "open",
          p_owner_membership_id: membershipOf.get(runner.id),
          p_mitigation: "Book the stairs crew as a fallback",
        })
      ).error?.code,
    ).toBe("MLKPB");
    expect((await updateRisk(ops, riskId, { p_severity: "high" })).error?.code).toBe("MLKP7");
    expect(
      (await updateRisk(ops, riskId, { p_owner_membership_id: membershipOf.get(finance.id) })).error
        ?.code,
    ).toBe("MLKP8");
    for (const user of [finance, hr, lineManager, other]) {
      expect((await updateRisk(user, riskId)).error?.code).toBe(DENIED);
    }
    expect((await updateRisk(hidden, riskId)).error?.code).toBe("MLAR1");
    const updated = await runMutation(ctxOf(companyAdmin, "admin"), updateRiskSpec, {
      projectId: project,
      riskId,
      kind: "risk",
      expectedSeq: "1",
      status: "in_progress",
      likelihood: "low",
      impact: "high",
      ownerMembershipId: membershipOf.get(runner.id),
      mitigation: "Lift booked; stairs crew on standby",
      reason: "Building manager called back",
    });
    expect(updated.seq).toBe(2);
    await runMutation(ctxOf(ops, "ops_manager"), updateRiskSpec, {
      projectId: project,
      riskId: issueId,
      kind: "issue",
      expectedSeq: "1",
      status: "closed",
      severity: "high",
      ownerMembershipId: membershipOf.get(ops.id),
      reason: "Generator repaired",
    });
    const log = await loadProjectRisks(finance.client, owner.orgId, project);
    const risk = log?.find((r) => r.id === riskId);
    expect(risk?.updates.map((u) => u.seq)).toEqual([2, 1]);
    expect(risk?.updates[0]?.reason).toBe("Building manager called back");
    expect(risk?.updates[0]?.ownerName).toBeTruthy();
    expect(log?.find((r) => r.id === issueId)?.updates[0]?.status).toBe("closed");
    for (const user of [hr, lineManager, hidden]) {
      expect(await loadProjectRisks(user.client, owner.orgId, project)).toBeNull();
      const { data } = await user.client.from("project_risks").select("id");
      expect(data ?? []).toEqual([]);
    }
  });
});

describe("a cancelled project", () => {
  it("takes no KPI, reading, risk or update (MLKP3)", async () => {
    expect((await saveKpi(ops, { p_project_id: cancelledProject })).error?.code).toBe("MLKP3");
    expect((await logRisk(ops, { p_project_id: cancelledProject })).error?.code).toBe("MLKP3");
    // Cancel the main project for a moment: readings and updates are refused too.
    await db.query(`update public.projects set status = 'cancelled' where id = $1`, [project]);
    try {
      expect((await record(ops, { p_value: "99" })).error?.code).toBe("MLKP3");
      const { rows } = await db.query<{ id: string }>(
        `select id::text from public.project_risks where project_id = $1 limit 1`,
        [project],
      );
      expect((await updateRisk(ops, rows[0]!.id, { p_expected_seq: 99 })).error?.code).toBe(
        "MLKP3",
      );
      expect(
        (
          await ops.client.rpc("retire_project_kpi", {
            p_organisation_id: owner.orgId,
            p_kpi_id: kpi,
          })
        ).error?.code,
      ).toBe("MLKP3");
    } finally {
      await db.query(`update public.projects set status = 'active' where id = $1`, [project]);
    }
  });
});

describe("insert-only and audited", () => {
  it("never edits or deletes a reading, risk or update, even for the table owner (MLKP1)", async () => {
    for (const table of ["project_kpi_measurements", "project_risks", "project_risk_updates"]) {
      expect(await dbCode(`delete from public.${table} where project_id = $1`, [project])).toBe(
        "MLKP1",
      );
      expect(await dbCode(`truncate public.${table} cascade`, [])).toBe("MLKP1");
    }
    expect(
      await dbCode(`update public.project_kpi_measurements set value_milli = 1 where kpi_id = $1`, [
        kpi,
      ]),
    ).toBe("MLKP1");
    expect(
      await dbCode(`update public.project_risks set title = 'x' where project_id = $1`, [project]),
    ).toBe("MLKP1");
    expect(
      await dbCode(`update public.project_risk_updates set reason = 'xyz' where project_id = $1`, [
        project,
      ]),
    ).toBe("MLKP1");
  });

  it("never deletes a KPI, changes its unit or reopens a retired one (MLKP1, MLKP2, MLKP5)", async () => {
    expect(await dbCode(`delete from public.project_kpis where id = $1`, [kpi])).toBe("MLKP1");
    expect(await dbCode(`truncate public.project_kpis cascade`, [])).toBe("MLKP1");
    expect(await dbCode(`update public.project_kpis set unit = 'days' where id = $1`, [kpi])).toBe(
      "MLKP2",
    );
    expect(
      await dbCode(
        `update public.project_kpis set direction = 'lower', amber_milli = null where id = $1`,
        [kpi],
      ),
    ).toBe("MLKP2");
    expect(
      await dbCode(
        `update public.project_kpis set retired_at = null, retired_by = null where id = $1`,
        [lowerKpi],
      ),
    ).toBe("MLKP5");
  });

  it("refuses a reading on a retired KPI and an owner from no membership, whoever writes (review L3, L4)", async () => {
    expect(
      await dbCode(
        `insert into public.project_kpi_measurements
           (organisation_id, project_id, kpi_id, measured_on, value_milli, direction,
            target_milli, status, recorded_by)
         values ($1, $2, $3, date '2026-12-01', 1000, 'lower', 2000, 'green', $4)`,
        [owner.orgId, project, lowerKpi, owner.id],
      ),
    ).toBe("MLKP5");
    const { rows } = await db.query<{ id: string; seq: number }>(
      `select r.id::text, max(u.seq) as seq from public.project_risks r
       join public.project_risk_updates u on u.risk_id = r.id
       where r.project_id = $1 and r.kind = 'issue' group by r.id limit 1`,
      [project],
    );
    expect(
      await dbCode(
        `insert into public.project_risk_updates
           (organisation_id, project_id, risk_id, kind, seq, status, severity, owner_membership_id,
            reason, created_by)
         values ($1, $2, $3, 'issue', $4, 'open', 'high', $5, 'Sneaked in', $6)`,
        [owner.orgId, project, rows[0]!.id, rows[0]!.seq + 1, randomUUID(), owner.id],
      ),
    ).toBe("MLKPG");
    // Another company's membership is no owner here either.
    const { rows: others } = await db.query<{ id: string }>(
      `select id::text from public.memberships where organisation_id = $1 limit 1`,
      [other.orgId],
    );
    expect(
      await dbCode(
        `insert into public.project_risk_updates
           (organisation_id, project_id, risk_id, kind, seq, status, severity, owner_membership_id,
            reason, created_by)
         values ($1, $2, $3, 'issue', $4, 'open', 'high', $5, 'Sneaked in', $6)`,
        [owner.orgId, project, rows[0]!.id, rows[0]!.seq + 1, others[0]!.id, owner.id],
      ),
    ).toBe("MLKPG");
  });

  it("checks every reading's status and every update's ratings, whoever writes", async () => {
    expect(
      await dbCode(
        `insert into public.project_kpi_measurements
           (organisation_id, project_id, kpi_id, measured_on, value_milli, direction,
            target_milli, status, recorded_by)
         values ($1, $2, $3, date '2026-12-01', 1000, 'higher', 95000, 'green', $4)`,
        [owner.orgId, project, kpi, owner.id],
      ),
    ).toBe("23514");
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.project_risks where project_id = $1 and kind = 'issue' limit 1`,
      [project],
    );
    expect(
      await dbCode(
        `insert into public.project_risk_updates
           (organisation_id, project_id, risk_id, kind, seq, status, likelihood, impact, reason,
            created_by)
         values ($1, $2, $3, 'issue', 9, 'open', 'low', 'low', 'Sneaked in', $4)`,
        [owner.orgId, project, rows[0]!.id, owner.id],
      ),
    ).toBe("23514");
    // A risk's update can't claim to be an issue's.
    expect(
      await dbCode(
        `insert into public.project_risk_updates
           (organisation_id, project_id, risk_id, kind, seq, status, likelihood, impact, reason,
            created_by)
         values ($1, $2, $3, 'risk', 9, 'open', 'low', 'low', 'Sneaked in', $4)`,
        [owner.orgId, project, rows[0]!.id, owner.id],
      ),
    ).toBe("23503");
    const { error } = await ops.client.from("project_kpi_measurements").insert({
      organisation_id: owner.orgId,
      project_id: project,
      kpi_id: kpi,
      measured_on: "2026-12-01",
      value_milli: 1,
      direction: "higher",
      target_milli: 1,
      status: "green",
      recorded_by: ops.id,
    } as never);
    expect(error?.code).toBe(DENIED);
  });

  it("writes an audit row for every KPI change, reading, risk and update", async () => {
    const { rows } = await db.query<{ action: string; n: string }>(
      `select action, count(*)::text as n from public.audit_log
       where organisation_id = $1
         and entity in ('project_kpis', 'project_kpi_measurements', 'project_risks', 'project_risk_updates')
       group by action order by action`,
      [owner.orgId],
    );
    expect(rows).toEqual([
      { action: "project_kpi_measurements.insert", n: "7" },
      { action: "project_kpis.insert", n: "4" },
      // Two target changes and the retirement.
      { action: "project_kpis.update", n: "3" },
      { action: "project_risk_updates.insert", n: "4" },
      { action: "project_risks.insert", n: "2" },
    ]);
  });
});
