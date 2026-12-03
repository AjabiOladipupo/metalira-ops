/**
 * Slice 6.10 (Phase 6 review fix-ups, 20261203100000_phase_6_fixups.sql) against the real
 * database:
 * - Versioned rates (rule 3): rate_cards_guard and rate_card_lines_guard fire ENABLE ALWAYS, so
 *   even the database owner in replica mode can't add a backdated version to a live contract or
 *   change the lines of a version in force.
 * - Timesheet corrections: a "set minutes" correction's worked and overtime minutes together are
 *   at most 1,440, checked on new rows (NOT VALID keeps the rows already written).
 * - The new reversal check on WHT credit notes fires always (its behaviour is in
 *   credit-notes.test.ts); receipt sends and the cancelled copy are in
 *   collections-done-when.test.ts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTenantUser, pgClient, type TenantUser } from "./helpers/supabase";

let db: pg.Client;
let owner: TenantUser;
let contractId: string;
let cardId: string;

beforeAll(async () => {
  db = await pgClient();
  owner = await createTenantUser("fixups-owner", "Fix-ups Org");
  const clientId = randomUUID();
  contractId = randomUUID();
  cardId = randomUUID();
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.clients (id, organisation_id, name) values ($1, $2, 'Fix-ups client')`,
      [clientId, owner.orgId],
    );
    // A past-dated card goes on while the contract is a draft; then the contract goes live.
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
         start_date, go_live_date, billing_frequency, vat_applies, status, activated_at)
       values ($1, $2, $3, $4, 'Fix-ups guarding', 'manned_post', '2026-09-01', '2026-09-01',
         'monthly', true, 'draft', now())`,
      [contractId, owner.orgId, clientId, `FIX-${contractId.slice(0, 6)}`],
    );
    await db.query(
      `insert into public.rate_cards (id, organisation_id, contract_id, effective_from)
       values ($1, $2, $3, '2026-09-01')`,
      [cardId, owner.orgId, contractId],
    );
    await db.query(
      `insert into public.rate_card_lines (organisation_id, rate_card_id, role, band, unit,
         rate_kobo, service_type, wht_rate_bps, sort_order)
       values ($1, $2, 'Guard', 'Day', 'shift', 1250000, 'services', 200, 0)`,
      [owner.orgId, cardId],
    );
    await db.query(`update public.contracts set status = 'active' where id = $1`, [contractId]);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}, 60_000);

afterAll(async () => {
  await db?.end();
});

/** Runs `sql` as the database owner in replica mode and returns the SQLSTATE it was refused with. */
async function replicaRefusal(sql: string, params: unknown[]): Promise<string | undefined> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  } finally {
    await db.query("rollback");
  }
}

describe("rate card guards fire always", () => {
  it("marks both guards as firing always", async () => {
    const { rows } = await db.query<{ tgname: string; tgenabled: string }>(
      `select tgname, tgenabled from pg_trigger
       where tgname in ('rate_cards_guard', 'rate_card_lines_guard', 'payment_allocations_wht_note_check')
       order by tgname`,
    );
    expect(rows).toEqual([
      { tgname: "payment_allocations_wht_note_check", tgenabled: "A" },
      { tgname: "rate_card_lines_guard", tgenabled: "A" },
      { tgname: "rate_cards_guard", tgenabled: "A" },
    ]);
  });

  it("refuses a backdated version and edits to a version in force, in replica mode too", async () => {
    expect(
      await replicaRefusal(
        `insert into public.rate_cards (organisation_id, contract_id, effective_from)
         values ($1, $2, '2026-10-01')`,
        [owner.orgId, contractId],
      ),
    ).toBe("MLRC2");
    expect(
      await replicaRefusal(
        `update public.rate_cards set effective_from = '2026-09-02' where id = $1`,
        [cardId],
      ),
    ).toBe("MLRC1");
    expect(await replicaRefusal(`delete from public.rate_cards where id = $1`, [cardId])).toBe(
      "MLRC1",
    );
    expect(
      await replicaRefusal(
        `insert into public.rate_card_lines (organisation_id, rate_card_id, role, band, unit,
           rate_kobo, service_type, wht_rate_bps, sort_order)
         values ($1, $2, 'Guard', 'Night', 'shift', 1500000, 'services', 200, 1)`,
        [owner.orgId, cardId],
      ),
    ).toBe("MLRC1");
    expect(
      await replicaRefusal(`delete from public.rate_card_lines where rate_card_id = $1`, [cardId]),
    ).toBe("MLRC1");
  });
});

describe("timesheet corrections", () => {
  it("checks worked and overtime minutes together on new rows", async () => {
    const { rows } = await db.query<{ convalidated: boolean; def: string }>(
      `select convalidated, pg_get_constraintdef(oid) as def from pg_constraint
       where conname = 'timesheet_corrections_day_total'`,
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.def).toMatch(/minutes \+ COALESCE\(ot_minutes, 0\)\) <= 1440/);
  });
});
