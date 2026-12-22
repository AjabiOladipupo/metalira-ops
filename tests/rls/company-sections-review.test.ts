/**
 * Slice 12.0's review fixes (docs/PHASE_12.md "Review fixes"), against the real database, with one
 * company that has something waiting everywhere in Clients and billing:
 * - M-M1: what waits is counted, naira only for roles that see it, and turning billing off without
 *   the figures shown (MLSW2), or through Lira (MLDX0), is refused; the audit row keeps them.
 * - Round trip: off and on again gives the same balances, unbilled work, stage amounts and costs.
 * - S-M2, S-M3: a company's export and a person's copy carry what is switched off, by the company or
 *   by Metalira support, but never what the builder's own role hides; nobody else reads those rows.
 * - M-M2: with billing off and Projects on, a mapping change keeps a person's projects.
 * - M-M3: stock comes back from a client's site or a project while its part is off, up to what went
 *   out, and nothing new goes out.
 * - Stages say an amount is kept, never the figure; the client's signed-out link stops working.
 * - A custom role hiding Money in or Payroll reads no bank statement.
 * - Two connections: the switch against posting an invoice, starting a contract and reversing a
 *   payment. Each waits for the other and the loser is refused.
 */
import { randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { accessFromRole, type CompanyOff, type Access } from "@/lib/access";
import { waitingLines } from "@/lib/billing-waiting";
import { lagosToday } from "@/lib/dates";
import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { refreshMatchProposals } from "@/server/business/collections/payments";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { companyExportSpec, writeCompanyExport } from "@/server/data-export/company-export";
import { workerExportSpec, writeWorkerExport } from "@/server/data-export/worker-export";
import { loadBillingWaiting } from "@/server/identity/billing-waiting";
import { setSectionsSpec } from "@/server/identity/company-mutations";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  loadReturnOptions,
  recordMovementSpec,
  saveStoreSpec,
  seedItemsSpec,
} from "@/server/materials/stock";
import { saveProjectSpec } from "@/server/projects/projects";
import {
  acceptReviewByLink,
  issueReviewLinkSpec,
  lookupReviewLink,
  requestReviewSpec,
  reviewAcceptPath,
  setMilestoneSpec,
} from "@/server/projects/reviews";
import { loadStageBilling } from "@/server/projects/simple";
import { logCostSpec, reverseCostSpec, seedCostCategoriesSpec } from "@/server/revenue/costs";
import type { Database } from "@/types/db";

import { collector, unzip } from "../helpers/unzip";
import { statementCsv } from "./helpers/payout-matches";
import { recordImport } from "./helpers/statements";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  loadLocalEnv,
  pgClient,
  useAdvancedProjectTools,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";

type Role = Database["public"]["Enums"]["membership_role"];

const IP = `203.0.113.${1 + Math.floor(Math.random() * 254)}`;
const TODAY = lagosToday();

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let adminUser: TestUser;
let hr: TestUser;
let finance: TestUser;
let ops: TestUser;
let ops2: TestUser;
let seed: GoldenUnbilled;
let project = "";
let stageA = "";
let stageB = "";
let worker = "";
let storeId = "";
let itemId = "";
let headOffice = "";
let lineCredit = "";
let paidAllocation = "";

const ctxOf = (user: TestUser, role: Role, access?: Access) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
  ...(access ? { access } : {}),
});

const off = (by: "company" | "support", ...areas: string[]): CompanyOff => ({
  by: new Map(areas.map((a) => [a, by])) as CompanyOff["by"],
  payrollOn: true,
});
const BILLING_AREAS = ["clients", "unbilled", "invoices", "collections", "revenue"];

async function raw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const r = await db.query(sql, params);
    await db.query("commit");
    return r;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** The parts as the switch leaves them, past its conditions (they have their own tests). */
const parts = (orgId: string, billing: boolean, projects: boolean, locked: string[] = []) =>
  raw(
    "update public.organisations set billing_enabled = $2, projects_enabled = $3, modules_locked = $4 where id = $1",
    [orgId, billing, projects, locked],
  );

async function refused(run: () => Promise<unknown>): Promise<{ code?: string; message: string }> {
  try {
    await run();
  } catch (error) {
    return error as { code?: string; message: string };
  }
  throw new Error("expected a refusal");
}

/** Runs `sql` signed in as `user` on its own connection, inside a transaction left open. */
async function asUser(conn: pg.Client, user: { id: string }, channel?: string) {
  await conn.query("begin");
  const claims = await liveClaims(conn, {
    sub: user.id,
    role: "authenticated",
    aal: "aal1",
    amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
  });
  await conn.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  if (channel) await conn.query("select set_config('metalira.audit_channel', $1, true)", [channel]);
  await conn.query("set local role authenticated");
}

