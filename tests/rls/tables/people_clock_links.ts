/**
 * Isolation registry for slice MC.1: manager clock-in links. Loads after people.ts (a worker).
 * Seeded with the secret key as a pending link from the side's owner login to the company's first
 * worker (signed-in members start links only through public.start_manager_clock_link, which needs
 * a matching email). Nobody signed in writes the table at all.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";

export const tables: TableSpec[] = [
  {
    table: "manager_clock_links",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const [worker, membership] = await Promise.all([
        admin
          .from("workers")
          .select("id")
          .eq("organisation_id", side.orgId)
          .order("created_at")
          .limit(1)
          .single(),
        admin
          .from("memberships")
          .select("id")
          .eq("organisation_id", side.orgId)
          .eq("user_id", side.id)
          .single(),
      ]);
      if (worker.error) throw new Error(`workers: ${worker.error.message}`);
      if (membership.error) throw new Error(`memberships: ${membership.error.message}`);
      const { error } = await admin.from("manager_clock_links").insert({
        organisation_id: side.orgId,
        worker_id: worker.data.id,
        membership_id: membership.data.id,
        manager_user_id: side.id,
        requested_by: side.id,
        expires_at: new Date(Date.now() + 14 * 86_400_000).toISOString(),
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("manager_clock_links")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("requested_at")
        .limit(1);
      if (error) throw new Error(error.message);
      const id = data?.[0]?.id;
      if (!id) throw new Error("fixture row not found in manager_clock_links");
      return id;
    },
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      membership_id: randomUUID(),
      manager_user_id: attacker.id,
      requested_by: attacker.id,
      expires_at: "2099-01-01T00:00:00Z",
    }),
    patch: { status: "cancelled" },
  },
];
