/**
 * Slice 8.5 review fixes (docs/PHASE_8.md "What 8.5 built", "Review fixes"), against the real
 * database:
 * - M1: a milestone approved after its contract ended bills in the contract's last period (the
 *   bill date, not the approval day, decides), drafts and posts.
 * - L7: two drafts made at once over one milestone (two connections) bill it once.
 * - L7: a part credit keeps it billed; a second part credit clearing the line returns it.
 * - M2: a contract change while a review waits refuses the approval and a new link (MLMSF), and
 *   ends the link already sent (the page's one generic refusal).
 * - L1: a link stops working when the member who made it no longer signs the review off.
 * - L2: the client's acceptance names who made the link, on the page and on the waiting item.
 * - L3: the invoice that bills a milestone only for roles that read invoices or unbilled work.
 * - L4: a rename after approval doesn't change what is billed.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadMilestoneInputs } from "@/server/business/invoicing/milestones";
import { runMutation } from "@/server/identity/mutate";
import { saveProjectSpec } from "@/server/projects/projects";
import {
  acceptReviewByLink,
  issueReviewLinkSpec,
  loadPhaseReviews,
  lookupReviewLink,
  requestReviewSpec,
  reviewAcceptPath,
  setMilestoneSpec,
} from "@/server/projects/reviews";
import type { Database } from "@/types/db";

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

const IP = `198.51.100.${1 + Math.floor(Math.random() * 254)}`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let ops: TestUser;
let ops2: TestUser;
let finance: TestUser;
let projectsOnly: TestUser;
let seed: GoldenUnbilled;
let today = "";
let lastMonthEnd = "";
let project = "";
const phases: Record<string, string> = {};

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function phase(name: string, position: number) {
  const { rows } = await db.query<{ id: string }>(
    `insert into public.project_phases (organisation_id, project_id, name, position)
     values ($1, $2, $3, $4) returning id::text`,
    [owner.orgId, project, name, position],
  );
  phases[name] = rows[0]!.id;
}

/** A milestone set by the manager and its review asked for by another runner. */
async function askedReview(name: string, amount: string): Promise<string> {
  await runMutation(ctxOf(ops, "ops_manager"), setMilestoneSpec, {
    projectId: project,
    phaseId: phases[name]!,
    amount,
    serviceType: "services",
  });
  const { id } = await runMutation(ctxOf(ops2, "ops_manager"), requestReviewSpec, {
    projectId: project,
    phaseId: phases[name]!,
    note: "Handed over today",
  });
  return id;
}

const decide = (user: TestUser, reviewId: string, decision: string, reason?: string) =>
  user.client.rpc("decide_project_phase_review", {
    p_organisation_id: owner.orgId,
    p_review_id: reviewId,
    p_decision: decision,
    ...(reason ? { p_reason: reason } : {}),
  });

const issue = (user: TestUser, reviewId: string) =>
  user.client.rpc("issue_project_review_link", {
    p_organisation_id: owner.orgId,
    p_review_id: reviewId,
    p_link_id: randomUUID(),
    p_token_hash: `\\x${"11".repeat(32)}`,
  });

async function tokenFor(user: TestUser, role: Role, reviewId: string): Promise<string> {
  const { linkId } = await runMutation(ctxOf(user, role), issueReviewLinkSpec, {
    projectId: project,
    reviewId,
  });
  return reviewAcceptPath(linkId).split("/").pop()!;
}

const waiting = async (upTo: string) =>
  (await loadMilestoneInputs(finance.client, owner.orgId, { upTo })).milestones;

