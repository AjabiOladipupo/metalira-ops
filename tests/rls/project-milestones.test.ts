/**
 * Slice 8.5, phase review and milestone billing, against the real database (migration
 * 20261211150000_project_milestones), through the server's own specs:
 * - Milestones: set by project runners only (never Finance, HR, another company or a role hiding
 *   Projects), only on a client project with a contract (MLMS3), in whole kobo (MLMS4), with a
 *   service type invoices use (MLMSG); a change is the next version with a reason, against the
 *   version seen (MLMS5, MLMSC); fixed while a review waits (MLMS6); never edited (MLMS1).
 * - Reviews: two people (MLMS9); only the manager recorded at the request, an owner or a super
 *   admin decides (MLMSA); a return needs a reason (MLMSC); one waiting at a time and none after
 *   approval (MLMS7); decided once (MLMS8); only the requester withdraws (MLMSB).
 * - Done-when 1: approving a phase review adds its milestone to unbilled work.
 * - Billing: a draft bills it once as its own line (unique index), posting checks it again, a
 *   whole credit note returns it to the queue.
 * - The client accept link: issued by a decider only; members never read its hash or use it;
 *   the page compares in constant time; a newer link ends the older one; single use; expired
 *   links refused with the same generic answer; limits counted.
 */
import { toBillOf } from "@/lib/billing/money-in-dashboard";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadMilestoneInputs } from "@/server/business/invoicing/milestones";
import { loadUnbilledInputsAndQueue } from "@/server/business/invoicing/unbilled";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { saveProjectSpec } from "@/server/projects/projects";
import {
  acceptReviewByLink,
  decideReviewSpec,
  issueReviewLinkSpec,
  loadPhaseReviews,
  lookupReviewLink,
  removeMilestoneSpec,
  requestReviewSpec,
  reviewAcceptPath,
  setMilestoneSpec,
} from "@/server/projects/reviews";
import type { Database } from "@/types/db";

import { moneyIn } from "./helpers/money-in";
import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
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

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
// A fresh address each run, so the hourly per-address caps never carry over between runs.
const IP = `203.0.113.${1 + Math.floor(Math.random() * 254)}`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let ops2: TestUser;
let finance: TestUser;
let hr: TestUser;
let hidden: TestUser;
let seed: GoldenUnbilled;
let today = "";
let project = "";
let internal = "";
let phaseA = "";
let phaseB = "";
let phaseC = "";
let phaseD = "";
let internalPhase = "";
let reviewA = "";
let draftId = "";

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

const setMilestone = (user: TestUser, phaseId: string, args: Record<string, unknown> = {}) =>
  user.client.rpc("set_project_milestone", {
    p_organisation_id: owner.orgId,
    p_project_id: project,
    p_phase_id: phaseId,
    p_amount_kobo: "150000000",
    p_service_type: "services",
    ...args,
  } as never);

const request = (user: TestUser, phaseId: string, projectId = project) =>
  user.client.rpc("request_project_phase_review", {
    p_organisation_id: owner.orgId,
    p_project_id: projectId,
    p_phase_id: phaseId,
    p_note: "Walls painted and snag list closed",
  });

const decide = (user: TestUser, reviewId: string, decision: string, reason?: string) =>
  user.client.rpc("decide_project_phase_review", {
    p_organisation_id: owner.orgId,
    p_review_id: reviewId,
    p_decision: decision,
    ...(reason ? { p_reason: reason } : {}),
  });

