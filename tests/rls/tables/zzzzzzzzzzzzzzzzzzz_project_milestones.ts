/**
 * Isolation registry for slice 8.5 (project milestones, phase reviews, their decisions and the
 * client accept links). Rows are written as the database owner: the tables are written only
 * through the slice's functions, and members hold no write grants, so every attack is refused
 * (and the rows are insert-only, MLMS1, whoever writes). A link's hash is never granted to
 * members, so its row is read without it.
 *
 * Slice 8.7 adds project_milestone_billing_stops (review L1), written the same way.
 *
 * Named to sort after the project budget registry.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

interface Seeded {
  project: string;
  phase: string;
  contract: string;
  milestone: string;
  review: string;
  decision: string;
  link: string;
  stop: string;
}

const seeded = new Map<string, Promise<Seeded>>();

function seedMilestone(orgId: string, actor: string): Promise<Seeded> {
  const existing = seeded.get(orgId);
  if (existing) return existing;
  const made = (async () => {
    const db = await pgClient();
    try {
      const client = randomUUID();
      const contract = randomUUID();
      await db.query(`insert into public.clients (id, organisation_id, name) values ($1, $2, $3)`, [
        client,
        orgId,
        `Isolation milestone client ${client.slice(0, 8)}`,
      ]);
      await db.query(
        `insert into public.contracts (id, organisation_id, client_id, reference, name, type,
           start_date, go_live_date, billing_frequency, vat_applies, status)
         values ($1, $2, $3, $4, 'Isolation project contract', 'fixed_monthly', '2026-09-01',
           '2026-09-01', 'monthly', true, 'draft')`,
        [contract, orgId, client, `ISO-MS-${contract.slice(0, 6)}`],
      );
      const project = await db.query<{ id: string }>(
        `insert into public.projects (organisation_id, name, project_type, client_id, contract_id,
           status)
         values ($1, 'Isolation milestone project', 'client', $2, $3, 'active') returning id::text`,
        [orgId, client, contract],
      );
      const projectId = project.rows[0]!.id;
      const phase = await db.query<{ id: string }>(
        `insert into public.project_phases (organisation_id, project_id, name, position)
         values ($1, $2, 'Isolation phase', 1) returning id::text`,
        [orgId, projectId],
      );
      const phaseId = phase.rows[0]!.id;
      const milestone = randomUUID();
      await db.query(
        `insert into public.project_milestones (id, organisation_id, project_id, phase_id, version,
           amount_kobo, service_type, wht_rate_bps, contract_id, created_by)
         values ($1, $2, $3, $4, 1, 100000, 'services', 200, $5, $6)`,
        [milestone, orgId, projectId, phaseId, contract, actor],
      );
      const review = randomUUID();
      await db.query(
        `insert into public.project_phase_reviews (id, organisation_id, project_id, phase_id,
           milestone_id, note, requested_by)
         values ($1, $2, $3, $4, $5, 'Isolation hand-over', $6)`,
        [review, orgId, projectId, phaseId, milestone, actor],
      );
      const link = randomUUID();
      await db.query(
        `insert into public.project_review_links (id, organisation_id, project_id, review_id,
           token_hash, expires_at, created_by)
         values ($1, $2, $3, $4, decode(repeat('ab', 32), 'hex'), now() + interval '14 days', $5)`,
        [link, orgId, projectId, review, actor],
      );
      const decision = randomUUID();
      await db.query(
        `insert into public.project_phase_review_decisions (id, organisation_id, project_id,
           review_id, decision, route, reason, decided_by, decided_on)
         values ($1, $2, $3, $4, 'returned', 'manager', 'Isolation reason', $5, current_date)`,
        [decision, orgId, projectId, review, actor],
      );
      // Slice 8.7 (review L1): a "don't bill again" decision on the review.
      const stop = randomUUID();
      await db.query(
        `insert into public.project_milestone_billing_stops (id, organisation_id, project_id,
           review_id, reason, decided_by)
         values ($1, $2, $3, $4, 'Isolation stop', $5)`,
        [stop, orgId, projectId, review, actor],
      );
      return {
        stop,
        project: projectId,
        phase: phaseId,
        contract,
        milestone,
        review,
        decision,
        link,
      };
    } finally {
      await db.end();
    }
  })();
  seeded.set(orgId, made);
  return made;
}

export const tables: TableSpec[] = [
  {
    table: "project_milestones",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedMilestone(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedMilestone(side.orgId, side.id)).milestone,
    attackInsert: ({ victim, attacker }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      phase_id: randomUUID(),
      version: 1,
      amount_kobo: 1,
      service_type: "services",
      wht_rate_bps: 0,
      contract_id: randomUUID(),
      created_by: attacker.id,
    }),
    patch: { amount_kobo: 999 },
  },
  {
    table: "project_phase_reviews",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedMilestone(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedMilestone(side.orgId, side.id)).review,
    attackInsert: ({ victim, attacker }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      phase_id: randomUUID(),
      note: "Attack",
      requested_by: attacker.id,
    }),
    patch: { note: "Changed" },
  },
  {
    table: "project_phase_review_decisions",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedMilestone(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedMilestone(side.orgId, side.id)).decision,
    attackInsert: ({ victim, attacker }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      review_id: randomUUID(),
      decision: "approved",
      route: "manager",
      decided_by: attacker.id,
      decided_on: "2026-12-11",
    }),
    patch: { decision: "approved" },
  },
  {
    table: "project_review_links",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    // The hash is never granted to members.
    selectColumns: "id, organisation_id, project_id, review_id, expires_at, created_at",
    seed: async ({ side }) => {
      await seedMilestone(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedMilestone(side.orgId, side.id)).link,
    attackInsert: ({ victim, attacker }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      review_id: randomUUID(),
      token_hash: `\\x${"cd".repeat(32)}`,
      expires_at: "2027-01-01T00:00:00Z",
      created_by: attacker.id,
    }),
    patch: { expires_at: "2030-01-01T00:00:00Z" },
  },
  {
    table: "project_milestone_billing_stops",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedMilestone(side.orgId, side.id);
    },
    rowOf: async ({ side }) => (await seedMilestone(side.orgId, side.id)).stop,
    attackInsert: ({ victim, attacker }) => ({
      id: randomUUID(),
      organisation_id: victim.orgId,
      project_id: randomUUID(),
      review_id: randomUUID(),
      reason: "Attack",
      decided_by: attacker.id,
    }),
    patch: { reason: "Changed" },
  },
];
