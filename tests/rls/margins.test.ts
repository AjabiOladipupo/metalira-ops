/**
 * Slice 7.5, margin dashboards, against the real database (migration 20261210150000_margins):
 * - `revenue_lines`: a posted invoice's lines and a credit note line on one (negative), the
 *   site's net equal to 7.3's `overhead_basis` revenue; drafts left out; the credit note's number
 *   only to credit note readers (Finance yes, the operations manager no); paging by line_key; HR
 *   and another company refused (42501), a custom role hiding Invoices refused (MLAR1), 13 months
 *   refused (22023).
 * - `site_labour_totals`: for the operations manager, a site's labour total equals the sum of
 *   7.0's `labour_cost_lines` there when 3 or more workers' released pay makes it up; a site with
 *   2 workers is null (`few_workers`); a month with an open day is null (`estimate`); never per
 *   worker. Owner and Finance (no ops_manager pack) refused; the ungated copy of the labour rows
 *   can't be executed by a signed-in role, and its body is 7.0's with only the gate replaced
 *   (review L3).
 * - Review M1: a site where 3 workers have pay but one is more than half of it is null
 *   (`dominant`); a balanced one shows. Review M2: a correction run for one worker is left out
 *   and the total marked `partial`; a one-off run of 3 balanced workers there counts.
 * - Review L2 (deposits) is in tests/rls/deposits.test.ts: a deposit counts once in
 *   `revenue_lines`, inside the final invoice's gross, also after a credit note gives the
 *   deduction back.
 * - `loadMargins` as the owner: each site's true margin is revenue − labour − costs − materials −
 *   overhead share.
 * - 7.7 review L1: the October fixture's kinds of rows written through the database, each site's
 *   P&L to the kobo; review M1: stock and equipment issued to the office are overhead.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { marginRow, partsFor, sitePnl, summarise } from "@/lib/revenue/margins";
import { buildOverview } from "@/lib/revenue/overview";
import { runMutation } from "@/server/identity/mutate";
import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { saveItemSpec, saveStoreSpec, seedItemsSpec } from "@/server/materials/stock";
import { costCards, filterCostLines } from "@/lib/revenue/cost-dashboard";
import { loadCostFit, loadCostNames } from "@/server/revenue/cost-dashboard";
import { loadCostLines } from "@/server/revenue/costs";
import {
  loadMargins,
  loadPayStates,
  loadWaitingMonths,
  marginsSeen,
} from "@/server/revenue/margins";
import { accessFromRole } from "@/lib/access";
import type { Database } from "@/types/db";

import { releasedRun } from "./helpers/payout-matches";
import { seedGoldenUnbilled } from "./helpers/unbilled";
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

type Role = Database["public"]["Enums"]["membership_role"];
type RevenueLine = Database["public"]["Functions"]["revenue_lines"]["Returns"][number];
type LabourLine = Database["public"]["Functions"]["labour_cost_lines"]["Returns"][number];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function asReplica(work: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await work();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function addSite(orgId: string, name: string): Promise<string> {
  const id = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, 'client', $4)`,
      [id, orgId, randomUUID(), name],
    );
  });
  return id;
}

/** One approved day (inserted pending, then approved: the posted-period freeze always fires). */
async function addDay(
  orgId: string,
  workerId: string,
  period: { start: string; end: string },
  date: string,
  siteId: string,
  minutes: number,
  status: "approved" | "pending" = "approved",
) {
  await asReplica(async () => {
    // One timesheet a worker and period (timesheets_worker_period_key): reused for more days.
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5)
       on conflict (organisation_id, worker_id, period_start) do nothing`,
      [randomUUID(), orgId, workerId, period.start, period.end],
    );
    const { rows: sheet } = await db.query<{ id: string }>(
      `select id::text from public.timesheets
       where organisation_id = $1 and worker_id = $2 and period_start = $3`,
      [orgId, workerId, period.start],
    );
    const timesheetId = sheet[0]!.id;
    const lineId = randomUUID();
    await db.query(
      `insert into public.timesheet_lines (
         id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
         worked_minutes, status
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [lineId, orgId, timesheetId, workerId, date, randomUUID(), siteId, minutes],
    );
    if (status === "approved") {
      await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [
        lineId,
      ]);
    }
  });
}

async function makeCustomRole(owner: TenantUser, packs: Role[], areas: string[], label: string) {
  const made = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: `Margins ${label}`,
    p_packs: packs,
    p_areas: areas,
  });
  expect(made.error).toBeNull();
  const user = await createTestUser(`margins-${label}`);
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

const OCT = { start: "2026-09-20", end: "2026-10-19" };

/**
 * A copy of a released run as a released off-cycle run of `reason`, holding only `workerIds`'
 * payslips (same pay): a correction or one-off run as 7.0 reads it, written with the triggers off.
 */
async function offCycleCopy(
  runId: string,
  workerIds: string[],
  reason: "correction" | "one_off",
): Promise<string> {
  const id = randomUUID();
  // Always triggers refuse a released run written directly, so they are off for the copy and put
  // back exactly as they were in the same transaction (as tests/rls/pay-estimate-sources.test.ts).
  const guarded = ["public.payroll_runs", "public.payslips"];
  const triggers = `select tgrelid::regclass::text as t, tgname, tgenabled
    from pg_trigger where not tgisinternal and tgrelid = any($1::regclass[]) order by 1, 2`;
  const enable: Record<string, string> = {
    A: "enable always",
    O: "enable",
    R: "enable replica",
    D: "disable",
  };
  await asReplica(async () => {
    const before = (
      await db.query<{ t: string; tgname: string; tgenabled: string }>(triggers, [guarded])
    ).rows;
    for (const t of guarded) await db.query(`alter table ${t} disable trigger user`);
    await db.query(
      `insert into public.payroll_runs
       select (jsonb_populate_record(null::public.payroll_runs, to_jsonb(r) || jsonb_build_object(
         'id', $2::uuid, 'kind', 'off_cycle', 'off_cycle_reason', $3::text,
         'off_cycle_note', 'Margins test correction'))).*
       from public.payroll_runs r where r.id = $1`,
      [runId, id, reason],
    );
    const { rowCount } = await db.query(
      `insert into public.payslips
       select (jsonb_populate_record(null::public.payslips, to_jsonb(p) || jsonb_build_object(
         'id', gen_random_uuid(), 'run_id', $2::uuid))).*
       from public.payslips p where p.run_id = $1 and p.worker_id = any($3::uuid[])`,
      [runId, id, workerIds],
    );
    expect(rowCount).toBe(workerIds.length);
    for (const r of before) {
      await db.query(`alter table ${r.t} ${enable[r.tgenabled]} trigger "${r.tgname}"`);
    }
    expect((await db.query(triggers, [guarded])).rows).toEqual(before);
  });
  return id;
}

