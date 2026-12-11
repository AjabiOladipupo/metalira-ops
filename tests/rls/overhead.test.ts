/**
 * Slice 7.3, overhead allocation, against the real database (migration
 * 20261210130000_overhead_rules), through the server's own spec and read:
 * - Rules: owner, super admin and Finance add a version (set_overhead_rule); admin and the
 *   operations manager read; HR and another company read nothing and are refused (42501); a
 *   custom role hiding Revenue is refused with MLAR1 and reads nothing.
 * - Versions: whole months from this month on (MLOH3), a new version closes the one before, an
 *   unstarted one is replaced, a started one is kept as written even for the table owner (MLOH1),
 *   a category rule only on an active overhead category (MLOH2); every write audited.
 * - Shares: a month's overhead costs shared across client sites by approved hours (no rule for
 *   the month: the owner's default), largest remainder, office days never taking a share; a month
 *   with no basis keeps its pool unallocated; office pay "not shown" to roles that don't see pay.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { sumKobo } from "@/lib/money";
import { addMonths } from "@/lib/revenue/costs";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  postCreditNoteSchema,
  postCreditNoteSpec,
  previewPostCreditNote,
} from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadOverhead, setOverheadRuleSpec } from "@/server/revenue/overhead";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let overheadCategory = "";
let directCategory = "";
let siteA = "";
let siteB = "";

const thisMonth = `${lagosToday().slice(0, 7)}-01`;
const ym = (month: string) => month.slice(0, 7);

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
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

async function addSite(kind: "client" | "office", name: string): Promise<string> {
  const id = randomUUID();
  await asReplica(async () => {
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, kind, name)
       values ($1, $2, $3, $4, $5)`,
      [id, owner.orgId, kind === "client" ? randomUUID() : null, kind, name],
    );
  });
  return id;
}

/** One approved day: inserted pending, then approved (the posted-period freeze always fires). */
async function addDay(siteId: string, workerId: string, date: string, minutes: number) {
  await asReplica(async () => {
    const timesheetId = randomUUID();
    await db.query(
      `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
       values ($1, $2, $3, date '2026-09-20', date '2026-10-19')`,
      [timesheetId, owner.orgId, workerId],
    );
    const lineId = randomUUID();
    await db.query(
      `insert into public.timesheet_lines (
         id, organisation_id, timesheet_id, worker_id, work_date, no_shift_punch_id, site_id,
         worked_minutes, status
       ) values ($1, $2, $3, $4, $5, $6, $7, $8, 'pending')`,
      [lineId, owner.orgId, timesheetId, workerId, date, randomUUID(), siteId, minutes],
    );
    await db.query("update public.timesheet_lines set status = 'approved' where id = $1", [lineId]);
  });
}

