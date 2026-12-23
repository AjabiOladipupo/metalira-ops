import type pg from "pg";

/**
 * Slice 14.7: a live signal goes only to people whose app is open, which is who read their chat list in the
 * last 10 minutes. Everyone in every company now, for a test about who else is told.
 */
export async function everyoneHere(db: pg.ClientBase): Promise<void> {
  await db.query(
    `insert into private.chat_people_here (organisation_id, user_id)
     select organisation_id, user_id from public.memberships
     on conflict (organisation_id, user_id) do update set seen_at = clock_timestamp()`,
  );
}
