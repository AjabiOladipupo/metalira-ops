/**
 * Isolation registry for employee ID cards. Members hold no write grants on any of the four tables
 * (only the ID card functions write them), so every attack is refused. Rows are seeded as the
 * database owner, one set a company.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  worker: string;
  setting: string;
  notice: string;
  card: string;
  event: string;
}

const seeded = new Map<string, Promise<Seeded>>();
/** The same, once made: an attack is built without waiting. */
const ready = new Map<string, Seeded>();

function seed(orgId: string, userId: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const one = async (sql: string, params: unknown[]) =>
        (await db.query<{ id: string }>(sql, params)).rows[0]!.id;
      const worker = await one(
        `insert into public.workers
           (organisation_id, staff_id, first_name, last_name, job_title, employment_type, start_date)
         values ($1, $2, 'Card', 'Holder', 'Guard', 'permanent', '2025-01-06') returning id::text`,
        [orgId, `ID-${randomUUID().slice(0, 8)}`],
      );
      const setting = await one(
        `insert into public.id_card_settings (organisation_id, enabled, set_by)
         values ($1, true, $2) returning id::text`,
        [orgId, userId],
      );
      const notice = await one(
        `insert into public.id_card_notices
           (organisation_id, worker_id, notice_version, source, recorded_by)
         values ($1, $2, '0.1', 'given', $3) returning id::text`,
        [orgId, worker, userId],
      );
      const id = randomUUID();
      const card = await one(
        `insert into public.id_cards
           (id, organisation_id, worker_id, card_number, full_name, job_title, staff_id, issued_on,
            valid_until, photo_source, photo_ext, photo_path, photo_confirmed_by, self_confirmed,
            notice_id, code_hash, code_key_version)
         values ($1::uuid, $2::uuid, $3, 1, 'Card Holder', 'Guard', 'ID-1', current_date,
                 current_date + 364, 'card', 'webp', $2::text || '/' || $1::text || '.webp', $4,
                 false, $5, $6, 1)
         returning id::text`,
        [id, orgId, worker, userId, notice, randomBytes(32)],
      );
      const event = await one(
        `insert into public.id_card_events (organisation_id, card_id, worker_id, kind, reason, actor_id)
         values ($1, $2, $3, 'lost', 'Lost on a bus', $4) returning id::text`,
        [orgId, card, worker, userId],
      );
      const rows = { worker, setting, notice, card, event };
      ready.set(orgId, rows);
      return rows;
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

const spec = (
  table: string,
  of: keyof Seeded,
  insert: (rows: Seeded, orgId: string, userId: string) => Record<string, unknown>,
  patch: Record<string, unknown>,
  selectColumns?: string,
): TableSpec => ({
  table,
  key: "id",
  tenantColumn: "organisation_id",
  tenantValue: (side) => side.orgId,
  seed: async ({ side }) => {
    await seed(side.orgId, side.id);
  },
  rowOf: async ({ side }) => (await seed(side.orgId, side.id))[of],
  attackInsert: ({ victim, attacker }) => insert(ready.get(victim.orgId)!, victim.orgId, attacker.id),
  ...(selectColumns ? { selectColumns } : {}),
  patch,
});

export const tables: TableSpec[] = [
  spec(
    "id_card_settings",
    "setting",
    (_rows, org, user) => ({ organisation_id: org, enabled: false, set_by: user }),
    { enabled: false },
  ),
  spec(
    "id_card_notices",
    "notice",
    (rows, org, user) => ({
      organisation_id: org,
      worker_id: rows.worker,
      notice_version: "0.1",
      source: "given",
      recorded_by: user,
    }),
    { notice_version: "9.9" },
  ),
  spec(
    "id_cards",
    "card",
    (rows, org, user) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: org,
        worker_id: rows.worker,
        card_number: 2,
        full_name: "Someone Else",
        job_title: "Guard",
        staff_id: "ID-2",
        issued_on: "2026-12-22",
        valid_until: "2027-12-21",
        photo_source: "card",
        photo_ext: "webp",
        photo_path: `${org}/${id}.webp`,
        photo_confirmed_by: user,
        self_confirmed: false,
        notice_id: rows.notice,
        code_hash: `\\x${"ab".repeat(32)}`,
        code_key_version: 1,
      };
    },
    { full_name: "Tampered" },
    // The code's hash is read by the server only.
    "id, organisation_id, worker_id, full_name, photo_path",
  ),
  spec(
    "id_card_events",
    "event",
    (rows, org, user) => ({
      organisation_id: org,
      card_id: rows.card,
      worker_id: rows.worker,
      kind: "ended",
      reason: "Tampered",
      actor_id: user,
    }),
    { reason: "Tampered" },
  ),
];