async function logOverhead(amountKobo: string, entryDate: string) {
  const { error } = await owner.client.rpc("log_cost_entry", {
    p_organisation_id: owner.orgId,
    p_category_id: overheadCategory,
    p_amount_kobo: amountKobo,
    p_entry_date: entryDate,
    p_schedule: "one_off",
    p_tag_kind: "overhead",
    p_description: "Head office rent",
  });
  expect(error).toBeNull();
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("overhead-owner", "Overhead Org");
  other = await createTenantUser("overhead-other", "Overhead Other Org");
  finance = await createTestUser("overhead-fin");
  ops = await createTestUser("overhead-ops");
  hr = await createTestUser("overhead-hr");
  companyAdmin = await createTestUser("overhead-admin");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  for (const [name, kind] of [
    ["Head office rent", "overhead"],
    ["Site supplies", "direct"],
  ] as const) {
    const { data, error } = await owner.client.rpc("save_cost_category", {
      p_organisation_id: owner.orgId,
      p_name: name,
      p_kind: kind,
    });
    expect(error).toBeNull();
    const id = String((data as { id: string }).id);
    if (kind === "overhead") overheadCategory = id;
    else directCategory = id;
  }
  siteA = await addSite("client", "Apapa Warehouse 1");
  siteB = await addSite("client", "Ikeja Mall");
  const office = await addSite("office", "Lekki office");
  await addDay(siteA, randomUUID(), "2026-10-05", 600);
  await addDay(siteB, randomUUID(), "2026-10-06", 300);
  await addDay(office, randomUUID(), "2026-10-07", 480);
  await logOverhead("100001", "2026-10-15");
  await logOverhead("50000", "2026-11-15");
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("overhead rules", () => {
  it("lets owner and Finance add versions; admin and ops read; others are refused", async () => {
    await runMutation(ctxOf(finance, "finance"), setOverheadRuleSpec, {
      basis: "headcount",
      fromMonth: ym(thisMonth),
    });
    await runMutation(ctxOf(owner, "owner"), setOverheadRuleSpec, {
      basis: "revenue",
      fromMonth: ym(addMonths(thisMonth, 2)),
    });
    // Replaces the version that hasn't started yet, and closes this month's at its end.
    await runMutation(ctxOf(owner, "owner"), setOverheadRuleSpec, {
      basis: "approved_hours",
      fromMonth: ym(addMonths(thisMonth, 1)),
    });
    await runMutation(ctxOf(owner, "owner"), setOverheadRuleSpec, {
      categoryId: overheadCategory,
      basis: "revenue",
      fromMonth: ym(addMonths(thisMonth, 1)),
    });
    for (const reader of [companyAdmin, ops]) {
      const { data, error } = await reader.client
        .from("overhead_rules")
        .select("category_id, basis, effective_from, effective_to")
        .eq("organisation_id", owner.orgId)
        .order("effective_from");
      expect(error).toBeNull();
      const defaults = (data ?? []).filter((r) => r.category_id === null);
      expect(defaults.map((r) => [r.basis, r.effective_from])).toEqual([
        ["headcount", thisMonth],
        ["approved_hours", addMonths(thisMonth, 1)],
      ]);
      expect(defaults[0]!.effective_to).not.toBeNull();
      expect(defaults[1]!.effective_to).toBeNull();
      expect((data ?? []).filter((r) => r.category_id === overheadCategory)).toHaveLength(1);
    }
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), setOverheadRuleSpec, {
          basis: "revenue",
          fromMonth: ym(addMonths(thisMonth, 3)),
        }),
      ),
    ).toBe("forbidden");
    for (const [user, orgId] of [
      [ops, owner.orgId],
      [companyAdmin, owner.orgId],
      [hr, owner.orgId],
      [other, owner.orgId],
    ] as const) {
      const { error } = await user.client.rpc("set_overhead_rule", {
        p_organisation_id: orgId,
        p_basis: "revenue",
        p_effective_from: addMonths(thisMonth, 3),
      });
      expect(error?.code).toBe(DENIED);
    }
    for (const user of [hr, other]) {
      const { data } = await user.client
        .from("overhead_rules")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
      const basis = await user.client.rpc("overhead_basis", {
        p_organisation_id: owner.orgId,
        p_from: "2026-10-01",
        p_to: "2026-10-31",
      });
      expect(basis.error?.code).toBe(DENIED);
    }
  });

  it("refuses a past month, a mid-month start, a direct category and a taken month", async () => {
    const rpc = (args: { from: string; category?: string; basis?: string }) =>
      owner.client.rpc("set_overhead_rule", {
        p_organisation_id: owner.orgId,
        p_basis: args.basis ?? "revenue",
        p_effective_from: args.from,
        ...(args.category ? { p_category_id: args.category } : {}),
      });
    expect((await rpc({ from: addMonths(thisMonth, -1) })).error?.code).toBe("MLOH3");
    expect((await rpc({ from: `${ym(thisMonth)}-15` })).error?.code).toBe("MLOH3");
    expect((await rpc({ from: thisMonth })).error?.code).toBe("MLOH3");
    expect((await rpc({ from: addMonths(thisMonth, 13) })).error?.code).toBe("MLOH3");
    expect(
      (await rpc({ from: addMonths(thisMonth, 1), category: directCategory })).error?.code,
    ).toBe("MLOH2");
    expect((await rpc({ from: addMonths(thisMonth, 1), basis: "weekly" })).error?.code).toBe(
      "22023",
    );
  });

  it("keeps a started version as written, even for the table owner, and audits every write", async () => {
    const started = await db.query<{ id: string }>(
      `select id::text from public.overhead_rules
       where organisation_id = $1 and category_id is null and effective_from = $2`,
      [owner.orgId, thisMonth],
    );
    const id = started.rows[0]!.id;
    const code = async (sql: string) => {
      try {
        await db.query(sql, [id]);
        return undefined;
      } catch (error) {
        return (error as { code?: string }).code;
      }
    };
    expect(await code("update public.overhead_rules set basis = 'revenue' where id = $1")).toBe(
      "MLOH1",
    );
    expect(await code("delete from public.overhead_rules where id = $1")).toBe("MLOH1");
    const audit = await db.query<{ action: string; n: string }>(
      `select action, count(*)::text as n from public.audit_log
       where organisation_id = $1 and entity = 'overhead_rules' group by action`,
      [owner.orgId],
    );
    const counts = Object.fromEntries(audit.rows.map((r) => [r.action, Number(r.n)]));
    expect(counts["overhead_rules.insert"]).toBe(4);
    expect(counts["overhead_rules.delete"]).toBe(1);
    expect(counts["overhead_rules.update"]).toBe(2);
  });
});

