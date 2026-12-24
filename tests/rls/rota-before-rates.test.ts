/**
 * Slice 13.7: a rota before rates are agreed, against the real database
 * (migration 20270111100000_rota_before_rates):
 * - a contract goes live with no rate card and no billing contact, its posts and shifts are made, and
 *   its days wait: never drafted, never ₦0;
 * - agreed prices give each day the price for its own date, to the kobo what the same days come to
 *   when the prices were there from the start, through a posted invoice;
 * - the opening that lets a rate start in the past works for agree_contract_rates only: every other
 *   route is refused, with its setting on or off;
 * - days before the first price are settled, a missing post is named, a changed day asks again;
 * - agreed rates can be taken back until any invoice, a draft included, has used them;
 * - "Won't be billed" is owner's and Finance's, insert-only, undone once, and stays off invoices;
 * - roles, another company, hidden areas, Lira and Clients and billing switched off.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { previewAgreedRates, waitingForRates } from "@/lib/billing/waiting-rates";
import { accessFromRole } from "@/lib/access";
import { addDays, lagosToday } from "@/lib/dates";
import { postCreditNoteSpec } from "@/server/business/collections/credit-notes";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { loadUnbilledQueue, parseUnbilledInputs } from "@/server/business/invoicing/unbilled";
import {
  agreeRatesSpec,
  loadAgreedPreview,
  loadRatesWaiting,
  loadWaitingForRates,
  previewAgreeSpec,
} from "@/server/business/rates-waiting";
import { loadUnpricedDays } from "@/server/revenue/margins";
import { logCostSpec, seedCostCategoriesSpec } from "@/server/revenue/costs";
import { runMutation } from "@/server/identity/mutate";
import type { Json } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled } from "./helpers/unbilled";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let adminUser: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let clientId: string;
let siteId: string;

const today = lagosToday();
const FROM = "2026-10-01";

const line = (rate: string, extra: Record<string, unknown> = {}) => ({
  role: "Guard",
  band: "standard",
  unit: "shift",
  rate_kobo: rate,
  service_type: "services",
  wht_rate_bps: 200,
  ...extra,
});
/** ₦12,000 from 1 October, ₦13,500 from 16 October. */
const TWO_PRICES = [
  { effective_from: FROM, lines: [line("1200000")] },
  { effective_from: "2026-10-16", lines: [line("1350000")] },
];

interface Setup {
  contractId: string;
  posts: { id: string; role: string }[];
}

function rota(overrides: Record<string, unknown> = {}): Json {
  return {
    client_id: clientId,
    site_id: siteId,
    type: "manned_post",
    unit: "shift",
    start_date: today,
    posts: [
      {
        role: "Guard",
        band: "",
        days: [1, 2, 3, 4, 5, 6, 7],
        start: "06:00",
        end: "18:00",
        count: 2,
      },
    ],
    ...overrides,
  } as Json;
}

/** Runs with ordinary triggers off, as the seeds do, to put work in October. */
async function inReplica(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** A contract started without rates, then moved back so it went live on 1 October. */
async function started(overrides: Record<string, unknown> = {}): Promise<Setup> {
  const { data, error } = await ops.client.rpc("start_rota_without_rates", {
    p_organisation_id: owner.orgId,
    p_rota: rota(overrides),
  });
  expect(error).toBeNull();
  const contractId = (data as { contract_id: string }).contract_id;
  await inReplica(async () => {
    await db.query("update public.contracts set start_date = $2, go_live_date = $2 where id = $1", [
      contractId,
      FROM,
    ]);
    await db.query("update public.posts set opened_on = $2 where contract_id = $1", [
      contractId,
      FROM,
    ]);
  });
  const { rows } = await db.query<{ id: string; role: string }>(
    "select id::text, role from public.posts where contract_id = $1 order by role",
    [contractId],
  );
  return { contractId, posts: rows };
}

/** `perDay` approved days on each date from `from` to `to`. */
async function work(
  s: Setup,
  from: string,
  to: string,
  options: { perDay?: number; post?: number; minutes?: number; ot?: number; unit?: string } = {},
) {
  await inReplica(async () => {
    for (let d = from; d <= to; d = addDays(d, 1)) {
      for (let i = 0; i < (options.perDay ?? 1); i += 1) {
        await db.query(
          `insert into public.work_units (
             organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id, worker_id,
             kind, work_date, unit, quantity_minutes, ot_minutes, contract_type, billable,
             approved_decision_id
           ) select $1, $2, p.site_id, p.id, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
             'shift_post', $4, p.unit, $5, $6, c.type, c.type <> 'fixed_monthly', gen_random_uuid()
           from public.posts p join public.contracts c on c.id = p.contract_id where p.id = $3`,
          [
            owner.orgId,
            s.contractId,
            s.posts[options.post ?? 0]!.id,
            d,
            options.minutes ?? 720,
            options.ot ?? 0,
          ],
        );
      }
    }
  });
}

/** The same contract with its rates there from the start: what an ordinary one is. */
async function pricedUpFront(
  type: string,
  versions: { effective_from: string; lines: Record<string, unknown>[] }[],
): Promise<Setup> {
  const { data: id, error } = await ops.client.rpc("create_contract", {
    p_organisation_id: owner.orgId,
    p_contract: { client_id: clientId, name: "Priced first", type, start_date: today } as Json,
    p_site_ids: [siteId],
  });
  expect(error).toBeNull();
  await inReplica(async () => {
    await db.query(
      `insert into public.posts (organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, 'Guard', 'Guard', 'standard', 'shift', $4)`,
      [owner.orgId, id, siteId, FROM],
    );
    await db.query(
      "update public.contracts set start_date = $2, go_live_date = $2, activated_at = now() where id = $1",
      [id, FROM],
    );
    for (const [i, v] of versions.entries()) {
      const next = versions[i + 1];
      const card = randomUUID();
      await db.query(
        `insert into public.rate_cards (id, organisation_id, contract_id, effective_from, effective_to)
         values ($1, $2, $3, $4, $5)`,
        [card, owner.orgId, id, v.effective_from, next ? addDays(next.effective_from, -1) : null],
      );
      for (const l of v.lines) {
        await db.query(
          `insert into public.rate_card_lines (organisation_id, rate_card_id, role, band, unit,
             rate_kobo, ot_rate_kobo, service_type, wht_rate_bps)
           values ($1, $2, $3, $4, $5, $6, $7, 'services', 200)`,
          [owner.orgId, card, l.role, l.band, l.unit, l.rate_kobo, l.ot_rate_kobo ?? null],
        );
      }
    }
    await db.query("update public.contracts set status = 'active' where id = $1", [id]);
  });
  const { rows } = await db.query<{ id: string; role: string }>(
    "select id::text, role from public.posts where contract_id = $1",
    [id],
  );
  return { contractId: id!, posts: rows };
}

async function digestOf(contractId: string): Promise<string> {
  return (await loadRatesWaiting(owner.client, owner.orgId, contractId)).digest;
}

async function agree(
  contractId: string,
  versions: unknown,
  options: { by?: Client; expected?: string; reason?: string } = {},
) {
  return (options.by ?? ops.client).rpc("agree_contract_rates", {
    p_organisation_id: owner.orgId,
    p_contract_id: contractId,
    p_versions: versions as Json,
    p_expected: options.expected ?? (await digestOf(contractId)),
    ...(options.reason ? { p_write_off_reason: options.reason } : {}),
  });
}

function writeOff(
  contractId: string,
  from: string,
  to: string,
  by = finance.client,
  post?: string,
) {
  return by.rpc("write_off_unpriced_days", {
    p_organisation_id: owner.orgId,
    p_contract_id: contractId,
    p_from: from,
    p_to: to,
    p_reason: "Free trial agreed by phone",
    ...(post ? { p_post_id: post } : {}),
  });
}

/** One contract's lines and totals from Ready to bill, up to today. */
async function queueOf(contractId: string) {
  const queue = await loadUnbilledQueue(finance.client, owner.orgId, {
    upTo: today,
    billToToday: true,
    clientIds: [clientId],
  });
  const c = queue.clients.flatMap((x) => x.contracts).find((x) => x.id === contractId);
  return {
    held: c?.heldOut.reduce((n, g) => n + g.workUnitIds.length, 0) ?? 0,
    gaps: c?.rateGaps ?? [],
    lines: (c?.drafts ?? []).flatMap((d) =>
      d.lines.map((l) => [l.description, l.quantity, l.unitRateKobo, l.amountKobo]),
    ),
    subtotal: (c?.drafts ?? []).reduce((n, d) => n + d.totals.subtotalKobo, 0n),
    vat: (c?.drafts ?? []).reduce((n, d) => n + d.totals.vatKobo, 0n),
    total: (c?.drafts ?? []).reduce((n, d) => n + d.totals.totalKobo, 0n),
  };
}

const ctxOf = (user: TestUser, role: "finance" | "ops_manager") => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rbr-owner", "Rota First Org");
  other = await createTenantUser("rbr-other", "Other Rota First Org");
  finance = await createTestUser("rbr-fin");
  ops = await createTestUser("rbr-ops");
  adminUser = await createTestUser("rbr-adm");
  hr = await createTestUser("rbr-hr");
  lineManager = await createTestUser("rbr-lm");
  for (const [user, role] of [
    [finance, "finance"],
    [ops, "ops_manager"],
    [adminUser, "admin"],
    [hr, "hr"],
    [lineManager, "line_manager"],
  ] as const) {
    const { error } = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: user.id, role });
    expect(error).toBeNull();
  }
  // What posting needs (TIN, a bank account, VAT registered), with other clients' work beside ours.
  await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  const client = await admin
    .from("clients")
    .insert({ organisation_id: owner.orgId, name: "Harbour Freight" })
    .select("id")
    .single();
  expect(client.error).toBeNull();
  clientId = client.data!.id;
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: clientId,
      name: "Harbour Gate",
      centre: "SRID=4326;POINT(3.3611 6.4474)",
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  siteId = site.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("starting", () => {
  it("goes live with posts and shifts, and no rate card, price or billing contact", async () => {
    const { data, error } = await ops.client.rpc("start_rota_without_rates", {
      p_organisation_id: owner.orgId,
      p_rota: rota(),
    });
    expect(error).toBeNull();
    const id = (data as { contract_id: string }).contract_id;
    const { rows } = await db.query(
      `select c.status, c.started_without_rates, c.go_live_date::text as live, c.name,
         (select count(*)::int from public.posts p where p.contract_id = c.id) as posts,
         (select count(*)::int from public.rate_cards r where r.contract_id = c.id) as cards,
         (select sum(required_count)::int from private.required_shifts(c.organisation_id, $2, $2) s
          where s.contract_id = c.id) as people
       from public.contracts c where c.id = $1`,
      [id, today],
    );
    expect(rows[0]).toMatchObject({
      status: "active",
      started_without_rates: true,
      live: today,
      name: "Harbour Gate",
      posts: 1,
      cards: 0,
    });
    const log = await db.query(
      "select count(*)::int as n from public.audit_log where entity_id = $1 and action = 'contract.started_without_rates'",
      [id],
    );
    expect(log.rows[0].n).toBe(1);
    // Another post needs no price either while the contract has none.
    const post = await ops.client.rpc("add_post", {
      p_organisation_id: owner.orgId,
      p_contract_id: id,
      p_site_id: siteId,
      p_post_name: "",
      p_role: "Cleaner",
      p_band: "",
      p_unit: "shift",
      p_from: addDays(today, 1),
      p_days: [1, 2, 3],
      p_start: "08:00",
      p_end: "16:00",
      p_count: 1,
    });
    expect(post.error).toBeNull();
  });

  it("still refuses to activate the ordinary way without rates", async () => {
    const { data: id } = await ops.client.rpc("create_contract", {
      p_organisation_id: owner.orgId,
      p_contract: { client_id: clientId, name: "Draft", type: "manned_post", start_date: today },
      p_site_ids: [siteId],
    });
    const { error } = await ops.client.rpc("activate_contract", {
      p_organisation_id: owner.orgId,
      p_contract_id: id!,
    });
    expect(error?.details).toContain("MLCT4");
    expect(error?.details).toContain("MLCT2");
    // With no headcount it can't start without rates either.
    const without = await ops.client.rpc("start_contract_without_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: id!,
    });
    expect(without.error?.code).toBe("MLCT6");
    // Nor once a price is typed: that contract is finished the ordinary way.
    const card = await ops.client.rpc("save_draft_rate_card", {
      p_organisation_id: owner.orgId,
      p_contract_id: id!,
      p_effective_from: today,
      p_lines: [line("1200000")] as Json,
    });
    expect(card.error).toBeNull();
    const typed = await ops.client.rpc("start_contract_without_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: id!,
    });
    expect(typed.error?.code).toBe("MLNR1");
    // And the marker is nobody's to write.
    await expect(
      db.query("update public.contracts set started_without_rates = true where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLCO1" });
  });

  it("refuses a per job contract, a past day, another client's site and bad shifts", async () => {
    const call = (r: Record<string, unknown>) =>
      ops.client.rpc("start_rota_without_rates", {
        p_organisation_id: owner.orgId,
        p_rota: rota(r),
      });
    expect((await call({ type: "per_job", unit: "shift" })).error?.code).toBe("MLNR2");
    expect((await call({ start_date: addDays(today, -1) })).error?.code).toBe("MLCT7");
    expect((await call({ client_id: randomUUID() })).error?.code).toBe("P0002");
    expect((await call({ posts: [] })).error?.code).toBe("MLPC8");
  });
});