async function asTableOwner(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function sourceOf(reviewId: string) {
  const { rows } = await db.query<{ stands: boolean; invoice: string; line: string }>(
    `select stands, invoice_id::text as invoice, line_id::text as line
     from public.invoice_line_sources where phase_review_id = $1 order by created_at`,
    [reviewId],
  );
  return rows;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("msf-owner", "Milestone Fixes Org");
  // Slice PJ.S: these tests use Advanced project tools.
  await useAdvancedProjectTools(owner.orgId);
  ops = await createTestUser("msf-ops", "Tunde Ops");
  ops2 = await createTestUser("msf-ops2");
  finance = await createTestUser("msf-fin");
  await addMember(ops, "ops_manager");
  await addMember(ops2, "ops_manager");
  await addMember(finance, "finance");
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: "Project lead",
    p_packs: ["projects", "line_manager"],
    p_areas: ["projects", "attendance"],
  });
  expect(made.error).toBeNull();
  projectsOnly = await createTestUser("msf-projects");
  const { data: invite, error } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: projectsOnly.email,
    p_role: "custom",
    p_custom_role_id: made.data!,
  });
  expect(error).toBeNull();
  expect(
    (await projectsOnly.client.rpc("accept_membership_invite", { p_token: invite! })).error,
  ).toBeNull();
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const { rows } = await db.query<{ today: string; end: string }>(
    `select private.org_today($1)::text as today,
       (date_trunc('month', private.org_today($1)) - interval '1 day')::date::text as end`,
    [owner.orgId],
  );
  today = rows[0]!.today;
  lastMonthEnd = rows[0]!.end;
  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Depot refit",
    projectType: "client",
    kind: "physical",
    clientId: seed.coastline.clientId,
    contractId: seed.coastline.contractId,
    siteId: seed.coastline.siteId,
    status: "active",
  }));
  await phase("Ended", 1);
  await phase("Moved", 2);
  await phase("Demoted", 3);
  await phase("Client", 4);
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("a contract change while a review waits (M2, MLMSF)", () => {
  it("refuses the approval and a new link, and ends the link sent", async () => {
    const review = await askedReview("Moved", "300000");
    const token = await tokenFor(owner, "owner", review);
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");

    // The project moves to another contract of the same client.
    const other = randomUUID();
    await asTableOwner(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status)
       values ($1, $2, $3, $4, 'Second contract', 'fixed_monthly', '2026-09-01', '2026-09-01',
         'monthly', true, 'draft')`,
      [other, owner.orgId, seed.coastline.clientId, `MSF-${other.slice(0, 6)}`],
    );
    await asTableOwner(`update public.projects set contract_id = $2 where id = $1`, [
      project,
      other,
    ]);
    try {
      expect((await lookupReviewLink(token, IP)).state).toBe("invalid");
      expect((await acceptReviewByLink(token, IP)).ok).toBe(false);
      expect((await decide(owner, review, "approved")).error?.code).toBe("MLMSF");
      expect((await issue(owner, review)).error?.code).toBe("MLMSF");
      // A return is still possible, so the milestone can be set again.
      expect((await decide(owner, review, "returned", "Wrong contract now")).error).toBeNull();
    } finally {
      await asTableOwner(`update public.projects set contract_id = $2 where id = $1`, [
        project,
        seed.coastline.contractId,
      ]);
    }
  });
});

describe("a link whose maker no longer signs the review off (L1)", () => {
  it("stops working, with the generic answer", async () => {
    const review = await askedReview("Demoted", "200000");
    // The manager recorded at the request (ops) makes the link.
    const token = await tokenFor(ops, "ops_manager", review);
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");
    await db.query(
      `update public.memberships set role = 'hr' where organisation_id = $1 and user_id = $2`,
      [owner.orgId, ops.id],
    );
    try {
      expect((await lookupReviewLink(token, IP)).state).toBe("invalid");
      expect((await acceptReviewByLink(token, IP)).ok).toBe(false);
    } finally {
      await db.query(
        `update public.memberships set role = 'ops_manager' where organisation_id = $1 and user_id = $2`,
        [owner.orgId, ops.id],
      );
    }
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");
  });
});

describe("the client's acceptance (L2)", () => {
  it("names who made the link", async () => {
    const review = await askedReview("Client", "250000");
    const token = await tokenFor(ops, "ops_manager", review);
    expect(await acceptReviewByLink(token, IP)).toEqual({ ok: true });
    const overview = await loadPhaseReviews(finance.client, owner.orgId, project);
    const row = overview!.phases
      .find((p) => p.phaseId === phases.Client)!
      .reviews.find((r) => r.id === review)!;
    expect(row.route).toBe("client_link");
    expect(row.linkMadeByName).toBe("Tunde Ops");
    const item = (await waiting(today)).find((m) => m.reviewId === review);
    expect(item?.linkMadeByName).toBe("Tunde Ops");
  });
});

describe("a milestone approved after its contract ended (M1)", () => {
  let review = "";
  let invoiceId = "";
  let lineId = "";

  it("waits in the contract's last period and a rename doesn't change it (L4)", async () => {
    review = await askedReview("Ended", "1000000");
    await asTableOwner(
      `update public.contracts set end_date = $2, status = 'ended' where id = $1`,
      [seed.coastline.contractId, lastMonthEnd],
    );
    expect((await decide(owner, review, "approved")).error).toBeNull();
    // Renamed after approval: the bill keeps the approved description.
    await asTableOwner(`update public.project_phases set name = 'Renamed' where id = $1`, [
      phases.Ended,
    ]);
    const item = (await waiting(lastMonthEnd)).find((m) => m.reviewId === review);
    expect(item).toMatchObject({
      approvedOn: today,
      billDate: lastMonthEnd,
      description: "Milestone: Ended, Depot refit",
      waitingReason: null,
    });
  });

  it("two drafts at once (two connections) bill it once", async () => {
    const form = { upTo: lastMonthEnd, clientIds: seed.coastline.clientId };
    await Promise.allSettled([
      runMutation(ctxOf(finance, "finance"), createDraftsSpec, form),
      runMutation(ctxOf(owner, "owner"), createDraftsSpec, form),
    ]);
    const standing = (await sourceOf(review)).filter((s) => s.stands);
    expect(standing).toHaveLength(1);
    invoiceId = standing[0]!.invoice;
    lineId = standing[0]!.line;
    const { rows } = await db.query<{ to: string; description: string }>(
      `select i.period_to::text as to, l.description from public.invoices i
       join public.invoice_lines l on l.invoice_id = i.id where l.id = $1`,
      [lineId],
    );
    expect(rows[0]).toEqual({ to: lastMonthEnd, description: "Milestone: Ended, Depot refit" });
  });

  it("posts, in period order with the contract's other drafts", async () => {
    const { rows } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'
       order by period_from`,
      [owner.orgId, seed.coastline.contractId],
    );
    expect(rows.some((r) => r.id === invoiceId)).toBe(true);
    for (const r of rows) {
      await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
        invoiceId: r.id,
        expectedSha: r.sha,
        issueDate: today,
      });
    }
    const { rows: posted } = await db.query<{ lifecycle: string }>(
      "select lifecycle from public.invoices where id = $1",
      [invoiceId],
    );
    expect(posted[0]!.lifecycle).toBe("posted");
  });

  it("shows the invoice only to roles that read invoices or unbilled work (L3)", async () => {
    const find = async (user: TestUser) =>
      (await loadPhaseReviews(user.client, owner.orgId, project))!.phases
        .find((p) => p.phaseId === phases.Ended)!
        .reviews.find((r) => r.id === review)!;
    expect((await find(finance)).invoice?.lifecycle).toBe("posted");
    expect((await find(projectsOnly)).invoice).toBeNull();
  });

  it("a part credit keeps it billed; a second part credit clearing the line returns it", async () => {
    const credit = async (amount: string, reason: string) => {
      const note = {
        invoiceId,
        reason,
        [`line_${lineId}`]: "on",
        [`amount_${lineId}`]: amount,
      };
      const preview = await previewPostCreditNote(
        ctxOf(finance, "finance"),
        postCreditNoteSchema.parse(note),
      );
      await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
        ...note,
        expectedTotal: preview.expectedTotal,
        expectedOutstanding: preview.expectedOutstanding,
      });
    };
    await credit("400000", "Part of the phase was redone");
    expect((await sourceOf(review)).filter((s) => s.stands)).toHaveLength(1);
    expect((await waiting(lastMonthEnd)).some((m) => m.reviewId === review)).toBe(false);

    await credit("600000", "The rest is billed again");
    expect((await sourceOf(review)).filter((s) => s.stands)).toHaveLength(0);
    expect((await waiting(lastMonthEnd)).some((m) => m.reviewId === review)).toBe(true);
  });

  // Slice 8.7 (whole-phase review L1): a returned milestone can be kept off invoices for good.
  it("8.7 L1: a returned milestone is kept off invoices by an owner, super admin or Finance", async () => {
    const item = (await waiting(lastMonthEnd)).find((m) => m.reviewId === review);
    expect(item?.returned).toBe(true);
    const stop = (user: TestUser, reviewId: string, reason = "Settled with the client by phone") =>
      user.client.rpc("stop_project_milestone_billing", {
        p_organisation_id: owner.orgId,
        p_review_id: reviewId,
        p_reason: reason,
      });
    // A project runner who isn't an owner, a super admin or Finance is refused.
    expect((await stop(ops, review)).error?.code).toBe("42501");
    expect((await stop(projectsOnly, review)).error?.code).toBe("42501");
    // A reason is needed.
    expect((await stop(finance, review, "  ")).error?.code).toBe("MLMSC");
    // An approved milestone still billed isn't returned (the client-accepted one, L2 above).
    const { rows: other } = await db.query<{ id: string }>(
      `select r.id::text from public.project_phase_reviews r
       join public.project_phase_review_decisions d on d.review_id = r.id and d.decision = 'approved'
       where r.project_id = $1 and r.id <> $2
         and not exists (
           select 1 from public.invoice_line_sources s where s.phase_review_id = r.id and not s.stands
         )
       limit 1`,
      [project, review],
    );
    expect(other).toHaveLength(1);
    expect((await stop(finance, other[0]!.id)).error?.code).toBe("MLMSH");

    expect((await stop(finance, review)).error).toBeNull();
    expect((await waiting(lastMonthEnd)).some((m) => m.reviewId === review)).toBe(false);
    // A draft made now leaves it out.
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: lastMonthEnd,
      clientIds: seed.coastline.clientId,
    }).catch(() => undefined);
    expect((await sourceOf(review)).filter((s) => s.stands)).toHaveLength(0);
    // Once only, insert-only, audited.
    expect((await stop(owner, review)).error?.code).toBe("MLMSH");
    const { rows: audit } = await db.query<{ n: string }>(
      `select count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'project_milestone_billing_stops'`,
      [owner.orgId],
    );
    expect(Number(audit[0]!.n)).toBe(1);
    let code: string | undefined;
    try {
      await db.query(
        "update public.project_milestone_billing_stops set reason = 'Changed' where review_id = $1",
        [review],
      );
    } catch (error) {
      code = (error as { code?: string }).code;
    }
    expect(code).toBe("MLMS1");
    // Project readers read it.
    const { data } = await ops.client
      .from("project_milestone_billing_stops")
      .select("review_id, reason")
      .eq("review_id", review);
    expect(data).toEqual([{ review_id: review, reason: "Settled with the client by phone" }]);
  });
});