describe("overhead shares", () => {
  it("shares October's overhead by approved hours across client sites, to the kobo", async () => {
    for (const [user, role] of [
      [companyAdmin, "admin"],
      [ops, "ops_manager"],
    ] as const) {
      const result = await loadOverhead(
        user.client,
        owner.orgId,
        { from: "2026-10-01", to: "2026-11-01" },
        { costs: true, pay: false, materials: true },
      );
      expect(result.labourShown, role).toBe(false);
      expect(result.costsShown).toBe(true);
      const [october, november] = result.months;
      expect(october!.poolKobo).toBe(100001n);
      expect(october!.officeLabourKobo).toBe(0n);
      const shares = Object.fromEntries(october!.sites.map((s) => [s.siteId, s.amountKobo]));
      expect(shares).toEqual({ [siteA]: 66667n, [siteB]: 33334n });
      expect(sumKobo(october!.sites.map((s) => s.amountKobo!))).toBe(october!.poolKobo);
      // No approved day and no revenue in November: the pool stays unallocated.
      expect(november!.poolKobo).toBe(50000n);
      expect(november!.unallocatedKobo).toBe(50000n);
      expect(november!.sites).toEqual([]);
    }
  });

  it("reads the basis per client site only, and at most 12 months", async () => {
    const { data, error } = await companyAdmin.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(error).toBeNull();
    const basis = data as { hoursShown: boolean; revenueShown: boolean; rows: unknown[] };
    expect(basis.hoursShown).toBe(true);
    expect(basis.revenueShown).toBe(true);
    expect(basis.rows).toEqual(
      [
        {
          month: "2026-10-01",
          siteId: siteA,
          approvedMinutes: 600,
          headcount: 1,
          revenueKobo: "0",
        },
        {
          month: "2026-10-01",
          siteId: siteB,
          approvedMinutes: 300,
          headcount: 1,
          revenueKobo: "0",
        },
      ].sort((a, b) => (a.siteId < b.siteId ? -1 : 1)),
    );
    const tooLong = await companyAdmin.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-01-01",
      p_to: "2027-01-01",
    });
    expect(tooLong.error?.code).toBe("22023");
  });
});