type TotalRow = {
  month: string;
  bucket: string;
  siteId: string | null;
  costKobo: string | null;
  reason: string | null;
  partial: boolean;
};
const NOV = { start: "2026-10-20", end: "2026-11-19" };

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("revenue_lines", () => {
  let books: TenantUser;
  let fin: TestUser;
  let ops: TestUser;
  let siteId = "";
  let invoicedAtSite = 0n;

  const read = (client: Client, orgId: string, from = "2026-10-01", to = "2026-10-31") =>
    client.rpc("revenue_lines", { p_organisation_id: orgId, p_from: from, p_to: to });

  beforeAll(async () => {
    books = await createTenantUser("margins-books", "Margins Revenue Org");
    fin = await createTestUser("margins-books-fin");
    ops = await createTestUser("margins-books-ops");
    await addMember(fin, "finance", books.orgId);
    await addMember(ops, "ops_manager", books.orgId);
    const ctx = {
      supabase: fin.client,
      userId: fin.id,
      organisationId: books.orgId,
      role: "finance" as Role,
    };
    const seed = await seedGoldenUnbilled(books.orgId, { forPosting: { ownerId: books.id } });
    const { rows: today } = await db.query<{ d: string }>(
      "select private.org_today($1)::text as d",
      [books.orgId],
    );
    await runMutation(ctx, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.greenfield.clientId,
    });
    const { rows: draft } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [books.orgId, seed.greenfield.contractId],
    );
    await runMutation(ctx, postInvoiceSpec, {
      invoiceId: draft[0]!.id,
      expectedSha: draft[0]!.sha,
      issueDate: today[0]!.d,
    });
    const { rows: lines } = await db.query<{ id: string; site: string; amount: string }>(
      `select id::text, site_id::text as site, amount_kobo::text as amount
       from public.invoice_lines where organisation_id = $1 and invoice_id = $2
       order by position`,
      [books.orgId, draft[0]!.id],
    );
    const line = lines[0]!;
    siteId = line.site;
    invoicedAtSite = lines
      .filter((l) => l.site === line.site)
      .reduce((sum, l) => sum + BigInt(l.amount), 0n);
    const note = {
      invoiceId: draft[0]!.id,
      reason: "Two days not worked at the estate",
      [`line_${line.id}`]: "on",
      [`amount_${line.id}`]: "100,000",
    };
    const preview = await previewPostCreditNote(ctx, postCreditNoteSchema.parse(note));
    await runMutation(ctx, postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
  }, 240_000);

  it("gives Finance the posted lines and the credit note (negative), matching overhead_basis", async () => {
    const { data, error } = await read(fin.client, books.orgId);
    expect(error).toBeNull();
    const rows = (data ?? []) as RevenueLine[];
    const atSite = rows.filter((r) => r.site_id === siteId);
    expect(atSite.reduce((s, r) => s + BigInt(r.amount_kobo), 0n)).toBe(
      invoicedAtSite - 10_000_000n,
    );
    const note = rows.filter((r) => r.source === "credit_note");
    expect(note).toHaveLength(1);
    expect(BigInt(note[0]!.amount_kobo)).toBe(-10_000_000n);
    expect(note[0]!.credit_note_number).toMatch(/\S/);
    expect(rows.every((r) => r.month === "2026-10-01" && r.currency === "NGN")).toBe(true);
    const basis = await books.client.rpc("overhead_basis", {
      p_organisation_id: books.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    const site = (basis.data as { rows: { siteId: string; revenueKobo: string }[] }).rows.find(
      (r) => r.siteId === siteId,
    );
    expect(BigInt(site!.revenueKobo)).toBe(invoicedAtSite - 10_000_000n);
  });

  it("counts the credit for the ops manager but hides the credit note's number", async () => {
    const { data, error } = await read(ops.client, books.orgId);
    expect(error).toBeNull();
    const note = ((data ?? []) as RevenueLine[]).filter((r) => r.source === "credit_note");
    expect(note).toHaveLength(1);
    expect(BigInt(note[0]!.amount_kobo)).toBe(-10_000_000n);
    expect(note[0]!.credit_note_number).toBeNull();
    expect(note[0]!.credit_note_id).toBeNull();
  });

  it("pages by line_key without losing or repeating a row", async () => {
    const whole = ((await read(fin.client, books.orgId)).data ?? []) as RevenueLine[];
    const paged: RevenueLine[] = [];
    let after: string | undefined;
    for (;;) {
      const { data, error } = await fin.client.rpc("revenue_lines", {
        p_organisation_id: books.orgId,
        p_from: "2026-10-01",
        p_to: "2026-10-31",
        p_limit: 1,
        ...(after ? { p_after: after } : {}),
      });
      expect(error).toBeNull();
      const page = (data ?? []) as RevenueLine[];
      if (page.length === 0) break;
      paged.push(...page);
      after = page[page.length - 1]!.line_key;
    }
    expect(paged.map((r) => r.line_key)).toEqual(whole.map((r) => r.line_key));
  });

  it("refuses HR, another company, a role hiding Invoices and 13 months", async () => {
    const hr = await createTestUser("margins-books-hr");
    await addMember(hr, "hr", books.orgId);
    expect((await read(hr.client, books.orgId)).error?.code).toBe(DENIED);
    const other = await createTenantUser("margins-other", "Margins Other Org");
    expect((await read(other.client, books.orgId)).error?.code).toBe(DENIED);
    const noInvoices = await makeCustomRole(
      books,
      ["finance"],
      ["clients", "collections", "revenue", "costs"],
      "noinv",
    );
    expect((await read(noInvoices.client, books.orgId)).error?.code).toBe("MLAR1");
    expect((await read(fin.client, books.orgId, "2026-01-01", "2027-01-01")).error?.code).toBe(
      "22023",
    );
  });
});

describe("site_labour_totals", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let ops: TestUser;
  let siteOne = "";
  let siteTwo = "";

  const totals = (client: Client, from = "2026-10-01", to = "2026-10-31") =>
    client.rpc("site_labour_totals", { p_organisation_id: owner.orgId, p_from: from, p_to: to });

  beforeAll(async () => {
    owner = await createTenantUser("margins-labour", "Margins Labour Org");
    finance = await createTestUser("margins-labour-fin");
    ops = await createTestUser("margins-labour-ops");
    await addMember(finance, "finance", owner.orgId);
    await addMember(ops, "ops_manager", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 4 });
    const [w1, w2, w3, w4] = run.workers.map((w) => w.workerId);
    siteOne = await addSite(owner.orgId, "Margins Site One");
    siteTwo = await addSite(owner.orgId, "Margins Site Two");
    // Three workers at site one; workers 3 and 4 at site two (two people).
    for (const w of [w1!, w2!, w3!]) {
      await addDay(owner.orgId, w, OCT, "2026-10-05", siteOne, 480);
    }
    await addDay(owner.orgId, w3!, OCT, "2026-10-06", siteTwo, 480);
    await addDay(owner.orgId, w4!, OCT, "2026-10-06", siteTwo, 480);
    // An open day in November (next period): an estimate.
    await addDay(owner.orgId, w1!, NOV, "2026-11-05", siteOne, 480);
  }, 240_000);

  it("gives a site's total of 3 or more workers, equal to labour_cost_lines there", async () => {
    const lines = await finance.client.rpc("labour_cost_lines", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(lines.error).toBeNull();
    const atOne = ((lines.data ?? []) as LabourLine[]).filter(
      (l) => l.basis === "actual" && l.site_id === siteOne,
    );
    expect(new Set(atOne.map((l) => l.worker_id)).size).toBe(3);
    const want = atOne.reduce((s, l) => s + BigInt(l.cost_kobo), 0n);

    const { data, error } = await totals(ops.client);
    expect(error).toBeNull();
    const rows = (
      data as {
        rows: {
          month: string;
          bucket: string;
          siteId: string | null;
          costKobo: string | null;
          reason: string | null;
        }[];
      }
    ).rows;
    const one = rows.find((r) => r.siteId === siteOne);
    expect(one).toEqual({
      month: "2026-10-01",
      bucket: "site",
      siteId: siteOne,
      costKobo: want.toString(),
      reason: null,
      partial: false,
    });
    const two = rows.find((r) => r.siteId === siteTwo);
    expect(two).toMatchObject({ costKobo: null, reason: "few_workers" });
    // Never a worker id or minutes.
    for (const r of rows) {
      expect(Object.keys(r).sort()).toEqual([
        "bucket",
        "costKobo",
        "month",
        "partial",
        "reason",
        "siteId",
      ]);
    }
  });

  it("shows nothing for a month with a day still an estimate", async () => {
    const { data, error } = await totals(ops.client, "2026-11-01", "2026-11-30");
    expect(error).toBeNull();
    const one = (
      data as { rows: { siteId: string | null; costKobo: string | null; reason: string | null }[] }
    ).rows.find((r) => r.siteId === siteOne);
    expect(one).toMatchObject({ costKobo: null, reason: "estimate" });
  });

  it("knows a released month still has days waiting, for roles that read timesheets (13.4 M1)", async () => {
    const month = "2026-10-01";
    const waiting = (client: Client, role: Role) =>
      loadWaitingMonths(client, owner.orgId, [month], accessFromRole(role));
    expect(await waiting(owner.client, "owner")).toEqual(new Set());
    const { rows } = await db.query<{ w: string }>(
      `select worker_id::text as w from public.timesheet_lines
       where organisation_id = $1 and site_id = $2 limit 1`,
      [owner.orgId, siteOne],
    );
    // The 20th to 19th cycle: October's run is released to the 19th, the 25th is November's.
    await addDay(owner.orgId, rows[0]!.w, NOV, "2026-10-25", siteOne, 480, "pending");
    expect(await waiting(owner.client, "owner")).toEqual(new Set([month]));
    expect(await waiting(ops.client, "ops_manager")).toEqual(new Set([month]));
    // Finance can't read the company's timesheets: unknown, never "no".
    expect(await waiting(finance.client, "finance")).toBeNull();

    const access = accessFromRole("owner");
    const result = await loadMargins(
      owner.client,
      owner.orgId,
      { from: month, to: month },
      marginsSeen(access),
    );
    // Nothing recorded for October is an estimate: only the waiting day says it isn't final.
    expect(result.parts.some((p) => p.measure === "labour" && !p.estimate)).toBe(true);
    expect(result.parts.some((p) => p.estimate)).toBe(false);
    const pay = await loadPayStates(owner.client, owner.orgId, result, access, "2026-12-01");
    const o = buildOverview({
      parts: result.parts,
      hidden: result.hidden,
      months: [month],
      month,
      view: "site",
      filter: { siteId: null, clientId: null },
      pay,
    });
    expect(o.pay).toMatchObject({ time: "ended", waiting: "yes" });
    expect(o.total.leftOver.estimate).toBe(true);
    expect(o.trend[0]!.leftOver.estimate).toBe(true);
    expect(o.margins.total.trueMargin.estimate).toBe(true);
  });

  it("refuses the owner and Finance (they read labour_cost_lines), and other companies", async () => {
    expect((await totals(owner.client)).error?.code).toBe(DENIED);
    expect((await totals(finance.client)).error?.code).toBe(DENIED);
    const other = await createTenantUser("margins-labour-other", "Margins Labour Other Org");
    expect((await totals(other.client)).error?.code).toBe(DENIED);
  });

  it("never lets a signed-in role run the ungated labour rows", async () => {
    await db.query("begin");
    try {
      await db.query("set local role authenticated");
      await expect(
        db.query(
          "select * from private.labour_cost_rows_all($1, date '2026-10-01', date '2026-10-31', null, null)",
          [owner.orgId],
        ),
      ).rejects.toMatchObject({ code: DENIED });
    } finally {
      await db.query("rollback");
    }
  });

  it("keeps the ungated copy equal to 7.0's labour rows with only the gate replaced (review L3)", async () => {
    // As the migration makes it: a later redefinition of private.labour_cost_lines without
    // remaking the copy fails here.
    const { rows } = await db.query<{ copy: string; want: string; gated: boolean }>(
      `select md5(c.prosrc) as copy,
         md5(replace(o.prosrc, 'perform private.require_payroll_reader(p_organisation_id);',
           '-- No gate: only private.site_labour_totals (slice 7.5) calls this, after its own.')) as want,
         position('require_payroll_reader' in c.prosrc) > 0 as gated
       from pg_proc c, pg_proc o
       where c.oid = 'private.labour_cost_rows_all(uuid, date, date, text, integer)'::regprocedure
         and o.oid = 'private.labour_cost_lines(uuid, date, date, text, integer)'::regprocedure`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.gated).toBe(false);
    expect(rows[0]!.copy).toBe(rows[0]!.want);
  });

  it("keeps each site's true margin equal to its parts for the owner", async () => {
    const seen = marginsSeen(accessFromRole("owner"));
    const result = await loadMargins(
      owner.client,
      owner.orgId,
      { from: "2026-10-01", to: "2026-10-01" },
      seen,
    );
    for (const site of [siteOne, siteTwo]) {
      const row = marginRow(
        site,
        partsFor(result.parts, "site", site, "2026-10-01"),
        result.hidden,
      );
      const f = row.figures;
      expect(row.trueMargin.kobo).toBe(
        f.revenue.kobo! - f.labour.kobo! - f.costs.kobo! - f.materials.kobo! - f.overhead.kobo!,
      );
      expect(f.labour.kobo! > 0n).toBe(true);
    }
  });

  it("gives the ops manager site one's labour total and site two's as not shown", async () => {
    const seen = marginsSeen(accessFromRole("ops_manager"));
    expect(seen.labour).toBe("totals");
    const result = await loadMargins(
      ops.client,
      owner.orgId,
      { from: "2026-10-01", to: "2026-10-01" },
      seen,
    );
    const labourAt = (site: string) =>
      marginRow(site, partsFor(result.parts, "site", site, "2026-10-01"), result.hidden).figures
        .labour;
    expect(labourAt(siteOne).kobo).not.toBeNull();
    expect(labourAt(siteTwo).kobo).toBeNull();
  });
});

