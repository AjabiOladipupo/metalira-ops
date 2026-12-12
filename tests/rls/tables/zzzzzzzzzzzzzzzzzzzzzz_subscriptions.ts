/**
 * Isolation registry for slice 9.4 (Metalira's own subscription billing). Members hold no write
 * grant on any of these tables (the service-role definers write them), so every attack is refused.
 * Each side gets one Lira pack invoice issued, checked out and paid through the real definers as
 * the database owner, which also writes its line, its pack and a notice. The plans are platform
 * reference data (no organisation_id): every signed-in user reads the same rows.
 *
 * Named to sort after the 8.8 registry.
 */
import { randomUUID } from "node:crypto";

import type { PlatformTableSpec, TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  invoiceId: string;
  checkoutId: string;
  paymentId: string;
  packId: string;
  lineId: string;
  countId: string;
  noticeId: string;
  creditNoteId: string;
}

const seeded = new Map<string, Promise<Seeded>>();

async function asOwner<T extends Record<string, unknown>>(
  sql: string,
  params: unknown[],
): Promise<T[]> {
  const db = await pgClient();
  try {
    return (await db.query<T>(sql, params)).rows;
  } finally {
    await db.end();
  }
}

async function seed(orgId: string, actor: string): Promise<Seeded> {
  const invoice = await asOwner<{ id: string }>(
    `select id::text from public.issue_subscription_invoice(
       $1, 'lira_pack', 'complete', 'monthly', current_date, current_date + 1, current_date,
       current_date, null,
       '[{"kind":"lira_pack","description":"Lira questions","quantity":1,"unit_kobo":"1000000","amount_kobo":"1000000"}]'::jsonb,
       false, 0, null, 'sandbox', 1000000, $2)`,
    [orgId, actor],
  );
  const invoiceId = invoice[0]!.id;
  const reference = `MLSUB-ISO-${randomUUID().slice(0, 12)}`;
  const checkout = await asOwner<{ id: string }>(
    `select id::text from public.begin_subscription_checkout($1, $2, $3, 'sandbox', $4)`,
    [orgId, invoiceId, reference, actor],
  );
  const paid = await asOwner<{ payment_id: string }>(
    `select payment_id::text from public.record_subscription_payment(
       $1, $2, 'successful', 1000000, 'NGN', 'test', 'sandbox', now(), 'CARD')`,
    [`ISO|${randomUUID().slice(0, 18)}`, reference],
  );
  const [pack] = await asOwner<{ id: string }>(
    "select id::text from public.lira_question_packs where invoice_id = $1",
    [invoiceId],
  );
  const [line] = await asOwner<{ id: string }>(
    "select id::text from public.subscription_invoice_lines where invoice_id = $1",
    [invoiceId],
  );
  const [count] = await asOwner<{ id: string }>(
    "select id::text from public.subscription_count_active_workers($1, current_date - 30, current_date)",
    [orgId],
  );
  await asOwner("select public.claim_subscription_notice($1, $2, 'paid')", [orgId, invoiceId]);
  const [notice] = await asOwner<{ id: string }>(
    "select id::text from public.subscription_notices where organisation_id = $1 and invoice_id = $2",
    [orgId, invoiceId],
  );
  const [credit] = await asOwner<{ id: string }>(
    "select id::text from private.issue_subscription_credit_note($1, 'Isolation test refund', 'Test')",
    [invoiceId],
  );
  return {
    creditNoteId: credit!.id,
    invoiceId,
    checkoutId: checkout[0]!.id,
    paymentId: paid[0]!.payment_id,
    packId: pack!.id,
    lineId: line!.id,
    countId: count!.id,
    noticeId: notice!.id,
  };
}

function seededFor(side: { orgId: string; id: string }): Promise<Seeded> {
  let s = seeded.get(side.orgId);
  if (!s) {
    s = seed(side.orgId, side.id);
    seeded.set(side.orgId, s);
  }
  return s;
}