describe("agreeing", () => {
  it("prices each day at its own date, to the kobo as if the price was there first, and posts", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-31", { perDay: 2 });
    const before = await queueOf(s.contractId);
    expect(before).toMatchObject({ held: 62, lines: [], total: 0n });
    const waiting = (await loadWaitingForRates(finance.client, owner.orgId)).find(
      (w) => w.contractId === s.contractId,
    );
    expect(waiting).toMatchObject({ days: 62, oldest: FROM, monthly: false });

    // The preview says what the confirm then does.
    const versions = [
      { from: FROM, lines: [typed("12,000")] },
      { from: "2026-10-16", lines: [typed("13,500")] },
    ];
    const parsed = agreeRatesSpec.schema.parse({
      contractId: s.contractId,
      versions: JSON.stringify(versions),
    });
    const shown = await loadAgreedPreview(ops.client, owner.orgId, s.contractId, parsed.versions);
    expect(shown.preview).toMatchObject({
      subtotalKobo: 79_200_000n,
      vatKobo: 5_940_000n,
      totalKobo: 85_140_000n,
      gap: null,
    });
    await runMutation(ctxOf(ops, "ops_manager"), agreeRatesSpec, {
      contractId: s.contractId,
      versions: JSON.stringify(versions),
      expected: shown.digest,
    });

    const twin = await pricedUpFront("manned_post", TWO_PRICES);
    await work(twin, "2026-10-01", "2026-10-31", { perDay: 2 });
    const after = await queueOf(s.contractId);
    expect(after).toEqual(await queueOf(twin.contractId));
    expect(after.lines.map((l) => l[3])).toEqual([36_000_000n, 43_200_000n]);

    // The log has counts and dates, never an amount: roles that don't see billing read it.
    const log = await db.query(
      "select after from public.audit_log where entity_id = $1 and action = 'contract.rates_agreed'",
      [s.contractId],
    );
    expect(log.rows).toHaveLength(1);
    expect(log.rows[0].after).toMatchObject({ versions: 2, from: FROM });
    expect(JSON.stringify(log.rows[0].after)).not.toMatch(/kobo|79200000|1200000/);

    // Posting still insists on somebody to send it to, then posts what was shown.
    await db.query(
      `insert into public.client_contacts (organisation_id, client_id, name, email, role, is_primary)
       values ($1, $2, 'Accounts', $3, 'billing', true)
       on conflict do nothing`,
      [owner.orgId, clientId, `accounts+${randomUUID().slice(0, 6)}@example.com`],
    );
    // The twin's work is out of the way: one client, one draft a contract.
    await inReplica(async () => {
      await db.query("delete from public.work_units where contract_id = $1", [twin.contractId]);
    });
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: clientId,
    });
    const draft = await db.query<{ id: string; sha: string; total: string }>(
      `select id::text, inputs_sha256 as sha, total_kobo::text as total from public.invoices
       where contract_id = $1 and lifecycle = 'draft'`,
      [s.contractId],
    );
    expect(draft.rows).toHaveLength(1);
    expect(draft.rows[0]!.total).toBe("85140000");
    // A draft has used them: they are kept from now on.
    const back = await ops.client.rpc("take_back_agreed_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_reason: "Typed wrongly",
    });
    expect(back.error?.code).toBe("MLNR8");
    const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: draft.rows[0]!.id,
      expectedSha: draft.rows[0]!.sha,
      issueDate: today,
    });
    expect(posted.number).toMatch(/^INV-/);
    const zero = await db.query(
      "select count(*)::int as n from public.invoice_lines where organisation_id = $1 and amount_kobo = 0",
      [owner.orgId],
    );
    expect(zero.rows[0].n).toBe(0);
  });

  it("prices a fixed monthly contract by its days, part months included", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    const monthly = [
      { effective_from: FROM, lines: [line("50000000", { unit: "month" })] },
      { effective_from: "2026-11-16", lines: [line("60000001", { unit: "month" })] },
    ];
    const waiting = (await loadWaitingForRates(finance.client, owner.orgId)).find(
      (w) => w.contractId === s.contractId,
    );
    expect(waiting).toMatchObject({ monthly: true, oldest: FROM });
    const { error } = await agree(s.contractId, monthly);
    expect(error).toBeNull();
    const twin = await pricedUpFront("fixed_monthly", monthly);
    const mine = await queueOf(s.contractId);
    expect(mine.gaps).toEqual([]);
    expect(mine.lines.length).toBeGreaterThan(2);
    expect(mine).toEqual(await queueOf(twin.contractId));
  });

  it("counts hours and overtime as the engine does, with and without an overtime price", async () => {
    for (const ot of [null, "187500"]) {
      const s = await started({ unit: "hour" });
      await work(s, "2026-10-01", "2026-10-09", { minutes: 487, ot: 37 });
      const price = [
        { effective_from: FROM, lines: [line("275001", { unit: "hour", ot_rate_kobo: ot })] },
      ];
      expect((await agree(s.contractId, price)).error).toBeNull();
      const queue = await queueOf(s.contractId);
      // 9 × 487 minutes at ₦2,750.01 an hour, rounded once; 9 × 37 minutes at ₦1,875.
      expect(queue.lines.map((l) => l[3])).toEqual(ot ? [20_088_823n, 1_040_625n] : [20_088_823n]);
    }
  });

  it("names a post left out, days before the first price and a wrong kind of price", async () => {
    const s = await started({
      posts: [
        { role: "Guard", band: "", days: [1, 2, 3], start: "06:00", end: "18:00", count: 1 },
        { role: "Cleaner", band: "", days: [1, 2, 3], start: "08:00", end: "16:00", count: 1 },
      ],
    });
    await work(s, "2026-10-05", "2026-10-06");
    const missing = await agree(s.contractId, [{ effective_from: FROM, lines: [line("1200000")] }]);
    expect(missing.error).toMatchObject({ code: "MLNR5" });
    expect(missing.error!.message).toContain("Cleaner (shift)");
    const both = [line("1200000"), line("900000", { role: "cleaner" })];
    const late = [{ effective_from: "2026-10-11", lines: both }];
    const gap = await agree(s.contractId, late);
    expect(gap.error).toMatchObject({ code: "MLNR6" });
    expect(gap.error!.message).toContain("1 Oct 2026 to 10 Oct 2026");
    // An operations manager agrees prices but doesn't write days off.
    expect((await agree(s.contractId, late, { reason: "Free trial" })).error?.code).toBe("42501");
    for (const bad of [
      [{ effective_from: FROM, lines: [...both, line("1", { unit: "month", role: "Office" })] }],
      [
        { effective_from: FROM, lines: both },
        { effective_from: FROM, lines: both },
      ],
      [{ effective_from: "2026-09-30", lines: both }],
      [],
    ]) {
      expect((await agree(s.contractId, bad)).error?.code).toBe("MLNR4");
    }
    // Nothing of a refused try stays.
    const cards = await db.query(
      "select count(*)::int as n from public.rate_cards where contract_id = $1",
      [s.contractId],
    );
    expect(cards.rows[0].n).toBe(0);
    // The owner settles both in one go, and the days before stay off invoices.
    const done = await agree(s.contractId, late, { by: owner.client, reason: "Free trial" });
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ write_offs: 2 });
    expect(await queueOf(s.contractId)).toMatchObject({ held: 0, lines: [] });
  });

  it("asks again when a day changed since the figures were shown, and agrees only once", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-02");
    const expected = await digestOf(s.contractId);
    await work(s, "2026-10-03", "2026-10-03");
    expect((await agree(s.contractId, TWO_PRICES, { expected })).error?.code).toBe("MLNR7");
    const fresh = await digestOf(s.contractId);
    const both = await Promise.all([
      agree(s.contractId, TWO_PRICES, { expected: fresh }),
      agree(s.contractId, TWO_PRICES, { by: owner.client, expected: fresh }),
    ]);
    expect(both.filter((r) => r.error === null)).toHaveLength(1);
    expect(both.find((r) => r.error)?.error?.code).toBe("MLNR3");
    // From here the ordinary rules hold: a change starts today or later.
    const change = await ops.client.rpc("add_rate_card_version", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_effective_from: "2026-10-20",
      p_lines: [line("9900000")] as Json,
    });
    expect(change.error?.code).toBe("MLRC2");
  });

  it("works on a contract that has ended, up to its last day", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-04");
    await inReplica(async () => {
      await db.query(
        "update public.contracts set status = 'ended', end_date = '2026-10-31' where id = $1",
        [s.contractId],
      );
      await db.query(
        "update public.posts set status = 'closed', closed_on = '2026-10-31', closed_reason = 'Contract ended' where contract_id = $1",
        [s.contractId],
      );
    });
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    const { rows } = await db.query(
      "select effective_to::text as t from public.rate_cards where contract_id = $1 order by effective_from",
      [s.contractId],
    );
    expect(rows.map((r) => r.t)).toEqual(["2026-10-15", "2026-10-31"]);
    expect((await queueOf(s.contractId)).subtotal).toBe(4_800_000n);
  });
});