describe("who there was to pay in a month (13.4 re-check N1)", () => {
  it("asks only for people employed and paid here then, as far as the reader may see", async () => {
    const owner = await createTenantUser("margins-paid", "Margins Paid Here Org");
    const finance = await createTestUser("margins-paid-fin");
    const ops = await createTestUser("margins-paid-ops");
    await addMember(finance, "finance", owner.orgId);
    await addMember(ops, "ops_manager", owner.orgId);
    const { data: hired, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: "MG-1",
        first_name: "Musa",
        last_name: "Bello",
        employment_type: "permanent",
        start_date: "2026-10-05",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const months = ["2026-09-01", "2026-10-01"];
    // Both months billed something and hold no wages.
    const parts = months.map((month) => ({ month, measure: "revenue" })) as never;
    const noWages = async (user: TestUser | TenantUser, role: Role, unpriced: never[] = []) => {
      const access = accessFromRole(role);
      const pay = await loadPayStates(
        user.client,
        owner.orgId,
        { months, seen: marginsSeen(access), parts, unpriced },
        access,
        "2026-12-01",
      );
      return months.map((m) => [pay.get(m)!.noWages, pay.get(m)!.unpriced]);
    };
    const odd = [
      { workerId: hired!.id, periodStart: "2026-09-20", months: ["2026-10-01"] },
    ] as never[];
    // September is before the first hire.
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [ops, "ops_manager"],
    ] as const) {
      expect(await noWages(user, role), role).toEqual([
        [false, 0],
        [true, 0],
      ]);
    }
    expect(await noWages(owner, "owner", odd)).toEqual([
      [false, 0],
      [true, 1],
    ]);

    await asReplica(async () => {
      await db.query(
        `insert into public.worker_pay_exclusions
           (organisation_id, worker_id, version, excluded, effective_from, reason, created_by)
         values ($1, $2, 1, true, '2026-09-20', 'Paid by the parent company', $3)`,
        [owner.orgId, hired!.id, owner.id],
      );
    });
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
    ] as const) {
      expect(await noWages(user, role, odd), role).toEqual([
        [false, 0],
        [false, 0],
      ]);
    }
    // The operations manager can't read who is paid outside, so October stays an estimate.
    expect(await noWages(ops, "ops_manager")).toEqual([
      [false, 0],
      [true, 0],
    ]);
  }, 60_000);
});

