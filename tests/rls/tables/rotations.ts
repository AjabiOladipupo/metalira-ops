/**
 * Isolation registry for slice L2.19: rotation patterns and workers' rotations (dated versions).
 * Loads after business.ts (Gate A · Day, open from 1 Nov 2026 at an active client site) and
 * people.ts (a worker). Seeded with the secret key, which may start a version in the past (a
 * signed-in member starts from tomorrow).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import type { Client } from "../helpers/supabase";

async function firstId(
  admin: Client,
  table: "posts" | "workers" | "rotation_patterns",
  orgId: string,
): Promise<string> {
  const { data, error } = await admin
    .from(table)
    .select("id")
    .eq("organisation_id", orgId)
    .order("created_at")
    .limit(1)
    .single();
  if (error) throw new Error(`${table}: ${error.message}`);
  return data.id;
}

export const tables: TableSpec[] = [
  {
    table: "rotation_patterns",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const { error } = await admin
        .from("rotation_patterns")
        .insert({ organisation_id: side.orgId, name: "5 on, 2 off", cycle: "DDDDDOO" });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "rotation_patterns", side.orgId),
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      name: "Planted",
      cycle: "DO",
    }),
    patch: { archived_at: "2099-01-01T00:00:00Z" },
  },
  {
    table: "worker_rotations",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const [pattern, post, worker] = await Promise.all([
        firstId(admin, "rotation_patterns", side.orgId),
        firstId(admin, "posts", side.orgId),
        firstId(admin, "workers", side.orgId),
      ]);
      const { error } = await admin.from("worker_rotations").insert({
        organisation_id: side.orgId,
        worker_id: worker,
        pattern_id: pattern,
        post_id: post,
        anchor_date: "2026-11-02",
        effective_from: "2026-11-02",
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("worker_rotations")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("created_at")
        .limit(1);
      if (error) throw new Error(error.message);
      const id = data?.[0]?.id;
      if (!id) throw new Error("fixture row not found in worker_rotations");
      return id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      worker_id: randomUUID(),
      pattern_id: randomUUID(),
      post_id: randomUUID(),
      anchor_date: "2099-01-01",
      effective_from: "2099-01-01",
    }),
    patch: { effective_to: "2099-12-31" },
  },
];
