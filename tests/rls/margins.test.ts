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
 *   can't be executed by a signed-in role.
 * - `loadMargins` as the owner: each site's true margin is revenue − labour − costs − materials −
 *   overhead share.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { marginRow, partsFor } from "@/lib/revenue/margins";
import { runMutation } from "@/server/identity/mutate";
import { postCreditNoteSpec } from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadMargins, marginsSeen } from "@/server/revenue/margins";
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
) {
  await asReplica(async () => {
    const timesheetId = randomUUID();
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, $4, $5)`,
      [timesheetId, orgId, workerId, period.start, period.end],
    );
    const lineId = randomUUID();
    await db.query(
      `insert into public.timesheet_lines (
         id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
         worked_minutes, status
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [lineId, orgId, timesheetId, workerId, date, randomUUID(), siteId, minutes],
    );
    await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [lineId]);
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
    await runMutation(ctx, postCreditNoteSpec, {
      invoiceId: draft[0]!.id,
      reason: "Two days not worked at the estate",
      [`line_${line.id}`]: "on",
      [`amount_${line.id}`]: "100,000",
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
    });
    const two = rows.find((r) => r.siteId === siteTwo);
    expect(two).toMatchObject({ costKobo: null, reason: "few_workers" });
    // Never a worker id or minutes.
    for (const r of rows) {
      expect(Object.keys(r).sort()).toEqual(["bucket", "costKobo", "month", "reason", "siteId"]);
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
