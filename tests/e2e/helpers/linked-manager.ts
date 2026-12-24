import { pgClient } from "../../rls/helpers/supabase";
import { addMembership, createAccount, uniqueSuffix, type TestOwner } from "./auth";

/** An HR manager, Sade Bello, linked to her own employee record (slice MC.1), as an accepted link leaves it. */
export async function linkedHr(owner: TestOwner) {
  const hr = await createAccount(`linked-hr-${uniqueSuffix()}`, "Sade Bello");
  await addMembership(owner.orgId, hr.userId, "hr");
  const db = await pgClient();
  try {
    const w = await db.query<{ id: string }>(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, 'OW-1', 'Sade', 'Bello', 'permanent', '2025-01-06') returning id`,
      [owner.orgId],
    );
    const worker = w.rows[0]!.id;
    await db.query("set session_replication_role = replica");
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at)
       select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days' from public.memberships m
       where m.organisation_id = $1 and m.user_id = $3`,
      [owner.orgId, worker, hr.userId, owner.userId],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [worker],
    );
    await db.query(
      "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
      [owner.orgId, hr.userId, worker],
    );
    await db.query("set session_replication_role = origin");
    return { hr, worker };
  } finally {
    await db.end();
  }
}