async function addPhase(projectId: string, name: string, position: number): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.project_phases (organisation_id, project_id, name, position)
     values ($1, $2, $3, $4) returning id::text`,
    [owner.orgId, projectId, name, position],
  );
  return rows[0]!.id;
}

const waiting = async (user: TestUser = finance) =>
  (await loadMilestoneInputs(user.client, owner.orgId, { upTo: today })).milestones;

/** A member of the company holding a new custom role with these packs and areas. */
async function customRoleUser(label: string, name: string, packs: Role[], areas: string[]) {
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
  process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ms-owner", "Milestone Org");
  other = await createTenantUser("ms-other", "Milestone Other Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  await useAdvancedProjectTools(other.orgId);
  ops = await createTestUser("ms-ops");
  ops2 = await createTestUser("ms-ops2");
  finance = await createTestUser("ms-fin");
  hr = await createTestUser("ms-hr");
  await addMember(ops, "ops_manager");
  await addMember(ops2, "ops_manager");
  await addMember(finance, "finance");
  await addMember(hr, "hr");
  hidden = await customRoleUser(
    "ms-hidden",
    "Operations without projects",
    ["ops_manager"],
    ["attendance", "costs"],
  );
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
  // The ops manager adds the projects, so they are their manager.
  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Warehouse fit-out",
    projectType: "client",
    kind: "physical",
    clientId: seed.coastline.clientId,
    contractId: seed.coastline.contractId,
    siteId: seed.coastline.siteId,
    status: "active",
  }));
  ({ id: internal } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Office move",
    projectType: "internal",
    kind: "physical",
    status: "active",
  }));
  phaseA = await addPhase(project, "Phase 1 strip-out", 1);
  phaseB = await addPhase(project, "Phase 2 build", 2);
  phaseC = await addPhase(project, "Phase 3 handover", 3);
  phaseD = await addPhase(project, "Phase 4 snagging", 4);
  internalPhase = await addPhase(internal, "Packing", 1);
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("milestones", () => {
  it("are set by project runners only, never Finance, HR, another company or a role hiding Projects", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), setMilestoneSpec, {
          projectId: project,
          phaseId: phaseA,
          amount: "1500000",
          serviceType: "services",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, other]) {
      expect((await setMilestone(user, phaseA)).error?.code).toBe(DENIED);
    }
    expect((await setMilestone(hidden, phaseA)).error?.code).toBe("MLAR1");
  });

  it("need a client project with a contract, whole kobo and an invoice service type", async () => {
    const { error } = await ops.client.rpc("set_project_milestone", {
      p_organisation_id: owner.orgId,
      p_project_id: internal,
      p_phase_id: internalPhase,
      p_amount_kobo: "100",
      p_service_type: "services",
    });
    expect(error?.code).toBe("MLMS3");
    for (const amount of ["0", "-5", "1.5", "1000000000001"]) {
      expect((await setMilestone(ops, phaseA, { p_amount_kobo: amount })).error?.code).toBe(
        "MLMS4",
      );
    }
    expect(
      (await setMilestone(ops, phaseA, { p_service_type: "reimbursed_cost" })).error?.code,
    ).toBe("MLMSG");
    // Consultancy only for a services company (the golden company is a workforce company).
    expect((await setMilestone(ops, phaseA, { p_service_type: "consultancy" })).error?.code).toBe(
      "MLMSG",
    );
    expect((await setMilestone(ops, phaseA, { p_wht_rate_bps: 2001 })).error?.code).toBe("MLMSG");
    // A phase of another project is refused.
    expect((await setMilestone(ops, internalPhase)).error?.code).toBe("MLMS7");
  });

  it("are versions: the type's WHT rate by default, a change with a reason against the version seen", async () => {
    const first = await runMutation(ctxOf(ops, "ops_manager"), setMilestoneSpec, {
      projectId: project,
      phaseId: phaseA,
      amount: "1,500,000",
      serviceType: "services",
    });
    expect(first.version).toBe(1);
    const { rows } = await db.query<{ amount: string; bps: number; contract: string }>(
      `select amount_kobo::text as amount, wht_rate_bps as bps, contract_id::text as contract
       from public.project_milestones where id = $1`,
      [first.id],
    );
    expect(rows[0]).toEqual({ amount: "150000000", bps: 200, contract: seed.coastline.contractId });

    // A second first milestone, a change without a reason or against an old version: refused.
    expect((await setMilestone(ops, phaseA)).error?.code).toBe("MLMS5");
    expect(
      (await setMilestone(ops, phaseA, { p_base_version: 1, p_amount_kobo: "160000000" })).error
        ?.code,
    ).toBe("MLMSC");
    expect(
      (
        await setMilestone(ops, phaseA, {
          p_base_version: 2,
          p_amount_kobo: "160000000",
          p_reason: "Client added a room",
        })
      ).error?.code,
    ).toBe("MLMS5");
    expect(
      (
        await setMilestone(ops, phaseA, {
          p_base_version: 1,
          p_reason: "Nothing changes here",
        })
      ).error?.code,
    ).toBe("MLMS5");
    const second = await runMutation(ctxOf(ops2, "ops_manager"), setMilestoneSpec, {
      projectId: project,
      phaseId: phaseA,
      baseVersion: "1",
      amount: "1600000",
      serviceType: "management_fee",
      whtRate: "5",
      reason: "Client added a room",
    });
    expect(second.version).toBe(2);

    // Removed and set again, every version kept.
    await runMutation(ctxOf(ops, "ops_manager"), setMilestoneSpec, {
      projectId: project,
      phaseId: phaseB,
      amount: "500000",
      serviceType: "services",
    });
    await runMutation(ctxOf(ops, "ops_manager"), removeMilestoneSpec, {
      projectId: project,
      phaseId: phaseB,
      baseVersion: "1",
      reason: "Agreed as one stage",
    });
    const overview = await loadPhaseReviews(finance.client, owner.orgId, project);
    const b = overview!.phases.find((p) => p.phaseId === phaseB)!;
    expect(b.milestone).toBeNull();
    expect(b.milestoneVersions.map((v) => [v.version, v.removed])).toEqual([
      [2, true],
      [1, false],
    ]);
    const a = overview!.phases.find((p) => p.phaseId === phaseA)!;
    expect(a.milestone?.amountKobo).toBe(160_000_000n);
    expect(a.milestone?.whtRateBps).toBe(500);
    expect(overview!.bills).toBe(true);
    expect(overview!.youRun).toBe(false);
  });

  it("are never written directly or changed, even by the table's owner (MLMS1)", async () => {
    const { error } = await ops.client.from("project_milestones").insert({
      organisation_id: owner.orgId,
      project_id: project,
      phase_id: phaseC,
      version: 1,
      amount_kobo: 1,
      service_type: "services",
      wht_rate_bps: 0,
      contract_id: seed.coastline.contractId,
      created_by: ops.id,
    } as never);
    expect(error?.code).toBe(DENIED);
    expect(
      await dbCode(`update public.project_milestones set amount_kobo = 1 where phase_id = $1`, [
        phaseA,
      ]),
    ).toBe("MLMS1");
    expect(
      await dbCode(`delete from public.project_milestones where phase_id = $1`, [phaseA]),
    ).toBe("MLMS1");
    // A phase with a milestone stays.
    expect(await dbCode(`delete from public.project_phases where id = $1`, [phaseA])).toBe("MLPT1");
  });

  it("are read by project readers of the company only", async () => {
    for (const [user, seen] of [
      [finance, true],
      [ops2, true],
      [hr, false],
      [other, false],
      [hidden, false],
    ] as const) {
      const { data } = await user.client
        .from("project_milestones")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect((data?.length ?? 0) > 0).toBe(seen);
    }
  });
});

describe("reviews", () => {
  it("need two people: the requester never decides, and only the recorded manager, an owner or a super admin does", async () => {
    // The manager (ops) asks; they can't sign it off themselves.
    const asked = await runMutation(ctxOf(ops, "ops_manager"), requestReviewSpec, {
      projectId: project,
      phaseId: phaseA,
      note: "Strip-out done\nSkips removed",
    });
    reviewA = asked.id;
    expect(asked.milestoneId).not.toBeNull();
    expect((await decide(ops, reviewA, "approved")).error?.code).toBe("MLMS9");
    // Another operations manager is neither the recorded manager nor an owner.
    expect((await decide(ops2, reviewA, "approved")).error?.code).toBe("MLMSA");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops2, "ops_manager"), decideReviewSpec, {
          projectId: project,
          reviewId: reviewA,
          decision: "approved",
        }),
      ),
    ).toBe("forbidden");
    for (const user of [finance, hr, other]) {
      expect((await decide(user, reviewA, "approved")).error?.code).toBe(DENIED);
    }
    expect((await decide(hidden, reviewA, "approved")).error?.code).toBe("MLAR1");
    // Only the requester withdraws.
    expect((await decide(owner, reviewA, "withdrawn")).error?.code).toBe("MLMSB");
    // One waiting at a time, and the milestone is fixed while it waits.
    expect((await request(ops2, phaseA)).error?.code).toBe("MLMS7");
    expect(
      (
        await setMilestone(ops, phaseA, {
          p_base_version: 2,
          p_amount_kobo: "170000000",
          p_reason: "Late change",
        })
      ).error?.code,
    ).toBe("MLMS6");
  });

  it("are returned with a reason, withdrawn by the requester, and decided once", async () => {
    const { data: asked } = await request(ops2, phaseB);
    const reviewB = (asked as { id: string }).id;
    // The recorded manager returns it, with a reason.
    expect((await decide(ops, reviewB, "returned")).error?.code).toBe("MLMSC");
    expect((await decide(ops, reviewB, "returned", "Two doors still missing")).error).toBeNull();
    expect((await decide(ops, reviewB, "approved")).error?.code).toBe("MLMS8");
    // Asked again, then withdrawn by the person who asked.
    const { data: again } = await request(ops2, phaseB);
    const reviewB2 = (again as { id: string }).id;
    expect((await decide(ops2, reviewB2, "withdrawn")).error).toBeNull();
    // Decisions are never changed.
    expect(
      await dbCode(
        `update public.project_phase_review_decisions set decision = 'approved' where review_id = $1`,
        [reviewB],
      ),
    ).toBe("MLMS1");
  });

  it("done-when 1: approving a phase review adds its milestone to unbilled work", async () => {
    expect((await waiting()).some((m) => m.reviewId === reviewA)).toBe(false);
    const decided = await runMutation(ctxOf(owner, "owner"), decideReviewSpec, {
      projectId: project,
      reviewId: reviewA,
      decision: "approved",
    });
    expect(decided.decision).toBe("approved");

    const items = await waiting();
    const item = items.find((m) => m.reviewId === reviewA);
    expect(item).toMatchObject({
      contractId: seed.coastline.contractId,
      siteId: seed.coastline.siteId,
      amountKobo: 160_000_000n,
      serviceType: "management_fee",
      whtRateBps: 500,
      approvedOn: today,
      billDate: today,
      route: "manager",
      waitingReason: null,
      description: "Milestone: Phase 1 strip-out, Warehouse fit-out",
    });
    // The unbilled queue prices it as its own line in the period holding today.
    const { queue } = await loadUnbilledInputsAndQueue(finance.client, owner.orgId, {
      upTo: today,
      billToToday: true,
    });
    const lines = queue.clients
      .flatMap((c) => c.contracts)
      .flatMap((c) => c.drafts)
      .flatMap((d) => d.lines)
      .filter((l) => l.unit === "milestone");
    expect(lines.map((l) => [l.description, l.amountKobo, l.expectedWhtKobo])).toEqual([
      ["Milestone: Phase 1 strip-out, Warehouse fit-out", 160_000_000n, 8_000_000n],
    ]);

    // 13.11: approved this month, so it is in Ready to bill to today, and in the dashboard's
    // figure (up to the last month end) only once the month has ended, as on that screen.
    const upToToday = toBillOf(queue, { client: false });
    const withoutIt = queue.clients
      .flatMap((c) => c.contracts)
      .flatMap((c) => c.drafts)
      .flatMap((d) => d.lines)
      .filter((l) => l.unit !== "milestone")
      .reduce((s, l) => s + l.amountKobo, 0n);
    expect(upToToday.kobo).toBe(withoutIt + 160_000_000n);
    const shown = (await moneyIn(finance.client, owner.orgId)).toBill;
    const { queue: monthEnd } = await loadUnbilledInputsAndQueue(finance.client, owner.orgId, {
      upTo: shown.upTo,
      billToToday: false,
    });
    expect(shown.kobo).toBe(monthEnd.subtotalKobo);

    // Signed off: never decided again, never asked again, milestone fixed.
    expect((await decide(owner, reviewA, "returned", "Changed my mind")).error?.code).toBe("MLMS8");
    expect((await request(ops2, phaseA)).error?.code).toBe("MLMS7");
    expect(
      (
        await ops.client.rpc("remove_project_milestone", {
          p_organisation_id: owner.orgId,
          p_project_id: project,
          p_phase_id: phaseA,
          p_base_version: 2,
          p_reason: "Too late",
        })
      ).error?.code,
    ).toBe("MLMS6");
  });

  it("are read by billing roles only through the unbilled read", async () => {
    for (const user of [hr, other]) {
      const { error } = await user.client.rpc("billable_milestone_inputs", {
        p_organisation_id: owner.orgId,
      });
      expect(error?.code).toBe(DENIED);
    }
    expect((await waiting(ops)).some((m) => m.reviewId === reviewA)).toBe(true);
  });
});

describe("billing", () => {
  it("a draft bills the milestone once, as its own line", async () => {
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: today,
      billToToday: "on",
      reason: "Phase 1 signed off",
      clientIds: seed.coastline.clientId,
    });
    const { rows } = await db.query<{
      invoice: string;
      amount: string;
      unit: string;
      vatable: boolean;
      wht: string;
      site: string;
      review: string;
    }>(
      `select l.invoice_id::text as invoice, l.amount_kobo::text as amount, l.unit, l.vatable,
         l.expected_wht_kobo::text as wht, l.site_id::text as site,
         s.phase_review_id::text as review
       from public.invoice_lines l
       join public.invoice_line_sources s on s.line_id = l.id
       join public.invoices i on i.id = l.invoice_id
       where i.organisation_id = $1 and i.lifecycle = 'draft' and l.kind = 'milestone'`,
      [owner.orgId],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      amount: "160000000",
      unit: "milestone",
      vatable: true,
      wht: "8000000",
      site: seed.coastline.siteId,
      review: reviewA,
    });
    draftId = rows[0]!.invoice;
    // Drafted, it leaves the queue; a second standing source is refused by the unique index.
    expect((await waiting()).some((m) => m.reviewId === reviewA)).toBe(false);
    await db.query("begin");
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    const twice = await dbCode(
      `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id,
         contract_id, kind, phase_review_id)
       select organisation_id, invoice_id, line_id, contract_id, kind, phase_review_id
       from public.invoice_line_sources where phase_review_id = $1`,
      [reviewA],
    );
    await db.query("rollback");
    expect(twice).toBe("23505");
  });

  it("posts, and a whole credit note returns the milestone to the queue", async () => {
    const { rows: sha } = await db.query<{ sha: string }>(
      "select inputs_sha256 as sha from public.invoices where id = $1",
      [draftId],
    );
    await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: draftId,
      expectedSha: sha[0]!.sha,
      issueDate: today,
    });
    const overview = await loadPhaseReviews(finance.client, owner.orgId, project);
    const billed = overview!.phases
      .find((p) => p.phaseId === phaseA)!
      .reviews.find((r) => r.id === reviewA)!;
    expect(billed.invoice?.lifecycle).toBe("posted");
    expect(billed.invoice?.number).toBeTruthy();

    const note = { invoiceId: draftId, reason: "Billed in the wrong month", whole: "on" };
    const preview = await previewPostCreditNote(
      ctxOf(finance, "finance"),
      postCreditNoteSchema.parse(note),
    );
    await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
    const { rows } = await db.query<{ stands: boolean }>(
      `select stands from public.invoice_line_sources where phase_review_id = $1`,
      [reviewA],
    );
    expect(rows).toEqual([{ stands: false }]);
    expect((await waiting()).some((m) => m.reviewId === reviewA)).toBe(true);
  });
});

describe("the client accept link", () => {
  let reviewC = "";
  let firstLink = "";
  let secondLink = "";

  it("is issued only by someone who decides the review, never the requester", async () => {
    await runMutation(ctxOf(ops, "ops_manager"), setMilestoneSpec, {
      projectId: project,
      phaseId: phaseC,
      amount: "750000",
      serviceType: "services",
    });
    ({ id: reviewC } = await runMutation(ctxOf(ops2, "ops_manager"), requestReviewSpec, {
      projectId: project,
      phaseId: phaseC,
      note: "Keys and manuals handed over",
    }));
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops2, "ops_manager"), issueReviewLinkSpec, {
          projectId: project,
          reviewId: reviewC,
        }),
      ),
    ).toBe("forbidden");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), issueReviewLinkSpec, {
          projectId: project,
          reviewId: reviewC,
        }),
      ),
    ).toBe("forbidden");
    const { error } = await other.client.rpc("issue_project_review_link", {
      p_organisation_id: owner.orgId,
      p_review_id: reviewC,
      p_link_id: crypto.randomUUID(),
      p_token_hash: `\\x${"00".repeat(32)}`,
    });
    expect(error?.code).toBe(DENIED);
    ({ linkId: firstLink } = await runMutation(ctxOf(ops, "ops_manager"), issueReviewLinkSpec, {
      projectId: project,
      reviewId: reviewC,
    }));
    // Audited without its hash.
    const { rows } = await db.query<{ after: Record<string, unknown> }>(
      `select after from public.audit_log where action = 'project_review_link.issued'
       and entity_id = $1`,
      [firstLink],
    );
    expect(rows).toHaveLength(1);
    expect(JSON.stringify(rows[0]!.after)).not.toContain("token_hash");
  });

  it("is never read or used by members: no hash, no lookup, no accept", async () => {
    const { error: hashError } = await ops.client
      .from("project_review_links")
      .select("token_hash")
      .eq("id", firstLink);
    expect(hashError?.code).toBe(DENIED);
    const { data: rows } = await ops.client
      .from("project_review_links")
      .select("id, expires_at")
      .eq("id", firstLink);
    expect(rows).toHaveLength(1);
    for (const fn of ["project_review_link_lookup", "accept_project_review_by_link"] as const) {
      const { error } = await ops.client.rpc(fn, {
        p_token_id: firstLink,
        p_token_hash: `\\x${"00".repeat(32)}`,
      } as never);
      expect(error).not.toBeNull();
    }
  });

  it("shows the phase only for the whole token; a newer link ends the older one", async () => {
    const token = reviewAcceptPath(firstLink).split("/").pop()!;
    const found = await lookupReviewLink(token, IP);
    expect(found).toEqual({
      state: "ready",
      organisationName: expect.any(String),
      projectName: "Warehouse fit-out",
      phaseName: "Phase 3 handover",
      note: "Keys and manuals handed over",
      amountKobo: 75_000_000n,
    });
    const wrong = `${firstLink}.${"A".repeat(43)}`;
    expect((await lookupReviewLink(wrong, IP)).state).toBe("invalid");
    expect((await lookupReviewLink("not-a-token", IP)).state).toBe("invalid");

    ({ linkId: secondLink } = await runMutation(ctxOf(owner, "owner"), issueReviewLinkSpec, {
      projectId: project,
      reviewId: reviewC,
    }));
    expect((await lookupReviewLink(token, IP)).state).toBe("invalid");
    const old = await acceptReviewByLink(token, IP);
    expect(old.ok).toBe(false);
  });

  it("is used once: the client's accept signs the phase off and bills the milestone", async () => {
    const token = reviewAcceptPath(secondLink).split("/").pop()!;
    expect(await acceptReviewByLink(token, IP)).toEqual({ ok: true });
    const { rows } = await db.query<{ route: string; by: string | null; link: string }>(
      `select route, decided_by::text as by, link_id::text as link
       from public.project_phase_review_decisions where review_id = $1`,
      [reviewC],
    );
    expect(rows).toEqual([{ route: "client_link", by: null, link: secondLink }]);
    const again = await acceptReviewByLink(token, IP);
    expect(again.ok).toBe(false);
    expect((await lookupReviewLink(token, IP)).state).toBe("invalid");
    const item = (await waiting()).find((m) => m.reviewId === reviewC);
    expect(item).toMatchObject({ route: "client_link", amountKobo: 75_000_000n });
  });

  it("refuses an expired link with the same generic answer", async () => {
    const { data: asked } = await request(ops2, phaseD);
    const reviewD = (asked as { id: string }).id;
    const { linkId } = await runMutation(ctxOf(ops, "ops_manager"), issueReviewLinkSpec, {
      projectId: project,
      reviewId: reviewD,
    });
    const token = reviewAcceptPath(linkId).split("/").pop()!;
    // A second, already expired link with its own hash: the latest, but past its date.
    const expiredId = crypto.randomUUID();
    const expiredToken = reviewAcceptPath(expiredId).split("/").pop()!;
    const secret = expiredToken.split(".")[1]!;
    const hash = (await import("node:crypto")).createHash("sha256").update(secret).digest("hex");
    await db.query(
      `insert into public.project_review_links (id, organisation_id, project_id, review_id,
         token_hash, expires_at, created_by, created_at)
       values ($1, $2, $3, $4, decode($5, 'hex'), now() - interval '1 day', $6,
         now() - interval '15 days' + interval '1 minute')`,
      [expiredId, owner.orgId, project, reviewD, hash, ops.id],
    );
    // The first link is still the latest by creation time, so the expired one is refused as
    // expired; either way, the answer is the generic one.
    expect((await lookupReviewLink(expiredToken, IP)).state).toBe("invalid");
    expect((await acceptReviewByLink(expiredToken, IP)).ok).toBe(false);
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");
  });

  it("counts tries: 10 an hour on one link", async () => {
    const key = `token:${crypto.randomUUID()}`;
    for (let i = 0; i < 10; i += 1) {
      const { data } = await admin.rpc("project_review_link_attempt_allowed", { p_keys: [key] });
      expect(data).toBe(true);
    }
    const { data } = await admin.rpc("project_review_link_attempt_allowed", { p_keys: [key] });
    expect(data).toBe(false);
    const { error } = await ops.client.rpc("project_review_link_attempt_allowed", {
      p_keys: [key],
    });
    expect(error).not.toBeNull();
  });
});