describe("the opening in the rate card guard", () => {
  const PAST = "2026-10-05";

  /** Tries one write as the database owner, with these settings on; the refusal's code. */
  async function tryWrite(settings: Record<string, string>, sql: string, values: unknown[]) {
    await db.query("begin");
    try {
      for (const [k, v] of Object.entries(settings)) {
        await db.query("select set_config($1, $2, true)", [k, v]);
      }
      await db.query(sql, values);
      return "allowed";
    } catch (error) {
      return (error as { code?: string }).code;
    } finally {
      await db.query("rollback");
    }
  }
  const INSERT = `insert into public.rate_cards (organisation_id, contract_id, effective_from)
    values ($1, $2, $3)`;

  it("refuses every route but agreeing, whatever its setting says", async () => {
    const waiting = await started();
    const agreed = await started();
    expect((await agree(agreed.contractId, TWO_PRICES)).error).toBeNull();
    const ordinary = await pricedUpFront("manned_post", [
      { effective_from: "2026-10-10", lines: [line("1200000")] },
    ]);
    const mine = (id: string) => ({ "metalira.rates_agreeing": id });

    // No setting: the secret key, the database owner and the app's own functions.
    expect(await tryWrite({}, INSERT, [owner.orgId, waiting.contractId, PAST])).toBe("MLRC2");
    const direct = await admin.from("rate_cards").insert({
      organisation_id: owner.orgId,
      contract_id: waiting.contractId,
      effective_from: PAST,
    });
    expect(direct.error?.code).toBe("MLRC2");
    const signedIn = await owner.client.from("rate_cards").insert({
      organisation_id: owner.orgId,
      contract_id: waiting.contractId,
      effective_from: PAST,
    });
    expect(signedIn.error?.code).toBe("42501");
    for (const fn of ["save_draft_rate_card", "add_rate_card_version"] as const) {
      const { error } = await ops.client.rpc(fn, {
        p_organisation_id: owner.orgId,
        p_contract_id: waiting.contractId,
        p_effective_from: PAST,
        p_lines: [line("1")] as Json,
      });
      expect(["MLRC6", "MLRC7"], fn).toContain(error?.code);
    }
    // The setting for another contract, or on, opens nothing.
    for (const value of [agreed.contractId, "on", ""]) {
      expect(
        await tryWrite(mine(value), INSERT, [owner.orgId, waiting.contractId, PAST]),
        value,
      ).toBe("MLRC2");
    }
    // Its own setting opens nothing on a contract with rates, or one that started with them.
    for (const s of [agreed, ordinary]) {
      expect(
        await tryWrite(mine(s.contractId), INSERT, [owner.orgId, s.contractId, "2026-10-02"]),
      ).toBe("MLRC2");
    }
    // Agreeing itself refuses both.
    for (const s of [agreed, ordinary]) {
      expect((await agree(s.contractId, TWO_PRICES)).error?.code).toBe("MLNR3");
    }
  });

  it("refuses removing a rate in force by any route but taking back", async () => {
    const agreed = await started();
    expect((await agree(agreed.contractId, TWO_PRICES)).error).toBeNull();
    const ordinary = await pricedUpFront("manned_post", [
      { effective_from: FROM, lines: [line("1200000")] },
    ]);
    const lines = `delete from public.rate_card_lines where rate_card_id in (
      select id from public.rate_cards where contract_id = $1)`;
    const taking = (id: string) => ({ "metalira.rates_taking_back": id });
    expect(await tryWrite({}, lines, [agreed.contractId])).toBe("MLRC1");
    expect(await tryWrite(taking(ordinary.contractId), lines, [agreed.contractId])).toBe("MLRC1");
    expect(await tryWrite(taking(ordinary.contractId), lines, [ordinary.contractId])).toBe("MLRC1");
    // An agreed price is never edited, with either setting on.
    for (const key of ["metalira.rates_agreeing", "metalira.rates_taking_back"]) {
      expect(
        await tryWrite(
          { [key]: agreed.contractId },
          `update public.rate_card_lines set rate_kobo = 1 where rate_card_id in (
             select id from public.rate_cards where contract_id = $1)`,
          [agreed.contractId],
        ),
      ).toBe("MLRC1");
      expect(
        await tryWrite(
          { [key]: agreed.contractId },
          "update public.rate_cards set effective_from = effective_from + 1 where contract_id = $1",
          [agreed.contractId],
        ),
      ).toBe("MLRC1");
    }
  });

  it("changes the older functions by its own lines only", async () => {
    // Each was compared with the live one, then changed by named lines (private.patch_once). A later
    // migration that redefines one keeps the lines marked 13.7, then puts the new counts here.
    const { rows } = await db.query<{ name: string; marks: number }>(
      `select p.proname as name, (length(p.prosrc) - length(replace(p.prosrc, '13.7', ''))) / 4 as marks
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('private', 'public') and p.prosrc like '%13.7%' order by 1`,
    );
    expect(Object.fromEntries(rows.map((r) => [r.name, r.marks]))).toEqual({
      activate_contract: 5,
      add_post: 1,
      billing_waiting_items: 3,
      contracts_before_write: 3,
      invoice_draft_inputs: 2,
      log_audit: 1,
      posts_guard: 1,
      rate_card_lines_guard: 1,
      rate_cards_guard: 3,
      unbilled_inputs: 3,
      work_units_guard: 2,
    });
    // The functions that write money are as they were.
    const money = await db.query(
      `select count(*)::int as n from pg_proc p where p.pronamespace = 'private'::regnamespace
         and p.proname in ('write_invoice_draft_lines', 'post_invoice', 'post_credit_note')
         and p.prosrc ~ 'write_offs|started_without_rates|written_off'`,
    );
    expect(money.rows[0].n).toBe(0);
  });

  it("leaves no setting on once the function is done", async () => {
    const s = await started();
    await db.query("begin");
    try {
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: ops.id, role: "authenticated" }),
      ]);
      const names = await db.query(
        `select coalesce(current_setting('metalira.rates_agreeing', true), '') as a,
           coalesce(current_setting('metalira.rates_taking_back', true), '') as b,
           coalesce(current_setting('metalira.start_without_rates', true), '') as c`,
      );
      expect(names.rows[0]).toEqual({ a: "", b: "", c: "" });
    } finally {
      await db.query("rollback");
    }
    expect(s.contractId).toBeTruthy();
    const { rows } = await db.query<{ name: string; def: string }>(
      `select p.proname as name, pg_get_functiondef(p.oid) as def from pg_proc p
       where p.pronamespace = 'private'::regnamespace
         and pg_get_functiondef(p.oid) ~ 'set_config\\(''metalira\\.(rates_|start_without|pay_way)'`,
    );
    // Only their own functions set them, and each clears its own.
    expect(rows.map((r) => r.name).sort()).toEqual([
      "agree_contract_rates",
      "change_client_pay_way",
      "start_contract_without_rates",
      "take_back_agreed_rates",
    ]);
    for (const r of rows)
      expect(r.def, r.name).toMatch(/set_config\('metalira\.[a-z_]+', '', true\)/);
  });
});

