/**
 * Slice 9.2 (docs/PHASE_9.md "What 9.2 built"): data exports, data requests and closure, in the
 * database.
 *
 * - Company export: owner and super admin only (HR, Finance and admins refused, 42501); 2 an
 *   hour per company (MLDX4); never through Lira (MLDX0); the record is insert-only (MLDE1).
 * - The export's reads take an export the caller began in the last 20 minutes (MLDX6): another
 *   person's, another company's or a worker export's id reads nothing.
 * - A person's export: HR, owner and super admin; not Finance; not one's own record unless an
 *   owner (MLDX3); it answers the person's open request; their punch locations and audit rows
 *   come only through it; reports that name them are withheld (FU.1).
 * - The worker asks from their own login: one open request at a time (MLDR1), forward only.
 * - Closure: owners only (MLCL1), with a fresh password sign-in (MLCL2), once (MLCL3); reopened
 *   before the date; nothing deletes for a member; deletion only for the service role, only when
 *   due (MLCL7), only with the company's id typed again (MLCL8). A due company is deleted whole,
 *   history guards included, and another company is untouched.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  insertMembershipAsOwner,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let hr2: TestUser;
let finance: TestUser;
let adminUser: TestUser;
let superAdmin: TestUser;
let workerId: string;
let worker: { userId: string; client: Client };

async function addWorker(orgId: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `DX-${randomUUID().slice(0, 8)}`,
      first_name: "Bisi",
      last_name: "Ade",
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function member(label: string, role: string, orgId: string): Promise<TestUser> {
  const user = await createTestUser(label);
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
  return user;
}

/** Runs one statement as the table owner, with only the `always` triggers firing. */
async function asTableOwner(sql: string, params: unknown[]): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** The session id in a client's access token. */
async function sessionId(client: Client): Promise<string> {
  const { data } = await client.auth.getSession();
  const token = data.session!.access_token;
  const payload = JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString("utf8")) as {
    session_id: string;
  };
  return payload.session_id;
}

/** A password typed `minutesAgo`, in a session started then (as tests/rls/solo-bank-change). */
async function signedInBy(client: Client, method: string, minutesAgo: number) {
  const id = await sessionId(client);
  await db.query(
    `update auth.mfa_amr_claims
     set authentication_method = $2,
       created_at = now() - make_interval(mins => $3),
       updated_at = now() - make_interval(mins => $3)
     where session_id = $1`,
    [id, method, minutesAgo],
  );
  await db.query(
    "update auth.sessions set created_at = now() - make_interval(mins => $2) where id = $1",
    [id, minutesAgo],
  );
  const { error } = await client.auth.refreshSession();
  expect(error).toBeNull();
}

