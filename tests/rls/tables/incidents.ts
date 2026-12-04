/**
 * Isolation registry for slice L2.17: the incident log. Loads after business.ts, which seeds the
 * "Tower lobby" site. The kinds come from the organisation trigger (six seeded per company).
 * Rows are seeded with the secret key: incidents, notes and photos are written only through the
 * database functions for anyone signed in, and are append-only.
 */
import { randomUUID } from "node:crypto";

import type { Client } from "../helpers/supabase";
import type { TableSpec } from "../helpers/registry";

async function firstId(admin: Client, table: string, orgId: string): Promise<string> {
  const { data, error } = await admin
    .from(table as "incidents")
    .select("id")
    .eq("organisation_id", orgId)
    .order("created_at")
    .limit(1);
  if (error) throw new Error(error.message);
  const id = data?.[0]?.id;
  if (!id) throw new Error(`fixture row not found in ${table}`);
  return id;
}

async function towerLobby(admin: Client, orgId: string): Promise<string> {
  const site = await admin
    .from("sites")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("name", "Tower lobby")
    .limit(1)
    .single();
  if (site.error) throw new Error(site.error.message);
  return site.data.id;
}

export const tables: TableSpec[] = [
  {
    table: "incident_kinds",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    rowOf: ({ admin, side }) => firstId(admin, "incident_kinds", side.orgId),
    attackInsert: ({ victim }) => ({ organisation_id: victim.orgId, name: "Planted kind" }),
    patch: { name: "Renamed kind" },
  },
  {
    table: "incidents",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const siteId = await towerLobby(admin, side.orgId);
      const kindId = await firstId(admin, "incident_kinds", side.orgId);
      const { error } = await admin.from("incidents").insert({
        organisation_id: side.orgId,
        site_id: siteId,
        occurred_at: "2026-01-02T22:00:00Z",
        kind_id: kindId,
        current_kind_id: kindId,
        severity: "medium",
        current_severity: "medium",
        title: "Side gate found open",
        description: "The side gate was open at the 22:00 round.",
        source: "screen",
        reported_by: side.id,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "incidents", side.orgId),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      site_id: randomUUID(),
      occurred_at: "2026-01-02T22:00:00Z",
      kind_id: randomUUID(),
      current_kind_id: randomUUID(),
      severity: "low",
      current_severity: "low",
      title: "Planted",
      description: "Planted",
      source: "screen",
      reported_by: attacker.id,
    }),
    patch: { status: "closed" },
  },
  {
    table: "incident_notes",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const incidentId = await firstId(admin, "incidents", side.orgId);
      const { error } = await admin.from("incident_notes").insert({
        organisation_id: side.orgId,
        incident_id: incidentId,
        kind: "note",
        body: "Gate locked again at 22:15.",
        author_id: side.id,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "incident_notes", side.orgId),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      incident_id: randomUUID(),
      kind: "note",
      body: "Planted",
      author_id: attacker.id,
    }),
    patch: { body: "Changed" },
  },
  {
    table: "incident_photos",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ admin, side }) => {
      const incidentId = await firstId(admin, "incidents", side.orgId);
      const { error } = await admin.from("incident_photos").insert({
        organisation_id: side.orgId,
        incident_id: incidentId,
        position: 1,
        storage_path: `${side.orgId}/${incidentId}/1.webp`,
        content_type: "image/webp",
        size_bytes: 1024,
        uploaded_by: side.id,
      });
      if (error) throw new Error(error.message);
    },
    rowOf: ({ admin, side }) => firstId(admin, "incident_photos", side.orgId),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      incident_id: randomUUID(),
      position: 2,
      storage_path: `${victim.orgId}/${randomUUID()}/2.webp`,
      content_type: "image/webp",
      size_bytes: 10,
      uploaded_by: attacker.id,
    }),
    patch: { size_bytes: 20 },
  },
];