// Slice 8.7 (whole-phase review L2): only an owner, a super admin or Finance sets a WHT rate other
// than the service type's usual one; a change that keeps the rate the version before had is fine.
describe("a milestone's WHT rate (8.7 L2, MLMSI)", () => {
  it("is the usual one unless an owner, a super admin or Finance sets another", async () => {
    await phase("Rates", 5);
    const set = (user: TestUser, role: Role, args: Record<string, unknown>) =>
      runMutation(ctxOf(user, role), setMilestoneSpec, {
        projectId: project,
        phaseId: phases.Rates!,
        serviceType: "services",
        ...args,
      }).then(
        (r) => ({ ok: true as const, version: r.version }),
        (e: unknown) => ({
          ok: false as const,
          field: (e as { fieldErrors?: object }).fieldErrors,
        }),
      );
    // An operations manager: 10% on services (usual 2%) is refused, at the rate field.
    const refused = await set(ops, "ops_manager", { amount: "500000", whtRate: "10" });
    expect(refused).toMatchObject({ ok: false, field: { whtRate: expect.any(String) } });
    const { rows: none } = await db.query<{ n: string }>(
      "select count(*)::text as n from public.project_milestones where phase_id = $1",
      [phases.Rates],
    );
    expect(none[0]!.n).toBe("0");
    // The usual rate (empty or 2%) is fine.
    expect(await set(ops, "ops_manager", { amount: "500000" })).toEqual({ ok: true, version: 1 });
    // The owner sets 10%.
    expect(
      await set(owner, "owner", {
        amount: "500000",
        whtRate: "10",
        baseVersion: 1,
        reason: "The client deducts 10%",
      }),
    ).toEqual({ ok: true, version: 2 });
    // The operations manager changes the amount and keeps the owner's 10%.
    expect(
      await set(ops, "ops_manager", {
        amount: "600000",
        whtRate: "10",
        baseVersion: 2,
        reason: "Scope grew",
      }),
    ).toEqual({ ok: true, version: 3 });
    // But not to another unusual rate.
    expect(
      await set(ops, "ops_manager", {
        amount: "600000",
        whtRate: "5",
        baseVersion: 3,
        reason: "Try 5%",
      }),
    ).toMatchObject({ ok: false });
    const { rows } = await db.query<{ version: number; wht: number }>(
      `select version, wht_rate_bps as wht from public.project_milestones
       where phase_id = $1 order by version`,
      [phases.Rates],
    );
    expect(rows).toEqual([
      { version: 1, wht: 200 },
      { version: 2, wht: 1000 },
      { version: 3, wht: 1000 },
    ]);
  });
});