const begin = (client: Client, orgId: string, kind: string, worker: string | null = null) =>
  client.rpc("begin_data_export", {
    p_organisation_id: orgId,
    p_kind: kind,
    p_worker_id: worker ?? undefined,
    p_with_files: true,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("dx-owner", "Export Co");
  other = await createTenantUser("dx-other", "Other Co");
  hr = await member("dx-hr", "hr", owner.orgId);
  hr2 = await member("dx-hr2", "hr", owner.orgId);
  finance = await member("dx-fin", "finance", owner.orgId);
  adminUser = await member("dx-admin", "admin", owner.orgId);
  superAdmin = await createTestUser("dx-super");
  await insertMembershipAsOwner(owner.orgId, superAdmin.id, "super_admin");
  workerId = await addWorker(owner.orgId);

  // The worker's own login (as after a PIN or a sign-in link).
  const email = `rls-dx-worker-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: owner.orgId,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  worker = { userId: created.data.user!.id, client };
});

afterAll(async () => {
  await worker?.client.auth.signOut();
  await db?.end();
});

describe("company export", () => {
  let ownersExport: string;

  it("is for owners and super admins only", async () => {
    for (const user of [hr, finance, adminUser]) {
      const refused = await begin(user.client, owner.orgId, "company");
      expect(refused.error?.code, user.email).toBe("42501");
    }
    expect((await begin(other.client, owner.orgId, "company")).error?.code).toBe("42501");
    const summary = await hr.client.rpc("data_export_storage_summary", {
      p_organisation_id: owner.orgId,
    });
    expect(summary.error?.code).toBe("42501");

    const mine = await begin(owner.client, owner.orgId, "company");
    expect(mine.error).toBeNull();
    ownersExport = mine.data!;
    const sa = await begin(superAdmin.client, owner.orgId, "company");
    expect(sa.error).toBeNull();
  });

  it("allows 2 an hour per company", async () => {
    const third = await begin(owner.client, owner.orgId, "company");
    expect(third.error?.code).toBe("MLDX4");
    // Another company's own limit is untouched.
    expect((await begin(other.client, other.orgId, "company")).error).toBeNull();
  });

  it("is recorded, shown to owners only, and never changed", async () => {
    const seen = await owner.client.from("data_exports").select("id, kind").eq("kind", "company");
    expect(seen.data?.map((r) => r.id)).toContain(ownersExport);
    const hrSees = await hr.client.from("data_exports").select("id").eq("kind", "company");
    expect(hrSees.data).toEqual([]);
    const otherSees = await other.client.from("data_exports").select("id").eq("id", ownersExport);
    expect(otherSees.data).toEqual([]);
    await expect(
      db.query("update public.data_exports set with_files = false where id = $1", [ownersExport]),
    ).rejects.toMatchObject({ code: "MLDE1" });
    await expect(
      db.query("delete from public.data_exports where id = $1", [ownersExport]),
    ).rejects.toMatchObject({ code: "MLDE1" });
    const audit = await db.query(
      "select 1 from public.audit_log where entity = 'data_exports' and entity_id = $1",
      [ownersExport],
    );
    expect(audit.rowCount).toBe(1);
  });

  it("lists Storage objects only for the person who began it", async () => {
    const mine = await owner.client.rpc("data_export_storage_objects", {
      p_export_id: ownersExport,
    });
    expect(mine.error).toBeNull();
    for (const client of [superAdmin.client, hr.client, other.client]) {
      const refused = await client.rpc("data_export_storage_objects", {
        p_export_id: ownersExport,
      });
      expect(refused.error?.code).toBe("MLDX6");
    }
    // A worker export's id is no company export.
    const theirs = await hr.client.rpc("data_export_worker_files", { p_export_id: ownersExport });
    expect(theirs.error?.code).toBe("MLDX6");
  });

  it("is refused through Lira", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.begin_data_export($1, 'company', null, true)", [other.orgId]),
      ).rejects.toMatchObject({ code: "MLDX0" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("a person's data request", () => {
  let request: string;
  let hrExport: string;

  it("is asked for by the worker, once at a time", async () => {
    const asked = await worker.client.rpc("request_my_data_copy", {
      p_organisation_id: owner.orgId,
    });
    expect(asked.error).toBeNull();
    request = asked.data!;
    const again = await worker.client.rpc("request_my_data_copy", {
      p_organisation_id: owner.orgId,
    });
    expect(again.error?.code).toBe("MLDR1");
    // A manager with no record of their own can't ask.
    const hrAsks = await hr.client.rpc("request_my_data_copy", { p_organisation_id: owner.orgId });
    expect(hrAsks.error?.code).toBe("MLCN1");
    const theirs = await worker.client.from("worker_data_requests").select("id, status");
    expect(theirs.data).toEqual([{ id: request, status: "open" }]);
    expect((await finance.client.from("worker_data_requests").select("id")).data).toEqual([]);
  });

  it("is built by HR, owners and super admins, never Finance or another company", async () => {
    expect((await begin(finance.client, owner.orgId, "worker", workerId)).error?.code).toBe(
      "42501",
    );
    expect((await begin(other.client, owner.orgId, "worker", workerId)).error?.code).toBe("42501");
    expect((await begin(other.client, other.orgId, "worker", workerId)).error?.code).toBe("MLDX2");
    const built = await begin(hr.client, owner.orgId, "worker", workerId);
    expect(built.error).toBeNull();
    hrExport = built.data!;
  });

  it("answers the open request when the copy is finished, forward only", async () => {
    // Review fix L7: beginning the copy doesn't answer it.
    const waiting = await worker.client
      .from("worker_data_requests")
      .select("status")
      .eq("id", request)
      .single();
    expect(waiting.data).toEqual({ status: "open" });
    // Only the builder finishes their own copy.
    expect(
      (await hr2.client.rpc("finish_data_export", { p_export_id: hrExport })).error?.code,
    ).toBe("MLDX6");
    const finished = await hr.client.rpc("finish_data_export", { p_export_id: hrExport });
    expect(finished.error).toBeNull();
    expect(finished.data).toBe(true);
    const row = await worker.client
      .from("worker_data_requests")
      .select("status, export_id")
      .eq("id", request)
      .single();
    expect(row.data).toEqual({ status: "fulfilled", export_id: hrExport });
    await expect(
      db.query("update public.worker_data_requests set status = 'open' where id = $1", [request]),
    ).rejects.toMatchObject({ code: "MLDR3" });
    await expect(
      db.query("delete from public.worker_data_requests where id = $1", [request]),
    ).rejects.toMatchObject({ code: "MLDR3" });
    // Answered, so the worker may ask again.
    const again = await worker.client.rpc("request_my_data_copy", {
      p_organisation_id: owner.orgId,
    });
    expect(again.error).toBeNull();
  });

  it("gives the builder the person's locations, audit rows and withheld reports, nobody else", async () => {
    // A punch with a place, and a report that names the worker.
    const punch = randomUUID();
    await asTableOwner(
      `insert into public.punches
         (id, organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time,
          recorded_at, time_source, clock_drift_seconds, location, geofence_result, payload_hash)
       values ($1, $2, $3, 'in', $4, gen_random_uuid(), now(), now(), 'device', 0,
               extensions.st_geogfromtext('POINT(3.39 6.45)'), 'inside', md5(random()::text))`,
      [punch, owner.orgId, workerId, worker.userId],
    );
    const locations = await hr.client.rpc("data_export_worker_locations", {
      p_export_id: hrExport,
    });
    expect(locations.error).toBeNull();
    expect(locations.data).toEqual([{ punch_id: punch, latitude: 6.45, longitude: 3.39 }]);

    const audit = await hr.client.rpc("data_export_worker_audit", { p_export_id: hrExport });
    expect(audit.error).toBeNull();
    expect(audit.data!.some((r) => r.entity === "workers" && r.entity_id === workerId)).toBe(true);

    const withheld = await hr.client.rpc("data_export_worker_withheld", { p_export_id: hrExport });
    expect(withheld.error).toBeNull();

    for (const client of [hr2.client, owner.client, finance.client]) {
      const refused = await client.rpc("data_export_worker_locations", { p_export_id: hrExport });
      expect(refused.error?.code).toBe("MLDX6");
    }
  });

  it("is not for one's own record unless an owner", async () => {
    // HR's own employee record, linked to their login through an accepted clock-in link.
    const own = await addWorker(owner.orgId, { email: hr.email });
    await asTableOwner(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1`,
      [own],
    );
    const started = await hr2.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: own,
    });
    expect(started.error).toBeNull();
    const accepted = await hr.client.rpc("accept_manager_clock_link", {
      p_link_id: (started.data as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();
    expect((await begin(hr.client, owner.orgId, "worker", own)).error?.code).toBe("MLDX3");
    expect((await begin(hr2.client, owner.orgId, "worker", own)).error).toBeNull();
  });

  it("allows a person 10 an hour", async () => {
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.data_exports where built_by = $1 and kind = 'worker'",
      [hr2.id],
    );
    let made = rows[0]!.n;
    for (; made < 10; made++) {
      expect((await begin(hr2.client, owner.orgId, "worker", workerId)).error).toBeNull();
    }
    expect((await begin(hr2.client, owner.orgId, "worker", workerId)).error?.code).toBe("MLDX5");
    // Another HR person keeps their own count.
    expect((await begin(hr.client, owner.orgId, "worker", workerId)).error).toBeNull();
  });
});