async function customRoleUser(label: string, name: string, packs: Role[], areas: string[]) {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: name,
    p_packs: packs,
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(label);
  const invite = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: made.data!,
  });
  expect(invite.error).toBeNull();
  const joined = await user.client.rpc("accept_membership_invite", { p_token: invite.data! });
  expect(joined.error).toBeNull();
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
  owner = await createTenantUser("csr-owner", "Sections Review Org");
  other = await createTenantUser("csr-other", "Sections Review Other Org");
  await useAdvancedProjectTools(owner.orgId);
  const people: [string, Role][] = [
    ["admin", "admin"],
    ["hr", "hr"],
    ["finance", "finance"],
    ["ops", "ops_manager"],
    ["ops2", "ops_manager"],
  ];
  const made: Record<string, TestUser> = {};
  for (const [key, role] of people) {
    made[key] = await createTestUser(`csr-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: made[key]!.id,
      role,
    });
    expect(error).toBeNull();
  }
  ({
    admin: adminUser,
    hr,
    finance,
    ops,
    ops2,
  } = made as Record<"admin" | "hr" | "finance" | "ops" | "ops2", TestUser>);
  seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const office = await db.query<{ id: string }>(
    "select id::text from public.sites where organisation_id = $1 and kind = 'office'",
    [owner.orgId],
  );
  headOffice = office.rows[0]!.id;

  // A worker on the project at Coastline's site, with a task.
  ({ id: project } = await runMutation(ctxOf(ops, "ops_manager"), saveProjectSpec, {
    name: "Warehouse fit-out",
    projectType: "client",
    kind: "physical",
    clientId: seed.coastline.clientId,
    contractId: seed.coastline.contractId,
    siteId: seed.coastline.siteId,
    status: "active",
  }));
  const phases = await db.query<{ id: string }>(
    `insert into public.project_phases (organisation_id, project_id, name, position)
     values ($1, $2, 'Strip-out', 1), ($1, $2, 'Build', 2) returning id::text`,
    [owner.orgId, project],
  );
  [stageA, stageB] = phases.rows.map((r) => r.id) as [string, string];
  const w = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "CSR-1",
      first_name: "Bisi",
      last_name: "Ade",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(w.error).toBeNull();
  worker = w.data!.id;
  const mapped = await hr.client.rpc("save_worker_mapping", {
    p_organisation_id: owner.orgId,
    p_worker_id: worker,
    p_site_id: seed.coastline.siteId,
    p_project_ids: [project],
  });
  expect(mapped.error).toBeNull();
  await raw(
    `insert into public.project_tasks (organisation_id, project_id, phase_id, title, assignee_worker_id, created_by)
     values ($1, $2, $3, 'Clear the loading bay', $4, $5)`,
    [owner.orgId, project, stageA, worker, ops.id],
  );

  // Coastline and Marina invoiced; Greenfield left as a draft. Coastline part-credited and paid in
  // full with ₦500 over kept as its credit; WHT still to prove. Marina paid.
  await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
    upTo: TODAY,
    billToToday: "on",
    reason: "Year end",
    clientIds: [seed.coastline, seed.marina, seed.greenfield].map((c) => c.clientId).join(","),
  });
  const drafts = await db.query<{ id: string; client_id: string; sha: string }>(
    `select id::text, client_id::text, inputs_sha256 as sha from public.invoices
     where organisation_id = $1 and lifecycle = 'draft'`,
    [owner.orgId],
  );
  const posted: Record<string, string> = {};
  for (const key of ["coastline", "marina"] as const) {
    const d = drafts.rows.find((r) => r.client_id === seed[key].clientId)!;
    await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: d.id,
      expectedSha: d.sha,
      issueDate: TODAY,
    });
    posted[key] = d.id;
  }
  const { rows: creditLine } = await db.query<{ id: string }>(
    "select id::text from public.invoice_lines where invoice_id = $1 order by position limit 1",
    [posted.coastline],
  );
  const note = {
    invoiceId: posted.coastline!,
    reason: "One shift short",
    [`line_${creditLine[0]!.id}`]: "on",
    [`amount_${creditLine[0]!.id}`]: "1,000",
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
  const { rows: account } = await db.query<{ id: string }>(
    "select id::text from public.organisation_bank_accounts where organisation_id = $1 and status = 'active'",
    [owner.orgId],
  );
  const { rows: due } = await db.query<{ id: string; client_id: string; due: string }>(
    `select id::text, client_id::text, private.invoice_outstanding(organisation_id, id)::text as due
     from public.invoices where organisation_id = $1 and lifecycle = 'posted'
     order by (id = $2) desc`,
    [owner.orgId, posted.coastline],
  );
  const wht = 1_000_000n;
  const cash = [BigInt(due[0]!.due) - wht + 50_000n, BigInt(due[1]!.due)];
  const imported = await recordImport(
    admin,
    owner.orgId,
    account[0]!.id,
    finance.id,
    statementCsv([
      { narration: "TRF COASTLINE", creditKobo: cash[0]! },
      { narration: "TRF MARINA", creditKobo: cash[1]! },
      { narration: "TRF UNKNOWN SENDER", creditKobo: 7_500_000n },
    ]),
  );
  expect(imported.error).toBeNull();
  const { data: lines } = await admin
    .from("bank_statement_lines")
    .select("id")
    .eq("import_id", imported.importId)
    .order("position");
  lineCredit = lines![2]!.id;
  for (const [n, i] of due.entries()) {
    const over = n === 0 ? 50_000n : 0n;
    const paid = await finance.client.rpc("confirm_payment", {
      p_organisation_id: owner.orgId,
      p_line_id: lines![n]!.id,
      p_client_id: i.client_id,
      p_allocations: [
        {
          invoice_id: i.id,
          amount_kobo: (cash[n]! - over).toString(),
          wht_kobo: (n === 0 ? wht : 0n).toString(),
          vat_withheld_kobo: "0",
        },
      ],
      p_credit_kept_kobo: over.toString(),
    });
    expect(paid.error).toBeNull();
  }
  const alloc = await db.query<{ id: string }>(
    "select id::text from public.payment_allocations where organisation_id = $1 and invoice_id = $2 and entry = 'allocation'",
    [owner.orgId, due[1]!.id],
  );
  paidAllocation = alloc.rows[0]!.id;

  // A signed-off stage (₦1,500,000), another waiting for its check with a client link, a cost to
  // charge, and materials at the site for the project.
  for (const [phaseId, amount] of [
    [stageA, "1500000"],
    [stageB, "750000"],
  ] as const) {
    await runMutation(ctxOf(ops, "ops_manager"), setMilestoneSpec, {
      projectId: project,
      phaseId,
      amount,
      serviceType: "services",
    });
  }
  const { id: reviewA } = await runMutation(ctxOf(ops2, "ops_manager"), requestReviewSpec, {
    projectId: project,
    phaseId: stageA,
    note: "Strip-out finished",
  });
  const approved = await ops.client.rpc("decide_project_phase_review", {
    p_organisation_id: owner.orgId,
    p_review_id: reviewA,
    p_decision: "approved",
  });
  expect(approved.error).toBeNull();
  await db.query("update public.organisations set industry = 'cleaning' where id = $1", [
    owner.orgId,
  ]);
  await runMutation(ctxOf(finance, "finance"), seedCostCategoriesSpec, {});
  const { data: categories } = await finance.client
    .from("cost_categories")
    .select("id, name")
    .eq("organisation_id", owner.orgId);
  await runMutation(ctxOf(finance, "finance"), logCostSpec, {
    categoryId: categories!.find((c) => c.name === "Cleaning materials")!.id,
    amount: "30,000.00",
    entryDate: "2026-10-14",
    schedule: "one_off",
    tagKind: "site",
    tagId: seed.coastline.siteId,
    rebillable: "on",
    description: "Radio repair at the gate",
  });
  await runMutation(ctxOf(owner, "owner"), seedItemsSpec, {});
  ({ id: storeId } = await runMutation(ctxOf(owner, "owner"), saveStoreSpec, {
    name: "Main store",
    siteId: headOffice,
  }));
  const item = await db.query<{ id: string }>(
    "select id::text from public.items where organisation_id = $1 and not is_equipment order by name limit 1",
    [owner.orgId],
  );
  itemId = item.rows[0]!.id;
  await move({ kind: "purchase", quantity: "20", total: "20000" });
  await move({ kind: "issue", quantity: "5", siteId: seed.marina.siteId });
  await move({ kind: "issue", quantity: "4", siteId: seed.coastline.siteId, projectId: project });
}, 300_000);

afterAll(async () => {
  await db?.end();
});

const move = (fields: Record<string, string>) =>
  runMutation(ctxOf(ops, "ops_manager"), recordMovementSpec, {
    storeId,
    itemId,
    movementDate: TODAY,
    ...fields,
  });

const setBillingOff = (as: Client, seen?: string) =>
  as.rpc("set_company_sections", {
    p_organisation_id: owner.orgId,
    p_billing_enabled: false,
    p_projects_enabled: true,
    p_waiting_seen: seen,
  });

describe("what still waits (money review M1)", () => {
  it("counts everything, with naira only where the role sees it already", async () => {
    const { rows: draft } = await db.query<{ kobo: string }>(
      "select sum(total_kobo)::text as kobo from public.invoices where organisation_id = $1 and lifecycle = 'draft'",
      [owner.orgId],
    );
    const mine = await loadBillingWaiting(owner.client, owner.orgId, accessFromRole("owner"));
    const of = (item: string) => mine.items.find((i) => i.item === item);
    expect(of("drafts")).toEqual({ item: "drafts", count: 1, kobo: draft[0]!.kobo });
    expect(of("milestones")).toEqual({ item: "milestones", count: 1, kobo: "150000000" });
    expect(of("costs")).toEqual({ item: "costs", count: 1, kobo: "3000000" });
    expect(of("client_credit")).toEqual({ item: "client_credit", count: 1, kobo: "50000" });
    expect(of("statement_credits")).toEqual({
      item: "statement_credits",
      count: 1,
      kobo: "7500000",
    });
    expect(of("wht_proofs")).toEqual({ item: "wht_proofs", count: 1, kobo: "1000000" });
    expect(of("vat_proofs")).toBeUndefined();
    expect(waitingLines(mine)).toContain(
      "1 bank statement credit not matched to an invoice, ₦75,000.00",
    );
    expect(waitingLines(mine)).toContain(
      "1 cost to charge to a client, ₦30,000.00 at cost, before markup",
    );
    // Greenfield's 2 nights have no line on its rate card, so the figure leaves them out and says so.
    expect(of("work")).toEqual({ item: "work", count: 2, kobo: null });
    expect(waitingLines(mine).find((l) => l.startsWith("2 approved pieces"))).toMatch(
      /, 2 have no rate yet$/,
    );

    // An admin doesn't read statement lines, so they get the count without its naira.
    const theirs = await loadBillingWaiting(adminUser.client, owner.orgId, accessFromRole("admin"));
    expect(theirs.items.find((i) => i.item === "statement_credits")).toEqual({
      item: "statement_credits",
      count: 1,
      kobo: null,
    });
    expect(theirs.digest).not.toBe(mine.digest);
    for (const user of [hr, finance, ops, other]) {
      const r = await user.client.rpc("billing_waiting", { p_organisation_id: owner.orgId });
      expect(r.error?.code).toBe("42501");
    }
  });

  it("isn't switched off without the figures, with old ones, or through Lira", async () => {
    await raw(
      "update public.contracts set status = 'ended', end_date = current_date + 60 where organisation_id = $1 and status = 'active'",
      [owner.orgId],
    );
    const unseen = await setBillingOff(owner.client);
    expect(unseen.error?.code).toBe("MLSW2");
    expect(unseen.error?.message).toMatch(/still waiting/);
    const old = await loadBillingWaiting(owner.client, owner.orgId, accessFromRole("owner"));
    const { data: category } = await finance.client
      .from("cost_categories")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("name", "Cleaning materials")
      .single();
    const late = await runMutation(ctxOf(finance, "finance"), logCostSpec, {
      categoryId: category!.id,
      amount: "100.00",
      entryDate: "2026-10-15",
      schedule: "one_off",
      tagKind: "site",
      tagId: seed.coastline.siteId,
      rebillable: "on",
      description: "Logged after the figures were shown",
    });
    const stale = await setBillingOff(owner.client, old.digest);
    expect(stale.error?.code).toBe("MLSW2");
    expect(stale.error?.message).toMatch(/has changed/);
    await runMutation(ctxOf(finance, "finance"), reverseCostSpec, {
      entryId: late.id,
      reason: "Logged for the test",
    });
    await asUser(db, owner, "lira");
    const lira = await refused(() =>
      db.query("select public.set_company_sections($1, false, true, $2)", [
        owner.orgId,
        old.digest,
      ]),
    );
    await db.query("rollback");
    expect(lira.code).toBe("MLDX0");
  });

  it("the screen asks for the tick, and checks the figures shown against the ones now", async () => {
    const shown = await loadBillingWaiting(owner.client, owner.orgId, accessFromRole("owner"));
    expect(BigInt(shown.workKobo ?? "0")).toBeGreaterThanOrEqual(0n);
    const ctx = ctxOf(owner, "owner", accessFromRole("owner"));
    const save = (fields: Record<string, string>) =>
      runMutation(ctx, setSectionsSpec, { projects: "on", confirmed: "yes", ...fields });
    const noTick = await refused(() => save({ waitingSeen: shown.digest }));
    expect(noTick.message).toMatch(/tick to confirm/);
    for (const fields of [
      { waitingSeen: "0".repeat(32), workKobo: shown.workKobo ?? "" },
      { waitingSeen: shown.digest, workKobo: "1" },
    ]) {
      const old = await refused(() => save({ waitingAccepted: "on", ...fields }));
      expect(old.message).toMatch(/has changed/);
    }
    const { rows } = await db.query<{ on: boolean }>(
      'select billing_enabled as "on" from public.organisations where id = $1',
      [owner.orgId],
    );
    expect(rows[0]!.on).toBe(true);
  });

  it("comes back exactly as it was, and the audit row keeps what was confirmed", async () => {
    const figures = async () => {
      const balances = await finance.client
        .from("invoice_balances")
        .select("*")
        .eq("organisation_id", owner.orgId)
        .order("invoice_id");
      const unbilled = await finance.client.rpc("unbilled_inputs", {
        p_organisation_id: owner.orgId,
        p_up_to: TODAY,
      });
      const milestones = await finance.client.rpc("billable_milestone_inputs", {
        p_organisation_id: owner.orgId,
      });
      const costs = await finance.client.rpc("rebillable_cost_inputs", {
        p_organisation_id: owner.orgId,
      });
      for (const r of [balances, unbilled, milestones, costs]) expect(r.error).toBeNull();
      return {
        balances: balances.data,
        unbilled: unbilled.data,
        milestones: milestones.data,
        costs: costs.data,
      };
    };
    const before = await figures();
    expect(before.balances).toHaveLength(2);
    expect(before.balances!.some((b) => BigInt(b.credited_kobo!) > 0n)).toBe(true);
    const seen = await loadBillingWaiting(owner.client, owner.orgId, accessFromRole("owner"));
    const switched = await setBillingOff(owner.client, seen.digest);
    expect(switched.error).toBeNull();
    const { rows: log } = await db.query<{ after: Record<string, unknown> }>(
      "select after from public.audit_log where organisation_id = $1 and action = 'company.sections_changed'",
      [owner.orgId],
    );
    // People who don't see a figure on screen read the audit log too: counts only, no naira.
    expect(log[0]!.after).toEqual({
      billing_enabled: false,
      projects_enabled: true,
      waiting: seen.items.map((i) => ({ item: i.item, count: i.count })),
    });
    expect(JSON.stringify(log[0]!.after)).not.toMatch(/kobo/);

    const back = await owner.client.rpc("set_company_sections", {
      p_organisation_id: owner.orgId,
      p_billing_enabled: true,
      p_projects_enabled: true,
    });
    expect(back.error).toBeNull();
    expect(await figures()).toEqual(before);
  });

  it("compares the statement credits with the invoices again once it is back on, for an admin too", async () => {
    // Read with the secret key, so it works for an admin and for Metalira support alike, and gives
    // what Finance's own read gives.
    const proposals = await refreshMatchProposals(admin, owner.orgId, { asSystem: true });
    expect([...proposals.keys()]).toEqual([lineCredit]);
    expect(proposals).toEqual(await refreshMatchProposals(finance.client, owner.orgId));
    for (const user of [owner, adminUser, finance]) {
      const own = await user.client.rpc("match_inputs", { p_organisation_id: owner.orgId });
      expect(own.error).not.toBeNull();
    }
    const kept = await finance.client
      .from("match_proposals")
      .select("statement_line_id")
      .eq("statement_line_id", lineCredit);
    expect(kept.data!.length).toBeGreaterThan(0);
  });
});

describe("mapping keeps projects (money review M2)", () => {
  const projectsOf = async () =>
    (
      await db.query<{ id: string }>(
        `select project_id::text as id from public.worker_assignments
         where worker_id = $1 and project_id is not null and (effective_to is null or effective_to > current_date)`,
        [worker],
      )
    ).rows.map((r) => r.id);

  it("billing off, Projects on: a save that never offered projects ends none", async () => {
    await parts(owner.orgId, false, true);
    expect(await projectsOf()).toEqual([project]);
    const saved = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_site_id: seed.coastline.siteId,
      p_line_manager_membership_id: undefined,
      p_project_ids: [],
    });
    expect(saved.error).toBeNull();
    expect(await projectsOf()).toEqual([project]);
    // The bulk change replaces what it chose, and projects weren't offered there either.
    const bulk = await hr.client.rpc("bulk_map_workers", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [worker],
      p_site_id: seed.coastline.siteId,
      p_project_ids: [],
      p_mode: "replace",
    } as never);
    expect(bulk.error).toBeNull();
    expect(await projectsOf()).toEqual([project]);
    // Nobody is newly put on a project the screens don't show.
    const second = randomUUID();
    await raw(
      "insert into public.projects (id, organisation_id, name, project_type) values ($1, $2, 'Second', 'internal')",
      [second, owner.orgId],
    );
    const added = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_site_id: seed.coastline.siteId,
      p_project_ids: [project, second],
    });
    expect(added.error?.code).toBe("MLAS5");
    // An office has no projects: that move still ends them.
    await db.query("begin");
    await db.query("savepoint s");
    await asUserIn(db, hr);
    await db.query("select public.save_worker_mapping($1, $2, null, null, null, $3, '{}')", [
      owner.orgId,
      worker,
      headOffice,
    ]);
    await db.query("reset role");
    const { rows } = await db.query(
      `select 1 from public.worker_assignments where worker_id = $1 and project_id is not null
         and (effective_to is null or effective_to > current_date)`,
      [worker],
    );
    await db.query("rollback");
    expect(rows).toEqual([]);
    await parts(owner.orgId, true, true);
  });
});

/** As `asUser`, in a transaction that is already open. */
async function asUserIn(conn: pg.Client, user: { id: string }) {
  const claims = await liveClaims(conn, { sub: user.id, role: "authenticated", aal: "aal1" });
  await conn.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  await conn.query("set local role authenticated");
}

describe("stock comes back (money review M3)", () => {
  it("from a client's site while billing is off: up to what is out, and nothing new goes out", async () => {
    await parts(owner.orgId, false, true);
    const options = await loadReturnOptions(ops.client, owner.orgId);
    expect(options.sites.map((s) => s.value).sort()).toEqual(
      [seed.marina.siteId, seed.coastline.siteId].sort(),
    );
    expect(options.projects).toEqual([]);
    const issue = await refused(() =>
      move({ kind: "issue", quantity: "1", siteId: seed.marina.siteId }),
    );
    expect(issue.message).toMatch(/switched off for your company/);
    const tooMuch = await refused(() =>
      move({ kind: "return", quantity: "6", siteId: seed.marina.siteId }),
    );
    expect(tooMuch).toBeInstanceOf(MutationError);
    expect(tooMuch.message).toBe(
      "Only 5 of this item is still out at that site. Clients and billing is switched off, so no more than that can come back from it.",
    );
    await move({ kind: "return", quantity: "2", siteId: seed.marina.siteId });
    // Back at the ₦1,000 each the 20 were bought for.
    const back = await db.query<{ qty: string; kobo: string }>(
      `select qty_milli::text as qty, value_kobo::text as kobo from public.stock_movements
       where organisation_id = $1 and kind = 'return' order by created_at desc limit 1`,
      [owner.orgId],
    );
    expect(back.rows[0]).toEqual({ qty: "2000", kobo: "200000" });
    // The rule is the table's, not the function's: the secret key is held to it too.
    const direct = await refused(() =>
      db.query(
        `insert into public.stock_movements (organisation_id, store_id, item_id, kind, qty_milli, value_kobo, movement_date, site_id, created_by)
         values ($1, $2, $3, 'issue', -1000, -100, current_date, $4, $5)`,
        [owner.orgId, storeId, itemId, seed.marina.siteId, ops.id],
      ),
    );
    expect(direct.code).toBe("MLAR1");
    const nobody = await loadReturnOptions(hr.client, owner.orgId);
    expect(nobody).toEqual({ sites: [], projects: [] });
  });

  it("from a project while Projects is off", async () => {
    await parts(owner.orgId, true, false);
    const options = await loadReturnOptions(ops.client, owner.orgId);
    expect(options.projects).toEqual([{ value: project, label: "Warehouse fit-out" }]);
    const at = { siteId: seed.coastline.siteId, projectId: project };
    expect((await refused(() => move({ kind: "issue", quantity: "1", ...at }))).message).toMatch(
      /switched off for your company/,
    );
    expect((await refused(() => move({ kind: "return", quantity: "5", ...at }))).message).toMatch(
      /project/,
    );
    await move({ kind: "return", quantity: "1", ...at });
    await parts(owner.orgId, false, false);
    await move({ kind: "return", quantity: "1", ...at });
    await parts(owner.orgId, true, true);
    // Everything on: an ordinary issue as before.
    await move({ kind: "issue", quantity: "1", siteId: seed.marina.siteId });
  });
});

describe("stages while billing is off", () => {
  it("says a stage has an amount, without the figure", async () => {
    await parts(owner.orgId, false, true);
    const states = await loadStageBilling(ops.client, owner.orgId, project);
    expect([...states].sort()).toEqual(
      [
        [stageA, "kept"],
        [stageB, "kept"],
      ].sort(),
    );
    const { data } = await ops.client.rpc("project_stage_billing", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
    });
    expect(JSON.stringify(data)).not.toMatch(/150000000|75000000|kobo/);
    await parts(owner.orgId, true, true);
  });

  it("the client's signed-out link stops with either part off", async () => {
    const { id: reviewB } = await runMutation(ctxOf(ops2, "ops_manager"), requestReviewSpec, {
      projectId: project,
      phaseId: stageB,
      note: "Build finished",
    });
    const { linkId } = await runMutation(ctxOf(ops, "ops_manager"), issueReviewLinkSpec, {
      projectId: project,
      reviewId: reviewB,
    });
    const token = reviewAcceptPath(linkId).split("/").pop()!;
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");
    for (const [billing, projects] of [
      [false, true],
      [true, false],
    ] as const) {
      await parts(owner.orgId, billing, projects);
      expect((await lookupReviewLink(token, IP)).state).toBe("invalid");
      const accepted = await acceptReviewByLink(token, IP);
      expect(accepted.ok).toBe(false);
      const { rows } = await db.query(
        "select 1 from public.project_phase_review_decisions where review_id = $1",
        [reviewB],
      );
      expect(rows).toEqual([]);
    }
    await parts(owner.orgId, true, true);
    expect((await lookupReviewLink(token, IP)).state).toBe("ready");
  });
});

describe("statements and custom roles", () => {
  it("a role hiding Money in, or Payroll, reads no statement while billing is off", async () => {
    const all = [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "clients",
      "projects",
      "unbilled",
      "invoices",
      "revenue",
      "costs",
      "stores",
      "settings",
    ];
    const noMoneyIn = await customRoleUser(
      "csr-nomi",
      "Finance without money in",
      ["finance"],
      [...all, "payroll"],
    );
    const noPayroll = await customRoleUser(
      "csr-nopay",
      "Finance without payroll",
      ["finance"],
      [...all, "collections"],
    );
    const lines = async (user: TestUser) =>
      (await user.client.from("bank_statement_lines").select("id")).data?.length ?? 0;
    expect(await lines(noPayroll)).toBe(3);
    await parts(owner.orgId, false, true);
    expect(await lines(finance)).toBe(3);
    expect(await lines(noMoneyIn)).toBe(0);
    expect(await lines(noPayroll)).toBe(0);
    await parts(owner.orgId, true, true);
  });
});

describe("exports carry what is switched off (security review M2 and M3)", () => {
  /** The limits have their own tests; each case here needs a copy of its own. */
  const clearLimits = async () => {
    // In one transaction, so no other test file ever sees the guard off.
    await db.query("begin");
    try {
      await db.query("alter table public.data_exports disable trigger data_exports_guard");
      await db.query(
        "update public.data_exports set built_at = built_at - interval '2 days' where organisation_id = $1",
        [owner.orgId],
      );
      await db.query("alter table public.data_exports enable always trigger data_exports_guard");
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
  };

  async function addContractFile() {
    const name = `${owner.orgId}/${seed.coastline.contractId}/${randomUUID()}.pdf`;
    const put = await admin.storage
      .from("contract-docs")
      .upload(name, new Blob(["%PDF-1.4 test"], { type: "application/pdf" }), {
        contentType: "application/pdf",
      });
    expect(put.error).toBeNull();
    return name.slice(owner.orgId.length + 1);
  }

  async function companyZip(user: TestUser, role: Role, access: Access) {
    await clearLimits();
    const ctx = ctxOf(user, role, access);
    const plan = await runMutation(ctx, companyExportSpec, { withFiles: true });
    const out = collector();
    const result = await writeCompanyExport(
      { supabase: user.client, admin, organisationId: owner.orgId, madeBy: "Ada", plan },
      out.sink,
    );
    return { result, files: unzip(out.bytes()), plan };
  }

  const rowsIn = (files: Map<string, Buffer>, path: string) => {
    const csv = files.get(path);
    return csv ? csv.toString("utf8").trim().split("\r\n").length - 1 : 0;
  };

  it("the owner's export holds the same rows with billing or Projects off, or locked by support", async () => {
    const file = await addContractFile();
    const paths = [
      "data/clients/clients.csv",
      "data/clients/contracts.csv",
      "data/invoices/invoices.csv",
      "data/invoices/invoice_lines.csv",
      "data/collections/payments.csv",
      "data/collections/receipts.csv",
      "data/projects/projects.csv",
      "data/projects/project_tasks.csv",
      "data/projects/project_milestones.csv",
    ];
    const whole = await companyZip(owner, "owner", accessFromRole("owner"));
    const counts = paths.map((p) => rowsIn(whole.files, p));
    expect(counts.every((n) => n > 0)).toBe(true);
    expect(whole.files.get("README.txt")!.toString()).not.toContain("Switched off in the app");

    const cases = [
      { set: [false, true, []], by: off("company", ...BILLING_AREAS), says: "Clients and billing" },
      { set: [true, false, []], by: off("company", "projects"), says: "Projects" },
      {
        set: [false, false, ["billing", "projects"]],
        by: off("support", ...BILLING_AREAS, "projects"),
        says: "Clients and billing, Projects",
      },
    ] as const;
    for (const c of cases) {
      await parts(owner.orgId, c.set[0], c.set[1], [...c.set[2]]);
      const zip = await companyZip(owner, "owner", accessFromRole("owner", undefined, c.by));
      expect(zip.result.incomplete).toBe(false);
      expect(
        paths.map((p) => rowsIn(zip.files, p)),
        c.says,
      ).toEqual(counts);
      expect([...zip.files.keys()]).toContain(`files/contract-docs/${file}`);
      // Kobo as text, exactly as the ordinary read writes it.
      expect(
        zip.files
          .get("data/invoices/invoices.csv")!
          .equals(whole.files.get("data/invoices/invoices.csv")!),
      ).toBe(true);
      const readme = zip.files.get("README.txt")!.toString();
      expect(readme).toContain("Switched off in the app, and still in this export");
      expect(readme).toContain(c.says);
      expect(readme).not.toContain("your role doesn't show it");
      await parts(owner.orgId, true, true);
    }
  }, 240_000);

  it("the rows are read only for an export the caller began, and only for the parts that are off", async () => {
    await parts(owner.orgId, false, true);
    await clearLimits();
    const mine = await owner.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "company",
      p_with_files: false,
    });
    expect(mine.error).toBeNull();
    const read = (as: Client, table: string, extra: object = {}) =>
      as.rpc("data_export_rows", {
        p_export_id: mine.data!,
        p_kind: "company",
        p_table: table,
        ...extra,
      });
    expect((await read(owner.client, "clients")).data).toHaveLength(3);
    for (const user of [adminUser, finance, other]) {
      expect((await read(user.client, "clients")).error?.code).toBe("MLDX6");
      const listed = await user.client.rpc("data_export_off_tables", {
        p_export_id: mine.data!,
        p_kind: "company",
      });
      expect(listed.error?.code).toBe("MLDX6");
    }
    // Never a table of a part that is on, one the export leaves out, or anything outside the list.
    for (const table of ["workers", "payslips", "projects", "membership_invites", "clients; --"]) {
      expect((await read(owner.client, table)).error?.code, table).toBe("42501");
    }
    expect(
      (await read(owner.client, "clients", { p_worker_column: "organisation_id" })).error?.code,
    ).toBe("22023");
    await parts(owner.orgId, true, true);
    expect((await read(owner.client, "clients")).error?.code).toBe("42501");
  });

  it("every table read this way holds the rows the owner's own read holds with the parts on", async () => {
    // Rows a select policy hides beyond the role: the "No fixed site" link and uploads others started.
    const { rows: hidden } = await db.query<{ id: string }>(
      "select private.placeholder_site_for($1, $2)::text as id",
      [owner.orgId, seed.marina.clientId],
    );
    await raw(
      `insert into public.contract_sites (organisation_id, contract_id, site_id, is_placeholder)
       values ($1, $2, $3, true) on conflict do nothing`,
      [owner.orgId, seed.marina.contractId, hidden[0]!.id],
    );
    for (const table of ["bank_verification_uploads", "cost_evidence_uploads"]) {
      for (const by of [owner.id, finance.id]) {
        const id = randomUUID();
        await raw(
          `insert into public.${table} (id, organisation_id, uploaded_by, file_ext, storage_path)
           values ($1, $2, $3, 'pdf', $4)`,
          [id, owner.orgId, by, `${owner.orgId}/${id}.pdf`],
        );
      }
    }
    const everything = (on: boolean) =>
      raw(
        `update public.organisations set billing_enabled = $2, projects_enabled = $2, revenue_enabled = $2,
           costs_enabled = $2, stores_enabled = $2 where id = $1`,
        [owner.orgId, on],
      );
    await clearLimits();
    await everything(false);
    const mine = await owner.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "company",
      p_with_files: false,
    });
    expect(mine.error).toBeNull();
    const listed = await owner.client.rpc("data_export_off_tables", {
      p_export_id: mine.data!,
      p_kind: "company",
    });
    const tables = (listed.data ?? []).map((t) => t.table_name);
    expect(tables).toEqual(
      expect.arrayContaining([
        "contract_sites",
        "bank_verification_uploads",
        "cost_evidence_uploads",
        "invoices",
        "project_tasks",
        "stock_movements",
      ]),
    );
    const read = new Map<string, number>();
    for (const table of tables) {
      const r = await owner.client.rpc("data_export_rows", {
        p_export_id: mine.data!,
        p_kind: "company",
        p_table: table,
      });
      expect(r.error, table).toBeNull();
      read.set(table, r.data!.length);
    }
    await everything(true);
    const direct = new Map<string, number>();
    for (const table of tables) {
      const r = await owner.client
        .from(table as "clients")
        .select("organisation_id", { count: "exact", head: true })
        .eq("organisation_id", owner.orgId);
      expect(r.error, table).toBeNull();
      direct.set(table, r.count!);
    }
    expect(Object.fromEntries(read)).toEqual(Object.fromEntries(direct));
    expect(read.get("contract_sites")).toBe(3);
    expect(read.get("bank_verification_uploads")).toBe(1);
    expect(read.get("cost_evidence_uploads")).toBe(1);
  }, 120_000);

  it("a person's copy holds their project task with Projects off, and answers the request", async () => {
    const request = randomUUID();
    await raw(
      "insert into public.worker_data_requests (id, organisation_id, worker_id, requested_by, status) values ($1, $2, $3, $4, 'open')",
      [request, owner.orgId, worker, owner.id],
    );
    await parts(owner.orgId, true, false);
    const statusOf = async () =>
      (
        await db.query<{ status: string }>(
          "select status from public.worker_data_requests where id = $1",
          [request],
        )
      ).rows[0]!.status;
    const copy = async (client: Client) => {
      await clearLimits();
      const plan = await runMutation(
        ctxOf(hr, "hr", accessFromRole("hr", undefined, off("company", "projects"))),
        workerExportSpec,
        { workerId: worker },
      );
      const out = collector();
      const result = await writeWorkerExport(
        { supabase: client, admin, organisationId: owner.orgId, madeBy: "Tunde", plan },
        out.sink,
      );
      return { result, files: unzip(out.bytes()) };
    };
    // A read that fails leaves the copy incomplete and the request open.
    const failing = new Proxy(hr.client, {
      get(target, key, receiver) {
        if (key !== "rpc") return Reflect.get(target, key, receiver) as unknown;
        return (name: string, args: object) =>
          name === "data_export_rows"
            ? Promise.resolve({ data: null, error: { code: "57014" } })
            : target.rpc(name as never, args as never);
      },
    });
    const bad = await copy(failing);
    expect(bad.result.incomplete).toBe(true);
    expect(await statusOf()).toBe("open");

    const good = await copy(hr.client);
    expect(good.result.incomplete).toBe(false);
    const tasks = good.files.get("data/project_tasks-assignee-worker-id.csv")!.toString();
    expect(tasks).toContain("Clear the loading bay");
    expect(tasks.trim().split("\r\n")).toHaveLength(2);
    expect(await statusOf()).toBe("fulfilled");
    await parts(owner.orgId, true, true);
  });
});

describe("two connections", () => {
  async function waitingOnLock(text: string): Promise<boolean> {
    for (let i = 0; i < 100; i += 1) {
      await sleep(100);
      const { rows } = await db.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query ilike $1`,
        [`%${text}%`],
      );
      if (rows[0]!.n > 0) return true;
    }
    return false;
  }

  /** `first` runs and stays open; `second` waits for it, then finishes as it must. */
  async function race(
    first: (c: pg.Client) => Promise<unknown>,
    second: { text: string; run: (c: pg.Client) => Promise<unknown> },
  ): Promise<{ code?: string }> {
    const a = await pgClient();
    const b = await pgClient();
    try {
      await first(a);
      const later = second.run(b).then(
        () => ({}),
        (error: { code?: string }) => error,
      );
      expect(await waitingOnLock(second.text)).toBe(true);
      await a.query("commit");
      return await later;
    } finally {
      await a.query("rollback").catch(() => undefined);
      await b.query("rollback").catch(() => undefined);
      await a.end();
      await b.end();
    }
  }

  const switchOff = async (c: pg.Client) => {
    await asUser(c, owner);
    const { rows } = await c.query<{ w: { digest: string } }>(
      "select public.billing_waiting($1) as w",
      [owner.orgId],
    );
    await c.query("select public.set_company_sections($1, false, true, $2)", [
      owner.orgId,
      rows[0]!.w.digest,
    ]);
  };
  const SWITCH = "set_company_sections($1, false, true";

  const post = async (c: pg.Client) => {
    const { rows } = await c.query<{ id: string; sha: string; terms: number }>(
      `select i.id::text, i.inputs_sha256 as sha,
         coalesce(c.billing_terms_days, cl.billing_terms_days, o.payment_terms_days) as terms
       from public.invoices i join public.contracts c on c.id = i.contract_id
       join public.clients cl on cl.id = i.client_id join public.organisations o on o.id = i.organisation_id
       where i.organisation_id = $1 and i.lifecycle = 'draft'`,
      [owner.orgId],
    );
    await c.query("begin");
    await c.query("select set_config('request.jwt.claims', '{\"role\":\"service_role\"}', true)");
    await c.query("set local role service_role");
    await c.query("select public.post_invoice($1, $2, $3, $4, $5, $6) as posting", [
      owner.orgId,
      finance.id,
      rows[0]!.id,
      TODAY,
      rows[0]!.sha,
      rows[0]!.terms,
    ]);
  };
  const reverse = async (c: pg.Client) => {
    await asUser(c, finance);
    await c.query("select public.reverse_allocation($1, $2, 'Paid by mistake') as reversing", [
      owner.orgId,
      paidAllocation,
    ]);
  };
  const isOn = async () =>
    (
      await db.query<{ on: boolean }>(
        'select billing_enabled as "on" from public.organisations where id = $1',
        [owner.orgId],
      )
    ).rows[0]!.on;

  it("the switch first: posting an invoice waits, then is refused", async () => {
    const r = await race(switchOff, { text: "as posting", run: post });
    expect(r.code).toBe("MLAR1");
    await parts(owner.orgId, true, true);
  });

  it("the switch first: reversing a payment waits, then is refused", async () => {
    const r = await race(switchOff, { text: "as reversing", run: reverse });
    expect(r.code).toBe("MLAR1");
    await parts(owner.orgId, true, true);
  });

  it("starting a contract: whichever is second is refused", async () => {
    // A contract ready to go live but for the switch: Marina's, put back to a draft.
    const contract = seed.marina.contractId;
    const draft = () =>
      raw(
        "update public.contracts set status = 'draft', go_live_date = null, end_date = null where id = $1",
        [contract],
      );
    const start = async (c: pg.Client) => {
      await c.query("begin");
      await c.query(
        "update public.contracts set status = 'active', go_live_date = current_date where id = $1 /* starting */",
        [contract],
      );
    };
    await draft();
    const late = await race(switchOff, { text: "/* starting */", run: start });
    expect(late.code).toBe("MLAR1");
    await parts(owner.orgId, true, true);
    const early = await race(start, { text: SWITCH, run: switchOff });
    expect(early.code).toBe("MLSW1");
    expect(await isOn()).toBe(true);
    await raw(
      "update public.contracts set status = 'ended', end_date = current_date where id = $1",
      [contract],
    );
  });

  it("reversing or posting first: the switch waits, then is refused for the unpaid invoice", async () => {
    const reversed = await race(reverse, { text: SWITCH, run: switchOff });
    expect(reversed.code).toBe("MLSW1");
    expect(await isOn()).toBe(true);
    // Marina's invoice is paid again, so only the invoice being posted can stop the switch.
    const { rows: again } = await db.query<{ payment: string; invoice: string; kobo: string }>(
      `select payment_id::text as payment, invoice_id::text as invoice, amount_kobo::text as kobo
       from public.payment_allocations where id = $1`,
      [paidAllocation],
    );
    const settled = await finance.client.rpc("allocate_payment", {
      p_organisation_id: owner.orgId,
      p_payment_id: again[0]!.payment,
      p_allocations: [
        {
          invoice_id: again[0]!.invoice,
          amount_kobo: again[0]!.kobo,
          wht_kobo: "0",
          vat_withheld_kobo: "0",
        },
      ],
      p_credit_kept_kobo: "0",
      p_reason: "Reversed for the test",
    });
    expect(settled.error).toBeNull();
    // Nothing else is in the way: the switch goes through when nobody is posting.
    await switchOff(db);
    await db.query("rollback");
    expect(await isOn()).toBe(true);
    const posted = await race(post, { text: SWITCH, run: switchOff });
    expect(posted.code).toBe("MLSW1");
    expect(await isOn()).toBe(true);
  });

  it("two returns at once from a client's site: the second counts the first (MLSKC)", async () => {
    await parts(owner.orgId, false, true);
    const { rows } = await db.query<{ out: number }>(
      `select (-sum(qty_milli) / 1000)::int as out from public.stock_movements
       where organisation_id = $1 and site_id = $2 and item_id = $3 and kind in ('issue', 'return')`,
      [owner.orgId, seed.marina.siteId, itemId],
    );
    expect(rows[0]!.out).toBe(4);
    const three = async (c: pg.Client) => {
      await c.query("begin");
      await c.query(
        `insert into public.stock_movements /* returning three */ (organisation_id, store_id, item_id, kind,
           qty_milli, value_kobo, unit_cost_kobo, movement_date, site_id, created_by)
         values ($1, $2, $3, 'return', 3000, 300000, 100000, current_date, $4, $5)`,
        [owner.orgId, storeId, itemId, seed.marina.siteId, ops.id],
      );
    };
    const second = await race(three, { text: "/* returning three */", run: three });
    expect(second.code).toBe("MLSKC");
    await parts(owner.orgId, true, true);
  });
});