describe("taking back", () => {
  it("puts the days back to waiting, keeps the reason in the log, and they can be agreed again", async () => {
    const s = await started();
    await work(s, "2026-10-14", "2026-10-17");
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    for (const by of [finance, hr, lineManager]) {
      const { error } = await by.client.rpc("take_back_agreed_rates", {
        p_organisation_id: owner.orgId,
        p_contract_id: s.contractId,
        p_reason: "Wrong price typed",
      });
      expect(error?.code).toBe("42501");
    }
    const { error } = await ops.client.rpc("take_back_agreed_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_reason: "Wrong price typed",
    });
    expect(error).toBeNull();
    expect(await queueOf(s.contractId)).toMatchObject({ held: 4, lines: [] });
    const { rows } = await db.query(
      "select before, reason from public.audit_log where entity_id = $1 and action = 'contract.rates_taken_back'",
      [s.contractId],
    );
    expect(rows[0]).toMatchObject({
      reason: "Wrong price typed",
      before: { versions: 2 },
    });
    expect((await agree(s.contractId, [TWO_PRICES[0]])).error).toBeNull();
    expect((await queueOf(s.contractId)).subtotal).toBe(4_800_000n);
  });

  it("is refused on a contract that started with rates", async () => {
    const s = await pricedUpFront("manned_post", TWO_PRICES);
    const { error } = await owner.client.rpc("take_back_agreed_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_reason: "Wrong price typed",
    });
    expect(error?.code).toBe("MLNR3");
  });
});