describe("closing the account", () => {
  it("waits 14 days after a password reset or emailed sign-in link (review fix L1)", async () => {
    // Test users chose their password just now: FP.3's 14-day closure applies.
    await signedInBy(owner.client, "password", 0);
    const recent = await owner.client.rpc("close_company", { p_organisation_id: owner.orgId });
    expect(recent.error?.code).toBe("MLCLA");
    await db.query(
      `update auth.users
       set recovery_sent_at = null,
         email_confirmed_at = now() - interval '31 days',
         raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
           || jsonb_build_object('password_set_at', to_char((now() - interval '30 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [owner.id],
    );
  });

  it("is for owners only, with a fresh password sign-in", async () => {
    for (const user of [superAdmin, hr, adminUser]) {
      const refused = await user.client.rpc("close_company", { p_organisation_id: owner.orgId });
      expect(refused.error?.code, user.email).toBe("MLCL1");
    }
    await signedInBy(owner.client, "password", 30);
    const stale = await owner.client.rpc("close_company", { p_organisation_id: owner.orgId });
    expect(stale.error?.code).toBe("MLCL2");
    await signedInBy(owner.client, "otp", 0);
    const link = await owner.client.rpc("close_company", { p_organisation_id: owner.orgId });
    expect(link.error?.code).toBe("MLCL2");
  });

  it("closes once, 12 months ahead (DR.1), shown to managers, and reopens", async () => {
    await signedInBy(owner.client, "password", 0);
    const closed = await owner.client.rpc("close_company", { p_organisation_id: owner.orgId });
    expect(closed.error).toBeNull();
    const row = closed.data![0]!;
    const { rows } = await db.query<{ due: string }>(
      "select ($1::date + interval '12 months')::date::text as due",
      [row.closed_on],
    );
    expect(row.deletion_due_on).toBe(rows[0]!.due);
    expect(
      (await owner.client.rpc("close_company", { p_organisation_id: owner.orgId })).error?.code,
    ).toBe("MLCL3");
    const seen = await finance.client.from("company_closures").select("deletion_due_on");
    expect(seen.data).toEqual([{ deletion_due_on: row.deletion_due_on }]);
    expect((await worker.client.from("company_closures").select("id")).data).toEqual([]);
    expect((await other.client.from("company_closures").select("id")).data).toEqual([]);

    // Exports still work while closed (the owner downloads before the date).
    const notices = await admin.rpc("company_closure_notices_due");
    expect(notices.data?.some((n) => n.closure_id === row.closure_id && n.kind === "closed")).toBe(
      true,
    );
    expect((await owner.client.rpc("company_closure_notices_due")).error).not.toBeNull();

    const reopened = await owner.client.rpc("reopen_company", { p_organisation_id: owner.orgId });
    expect(reopened.error).toBeNull();
    expect(
      (await owner.client.rpc("reopen_company", { p_organisation_id: owner.orgId })).error?.code,
    ).toBe("MLCL4");
    await expect(
      db.query("update public.company_closures set cancelled_at = null where id = $1", [
        row.closure_id,
      ]),
    ).rejects.toMatchObject({ code: "MLCL6" });
  });

  it("keeps 12 months (DR.1): a closure under 12 months is refused, an old reopened one stands", async () => {
    const co = await createTenantUser("dx-dr1", "Retention Co");
    // An open closure on 9.2's 3 months is refused by the table's own check.
    await expect(
      db.query(
        `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
         values ($1, $2, current_date, (current_date + interval '3 months')::date)`,
        [co.orgId, co.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
    // A reopened closure made on 3 months before DR.1 keeps the date it had.
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on, cancelled_by, cancelled_at)
       values ($1, $2, current_date - 30, (current_date - 30 + interval '3 months')::date, $2, now())`,
      [co.orgId, co.id],
    );
    // Closed 4 months ago on 12 months: not due yet.
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - interval '4 months', (current_date - interval '4 months' + interval '12 months')::date)`,
      [co.orgId, co.id],
    );
    const due = await admin.rpc("company_deletions_due");
    expect(due.error).toBeNull();
    expect(due.data?.map((d) => d.organisation_id)).not.toContain(co.orgId);
    const early = await admin.rpc("delete_company_data", {
      p_organisation_id: co.orgId,
      p_confirm: co.orgId,
    });
    expect(early.error?.code).toBe("MLCL7");
  });
});

describe("deleting a closed company", () => {
  it("is never open to members, and never before the date", async () => {
    const refused = await owner.client.rpc("delete_company_data", {
      p_organisation_id: owner.orgId,
      p_confirm: owner.orgId,
    });
    expect(refused.error).not.toBeNull();
    expect(refused.error?.code).not.toBe("MLCL7");
    const plan = await owner.client.rpc("company_deletion_plan", {
      p_organisation_id: owner.orgId,
    });
    expect(plan.error).not.toBeNull();
    // Reopened above: not due.
    // Review fix L9: a company past its date that nothing deleted yet can still be reopened.
    const late = await createTenantUser("dx-late", "Late Co");
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - interval '13 months', (current_date - interval '13 months' + interval '12 months')::date)`,
      [late.orgId, late.id],
    );
    await db.query(
      `update auth.users
       set email_confirmed_at = now() - interval '31 days',
         raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
           || jsonb_build_object('password_set_at', to_char((now() - interval '30 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [late.id],
    );
    await signedInBy(late.client, "password", 0);
    expect(
      (await late.client.rpc("reopen_company", { p_organisation_id: late.orgId })).error,
    ).toBeNull();
    const notDue = await admin.rpc("delete_company_data", {
      p_organisation_id: owner.orgId,
      p_confirm: owner.orgId,
    });
    expect(notDue.error?.code).toBe("MLCL7");
    const unconfirmed = await admin.rpc("delete_company_data", {
      p_organisation_id: owner.orgId,
      p_confirm: other.orgId,
    });
    expect(unconfirmed.error?.code).toBe("MLCL8");
  });

  it("deletes a due company whole, history included, and leaves the others", async () => {
    const leaving = await createTenantUser("dx-leaving", "Leaving Co");
    const leaver = await addWorker(leaving.orgId);
    // History that guards refuse to delete while the company exists: an insert-only export
    // record and a decided closure.
    const exp = await begin(leaving.client, leaving.orgId, "worker", leaver);
    expect(exp.error).toBeNull();
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - interval '13 months', (current_date - interval '13 months' + interval '12 months')::date)`,
      [leaving.orgId, leaving.id],
    );
    const due = await admin.rpc("company_deletions_due");
    expect(due.data?.map((d) => d.organisation_id)).toContain(leaving.orgId);
    expect(due.data?.map((d) => d.organisation_id)).not.toContain(owner.orgId);

    const plan = await admin.rpc("company_deletion_plan", { p_organisation_id: leaving.orgId });
    expect(plan.error).toBeNull();
    expect(plan.data!.some((t) => t.table_name === "workers")).toBe(true);

    const before = await db.query<{ n: string }>(
      "select count(*)::text as n from public.workers where organisation_id = $1",
      [owner.orgId],
    );
    const deleted = await admin.rpc("delete_company_data", {
      p_organisation_id: leaving.orgId,
      p_confirm: leaving.orgId,
    });
    expect(deleted.error).toBeNull();
    expect(deleted.data).toMatchObject({ "public.workers": 1, "public.organisations": 1 });

    for (const table of ["organisations"]) {
      const { rowCount } = await db.query(`select 1 from public.${table} where id = $1`, [
        leaving.orgId,
      ]);
      expect(rowCount).toBe(0);
    }
    for (const table of [
      "workers",
      "memberships",
      "audit_log",
      "data_exports",
      "company_closures",
    ]) {
      const { rowCount } = await db.query(
        `select 1 from public.${table} where organisation_id = $1`,
        [leaving.orgId],
      );
      expect(rowCount, table).toBe(0);
    }
    const after = await db.query<{ n: string }>(
      "select count(*)::text as n from public.workers where organisation_id = $1",
      [owner.orgId],
    );
    expect(after.rows[0]!.n).toBe(before.rows[0]!.n);

    // The guards are back exactly as they were.
    const { rows: guards } = await db.query<{ tgenabled: string }>(
      `select tgenabled from pg_trigger
       where tgrelid = 'public.data_exports'::regclass and tgname = 'data_exports_guard'`,
    );
    expect(guards[0]!.tgenabled).toBe("A");
    await expect(
      db.query("delete from public.data_exports where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLDE1" });

    const toClear = await admin.rpc("company_storage_to_clear");
    expect(toClear.data?.map((r) => r.organisation_id)).toContain(leaving.orgId);
  });
});