describe("only days waiting for approval (re-review M1-a)", () => {
  it("the last contract ended: the days are counted as Ready to bill counts them, and the tick is needed", async () => {
    const co = await createTenantUser("csr-pending", "Sections Pending Org");
    const { coastline } = await seedGoldenUnbilled(co.orgId, { withPending: true });
    await raw("delete from public.work_units where organisation_id = $1", [co.orgId]);
    // Days that never bill as they stand: nothing worked, after the contract's end, no shift.
    for (const [day, minutes, shift] of [
      ["2026-10-27", 0, true],
      ["2026-11-02", 720, true],
      ["2026-10-26", 720, false],
    ] as const) {
      await raw(
        `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
           shift_assignment_id, shift_id, no_shift_punch_id, post_id, site_id, scheduled_minutes,
           worked_minutes, status)
         values ($1, gen_random_uuid(), gen_random_uuid(), $2, case when $3 then gen_random_uuid() end,
           case when $3 then gen_random_uuid() end, case when not $3 then gen_random_uuid() end, $4, $5, 720, $6, 'pending')`,
        [co.orgId, day, shift, coastline.nightPostId, coastline.siteId, minutes],
      );
    }
    await raw(
      "update public.contracts set status = 'ended', end_date = '2026-10-31' where organisation_id = $1",
      [co.orgId],
    );
    const inputs = await co.client.rpc("unbilled_inputs", {
      p_organisation_id: co.orgId,
      p_up_to: TODAY,
    });
    const pending = (inputs.data as { pending: { days: number }[] }).pending;
    expect(pending.map((p) => p.days)).toEqual([1]);

    const access = accessFromRole("owner");
    const shown = await loadBillingWaiting(co.client, co.orgId, access);
    expect(shown.items).toEqual([{ item: "pending_days", count: 1, kobo: null }]);
    expect(shown).toMatchObject({ workKobo: null, pendingKobo: "1500000" });
    expect(waitingLines(shown)).toEqual([
      "1 timesheet day waiting for approval on a client's post, about ₦15,000.00 before VAT (an estimate)",
    ]);

    const ctx = {
      supabase: co.client,
      userId: co.id,
      organisationId: co.orgId,
      role: "owner" as Role,
      access,
    };
    const save = (fields: Record<string, string>) =>
      runMutation(ctx, setSectionsSpec, { projects: "on", confirmed: "yes", ...fields });
    const seen = { waitingSeen: shown.digest, pendingKobo: shown.pendingKobo! };
    expect((await refused(() => save(seen))).message).toMatch(/tick to confirm/);
    expect(
      (await refused(() => save({ ...seen, waitingAccepted: "on", pendingKobo: "1" }))).message,
    ).toMatch(/has changed/);
    const direct = await co.client.rpc("set_company_sections", {
      p_organisation_id: co.orgId,
      p_billing_enabled: false,
      p_projects_enabled: true,
    });
    expect(direct.error?.code).toBe("MLSW2");
    await expect(save({ ...seen, waitingAccepted: "on" })).resolves.toMatchObject({
      changed: true,
    });
  }, 60_000);
});
