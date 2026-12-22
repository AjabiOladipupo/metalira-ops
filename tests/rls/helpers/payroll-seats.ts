/**
 * People added to a company in each payroll seat, through the real functions where there is one
 * (custom roles by invite). Used by the 13.1 team test and the 13.2 turn test.
 */
import type pg from "pg";
import { expect } from "vitest";

import {
  type Client,
  createTestUser,
  insertMembership,
  type TenantUser,
  type TestUser,
} from "./supabase";

export type Seat =
  | "owner"
  | "super admin"
  | "hr"
  | "finance"
  | "unconfirmed finance"
  | "finance hiding payroll"
  | "finance hiding people"
  | "hr and finance role"
  | "finance paid by the run";

/** Custom roles: their packs and the parts of the app they show. */
const ROLES = {
  "finance hiding payroll": { packs: ["finance"], areas: ["invoices", "collections"] },
  "finance hiding people": { packs: ["finance"], areas: ["payroll", "collections"] },
  "hr and finance role": { packs: ["hr", "finance"], areas: ["people", "payroll", "settings"] },
} as const;

let counter = 0;

export async function joinSeat(
  admin: Client,
  db: pg.Client,
  owner: TenantUser,
  seat: Seat,
): Promise<TestUser> {
  const user = await createTestUser(`pteam-${++counter}`);
  const packs =
    seat === "super admin" ? "super_admin" : seat === "owner" || seat === "hr" ? seat : "finance";
  if (seat in ROLES) {
    const custom = ROLES[seat as keyof typeof ROLES];
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Accounts ${counter}`,
      p_packs: [...custom.packs],
      p_areas: [...custom.areas],
    });
    expect(role.error).toBeNull();
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    const joined = await user.client.rpc("accept_membership_invite", { p_token: invite.data! });
    expect(joined.error).toBeNull();
    return user;
  }
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role: packs,
  });
  expect(error).toBeNull();
  if (seat === "unconfirmed finance") {
    // As when a super admin gave the access and no owner has confirmed it.
    await db.query(
      `update public.memberships
       set payroll_approver_confirmed_at = null, payroll_approver_confirmed_by = null
       where organisation_id = $1 and user_id = $2`,
      [owner.orgId, user.id],
    );
  }
  return user;
}

/** Links a manager's login to the employee record a run pays (slice MC.1). */
export async function linkToWorker(
  db: pg.Client,
  owner: TenantUser,
  manager: TestUser,
  workerId: string,
) {
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query("update public.workers set email = $1 where id = $2", [manager.email, workerId]);
  // A record added in the last 7 days can't be linked (MLMCB): age its insert row.
  await db.query(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
    [workerId],
  );
  await db.query("commit");
  const started = await owner.client.rpc("start_manager_clock_link", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
  });
  expect(started.error).toBeNull();
  const accepted = await manager.client.rpc("accept_manager_clock_link", {
    p_link_id: (started.data as { link_id: string }).link_id,
  });
  expect(accepted.error).toBeNull();
}
