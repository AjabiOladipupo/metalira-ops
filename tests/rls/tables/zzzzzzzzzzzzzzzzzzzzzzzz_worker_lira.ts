/**
 * Isolation registry for slice 9.6 (worker Lira settings and a worker's own choices). Members hold
 * no write grant on either table (only set_worker_lira and record_worker_lira_choice write them),
 * so every attack is refused. Rows are seeded as the database owner: a switch row (off, which
 * needs no gate) and a worker with a notice reading.
 *
 * Named to sort after the 9.5 registry.
 */
import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const settings = new Map<string, Promise<string>>();
const choices = new Map<string, Promise<string>>();

function once(map: Map<string, Promise<string>>, key: string, make: () => Promise<string>) {
  let p = map.get(key);
  if (!p) {
    p = make();
    map.set(key, p);
  }
  return p;
}

async function seedSetting(orgId: string, actor: string): Promise<string> {
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.worker_lira_settings (organisation_id, enabled, daily_cap, set_by)
       values ($1, false, 100, $2) returning id::text`,
      [orgId, actor],
    );
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

async function seedChoice(orgId: string, actor: string): Promise<string> {
  const db = await pgClient();
  try {
    const { rows: w } = await db.query<{ id: string }>(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, 'ISO-WL-1', 'Isolation', 'Worker', 'permanent', '2025-01-06')
       on conflict do nothing returning id::text`,
      [orgId],
    );
    const workerId =
      w[0]?.id ??
      (
        await db.query<{ id: string }>(
          "select id::text from public.workers where organisation_id = $1 and staff_id = 'ISO-WL-1'",
          [orgId],
        )
      ).rows[0]!.id;
    const { rows } = await db.query<{ id: string }>(
      `insert into public.worker_lira_choices (organisation_id, worker_id, kind, notice_version, created_by)
       values ($1, $2, 'notice_read', '1.0', $3) returning id::text`,
      [orgId, workerId, actor],
    );
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "worker_lira_settings",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await once(settings, side.orgId, () => seedSetting(side.orgId, side.id));
    },
    rowOf: ({ side }) => once(settings, side.orgId, () => seedSetting(side.orgId, side.id)),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      enabled: false,
      daily_cap: 5,
      set_by: attacker.id,
    }),
    patch: { daily_cap: 1 },
  },
  {
    table: "worker_lira_choices",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await once(choices, side.orgId, () => seedChoice(side.orgId, side.id));
    },
    rowOf: ({ side }) => once(choices, side.orgId, () => seedChoice(side.orgId, side.id)),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      worker_id: attacker.id,
      kind: "off",
      created_by: attacker.id,
    }),
    patch: { kind: "on" },
  },
];
