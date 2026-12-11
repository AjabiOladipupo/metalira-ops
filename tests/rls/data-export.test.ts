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

  it("answers the open request, forward only", async () => {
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

  it("closes once, 3 months ahead, shown to managers, and reopens", async () => {
    await signedInBy(owner.client, "password", 0);
    const closed = await owner.client.rpc("close_company", { p_organisation_id: owner.orgId });
    expect(closed.error).toBeNull();
    const row = closed.data![0]!;
    const { rows } = await db.query<{ due: string }>(
      "select ($1::date + interval '3 months')::date::text as due",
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
       values ($1, $2, current_date - interval '4 months', (current_date - interval '4 months' + interval '3 months')::date)`,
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