describe("won't be billed", () => {
  it("takes days off Ready to bill for good, also a day approved later, and is undone once", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-05");
    for (const by of [ops, adminUser, hr, lineManager]) {
      expect((await writeOff(s.contractId, FROM, "2026-10-03", by.client)).error?.code).toBe(
        "42501",
      );
    }
    const { data, error } = await writeOff(s.contractId, FROM, "2026-10-03");
    expect(error).toBeNull();
    expect((await queueOf(s.contractId)).held).toBe(2);
    await work(s, "2026-10-02", "2026-10-02");
    expect((await queueOf(s.contractId)).held).toBe(2);
    expect((await writeOff(s.contractId, "2026-10-03", "2026-10-04")).error?.code).toBe("MLNR9");
    expect((await writeOff(s.contractId, "2026-09-30", "2026-09-30")).error?.code).toBe("MLNR9");
    expect((await writeOff(s.contractId, today, addDays(today, 1))).error?.code).toBe("MLNR9");
    // Prices from the start leave them off all the same.
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    expect((await queueOf(s.contractId)).subtotal).toBe(2_400_000n);
    // With prices, no more days can be written off: that is a credit note's work.
    expect((await writeOff(s.contractId, "2026-10-04", "2026-10-04")).error?.code).toBe("MLNR3");
    const id = (data as { id: string }).id;
    const undo = () =>
      finance.client.rpc("undo_billing_write_off", {
        p_organisation_id: owner.orgId,
        p_write_off_id: id,
        p_reason: "The client agreed after all",
      });
    expect((await undo()).error).toBeNull();
    expect((await queueOf(s.contractId)).subtotal).toBe(7_200_000n);
    expect((await undo()).error?.code).toBe("MLNRC");
  });

  it("is refused on a draft, whoever writes it", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-05");
    expect((await writeOff(s.contractId, FROM, FROM)).error).toBeNull();
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: clientId,
    });
    const { rows } = await db.query<{ inv: string; line: string; sub: string }>(
      `select i.id::text as inv, l.id::text as line, i.subtotal_kobo::text as sub
       from public.invoices i join public.invoice_lines l on l.invoice_id = i.id
       where i.contract_id = $1`,
      [s.contractId],
    );
    expect(rows.map((r) => r.sub)).toEqual(["4800000"]);
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.invoice_write', 'on', true)");
      await expect(
        db.query(
          `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id, contract_id,
             kind, work_unit_id, part, minutes)
           select $1, $2, $3, u.contract_id, 'work_unit', u.id, 'normal', 720
           from public.work_units u where u.contract_id = $4 and u.work_date = $5`,
          [owner.orgId, rows[0]!.inv, rows[0]!.line, s.contractId, FROM],
        ),
      ).rejects.toMatchObject({ code: "MLNRB" });
    } finally {
      await db.query("rollback");
    }
  });

  it("won't put days back that no price would cover", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-02");
    const late = [{ effective_from: "2026-10-11", lines: [line("1200000")] }];
    expect(
      (await agree(s.contractId, late, { by: owner.client, reason: "Free trial" })).error,
    ).toBeNull();
    const [off] = (await loadRatesWaiting(owner.client, owner.orgId, s.contractId)).write_offs;
    const { error } = await owner.client.rpc("undo_billing_write_off", {
      p_organisation_id: owner.orgId,
      p_write_off_id: off!.id,
      p_reason: "Changed our mind",
    });
    expect(error?.code).toBe("MLNRC");
  });

  it("is kept as written, for every role, the secret key and the database owner", async () => {
    const s = await started();
    const { data } = await writeOff(s.contractId, FROM, "2026-10-03");
    const id = (data as { id: string }).id;
    await expect(
      db.query("update public.billing_write_offs set reason = 'x y z' where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLNRA" });
    await expect(
      db.query("delete from public.billing_write_offs where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLNRA" });
    await expect(db.query("truncate public.billing_write_offs")).rejects.toMatchObject({
      code: "MLTRN",
    });
    const { error } = await admin.from("billing_write_offs").update({ reason: "abc" }).eq("id", id);
    expect(error?.code).toBe("42501");
    for (const user of [hr, lineManager, other]) {
      const read = await user.client.from("billing_write_offs").select("id").eq("id", id);
      expect(read.data ?? []).toEqual([]);
    }
  });
});

/** How the client pays, changed while nothing is agreed. */
function payWay(contractId: string, type: string, unit: string, by = ops.client) {
  return by.rpc("change_client_pay_way", {
    p_organisation_id: owner.orgId,
    p_contract_id: contractId,
    p_type: type,
    p_unit: unit,
  });
}