describe("one person's pay never shows through a total (review M1, M2)", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let ops: TestUser;
  let runId = "";
  let workers: string[] = [];
  let balanced = "";
  let dominant = "";
  let other = "";

  const totals = async () => {
    const { data, error } = await ops.client.rpc("site_labour_totals", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(error).toBeNull();
    return (data as { rows: TotalRow[] }).rows;
  };
  const lines = async () => {
    const { data, error } = await finance.client.rpc("labour_cost_lines", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(error).toBeNull();
    return ((data ?? []) as LabourLine[]).filter((l) => l.basis === "actual");
  };

  beforeAll(async () => {
    owner = await createTenantUser("margins-share", "Margins Share Org");
    finance = await createTestUser("margins-share-fin");
    ops = await createTestUser("margins-share-ops");
    await addMember(finance, "finance", owner.orgId);
    await addMember(ops, "ops_manager", owner.orgId);
    const run = await releasedRun(admin, owner, finance, { count: 6 });
    runId = run.runId;
    workers = run.workers.map((w) => w.workerId);
    const [w1, w2, w3, w4, w5, w6] = workers as [string, string, string, string, string, string];
    balanced = await addSite(owner.orgId, "Margins Balanced Site");
    dominant = await addSite(owner.orgId, "Margins Dominant Site");
    other = await addSite(owner.orgId, "Margins Other Site");
    // Balanced: three workers, a full day each, nowhere else.
    for (const w of [w1, w2, w3]) await addDay(owner.orgId, w, OCT, "2026-10-05", balanced, 480);
    // Dominant: worker 4 a full day there only; workers 5 and 6 a full day elsewhere and 30
    // minutes there, so 3 workers have pay there but one carries almost all of it.
    await addDay(owner.orgId, w4, OCT, "2026-10-07", dominant, 480);
    for (const w of [w5, w6]) {
      await addDay(owner.orgId, w, OCT, "2026-10-07", other, 480);
      await addDay(owner.orgId, w, OCT, "2026-10-08", dominant, 30);
    }
  }, 240_000);

  it("hides a total one worker is more than half of, though 3 workers have pay there", async () => {
    const at = (await lines()).filter((l) => l.site_id === dominant);
    const byWorker = new Map<string, bigint>();
    for (const l of at) {
      byWorker.set(l.worker_id, (byWorker.get(l.worker_id) ?? 0n) + BigInt(l.cost_kobo));
    }
    const costs = [...byWorker.values()];
    expect(costs.filter((k) => k > 0n)).toHaveLength(3);
    const total = costs.reduce((a, k) => a + k, 0n);
    expect(costs.some((k) => k * 2n > total)).toBe(true);
    const row = (await totals()).find((r) => r.siteId === dominant);
    expect(row).toMatchObject({ costKobo: null, reason: "dominant", partial: false });
  });

  it("shows a balanced total, equal to the labour lines there", async () => {
    const want = (await lines())
      .filter((l) => l.site_id === balanced)
      .reduce((a, l) => a + BigInt(l.cost_kobo), 0n);
    const row = (await totals()).find((r) => r.siteId === balanced);
    expect(row).toEqual({
      month: "2026-10-01",
      bucket: "site",
      siteId: balanced,
      costKobo: want.toString(),
      reason: null,
      partial: false,
    });
  });

  it("leaves out a correction run for one worker and marks the total partial", async () => {
    const before = (await totals()).find((r) => r.siteId === balanced)!;
    const correction = await offCycleCopy(runId, [workers[0]!], "correction");
    // 7.0 counts the correction's pay at the site (Finance sees it)...
    const atSite = (await lines()).filter((l) => l.site_id === balanced);
    expect(atSite.some((l) => l.run_id === correction && BigInt(l.cost_kobo) > 0n)).toBe(true);
    // ...but the ops manager's total leaves it out, so no before-and-after difference shows it.
    const after = (await totals()).find((r) => r.siteId === balanced);
    expect(after).toMatchObject({ costKobo: before.costKobo, reason: null, partial: true });

    // The ops manager's margins carry the note, never ₦0 for the part left out.
    const result = await loadMargins(
      ops.client,
      owner.orgId,
      { from: "2026-10-01", to: "2026-10-01" },
      marginsSeen(accessFromRole("ops_manager")),
    );
    const part = result.parts.find((p) => p.ref.kind === "labour_total" && p.siteId === balanced);
    expect(part?.amountKobo).toBe(BigInt(before.costKobo!));
    expect(part?.ref).toMatchObject({ kind: "labour_total", partial: true });
  });

  it("stays hidden on the Money overview under every filter (slice 13.4)", async () => {
    const month = "2026-10-01";
    const seen = marginsSeen(accessFromRole("ops_manager"));
    const result = await loadMargins(ops.client, owner.orgId, { from: month, to: month }, seen);
    const clientId = result.names.sites.get(dominant)?.clientId ?? null;
    expect(clientId).not.toBeNull();
    const at = (siteId: string | null, client: string | null) =>
      buildOverview({
        parts: result.parts,
        hidden: result.hidden,
        months: [month],
        month,
        view: "site",
        filter: { siteId, clientId: client },
        pay: new Map(),
      });
    // No filter, its client, itself, both: the wages and every sum they feed stop.
    for (const o of [
      at(null, null),
      at(null, clientId),
      at(dominant, null),
      at(dominant, clientId),
    ]) {
      for (const row of [o.total, ...o.trend, ...o.rows.filter((r) => r.key === dominant)]) {
        expect(row.wages.kobo).toBeNull();
        expect(row.leftOver.kobo).toBeNull();
        expect(row.beforeOverheads.kobo).toBeNull();
      }
    }
    // A site whose total may be shown still shows it, filtered or not.
    expect(at(balanced, null).total.wages.kobo).not.toBeNull();
  });

  it("counts a one-off run of 3 balanced workers there, still marked partial", async () => {
    const oneOff = await offCycleCopy(runId, workers.slice(0, 3), "one_off");
    const atSite = (await lines()).filter((l) => l.site_id === balanced);
    const { rows: corrections } = await db.query<{ id: string }>(
      `select id::text from public.payroll_runs
       where organisation_id = $1 and off_cycle_reason = 'correction'`,
      [owner.orgId],
    );
    const leftOut = new Set(corrections.map((r) => r.id));
    expect(atSite.some((l) => l.run_id === oneOff)).toBe(true);
    const want = atSite
      .filter((l) => !leftOut.has(l.run_id ?? ""))
      .reduce((a, l) => a + BigInt(l.cost_kobo), 0n);
    const row = (await totals()).find((r) => r.siteId === balanced);
    expect(row).toMatchObject({ costKobo: want.toString(), reason: null, partial: true });
  });
});

/**
 * 7.7 review L1: the October fixture's kinds of rows (fixtures/revenue/site-pnl-2026-10.json),
 * written through the database's own functions, read back by `loadMargins` as the owner, and each
 * site's P&L checked to the kobo against figures worked out here from what was written: a posted
 * invoice and a credit note on it, released payslips with approved days at a client site and at
 * the office, a site cost and its reversal, stock issued to the site and returned, equipment issued
 * to another site (a 12-month spread), an overhead cost, and (7.7 review M1) stock and equipment
 * issued to the office, which are overhead, never a site's.
 */
describe("the October fixture against the database (7.7 review L1)", () => {
  const MONTH = "2026-10-01";
  let owner: TenantUser;
  let finance: TestUser;
  let siteA = "";
  let siteB = "";
  let office = "";
  let revenueAtA = 0n;
  let revenueAll = 0n;
  let labourAtA = 0n;
  let officePay = 0n;
  // ₦25,000.00 a scrubber spread evenly over 12 months from October: 2,083,333 a month, and the
  // 4 kobo left to the first 4 months, so October's line is 2,083,334.
  const SCRUBBER_OCTOBER = 2_083_334n;
  const SITE_COST = 4_500_000n;
  const OVERHEAD_COST = 6_000_001n;
  // Bleach bought at ₦1,500.00 a unit: 10 issued to site A, 2 returned, 1 issued to the office.
  const MATERIALS_AT_A = 1_500_000n - 300_000n;
  const BLEACH_AT_OFFICE = 150_000n;

  const ctxOf = (user: TestUser, role: Role) => ({
    supabase: user.client,
    userId: user.id,
    organisationId: owner.orgId,
    role,
  });

  async function move(
    args: Partial<Database["public"]["Functions"]["record_stock_movement"]["Args"]>,
  ) {
    const { data, error } = await owner.client.rpc("record_stock_movement", {
      p_organisation_id: owner.orgId,
      p_store_id: "",
      p_item_id: "",
      p_kind: "issue",
      p_qty_milli: "1000",
      p_movement_date: MONTH,
      ...args,
    });
    expect(error).toBeNull();
    return data as { id: string; value_kobo?: string; cost_entry_id?: string };
  }

  async function logCost(categoryId: string, amount: bigint, tag: "site" | "overhead") {
    const { data, error } = await owner.client.rpc("log_cost_entry", {
      p_organisation_id: owner.orgId,
      p_category_id: categoryId,
      p_amount_kobo: amount.toString(),
      p_entry_date: "2026-10-10",
      p_schedule: "one_off",
      p_tag_kind: tag,
      p_description: tag === "site" ? "Margins fixture supplies" : "Margins fixture rent",
      ...(tag === "site" ? { p_tag_id: siteA } : {}),
    });
    expect(error).toBeNull();
    return (data as { id: string }).id;
  }

  beforeAll(async () => {
    owner = await createTenantUser("margins-fixture", "Margins Fixture Org");
    finance = await createTestUser("margins-fixture-fin");
    await addMember(finance, "finance", owner.orgId);
    await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
      owner.orgId,
    ]);
    const { rows: offices } = await db.query<{ id: string }>(
      `select id::text from public.sites where organisation_id = $1 and kind = 'office' limit 1`,
      [owner.orgId],
    );
    office = offices[0]!.id;

    // Revenue: Greenfield's October invoice posted, then ₦100,000.00 credited on its first line.
    const ctx = ctxOf(finance, "finance");
    const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
    siteB = seed.marina.siteId;
    const { rows: today } = await db.query<{ d: string }>(
      "select private.org_today($1)::text as d",
      [owner.orgId],
    );
    await runMutation(ctx, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.greenfield.clientId,
    });
    const { rows: draft } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, seed.greenfield.contractId],
    );
    await runMutation(ctx, postInvoiceSpec, {
      invoiceId: draft[0]!.id,
      expectedSha: draft[0]!.sha,
      issueDate: today[0]!.d,
    });
    const { rows: lines } = await db.query<{ id: string; site: string | null; amount: string }>(
      `select id::text, site_id::text as site, amount_kobo::text as amount
       from public.invoice_lines where organisation_id = $1 and invoice_id = $2
       order by position`,
      [owner.orgId, draft[0]!.id],
    );
    const first = lines[0]!;
    siteA = first.site!;
    revenueAtA =
      lines.filter((l) => l.site === siteA).reduce((s, l) => s + BigInt(l.amount), 0n) -
      10_000_000n;
    revenueAll = lines.reduce((s, l) => s + BigInt(l.amount), 0n) - 10_000_000n;
    const note = {
      invoiceId: draft[0]!.id,
      reason: "Two days not worked at the estate",
      [`line_${first.id}`]: "on",
      [`amount_${first.id}`]: "100,000",
    };
    const preview = await previewPostCreditNote(ctx, postCreditNoteSchema.parse(note));
    await runMutation(ctx, postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });

    // Labour: October's released run; workers 1 and 2 worked only at site A, worker 3 only at the
    // office (overhead), all inside the run's period, so each payslip goes whole to one place.
    const run = await releasedRun(admin, owner, finance, { count: 3 });
    const [w1, w2, w3] = run.workers.map((w) => w.workerId) as [string, string, string];
    await addDay(owner.orgId, w1, OCT, "2026-10-05", siteA, 480);
    await addDay(owner.orgId, w2, OCT, "2026-10-06", siteA, 600);
    await addDay(owner.orgId, w3, OCT, "2026-10-07", office, 480);
    const { rows: slips } = await db.query<{ w: string; cost: string }>(
      `select worker_id::text as w, employer_cost_kobo::text as cost from public.payslips
       where run_id = $1`,
      [run.runId],
    );
    const cost = (w: string) => BigInt(slips.find((s) => s.w === w)!.cost);
    labourAtA = cost(w1) + cost(w2);
    officePay = cost(w3);
    expect(labourAtA > 0n && officePay > 0n).toBe(true);

    // Costs: a site cost, a second one and its reversal (net ₦0), and an overhead cost.
    const made = async (name: string, kind: "direct" | "overhead") => {
      const { data, error } = await owner.client.rpc("save_cost_category", {
        p_organisation_id: owner.orgId,
        p_name: name,
        p_kind: kind,
      });
      expect(error).toBeNull();
      return String((data as { id: string }).id);
    };
    const supplies = await made("Margins fixture supplies", "direct");
    const rent = await made("Margins fixture rent", "overhead");
    await logCost(supplies, SITE_COST, "site");
    const wrong = await logCost(supplies, 1_000_000n, "site");
    const reversed = await owner.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: wrong,
      p_reason: "Logged twice",
    });
    expect(reversed.error).toBeNull();
    await logCost(rent, OVERHEAD_COST, "overhead");

    // Stores: a store at the office; bleach issued to site A, some returned, one to the office;
    // a scrubber (equipment, to costs as a spread) to site B and one to the office.
    expect(
      (await owner.client.rpc("seed_cost_categories", { p_organisation_id: owner.orgId })).error,
    ).toBeNull();
    await runMutation(ctxOf(owner, "owner"), seedItemsSpec, {});
    const { data: items } = await owner.client
      .from("items")
      .select("id, name")
      .eq("organisation_id", owner.orgId);
    const bleach = items!.find((i) => i.name === "Bleach")!.id;
    const scrubber = items!.find((i) => i.name === "Floor scrubbers")!.id;
    const { data: cats } = await owner.client
      .from("cost_categories")
      .select("id, name")
      .eq("organisation_id", owner.orgId);
    await runMutation(ctxOf(owner, "owner"), saveItemSpec, {
      itemId: scrubber,
      categoryId: cats!.find((c) => c.name === "Cleaning equipment")!.id,
    });
    const store = (
      await runMutation(ctxOf(owner, "owner"), saveStoreSpec, {
        name: "Margins fixture store",
        siteId: office,
      })
    ).id;
    const at = { p_store_id: store };
    await move({
      ...at,
      p_item_id: bleach,
      p_kind: "purchase",
      p_qty_milli: "30000",
      p_total_kobo: "4500000",
    });
    expect(
      (
        await move({
          ...at,
          p_item_id: bleach,
          p_qty_milli: "10000",
          p_site_id: siteA,
          p_movement_date: "2026-10-03",
        })
      ).value_kobo,
    ).toBe("1500000");
    expect(
      (
        await move({
          ...at,
          p_item_id: bleach,
          p_qty_milli: "1000",
          p_site_id: office,
          p_movement_date: "2026-10-12",
        })
      ).value_kobo,
    ).toBe("150000");
    expect(
      (
        await move({
          ...at,
          p_item_id: bleach,
          p_kind: "return",
          p_qty_milli: "2000",
          p_site_id: siteA,
          p_movement_date: "2026-10-20",
        })
      ).value_kobo,
    ).toBe("300000");
    await move({
      ...at,
      p_item_id: scrubber,
      p_kind: "purchase",
      p_qty_milli: "2000",
      p_total_kobo: "50000000",
    });
    for (const site of [siteB, office]) {
      const issued = await move({
        ...at,
        p_item_id: scrubber,
        p_site_id: site,
        p_movement_date: "2026-10-07",
      });
      expect(issued.cost_entry_id).toBeTruthy();
    }
  }, 480_000);

  it("gives each site the P&L worked out from what was written, to the kobo", async () => {
    const seen = marginsSeen(accessFromRole("owner"));
    const result = await loadMargins(owner.client, owner.orgId, { from: MONTH, to: MONTH }, seen);
    expect(result.hidden.size).toBe(0);
    expect(result.unpricedWorkers).toBe(0);

    // The pool: the overhead cost, the office's pay, and the bleach and scrubber at the office.
    const pool = OVERHEAD_COST + officePay + BLEACH_AT_OFFICE + SCRUBBER_OCTOBER;
    // Shared by approved minutes over the client sites (owner question 2), by largest remainder
    // in site id order, worked out here from the basis read.
    const basis = await owner.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: MONTH,
      p_to: MONTH,
    });
    expect(basis.error).toBeNull();
    const bases = (basis.data as { rows: { siteId: string; approvedMinutes: number }[] }).rows
      .map((r) => ({ siteId: r.siteId, m: BigInt(r.approvedMinutes) }))
      .sort((a, b) => (a.siteId < b.siteId ? -1 : a.siteId > b.siteId ? 1 : 0));
    const minutes = bases.reduce((a, b) => a + b.m, 0n);
    expect(minutes > 0n).toBe(true);
    const floors = bases.map((b) => (pool * b.m) / minutes);
    const order = bases
      .map((b, i) => ({ r: (pool * b.m) % minutes, i }))
      .sort((x, y) => (x.r === y.r ? x.i - y.i : x.r > y.r ? -1 : 1));
    let left = pool - floors.reduce((a, x) => a + x, 0n);
    for (const { r, i } of order) {
      if (left === 0n || r === 0n) break;
      floors[i] = floors[i]! + 1n;
      left -= 1n;
    }
    const share = (site: string) => {
      const i = bases.findIndex((b) => b.siteId === site);
      return i < 0 ? 0n : floors[i]!;
    };

    const a = sitePnl(result.parts, siteA, MONTH, result.hidden);
    expect(a).toEqual({
      siteId: siteA,
      month: MONTH,
      revenueKobo: revenueAtA,
      labourKobo: labourAtA,
      costsKobo: SITE_COST,
      materialsKobo: MATERIALS_AT_A,
      overheadKobo: share(siteA),
      labourMarginKobo: revenueAtA - labourAtA,
      contributionMarginKobo: revenueAtA - labourAtA - SITE_COST - MATERIALS_AT_A,
      trueMarginKobo: revenueAtA - labourAtA - SITE_COST - MATERIALS_AT_A - share(siteA),
      estimate: false,
    });
    const b = sitePnl(result.parts, siteB, MONTH, result.hidden);
    expect(b.costsKobo).toBe(SCRUBBER_OCTOBER);
    expect(b.materialsKobo).toBe(0n);
    expect(b.labourKobo).toBe(0n);
    expect(b.overheadKobo).toBe(share(siteB));

    // The office has no row: its pay, stock and equipment are overhead (7.7 review M1).
    expect(result.parts.some((p) => p.siteId === office)).toBe(false);

    // The company's month adds up: everything written counts once.
    const company = marginRow(
      MONTH,
      result.parts.filter((p) => p.month === MONTH),
      result.hidden,
    );
    expect(company.figures.revenue.kobo).toBe(revenueAll);
    expect(company.figures.labour.kobo).toBe(labourAtA);
    expect(company.figures.costs.kobo).toBe(SITE_COST + SCRUBBER_OCTOBER);
    expect(company.figures.materials.kobo).toBe(MATERIALS_AT_A);
    expect(company.figures.overhead.kobo).toBe(pool);
    expect(company.trueMargin.kobo).toBe(
      revenueAll - labourAtA - SITE_COST - SCRUBBER_OCTOBER - MATERIALS_AT_A - pool,
    );
    const bySite = summarise(result.parts, "site", result.hidden);
    expect(bySite.reduce((s, r) => s + (r.trueMargin.kobo ?? 0n), 0n)).toBe(
      company.trueMargin.kobo,
    );
  });

  it("fits the Costs page to the Money overview, to the kobo (slice 13.12)", async () => {
    const access = accessFromRole("owner");
    const [{ lines }, names] = await Promise.all([
      loadCostLines(owner.client, owner.orgId, { from: MONTH, to: MONTH }),
      loadCostNames(owner.client, owner.orgId),
    ]);
    const at = (siteId: string | null) =>
      costCards(
        filterCostLines(lines, { siteId, categoryId: null, tag: null, rebillable: null }),
        names.sites,
      );
    const all = at(null);
    // The scrubber issued to the office is a cost logged there: an overhead, once.
    expect(all).toEqual({
      total: SITE_COST + OVERHEAD_COST + SCRUBBER_OCTOBER * 2n,
      direct: SITE_COST + SCRUBBER_OCTOBER,
      overheads: OVERHEAD_COST + SCRUBBER_OCTOBER,
      atOffices: SCRUBBER_OCTOBER,
    });
    const overviewOther = async (
      user: TestUser | TenantUser,
      who: typeof access,
      site?: string,
    ) => {
      const result = await loadMargins(
        user.client,
        owner.orgId,
        { from: MONTH, to: MONTH },
        marginsSeen(who),
      );
      return buildOverview({
        parts: result.parts,
        hidden: result.hidden,
        months: [MONTH],
        month: MONTH,
        view: "site",
        filter: { siteId: site ?? null, clientId: null },
        pay: new Map(),
      }).total.other.kobo;
    };
    const fit = async (user: TestUser | TenantUser, who: typeof access, siteId: string | null) => {
      const { lines: found } = await loadCostFit(user.client, owner.orgId, who, {
        month: MONTH,
        siteId,
        logged: at(siteId).total,
        thisMonth: "2026-12-01",
      });
      return Object.fromEntries((found ?? []).map((l) => [l.id, l.figure.kobo]));
    };

    const company = await fit(owner, access, null);
    expect(company).toEqual({
      logged: all.total,
      materials: MATERIALS_AT_A + BLEACH_AT_OFFICE,
      office_pay: officePay,
      other: all.total + MATERIALS_AT_A + BLEACH_AT_OFFICE + officePay,
    });
    expect(company.other).toBe(await overviewOther(owner, access));
    for (const site of [siteA, siteB]) {
      const f = await fit(owner, access, site);
      expect(f.logged).toBe(at(site).direct);
      expect(f.other).toBe(f.logged! + f.materials! + f.overhead_share!);
      expect(f.other).toBe(await overviewOther(owner, access, site));
    }

    // An admin sees no pay: neither it nor the sum that would give it away.
    const member = await createTestUser("margins-fixture-admin");
    await addMember(member, "admin", owner.orgId);
    const noPay = accessFromRole("admin");
    expect(await fit(member, noPay, null)).toEqual({
      logged: all.total,
      materials: MATERIALS_AT_A + BLEACH_AT_OFFICE,
      office_pay: null,
      other: null,
    });
    expect(await fit(member, noPay, siteA)).toMatchObject({ overhead_share: null, other: null });

    // Nor an operations manager here: one person's pay is the whole of the office's.
    const manager = await createTestUser("margins-fixture-ops");
    await addMember(manager, "ops_manager", owner.orgId);
    expect(await fit(manager, accessFromRole("ops_manager"), null)).toMatchObject({
      office_pay: null,
      other: null,
    });
  });
});