describe("a basis the reader can't see (review M1)", () => {
  it("gives Finance no minutes or headcount, and never a guessed share", async () => {
    const { data, error } = await finance.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(error).toBeNull();
    const basis = data as {
      hoursShown: boolean;
      revenueShown: boolean;
      rows: { approvedMinutes: number | null; headcount: number | null }[];
    };
    expect(basis.hoursShown).toBe(false);
    expect(basis.revenueShown).toBe(true);
    for (const row of basis.rows) {
      expect(row.approvedMinutes).toBeNull();
      expect(row.headcount).toBeNull();
    }
    // October follows approved hours (no rule then): Finance sees the pool, not the shares.
    const result = await loadOverhead(
      finance.client,
      owner.orgId,
      { from: "2026-10-01", to: "2026-10-01" },
      { costs: true, pay: false, materials: true },
    );
    const [october] = result.months;
    expect(october!.poolKobo).toBe(100001n);
    expect(october!.sharesHidden).toBe(true);
    expect(october!.notShownKobo).toBe(100001n);
    expect(october!.sites.every((s) => s.amountKobo === null)).toBe(true);
  });

  it("gives a role showing Revenue but hiding Invoices no revenue", async () => {
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Revenue without invoices",
      p_packs: ["ops_manager"],
      p_areas: ["roster", "attendance", "timesheets", "clients", "revenue", "costs"],
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("overhead-noinv");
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
    const { data, error: readError } = await user.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(readError).toBeNull();
    const basis = data as {
      hoursShown: boolean;
      revenueShown: boolean;
      rows: { revenueKobo: string | null; approvedMinutes: number | null }[];
    };
    expect(basis.revenueShown).toBe(false);
    expect(basis.hoursShown).toBe(true);
    expect(basis.rows.length).toBeGreaterThan(0);
    for (const row of basis.rows) {
      expect(row.revenueKobo).toBeNull();
      expect(row.approvedMinutes).not.toBeNull();
    }
  });
});

describe("net revenue (review H1)", () => {
  it("takes a posted credit note off the site's revenue", async () => {
    const books = await createTenantUser("overhead-books", "Overhead Revenue Org");
    const booksFinance = await createTestUser("overhead-books-fin");
    await addMember(booksFinance, "finance", books.orgId);
    const fin = { ...ctxOf(booksFinance, "finance"), organisationId: books.orgId };
    const seed = await seedGoldenUnbilled(books.orgId, { forPosting: { ownerId: books.id } });
    const { rows: today } = await db.query<{ d: string }>(
      "select private.org_today($1)::text as d",
      [books.orgId],
    );
    await runMutation(fin, createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: seed.greenfield.clientId,
    });
    const { rows: draft } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [books.orgId, seed.greenfield.contractId],
    );
    await runMutation(fin, postInvoiceSpec, {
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
    const invoicedAtSite = lines
      .filter((l) => l.site === line.site)
      .reduce((sum, l) => sum + BigInt(l.amount), 0n);
    const note = {
      invoiceId: draft[0]!.id,
      reason: "Two days not worked at the estate",
      [`line_${line.id}`]: "on",
      [`amount_${line.id}`]: "100,000",
    };
    const preview = await previewPostCreditNote(fin, postCreditNoteSchema.parse(note));
    await runMutation(fin, postCreditNoteSpec, {
      ...note,
      expectedTotal: preview.expectedTotal,
      expectedOutstanding: preview.expectedOutstanding,
    });
    const { data, error } = await books.client.rpc("overhead_basis", {
      p_organisation_id: books.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(error).toBeNull();
    const row = (data as { rows: { siteId: string; revenueKobo: string | null }[] }).rows.find(
      (r) => r.siteId === line.site,
    );
    // Invoiced at the site less the ₦100,000 credited: never more than was invoiced.
    expect(BigInt(row!.revenueKobo!)).toBe(invoicedAtSite - 10_000_000n);
  });
});

describe("a custom role hiding Revenue", () => {
  it("is refused with MLAR1 and reads no rules", async () => {
    const areas = [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "payroll",
      "clients",
      "projects",
      "unbilled",
      "invoices",
      "collections",
      "costs",
      "stores",
      "settings",
    ];
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Books without revenue",
      p_packs: ["finance"],
      p_areas: areas,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("overhead-custom");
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
    const set = await user.client.rpc("set_overhead_rule", {
      p_organisation_id: owner.orgId,
      p_basis: "revenue",
      p_effective_from: addMonths(thisMonth, 3),
    });
    expect(set.error?.code).toBe("MLAR1");
    const basis = await user.client.rpc("overhead_basis", {
      p_organisation_id: owner.orgId,
      p_from: "2026-10-01",
      p_to: "2026-10-31",
    });
    expect(basis.error?.code).toBe("MLAR1");
    const { data } = await user.client
      .from("overhead_rules")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(data ?? []).toEqual([]);
  });
});