describe("changing how the client pays", () => {
  it("turns waiting days into the other kind, to the kobo as if it had started that way", async () => {
    // "I don't know yet" is a month; the client then agrees a price per shift.
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    await work(s, "2026-10-01", "2026-10-31", { perDay: 2 });
    expect((await queueOf(s.contractId)).lines).toEqual([]);
    const wrong = await agree(s.contractId, TWO_PRICES);
    expect(wrong.error?.code).toBe("MLNR4");
    const { data, error } = await payWay(s.contractId, "manned_post", "shift");
    expect(error).toBeNull();
    expect(data).toMatchObject({ days: 62 });
    const stored = await db.query(
      `select distinct unit, contract_type, billable from public.work_units where contract_id = $1`,
      [s.contractId],
    );
    expect(stored.rows).toEqual([{ unit: "shift", contract_type: "manned_post", billable: true }]);
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    const twin = await pricedUpFront("manned_post", TWO_PRICES);
    await work(twin, "2026-10-01", "2026-10-31", { perDay: 2 });
    const after = await queueOf(s.contractId);
    expect(after).toEqual(await queueOf(twin.contractId));
    expect(after).toMatchObject({ subtotal: 79_200_000n, vat: 5_940_000n, total: 85_140_000n });

    // And from a shift to an hour to a month.
    const back = await started();
    await work(back, "2026-10-01", "2026-10-31");
    expect((await payWay(back.contractId, "manned_post", "hour")).error).toBeNull();
    expect((await payWay(back.contractId, "fixed_monthly", "shift")).error).toBeNull();
    const month = [{ effective_from: FROM, lines: [line("50000000", { unit: "month" })] }];
    expect((await agree(back.contractId, month)).error).toBeNull();
    const monthTwin = await pricedUpFront("fixed_monthly", month);
    expect(await queueOf(back.contractId)).toEqual(await queueOf(monthTwin.contractId));

    const log = await db.query(
      "select before, after from public.audit_log where entity_id = $1 and action = 'contract.pay_way_changed'",
      [s.contractId],
    );
    expect(log.rows[0]).toMatchObject({
      before: { type: "fixed_monthly" },
      after: { type: "manned_post", unit: "shift", days: 62 },
    });
  });

  it("changes nothing of a cancelled day, another contract or another column", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    const next = await started({ type: "fixed_monthly", unit: "shift" });
    for (const c of [s, next]) await work(c, "2026-10-01", "2026-10-03");
    await inReplica(async () => {
      // Cancelled history, as reopening a day leaves it.
      await db.query("alter table public.work_units disable trigger work_units_guard");
      await db.query(
        `update public.work_units set status = 'cancelled', cancelled_at = now(),
           cancelled_by_decision_id = gen_random_uuid() where contract_id = $1 and work_date = $2`,
        [s.contractId, FROM],
      );
      await db.query("alter table public.work_units enable trigger work_units_guard");
    });
    const rows = async (id: string) =>
      (
        await db.query(
          `select to_jsonb(u) - '{unit,contract_type,billable}'::text[] as rest,
             u.unit, u.contract_type, u.billable, u.status
           from public.work_units u where contract_id = $1 order by id`,
          [id],
        )
      ).rows;
    const [mine, theirs] = [await rows(s.contractId), await rows(next.contractId)];
    expect((await payWay(s.contractId, "manned_post", "hour")).error).toBeNull();
    const now = await rows(s.contractId);
    expect(now.map((r) => r.rest)).toEqual(mine.map((r) => r.rest));
    expect(now.filter((r) => r.status === "cancelled").map((r) => r.unit)).toEqual(["shift"]);
    expect(now.filter((r) => r.status === "approved").map((r) => r.unit)).toEqual(["hour", "hour"]);
    expect(await rows(next.contractId)).toEqual(theirs);
  });

  it("is refused once a price is agreed, by any other route, role or a bad choice", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    await work(s, "2026-10-01", "2026-10-02");
    for (const by of [finance, hr, lineManager, other]) {
      expect((await payWay(s.contractId, "manned_post", "shift", by.client)).error?.code).toBe(
        "42501",
      );
    }
    const card = await payWay(s.contractId, "manned_post", "shift").setHeader(
      "x-metalira-lira-card",
      "1",
    );
    expect(card.error?.code).toBe("MLNRD");
    expect((await payWay(s.contractId, "per_job", "job")).error?.code).toBe("MLNR2");
    expect((await payWay(s.contractId, "manned_post", "visit")).error?.code).toBe("MLNR2");
    expect((await payWay(s.contractId, "fixed_monthly", "shift")).error?.code).toBe("MLNRE");
    // The guards alone, without the function: the contract, its posts and its days.
    const tries: [string, string][] = [
      ["update public.contracts set type = 'manned_post' where id = $1", "MLCO1"],
      ["update public.posts set unit = 'hour' where contract_id = $1", "MLPO1"],
      [
        "update public.work_units set billable = true, contract_type = 'manned_post' where contract_id = $1",
        "MLTA0",
      ],
    ];
    for (const [sql, code] of tries) {
      await expect(db.query(sql, [s.contractId]), sql).rejects.toMatchObject({ code });
    }
    const ordinary = await pricedUpFront("manned_post", TWO_PRICES);
    await work(ordinary, "2026-10-01", "2026-10-02");
    for (const [sql, code] of [
      ["update public.contracts set type = 'fixed_monthly' where id = $1", "MLCO1"],
      ["update public.posts set unit = 'hour' where contract_id = $1", "MLPO1"],
      ["update public.work_units set unit = 'hour' where contract_id = $1", "MLTA0"],
    ] as const) {
      await db.query("begin");
      try {
        // Its own setting opens nothing on a contract with rates.
        await db.query("select set_config('metalira.pay_way_changing', $1, true)", [
          ordinary.contractId,
        ]);
        await expect(db.query(sql, [ordinary.contractId]), sql).rejects.toMatchObject({ code });
      } finally {
        await db.query("rollback");
      }
    }
    // Even with the setting on, a day's minutes, date and person never change.
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.pay_way_changing', $1, true)", [s.contractId]);
      await expect(
        db.query(
          "update public.work_units set quantity_minutes = 1, unit = 'hour' where contract_id = $1",
          [s.contractId],
        ),
      ).rejects.toMatchObject({ code: "MLTA0" });
    } finally {
      await db.query("rollback");
    }
    expect((await payWay(ordinary.contractId, "fixed_monthly", "shift")).error?.code).toBe("MLNRE");
    // Days taken off one post don't fit a monthly amount.
    const oneOff = await started();
    expect(
      (await writeOff(oneOff.contractId, FROM, FROM, finance.client, oneOff.posts[0]!.id)).error,
    ).toBeNull();
    expect((await payWay(oneOff.contractId, "fixed_monthly", "shift")).error?.code).toBe("MLNRE");
  });

  it("gives a day approved while it changes the new kind", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    const second = await pgClient();
    try {
      await db.query("begin");
      await db.query("select set_config('metalira.pay_way_changing', $1, true)", [s.contractId]);
      await db.query("update public.contracts set type = 'manned_post' where id = $1", [
        s.contractId,
      ]);
      await db.query("update public.posts set unit = 'hour' where contract_id = $1", [
        s.contractId,
      ]);
      // An approval that read the contract before the change: it waits, then takes the new kind.
      await second.query("begin");
      await second.query("alter table public.work_units enable always trigger work_units_guard");
      await second.query("set local session_replication_role = replica");
      let done = false;
      const approval = second
        .query<{ unit: string; contract_type: string; billable: boolean }>(
          `insert into public.work_units (
             organisation_id, contract_id, site_id, post_id, shift_id, timesheet_line_id, worker_id,
             kind, work_date, unit, quantity_minutes, ot_minutes, contract_type, billable,
             approved_decision_id
           ) values ($1, $2, $3, $4, gen_random_uuid(), gen_random_uuid(), gen_random_uuid(),
             'shift_post', $5, 'shift', 720, 0, 'fixed_monthly', false, gen_random_uuid())
           returning unit, contract_type, billable`,
          [owner.orgId, s.contractId, siteId, s.posts[0]!.id, FROM],
        )
        .then((r) => {
          done = true;
          return r.rows[0];
        });
      await db.query("select pg_sleep(0.3)");
      expect(done).toBe(false);
      await db.query("commit");
      expect(await approval).toEqual({
        unit: "hour",
        contract_type: "manned_post",
        billable: true,
      });
    } finally {
      await second.query("rollback");
      await second.end();
    }
  });

  it("leaves what payroll reads the same, as agreeing does", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    const { data: worker, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `RF-${randomUUID().slice(0, 6)}`,
        first_name: "Musa",
        last_name: "Rota",
        employment_type: "permanent",
        start_date: "2025-01-06",
        tax_state: "Lagos",
      })
      .select("id")
      .single();
    expect(error).toBeNull();
    const rate = await admin.from("pay_rates").insert({
      organisation_id: owner.orgId,
      worker_id: worker!.id,
      effective_from: "2025-01-06",
      pay_type: "daily",
      daily_rate_kobo: 700_000,
    } as never);
    expect(rate.error).toBeNull();
    // An approved day on the contract's own post, with overtime, as an approval leaves it.
    await inReplica(async () => {
      const [line, unit, sheet, shift, assignment] = Array.from({ length: 5 }, () => randomUUID());
      await db.query(
        `insert into public.timesheets (id, organisation_id, worker_id, period_start, period_end)
         values ($1, $2, $3, '2026-10-20', '2026-11-19')`,
        [sheet, owner.orgId, worker!.id],
      );
      await db.query(
        `insert into public.work_units (id, organisation_id, contract_id, site_id, post_id, shift_id,
           timesheet_line_id, worker_id, kind, work_date, unit, quantity_minutes, ot_minutes,
           contract_type, billable, approved_decision_id)
         values ($1, $2, $3, $4, $5, $6, $7, $8, 'shift_post', '2026-10-27', 'shift', 720, 60,
           'fixed_monthly', false, gen_random_uuid())`,
        [unit, owner.orgId, s.contractId, siteId, s.posts[0]!.id, shift, line, worker!.id],
      );
      await db.query(
        `insert into public.timesheet_lines (id, organisation_id, timesheet_id, worker_id, work_date,
           shift_assignment_id, shift_id, post_id, site_id, scheduled_minutes, worked_minutes,
           ot_minutes, status, work_unit_id)
         values ($1, $2, $3, $4, '2026-10-27', $5, $6, $7, $8, 720, 720, 60, 'approved', $9)`,
        [line, owner.orgId, sheet, worker!.id, assignment, shift, s.posts[0]!.id, siteId, unit],
      );
    });
    const inputs = async () => {
      const { data, error: readError } = await owner.client.rpc("payroll_run_inputs", {
        p_organisation_id: owner.orgId,
        p_period_start: "2026-10-20",
        p_run_id: null as unknown as string,
        p_worker_ids: [worker!.id],
      });
      expect(readError).toBeNull();
      return data;
    };
    const before = await inputs();
    expect(JSON.stringify(before)).toContain("2026-10-27");
    expect((await payWay(s.contractId, "manned_post", "shift")).error).toBeNull();
    expect(await inputs()).toEqual(before);
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    expect(await inputs()).toEqual(before);
  });
});

