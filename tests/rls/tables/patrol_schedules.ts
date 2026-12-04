/**
 * Isolation registry for slice L2.11: a site's patrol rounds, as dated versions. Loads after
 * business.ts, which seeds the "Tower lobby" site and its checkpoint. Seeded with the secret key,
 * which may start a version in the past (a signed-in member starts from today).
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";

export const tables: TableSpec[] = [
  {
    table: "patrol_schedules",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const site = await admin
        .from("sites")
        .select("id")
        .eq("organisation_id", side.orgId)
        .eq("name", "Tower lobby")
        .limit(1)
        .single();
      if (site.error) throw new Error(site.error.message);
      const { error } = await admin.from("patrol_schedules").insert({
        organisation_id: side.orgId,
        site_id: site.data.id,
        effective_from: "2026-01-01",
        days_of_week: [1, 2, 3, 4, 5, 6, 7],
        start_time: "22:00",
        end_time: "06:00",
        every_minutes: 120,
        grace_minutes: 15,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: async ({ admin, side }) => {
      const { data, error } = await admin
        .from("patrol_schedules")
        .select("id")
        .eq("organisation_id", side.orgId)
        .order("created_at")
        .limit(1);
      if (error) throw new Error(error.message);
      const id = data?.[0]?.id;
      if (!id) throw new Error("fixture row not found in patrol_schedules");
      return id;
    },
    attackInsert: ({ victim }) => ({
      organisation_id: victim.orgId,
      site_id: randomUUID(),
      effective_from: "2099-01-01",
      days_of_week: [1],
      start_time: "22:00",
      end_time: "06:00",
      every_minutes: 120,
    }),
    patch: { effective_to: "2099-12-31" },
  },
];