const byOrg = {
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side: { orgId: string }) => side.orgId,
} as const;

export const tables: TableSpec[] = [
  {
    table: "company_subscriptions",
    ...byOrg,
    rowOf: async ({ side }) => {
      const [row] = await asOwner<{ id: string }>(
        "select id::text from public.company_subscriptions where organisation_id = $1",
        [side.orgId],
      );
      return row!.id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      trial_started_on: "2026-12-01",
      trial_ends_on: "2027-12-01",
    }),
    patch: { status: "active", discount_bps: 10000, discount_reason: "Attack" },
  },
  {
    table: "subscription_worker_counts",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).countId,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      period_start: "2026-01-01",
      period_end: "2026-02-01",
      worker_count: 0,
      worker_ids: [],
    }),
    patch: { worker_count: 0, worker_ids: [] },
  },
  {
    table: "subscription_invoices",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).invoiceId,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      number: "MLS-999999",
      kind: "lira_pack",
    }),
    patch: { total_kobo: 1 },
  },
  {
    table: "subscription_invoice_lines",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).lineId,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      line_no: 9,
      kind: "lira_pack",
      description: "x",
      quantity: 1,
      unit_kobo: 1,
      amount_kobo: 1,
    }),
    patch: { amount_kobo: 1, unit_kobo: 1 },
  },
  {
    table: "subscription_checkouts",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).checkoutId,
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      payment_reference: "MLSUB-ATTACK-0000000",
      amount_kobo: 1,
      provider_env: "sandbox",
      created_by: attacker.id,
    }),
    patch: { amount_kobo: 1 },
  },
  {
    table: "subscription_payments",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).paymentId,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      checkout_id: randomUUID(),
      provider: "test",
      provider_env: "sandbox",
      transaction_reference: "ATTACK|1",
      amount_kobo: 1,
      currency: "NGN",
      paid_at: "2026-12-12T00:00:00Z",
      receipt_number: "MLR-999999",
    }),
    patch: { amount_kobo: 1 },
  },
  {
    table: "lira_question_packs",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).packId,
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      invoice_id: randomUUID(),
      questions: 100000,
      valid_month: "2026-12-01",
    }),
    patch: { questions: 100000 },
  },
  {
    table: "subscription_notices",
    ...byOrg,
    seed: async ({ side }) => {
      await seededFor(side);
    },
    rowOf: async ({ side }) => (await seededFor(side)).noticeId,
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, kind: "trial_ending" }),
    patch: { kind: "read_only" },
  },
];

tables.push({
  table: "subscription_credit_notes",
  ...byOrg,
  seed: async ({ side }) => {
    await seededFor(side);
  },
  rowOf: async ({ side }) => (await seededFor(side)).creditNoteId,
  attackInsert: ({ victim }) => ({
    organisation_id: victim.orgId,
    invoice_id: randomUUID(),
    number: "MLC-999999",
    reason: "Attack",
    net_kobo: 0,
    vat_kobo: 0,
    total_kobo: 0,
    refund_due: true,
    issued_by: "Attacker",
    issue_date: "2026-12-12",
  }),
  patch: { refund_due: false },
});

export const platformTables: PlatformTableSpec[] = [
  {
    table: "subscription_plans",
    key: "id",
    noOrganisationIdReason:
      "Metalira's subscription plans (slice 9.4): the same prices for every company, written only by migrations.",
    rowOf: async () => {
      const [row] = await asOwner<{ id: string }>(
        "select id::text from public.subscription_plans where code = 'operations' order by effective_from limit 1",
        [],
      );
      return row!.id;
    },
    attackInsert: () => ({
      code: "operations",
      name: "Cheap",
      effective_from: "2026-12-13",
      company_fee_kobo: 0,
      worker_rate_kobo: 0,
      worker_rate_band2_kobo: 0,
      worker_rate_band3_kobo: 0,
      includes_workers: true,
      lira_questions: 100000,
      worker_lira: true,
    }),
    patch: { company_fee_kobo: 0 },
  },
];