describe("beside the rest of billing", () => {
  /** Drafts and posts one contract's October work, and gives back the invoice. */
  async function invoiced(contractId: string): Promise<{ id: string; total: string }> {
    await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
      upTo: "2026-10-31",
      clientIds: clientId,
    });
    const { rows } = await db.query<{ id: string; sha: string; total: string }>(
      `select id::text, inputs_sha256 as sha, total_kobo::text as total from public.invoices
       where contract_id = $1 and lifecycle = 'draft'`,
      [contractId],
    );
    expect(rows).toHaveLength(1);
    await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: rows[0]!.id,
      expectedSha: rows[0]!.sha,
      issueDate: today,
    });
    return { id: rows[0]!.id, total: rows[0]!.total };
  }

  it("a rebilled cost invoiced first doesn't block the price, or how the client pays", async () => {
    const s = await started({ type: "fixed_monthly", unit: "shift" });
    await work(s, "2026-10-01", "2026-10-05");
    await runMutation(ctxOf(finance, "finance"), seedCostCategoriesSpec, {});
    const { data } = await finance.client
      .from("cost_categories")
      .select("id, name")
      .eq("organisation_id", owner.orgId);
    await runMutation(ctxOf(finance, "finance"), logCostSpec, {
      categoryId: data!.find((c) => c.name === "Transport")?.id ?? data![0]!.id,
      amount: "30,000.00",
      entryDate: "2026-10-14",
      schedule: "one_off",
      tagKind: "contract",
      tagId: s.contractId,
      rebillable: "on",
      description: "Radio repair at the gate",
    });
    const first = await invoiced(s.contractId);
    expect(first.total).toBe("3225000");
    // The days still wait: the cost's invoice holds none of them.
    expect((await payWay(s.contractId, "manned_post", "shift")).error).toBeNull();
    expect((await queueOf(s.contractId)).held).toBe(5);
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    expect((await queueOf(s.contractId)).subtotal).toBe(6_000_000n);
    expect((await invoiced(s.contractId)).total).toBe("6450000");
  });

  it("a credited invoice's days are billed again at the same agreed price", async () => {
    const s = await started();
    await work(s, "2026-10-15", "2026-10-16");
    expect((await agree(s.contractId, TWO_PRICES)).error).toBeNull();
    const posted = await invoiced(s.contractId);
    expect(posted.total).toBe("2741250");
    const { rows: lines } = await db.query<{ id: string }>(
      "select id::text from public.invoice_lines where invoice_id = $1",
      [posted.id],
    );
    await runMutation(ctxOf(finance, "finance"), postCreditNoteSpec, {
      invoiceId: posted.id,
      reason: "Billed to the wrong address",
      ...Object.fromEntries(
        lines.flatMap((l) => [
          [`line_${l.id}`, "on"],
          [`again_${l.id}`, "on"],
        ]),
      ),
      expectedTotal: posted.total,
      expectedOutstanding: posted.total,
    });
    expect((await queueOf(s.contractId)).subtotal).toBe(2_550_000n);
    expect((await invoiced(s.contractId)).total).toBe(posted.total);
    const back = await ops.client.rpc("take_back_agreed_rates", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_reason: "Typed wrongly",
    });
    expect(back.error?.code).toBe("MLNR8");
  });

  it.each(["weekly", "fortnightly"])("bills a %s contract by its own periods", async (every) => {
    const price = [
      { effective_from: FROM, lines: [line("275001", { unit: "hour" })] },
      { effective_from: "2026-10-16", lines: [line("300007", { unit: "hour" })] },
    ];
    const s = await started({ unit: "hour" });
    const twin = await pricedUpFront("manned_post", price);
    await inReplica(async () => {
      await db.query("update public.posts set unit = 'hour' where contract_id = $1", [
        twin.contractId,
      ]);
      await db.query("update public.contracts set billing_frequency = $2 where id = any ($1)", [
        [s.contractId, twin.contractId],
        every,
      ]);
    });
    for (const c of [s, twin]) await work(c, "2026-10-03", "2026-10-29", { minutes: 487 });
    expect((await agree(s.contractId, price)).error).toBeNull();
    const mine = await queueOf(s.contractId);
    expect(mine.lines.length).toBeGreaterThan(2);
    expect(mine).toEqual(await queueOf(twin.contractId));
  });

  it("a per-visit contract with a shift post can be priced", async () => {
    const s = await started({ type: "per_visit", unit: "visit" });
    const added = await ops.client.rpc("add_post", {
      p_organisation_id: owner.orgId,
      p_contract_id: s.contractId,
      p_site_id: siteId,
      p_post_name: "",
      p_role: "Supervisor",
      p_band: "",
      p_unit: "shift",
      p_from: addDays(today, 1),
      p_days: [1],
      p_start: "08:00",
      p_end: "16:00",
      p_count: 1,
    });
    expect(added.error).toBeNull();
    await work(s, "2026-10-01", "2026-10-02");
    const prices = [
      {
        effective_from: FROM,
        lines: [line("500000", { unit: "visit" }), line("900000", { role: "Supervisor" })],
      },
    ];
    expect((await agree(s.contractId, prices)).error).toBeNull();
    expect((await queueOf(s.contractId)).subtotal).toBe(1_000_000n);
  });

  it("days put back need their own post's price, and a missing one is never hidden", async () => {
    const s = await started({
      posts: [
        { role: "Guard", band: "", days: [1, 2, 3], start: "06:00", end: "18:00", count: 1 },
        { role: "Cleaner", band: "", days: [1, 2, 3], start: "08:00", end: "16:00", count: 1 },
      ],
    });
    const cleaner = s.posts.findIndex((p) => p.role === "Cleaner");
    await work(s, "2026-10-01", "2026-10-03", { post: cleaner });
    // The cleaners' post closed on 10 October and its days won't be billed; guards are priced.
    await inReplica(async () => {
      await db.query(
        `update public.posts set status = 'closed', closed_on = '2026-10-10', closed_reason = 'Post closed'
         where id = $1`,
        [s.posts[cleaner]!.id],
      );
    });
    const off = await writeOff(
      s.contractId,
      FROM,
      "2026-10-10",
      finance.client,
      s.posts[cleaner]!.id,
    );
    expect(off.error).toBeNull();
    expect(
      (await agree(s.contractId, [{ effective_from: FROM, lines: [line("1200000")] }])).error,
    ).toBeNull();
    const undo = await finance.client.rpc("undo_billing_write_off", {
      p_organisation_id: owner.orgId,
      p_write_off_id: (off.data as { id: string }).id,
      p_reason: "They will pay after all",
    });
    expect(undo.error?.code).toBe("MLNRC");
    expect(undo.error!.message).toContain("Cleaner (shift)");
    // Were one there all the same, the money screens would still count it as waiting.
    await inReplica(async () => {
      await db.query("delete from public.billing_write_offs where contract_id = $1", [
        s.contractId,
      ]);
    }).catch(() => undefined);
    const { rows } = await db.query<{ label: string }>(
      "select label from private.days_without_price($1, $2, null, '2026-10-01', '2026-10-31')",
      [owner.orgId, s.contractId],
    );
    expect(rows).toEqual([{ label: "Cleaner (shift)" }]);
  });
});