describe("review fixes H1 and M1: what a builder's role may carry", () => {
  let org: TenantUser;
  let sa: TestUser;
  let hrNamed: TestUser;
  let hrOther: TestUser;
  let hrPeopleOnly: TestUser;
  let x: string;
  let xUser: string;
  const photo = (incident: string) => `${org.orgId}/${incident}/1.jpg`;
  const incidents = { aboutSa: randomUUID(), aboutHr: randomUUID(), plain: randomUUID() };
  let setOffPath: string;

  async function addObject(bucket: string, name: string) {
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata) values ($1, $2, '{"size": 100}'::jsonb)`,
      [bucket, name],
    );
  }

  beforeAll(async () => {
    org = await createTenantUser("dx-h1", "H1 Co");
    sa = await createTestUser("dx-h1-sa");
    await insertMembershipAsOwner(org.orgId, sa.id, "super_admin");
    hrNamed = await member("dx-h1-hrn", "hr", org.orgId);
    hrOther = await member("dx-h1-hro", "hr", org.orgId);
    // HR through a custom role that shows People only (CR.4).
    const role = await org.client.rpc("create_custom_role", {
      p_organisation_id: org.orgId,
      p_name: "People desk",
      p_packs: ["hr"],
      p_areas: ["people"],
    });
    expect(role.error).toBeNull();
    hrPeopleOnly = await createTestUser("dx-h1-hrp");
    const invite = await org.client.rpc("create_membership_invite", {
      p_organisation_id: org.orgId,
      p_email: hrPeopleOnly.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    expect(
      (await hrPeopleOnly.client.rpc("accept_membership_invite", { p_token: invite.data! })).error,
    ).toBeNull();

    x = await addWorker(org.orgId);
    const created = await admin.auth.admin.createUser({
      email: `rls-dx-h1-x-${randomUUID()}@example.test`,
      password: `${randomUUID()}a1`,
      email_confirm: true,
    });
    xUser = created.data.user!.id;
    expect(
      (
        await admin.from("memberships").insert({
          organisation_id: org.orgId,
          user_id: xUser,
          role: "worker",
          worker_id: x,
        })
      ).error,
    ).toBeNull();

    const client = await admin
      .from("clients")
      .insert({ organisation_id: org.orgId, name: "Coastline" })
      .select("id")
      .single();
    const site = await admin
      .from("sites")
      .insert({ organisation_id: org.orgId, client_id: client.data!.id, name: "Apapa 1" } as never)
      .select("id")
      .single();
    expect(site.error).toBeNull();
    const kind = await admin
      .from("incident_kinds")
      .select("id")
      .eq("organisation_id", org.orgId)
      .limit(1)
      .single();
    const about = { aboutSa: sa.id, aboutHr: hrNamed.id, plain: null } as const;
    for (const key of ["aboutSa", "aboutHr", "plain"] as const) {
      await asTableOwner(
        `insert into public.incidents (id, organisation_id, site_id, occurred_at, kind_id,
           current_kind_id, severity, current_severity, title, description, source, reported_by,
           reporter_worker_id, about_supervisor, about_user_id, client_event_id, payload_hash)
         values ($1, $2, $3, now(), $4, $4, 'low', 'low', 'A report', 'Words.', 'worker_app', $5,
           $6, $7, $8, gen_random_uuid(), md5(random()::text))`,
        [
          incidents[key],
          org.orgId,
          (site.data as { id: string }).id,
          kind.data!.id,
          xUser,
          x,
          about[key] !== null,
          about[key],
        ],
      );
      await asTableOwner(
        `insert into public.incident_photos (organisation_id, incident_id, position, storage_path,
           content_type, size_bytes, uploaded_by)
         values ($1, $2, 1, $3, 'image/jpeg', 100, $4)`,
        [org.orgId, incidents[key], photo(incidents[key]), xUser],
      );
      await addObject("incident-photos", photo(incidents[key]));
    }
    // A payroll file (set-off agreement scan) for X.
    const fileId = randomUUID();
    setOffPath = `${org.orgId}/${x}/${fileId}.pdf`;
    await asTableOwner(
      `insert into public.set_off_agreement_files (id, organisation_id, worker_id, file_name,
         file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
       values ($1, $2, $3, 'scan.pdf', 'pdf', 'application/pdf', $4, 100, $5, $6)`,
      [fileId, org.orgId, x, setOffPath, "a".repeat(64), org.id],
    );
    await addObject("set-off-agreements", setOffPath);
    // A name that climbs is never listed (review fix L4).
    await addObject("contract-docs", `${org.orgId}/../escape.pdf`);
  });

  it("H1: a super admin a report names gets none of its photos in the company export", async () => {
    const ownerSum = await org.client.rpc("data_export_storage_summary", {
      p_organisation_id: org.orgId,
    });
    const saSum = await sa.client.rpc("data_export_storage_summary", {
      p_organisation_id: org.orgId,
    });
    expect(Number(ownerSum.data![0]!.files)).toBe(4);
    expect(Number(saSum.data![0]!.files)).toBe(3);

    const ownersExport = await begin(org.client, org.orgId, "company");
    const owners = await org.client.rpc("data_export_storage_objects", {
      p_export_id: ownersExport.data!,
    });
    expect(owners.data!.map((o) => o.name)).toContain(photo(incidents.aboutSa));
    expect(owners.data!.some((o) => o.name.includes(".."))).toBe(false);
    const saExport = await begin(sa.client, org.orgId, "company");
    const saObjects = await sa.client.rpc("data_export_storage_objects", {
      p_export_id: saExport.data!,
    });
    const names = saObjects.data!.map((o) => o.name);
    expect(names).not.toContain(photo(incidents.aboutSa));
    expect(names).toContain(photo(incidents.aboutHr));
  });

  it("H1: HR a report names gets none of its photos in the reporter's copy", async () => {
    const named = await begin(hrNamed.client, org.orgId, "worker", x);
    const files = await hrNamed.client.rpc("data_export_worker_files", {
      p_export_id: named.data!,
    });
    const names = files.data!.map((f) => f.name);
    expect(names).not.toContain(photo(incidents.aboutHr));
    expect(names).toContain(photo(incidents.plain));
    expect(names).toContain(setOffPath);
    const other = await begin(hrOther.client, org.orgId, "worker", x);
    const all = await hrOther.client.rpc("data_export_worker_files", { p_export_id: other.data! });
    expect(all.data!.map((f) => f.name)).toContain(photo(incidents.aboutHr));
  });

  it("M1: a role showing People only gets no payroll files, photos, places or payroll audit rows", async () => {
    await asTableOwner(
      `insert into public.punches
         (organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time,
          recorded_at, time_source, clock_drift_seconds, location, geofence_result, payload_hash)
       values ($1, $2, 'in', $3, gen_random_uuid(), now(), now(), 'device', 0,
               extensions.st_geogfromtext('POINT(3.39 6.45)'), 'inside', md5(random()::text))`,
      [org.orgId, x, xUser],
    );
    await asTableOwner(
      `insert into public.audit_log (organisation_id, actor_id, action, entity, entity_id, after)
       values ($1, $2, 'set_off_agreement_files.insert', 'set_off_agreement_files', gen_random_uuid(),
               jsonb_build_object('worker_id', $3::text))`,
      [org.orgId, org.id, x],
    );
    const built = await begin(hrPeopleOnly.client, org.orgId, "worker", x);
    expect(built.error).toBeNull();
    const id = built.data!;
    const files = await hrPeopleOnly.client.rpc("data_export_worker_files", { p_export_id: id });
    expect(files.data).toEqual([]);
    const places = await hrPeopleOnly.client.rpc("data_export_worker_locations", {
      p_export_id: id,
    });
    expect(places.data).toEqual([]);
    const audit = await hrPeopleOnly.client.rpc("data_export_worker_audit", { p_export_id: id });
    const entities = new Set(audit.data!.map((r) => r.entity));
    expect(entities.has("workers")).toBe(true);
    expect(entities.has("set_off_agreement_files")).toBe(false);
    // HR showing everything gets the place and the payroll rows.
    const full = await begin(hrOther.client, org.orgId, "worker", x);
    const fullPlaces = await hrOther.client.rpc("data_export_worker_locations", {
      p_export_id: full.data!,
    });
    expect(fullPlaces.data!.length).toBe(1);
    const fullAudit = await hrOther.client.rpc("data_export_worker_audit", {
      p_export_id: full.data!,
    });
    expect(fullAudit.data!.some((r) => r.entity === "set_off_agreement_files")).toBe(true);
  });
});

describe("review fix M2: the deletion bypass", () => {
  it("is on every trigger that fires on DELETE, in public and private", async () => {
    const { rows } = await db.query<{ name: string; def: string; row_form: boolean }>(
      `select format('%I.%I.%I', n.nspname, c.relname, t.tgname) as name,
              pg_get_triggerdef(t.oid) as def,
              (t.tgtype & 1) = 1
                and (t.tgtype & 4) = 0
                and exists (
                  select 1 from pg_attribute a
                  where a.attrelid = c.oid and a.attname = 'organisation_id' and not a.attisdropped
                ) as row_form
       from pg_trigger t
       join pg_class c on c.oid = t.tgrelid
       join pg_namespace n on n.oid = c.relnamespace
       where n.nspname in ('public', 'private') and not t.tgisinternal and (t.tgtype & 8) = 8`,
    );
    expect(rows.length).toBeGreaterThan(300);
    // Review fix L-B: the exact top-level NOT, in the row form wherever the trigger can name the
    // row's company (FOR EACH ROW, a table with organisation_id, not also on INSERT).
    const missing = rows
      .filter((r) => {
        const cond = r.row_form
          ? "NOT private.deleting_company_row(old.organisation_id)"
          : "NOT private.deleting_company()";
        return !(
          r.def.includes(` WHEN ((${cond})) EXECUTE FUNCTION `) ||
          r.def.includes(` WHEN (((${cond}) AND (`)
        );
      })
      .map((r) => r.name);
    expect(missing).toEqual([]);
  });

  it("does nothing outside the deletion's own transaction", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.deleting_org', $1, true)", [owner.orgId]);
      // The setting alone opens nothing: no run row for this transaction.
      await expect(
        db.query("delete from public.data_exports where organisation_id = $1", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLDE1" });
    } finally {
      await db.query("rollback");
    }
  });
});
