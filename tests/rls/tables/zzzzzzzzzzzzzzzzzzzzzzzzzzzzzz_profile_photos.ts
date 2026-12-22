/**
 * Isolation registry for profile pictures. Members hold no write grants on either table (only the
 * profile photo functions write them), so every attack is refused. Rows are seeded as the
 * database owner, one a company, for the side's own login.
 */
import { randomUUID } from "node:crypto";

import type { TableSpec } from "../helpers/registry";
import { pgClient } from "../helpers/supabase";

const photos = new Map<string, string>();
const notices = new Map<string, string>();

async function seedPhoto(orgId: string, userId: string): Promise<string> {
  const existing = photos.get(orgId);
  if (existing) return existing;
  const id = randomUUID();
  const db = await pgClient();
  try {
    await db.query(
      `insert into public.profile_photos
         (id, organisation_id, user_id, file_ext, storage_path, size_bytes, notice_version, status, shown_at)
       values ($1::uuid, $2::uuid, $3, 'webp', $2::text || '/' || $1::text || '.webp', 1000, '0.1',
               'current', now())`,
      [id, orgId, userId],
    );
  } finally {
    await db.end();
  }
  photos.set(orgId, id);
  return id;
}

async function seedNotice(orgId: string, userId: string): Promise<string> {
  const existing = notices.get(orgId);
  if (existing) return existing;
  const db = await pgClient();
  try {
    const { rows } = await db.query<{ id: string }>(
      `insert into public.profile_photo_notices (organisation_id, user_id, notice_version)
       values ($1, $2, '0.1') returning id::text`,
      [orgId, userId],
    );
    notices.set(orgId, rows[0]!.id);
    return rows[0]!.id;
  } finally {
    await db.end();
  }
}

export const tables: TableSpec[] = [
  {
    table: "profile_photos",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedPhoto(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedPhoto(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => {
      const id = randomUUID();
      return {
        id,
        organisation_id: victim.orgId,
        user_id: attacker.id,
        file_ext: "webp",
        storage_path: `${victim.orgId}/${id}.webp`,
        notice_version: "0.1",
      };
    },
    patch: { ended_reason: "tampered" },
  },
  {
    table: "profile_photo_notices",
    key: "id",
    tenantColumn: "organisation_id",
    tenantValue: (side) => side.orgId,
    seed: async ({ side }) => {
      await seedNotice(side.orgId, side.id);
    },
    rowOf: ({ side }) => seedNotice(side.orgId, side.id),
    attackInsert: ({ victim, attacker }) => ({
      organisation_id: victim.orgId,
      user_id: attacker.id,
      notice_version: "0.1",
    }),
    patch: { notice_version: "9.9" },
  },
];