describe("who and where", () => {
  it("is refused for other roles, another company, through Lira and with billing off", async () => {
    const s = await started();
    const expected = await digestOf(s.contractId);
    for (const by of [finance, hr, lineManager, other]) {
      expect((await agree(s.contractId, TWO_PRICES, { by: by.client, expected })).error?.code).toBe(
        "42501",
      );
      const start = await by.client.rpc("start_rota_without_rates", {
        p_organisation_id: owner.orgId,
        p_rota: rota(),
      });
      expect(start.error?.code).toBe("42501");
    }
    const cross = await other.client.rpc("rates_waiting", {
      p_organisation_id: other.orgId,
      p_contract_id: s.contractId,
    });
    expect(cross.error?.code).toBe("P0002");
    // As a Lira card: the database reads the header the card path sends.
    const { rows } = await db.query<{ name: string; ok: boolean }>(
      `select proname as name, pg_get_functiondef(oid) ~ 'require_rate_waiting_role' as ok
       from pg_proc where pronamespace = 'private'::regnamespace and proname in (
         'start_contract_without_rates', 'start_rota_without_rates', 'agree_contract_rates',
         'take_back_agreed_rates', 'write_off_unpriced_days', 'undo_billing_write_off',
         'change_client_pay_way')`,
    );
    expect(rows).toHaveLength(7);
    for (const r of rows) expect(r.ok, r.name).toBe(true);
    const card = await ops.client
      .rpc("agree_contract_rates", {
        p_organisation_id: owner.orgId,
        p_contract_id: s.contractId,
        p_versions: TWO_PRICES as unknown as Json,
        p_expected: expected,
      })
      .setHeader("x-metalira-lira-card", "1");
    expect(card.error?.code).toBe("MLNRD");
    const org = await createTenantUser("rbr-off", "Billing Off Org");
    await inReplica(async () => {
      await db.query("update public.organisations set billing_enabled = false where id = $1", [
        org.orgId,
      ]);
    });
    const off = await org.client.rpc("start_rota_without_rates", {
      p_organisation_id: org.orgId,
      p_rota: rota(),
    });
    expect(off.error?.code).toBe("MLAR1");
  });

  it("follows what a custom role shows, and shows no amount to one that hides billing", async () => {
    const member = async (
      name: string,
      packs: ("finance" | "ops_manager" | "admin")[],
      areas: string[],
    ) => {
      const role = await owner.client.rpc("create_custom_role", {
        p_organisation_id: owner.orgId,
        p_name: name,
        p_packs: packs,
        p_areas: areas,
      });
      expect(role.error).toBeNull();
      const user = await createTestUser(`rbr-${randomUUID().slice(0, 6)}`);
      const { data: token } = await owner.client.rpc("create_membership_invite", {
        p_organisation_id: owner.orgId,
        p_email: user.email,
        p_role: "custom",
        p_custom_role_id: role.data!,
      });
      expect(
        (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
      ).toBeNull();
      return user;
    };
    const s = await started();
    await work(s, "2026-10-12", "2026-10-13");
    // Clients shown, billing hidden: agrees prices, sees days and no amount, writes nothing off.
    const setter = await member("Rates only", ["ops_manager", "finance"], ["clients", "roster"]);
    const access = accessFromRole("custom", {
      role: { id: randomUUID(), name: "Rates only" },
      packs: ["ops_manager", "finance"],
      areas: ["clients", "roster"],
    });
    const input = {
      contractId: s.contractId,
      versions: JSON.stringify([{ from: FROM, lines: [typed("12,000")] }]),
    };
    const ctx = { supabase: setter.client, userId: setter.id, organisationId: owner.orgId, access };
    const view = await runMutation({ ...ctx, role: "ops_manager" }, previewAgreeSpec, input);
    expect(view.showsMoney).toBe(false);
    expect(view.drafts[0]!.lines[0]).toMatchObject({ quantity: "2", amountKobo: null });
    expect(JSON.stringify(view)).not.toMatch(/2400000|1200000|24,000|12,000/);
    const shown = await runMutation(ctxOf(ops, "ops_manager"), previewAgreeSpec, input);
    expect(shown).toMatchObject({ showsMoney: true, subtotalKobo: "2400000" });
    const late = [{ effective_from: "2026-10-11", lines: [line("1200000")] }];
    const refused = await agree(s.contractId, late, { by: setter.client, reason: "Free trial" });
    expect(refused.error?.code).toBe("MLAR1");
    const own = await writeOff(s.contractId, FROM, FROM, setter.client);
    expect(own.error?.code).toBe("MLAR1");
    // The log an Admin with billing hidden reads holds no amount.
    const agreed = await agree(s.contractId, TWO_PRICES, { by: setter.client });
    expect(agreed.error).toBeNull();
    expect(JSON.stringify(agreed.data)).not.toMatch(/kobo/);
    const logOf = async (reader: { client: Client }) => {
      const { data, error } = await reader.client
        .from("audit_log")
        .select("action, before, after")
        .eq("organisation_id", owner.orgId)
        .or("action.like.contract.%,action.like.billing.days%");
      expect(error).toBeNull();
      return data!;
    };
    const log = await logOf(
      await member("Clients admin", ["admin"], ["clients", "people", "settings"]),
    );
    expect(log.length).toBeGreaterThan(0);
    expect(JSON.stringify(log)).not.toMatch(/kobo/i);
    // Slice 2.6b: with Clients hidden too, the log has none of it.
    expect(await logOf(await member("Office admin", ["admin"], ["people", "settings"]))).toEqual(
      [],
    );
    // Clients hidden: nothing here at all.
    const hidden = await member(
      "Billing only",
      ["ops_manager", "finance"],
      ["unbilled", "invoices"],
    );
    for (const code of [
      (await agree(s.contractId, TWO_PRICES, { by: hidden.client, expected: "x" })).error?.code,
      (await payWay(s.contractId, "manned_post", "hour", hidden.client)).error?.code,
    ]) {
      expect(code).toBe("MLAR1");
    }
  });

  it("is refused in a company Metalira support has banned", async () => {
    const s = await started();
    const expected = await digestOf(s.contractId);
    const hold = (sql: string) => db.query(sql, [owner.orgId, owner.id]);
    await hold(
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
       values ($1, 'ban', 'Test hold', $2)`,
    );
    try {
      for (const call of [
        agree(s.contractId, TWO_PRICES, { expected }),
        payWay(s.contractId, "manned_post", "hour"),
        writeOff(s.contractId, FROM, FROM),
      ]) {
        expect((await call).error).not.toBeNull();
      }
    } finally {
      await hold(
        `update private.platform_company_holds set lifted_at = now(), lifted_by = $2,
           lift_reason = 'Test clean-up' where subject_organisation_id = $1 and lifted_at is null`,
      );
    }
  });

  it("gives the money screens every such day, past the API's 1,000 rows", async () => {
    const org = await createTenantUser("rbr-many", "Many Contracts Org");
    await inReplica(async () => {
      const client = randomUUID();
      await db.query(
        "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Many sites')",
        [client, org.orgId],
      );
      // 1,040 contracts charged by the month, 2 days each in October, at 2 sites each.
      await db.query(
        `with s as (
           insert into public.sites (organisation_id, client_id, kind, name)
           select $1, $2, 'client', 'Site ' || n from generate_series(1, 2) n returning id
         ), c as (
           insert into public.contracts (organisation_id, client_id, reference, name, type,
             start_date, go_live_date, end_date, billing_frequency, vat_applies, status,
             started_without_rates)
           select $1, $2, 'MANY-' || n, 'Contract ' || n, 'fixed_monthly', '2026-10-01',
             '2026-10-01', '2026-10-02', 'monthly', false, 'ended', true
           from generate_series(1, 1040) n returning id
         )
         insert into public.contract_sites (organisation_id, contract_id, site_id)
         select $1, c.id, s.id from c cross join s`,
        [org.orgId, client],
      );
    });
    // And one contract charged per shift, with a day worked in November at each of 1,040 sites.
    await inReplica(async () => {
      await db.query(
        `with cl as (select id from public.clients where organisation_id = $1), c as (
           insert into public.contracts (organisation_id, client_id, reference, name, type,
             start_date, go_live_date, billing_frequency, vat_applies, status, started_without_rates)
           select $1, cl.id, 'WIDE-1', 'Wide', 'manned_post', '2026-11-01', '2026-11-01', 'monthly',
             false, 'active', true from cl returning id, client_id
         ), s as (
           insert into public.sites (organisation_id, client_id, kind, name)
           select $1, c.client_id, 'client', 'Wide site ' || n from c, generate_series(1, 1040) n
           returning id
         ), p as (
           insert into public.posts (organisation_id, contract_id, site_id, name, role, band, unit,
             opened_on)
           select $1, c.id, s.id, 'Guard', 'Guard', 'standard', 'shift', '2026-11-01' from c, s
           returning id, contract_id, site_id
         )
         insert into public.work_units (organisation_id, contract_id, site_id, post_id, shift_id,
           timesheet_line_id, worker_id, kind, work_date, unit, quantity_minutes, ot_minutes,
           contract_type, billable, approved_decision_id)
         select $1, p.contract_id, p.site_id, p.id, gen_random_uuid(), gen_random_uuid(),
           gen_random_uuid(), 'shift_post', '2026-11-02', 'shift', 720, 0, 'manned_post', true,
           gen_random_uuid() from p`,
        [org.orgId],
      );
    });
    const wide = await loadUnpricedDays(org.client, org.orgId, "2026-11-01", "2026-11-01");
    expect(new Set(wide.map((r) => r.siteId)).size).toBe(1040);
    expect(wide).toHaveLength(1040);
    const rows = await loadUnpricedDays(org.client, org.orgId, "2026-10-01", "2026-10-01");
    expect(rows).toHaveLength(1040);
    expect(new Set(rows.map((r) => r.contractId)).size).toBe(1040);
    expect(rows.every((r) => r.waitingDays === 2 && r.siteIds.length === 2)).toBe(true);
  });

  it("gives the money screens the days with no price, and never a ₦0", async () => {
    const s = await started();
    await work(s, "2026-10-01", "2026-10-05");
    await writeOff(s.contractId, "2026-10-01", "2026-10-02");
    const read = (by: Client) =>
      by.rpc("unpriced_days", {
        p_organisation_id: owner.orgId,
        p_from: "2026-10-01",
        p_to: "2026-10-31",
      });
    const { data, error } = await read(finance.client);
    expect(error).toBeNull();
    expect(data!.filter((r) => r.contract_id === s.contractId)).toEqual([
      {
        month: "2026-10-01",
        client_id: clientId,
        contract_id: s.contractId,
        site_id: siteId,
        waiting_days: 3,
        written_off_days: 2,
      },
    ]);
    for (const by of [hr, lineManager, other]) {
      expect((await read(by.client)).error?.code).toBe("42501");
    }
    // What a price would come to needs the pure engine only: no row was written for it.
    const inputs = parseUnbilledInputs(
      (
        await finance.client.rpc("unbilled_inputs", {
          p_organisation_id: owner.orgId,
          p_up_to: today,
        })
      ).data,
    );
    expect(waitingForRates(inputs).find((w) => w.contractId === s.contractId)?.days).toBe(3);
    expect(
      previewAgreedRates(inputs, s.contractId, [
        {
          effectiveFrom: FROM,
          lines: agreeRatesSpec.schema.parse({
            contractId: s.contractId,
            versions: JSON.stringify([{ from: FROM, lines: [typed("12,000")] }]),
          }).versions[0]!.lines,
        },
      ]).subtotalKobo,
    ).toBe(3_600_000n);
  });
});

/** A line as the form sends it. */
function typed(rate: string) {
  return {
    role: "Guard",
    band: "",
    unit: "shift",
    rate,
    otRate: "",
    otMultiplier: "",
    serviceType: "services",
    whtRate: "2",
  };
}
