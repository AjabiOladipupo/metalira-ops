/**
 * Slice HO.2: office rosters for head office staff, against the real database (owner decisions,
 * 3 Dec 2026).
 * - Office posts: owner, admin, ops_manager and HR set them up (add, change hours, close, cancel
 *   a change); finance and line managers can't. An office post has no contract (MLHO4 refuses
 *   one); a client's post must have one (MLHO8), and a requirement's or shift's contract is its
 *   post's (MLHO8). required_shifts lists office posts with a null contract.
 * - Who rosters: HR at every office, never a client's site; a line manager their reportees at
 *   their team's office; a line manager's publish with people outside their team is refused
 *   (MLRPT) and a copy skips them (MLRSM), counting them without names. HR reads office
 *   shifts, never a client's, and never changes their own shifts.
 * - Anyone can go on an office shift; someone mapped to an office still can't go on a client's
 *   shift (MLHO6). A move between offices releases no office shift.
 * - An office clock-in meets the worker's shift at that office (late and overtime judged
 *   against it), never a client's shift. An approved office day makes no Work Unit, by the
 *   screen and by Lira's fill card; work units and invoice lines still refuse an office (MLHO4);
 *   payroll inputs carry the office day's minutes and overtime as a shift day.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { parsePayrollInputs } from "@/lib/payroll/inputs";
import type { Database } from "@/types/db";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const CENTRE = { lat: 6.4474, lng: 3.3611 };
const HOUR = 60 * 60 * 1000;
const ALL_DAYS = [1, 2, 3, 4, 5, 6, 7];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let ops: TestUser;
let finance: TestUser;
let lm: TestUser;
let lmMembership: string;
let clientSite: string;
let headOffice: string;
let branch: string;
let counter = 0;

const TODAY = lagosToday();
/** Next Monday and the Monday after: weeks that haven't started. */
const WEEK_1 = addDays(TODAY, 8 - isoWeekday(TODAY));
const WEEK_2 = addDays(WEEK_1, 7);

/**
 * A start time for a shift that has already started today: an hour ago, but never before 00:01
 * today in Lagos. Just after midnight, an hour ago is yesterday, and a shift dated yesterday is
 * a past day whose roster can't change (MLRS6), which isn't what these tests are about.
 */
function startedToday(now: number): Date {
  const midnight = new Date(`${lagosToday()}T00:00:00+01:00`).getTime();
  return new Date(Math.max(now - HOUR, midnight + 60_000));
}

async function addMember(user: TestUser, role: Role): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: user.id, role })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function officeOf(orgId: string): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.sites where organisation_id = $1 and kind = 'office'",
    [orgId],
  );
  return rows[0]!.id;
}

/** Runs `sql` as the database owner with ordinary triggers (and foreign keys) off. */
async function seedRaw(sql: string, params: unknown[]) {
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

/** The SQLSTATE a raw insert fails with (the always-on guards run even with triggers off). */
async function refusedRaw(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await seedRaw(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

/** The SQLSTATE a database-owner insert fails with, with every trigger on. */
async function refusedWithTriggers(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

/** An employee mapped to `site` (none: not mapped), optionally reporting to the line manager. */
async function addEmployee(site: string | null, reportsToLm = false): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `OR-${String(counter).padStart(4, "0")}`,
      first_name: "Kemi",
      last_name: `Desk ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: reportsToLm ? lmMembership : null,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const workerId = data!.id;
  const rate = await admin.from("pay_rates").insert({
    organisation_id: owner.orgId,
    worker_id: workerId,
    pay_type: "monthly",
    basic_kobo: 6_000_000,
    housing_kobo: 3_600_000,
    transport_kobo: 2_400_000,
    other_allowances_kobo: 0,
    effective_from: "2025-01-06",
  });
  expect(rate.error).toBeNull();
  if (site) {
    const map = await admin.from("worker_assignments").insert({
      organisation_id: owner.orgId,
      worker_id: workerId,
      site_id: site,
      effective_from: "2025-01-06",
    });
    expect(map.error).toBeNull();
  }
  return workerId;
}

/** A signed-in worker login with consents given, for record_punch. */
async function signIn(workerId: string): Promise<Client> {
  const invite = await hr.client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [workerId],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const email = `w-${workerId}@workers.metalira.invalid`;
  const login = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: { login: "worker" },
  });
  expect(login.error).toBeNull();
  const accepted = await admin.rpc("accept_worker_invite", {
    p_token: invite.data![0]!.token,
    p_auth_user_id: login.data.user!.id,
    p_pin_hash: PIN_HASH,
  });
  expect(accepted.error).toBeNull();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  expect(link.error).toBeNull();
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  for (const kind of ["location", "selfie"] as const) {
    const consent = await client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: kind,
      p_notice_version: "1.0",
    });
    expect(consent.error).toBeNull();
  }
  return client;
}

function addOfficePost(as: Client, site: string, name: string, from = TODAY) {
  return as.rpc("add_office_post", {
    p_organisation_id: owner.orgId,
    p_site_id: site,
    p_name: name,
    p_from: from,
    p_days: ALL_DAYS,
    p_start: "08:00",
    p_end: "17:00",
    p_count: 2,
  });
}

async function officePost(site: string, name: string): Promise<string> {
  const { data, error } = await addOfficePost(hr.client, site, name);
  expect(error).toBeNull();
  return (data as { post_id: string }).post_id;
}

function assign(as: Client, post: string, date: string, worker: string) {
  return as.rpc("assign_worker_to_shift", {
    p_organisation_id: owner.orgId,
    p_post_id: post,
    p_shift_date: date,
    p_worker_id: worker,
  });
}

/** A client's post with a contract, seeded directly (its contract row isn't needed here). */
async function clientPost(): Promise<{ post: string; contract: string }> {
  const post = randomUUID();
  const contract = randomUUID();
  await seedRaw(
    `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
     values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', '2025-01-01')`,
    [post, owner.orgId, contract, clientSite, `Gate ${post.slice(0, 6)}`],
  );
  return { post, contract };
}

/**
 * A regular payroll run in review over `day` ± 10 days, seeded with its guard off. The guard is
 * switched back on in `finally`, so a failed insert never leaves it off for later tests.
 */
async function reviewRunOver(day: string) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
    await db.query(
      `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end,
         pay_date, rule_set_id, prepared_by, submitted_at, submitted_by, inputs_sha256)
       values ($1, 'regular', 'review', $2::date - 10, $2::date + 10, $2::date + 10,
         gen_random_uuid(), gen_random_uuid(), now(), gen_random_uuid(), repeat('a', 64))`,
      [owner.orgId, day],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.query("alter table public.payroll_runs enable always trigger payroll_runs_guard");
  }
}

/** An office shift and assignment with exact times, seeded directly; returns the assignment. */
async function officeShift(
  post: string,
  site: string,
  worker: string,
  starts: Date,
  ends: Date,
): Promise<string> {
  const assignment = randomUUID();
  const date = new Date(starts.getTime() + HOUR).toISOString().slice(0, 10);
  // One shift per post and day (shifts_post_day_key): a second person on the same post and day
  // joins the existing shift, which then needs one more person.
  await seedRaw(
    `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
     values (gen_random_uuid(), $1, $2, null, $3, $4, $5, $6, 1)
     on conflict (post_id, shift_date) do update set required_count = public.shifts.required_count + 1`,
    [owner.orgId, post, site, date, starts, ends],
  );
  const { rows } = await db.query<{ id: string }>(
    "select id::text from public.shifts where post_id = $1 and shift_date = $2",
    [post, date],
  );
  const shift = rows[0]!.id;
  await seedRaw(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
    [assignment, owner.orgId, shift, site, date, worker, starts, ends],
  );
  return assignment;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("or-owner", "Office Rosters Org");
  other = await createTenantUser("or-other", "Other Office Rosters Org");
  hr = await createTestUser("or-hr");
  ops = await createTestUser("or-ops");
  finance = await createTestUser("or-finance");
  lm = await createTestUser("or-lm");
  await addMember(hr, "hr");
  await addMember(ops, "ops_manager");
  await addMember(finance, "finance");
  lmMembership = await addMember(lm, "line_manager");

  const client = await owner.client.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data!,
      name: "Apapa Warehouse 3",
      centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`,
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  clientSite = site.data!.id;

  headOffice = await officeOf(owner.orgId);
  const fenced = await ops.client
    .from("sites")
    .update({ centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`, radius_m: 100 } as never)
    .eq("id", headOffice);
  expect(fenced.error).toBeNull();
  const added = await ops.client
    .from("sites")
    .insert({ organisation_id: owner.orgId, kind: "office", name: "Ikeja branch" })
    .select("id")
    .single();
  expect(added.error).toBeNull();
  branch = added.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("office posts (owner decision 3)", () => {
  it("lets owner, ops_manager and HR set them up, never finance, a line manager or another company", async () => {
    for (const [as, name] of [
      [owner.client, "Front desk"],
      [ops.client, "Reception"],
      [hr.client, "Mail room"],
    ] as const) {
      const { data, error } = await addOfficePost(as, headOffice, name);
      expect(error, name).toBeNull();
      expect(data).toMatchObject({ name, opened_on: TODAY });
    }
    for (const as of [finance.client, lm.client, other.client]) {
      expect((await addOfficePost(as, headOffice, "Back desk")).error?.code).toBe("42501");
    }
    // Another company's office isn't found.
    expect((await addOfficePost(hr.client, await officeOf(other.orgId), "Desk")).error?.code).toBe(
      "P0002",
    );
    // One open post per name at an office.
    expect((await addOfficePost(hr.client, headOffice, "front DESK")).error?.code).toBe("MLPC8");
    const { rows } = await db.query<{ contract_id: string | null }>(
      "select contract_id::text from public.posts where site_id = $1",
      [headOffice],
    );
    expect(rows.length).toBeGreaterThanOrEqual(3);
    expect(rows.every((r) => r.contract_id === null)).toBe(true);
  });

  it("changes hours from a later date, cancels the change and closes the post, audited", async () => {
    const post = await officePost(headOffice, "Switchboard");
    const changed = await hr.client.rpc("change_office_post_requirement", {
      p_organisation_id: owner.orgId,
      p_post_id: post,
      p_from: addDays(TODAY, 3),
      p_days: [1, 2, 3, 4, 5],
      p_start: "09:00",
      p_end: "17:00",
      p_count: 1,
    });
    expect(changed.error).toBeNull();
    const today = await hr.client.rpc("change_office_post_requirement", {
      p_organisation_id: owner.orgId,
      p_post_id: post,
      p_from: TODAY,
      p_days: [1],
      p_start: "09:00",
      p_end: "17:00",
      p_count: 1,
    });
    expect(today.error?.code).toBe("MLPC2");
    const cancelled = await hr.client.rpc("cancel_office_requirement_change", {
      p_organisation_id: owner.orgId,
      p_requirement_id: (changed.data as { requirement_id: string }).requirement_id,
    });
    expect(cancelled.error).toBeNull();
    expect(
      (
        await finance.client.rpc("close_office_post", {
          p_organisation_id: owner.orgId,
          p_post_id: post,
          p_last_day: TODAY,
          p_reason: "Moved",
        })
      ).error?.code,
    ).toBe("42501");
    const closed = await hr.client.rpc("close_office_post", {
      p_organisation_id: owner.orgId,
      p_post_id: post,
      p_last_day: addDays(TODAY, 5),
      p_reason: "The switchboard moved to the main desk",
    });
    expect(closed.error).toBeNull();
    const { rows } = await db.query<{ action: string }>(
      `select action from public.audit_log
       where organisation_id = $1 and entity_id = $2 and action like 'office_post.%'
       order by at, id`,
      [owner.orgId, post],
    );
    expect(rows.map((r) => r.action)).toEqual([
      "office_post.added",
      "office_post.requirement_changed",
      "office_post.requirement_change_cancelled",
      "office_post.closed",
    ]);
    // No contract change is recorded for an office.
    const changes = await db.query("select 1 from public.contract_changes where post_id = $1", [
      post,
    ]);
    expect(changes.rows).toEqual([]);
  });

  it("refuses a contract at an office (MLHO4) and none at a client's site (MLHO8), the secret key too", async () => {
    expect(
      await refusedRaw(
        `insert into public.posts (organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
         values ($1, gen_random_uuid(), $2, 'Desk', 'Desk', 'standard', 'shift', current_date)`,
        [owner.orgId, headOffice],
      ),
    ).toBe("MLHO4");
    expect(
      await refusedRaw(
        `insert into public.posts (organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
         values ($1, null, $2, 'Gate', 'Guard', 'Day', 'shift', current_date)`,
        [owner.orgId, clientSite],
      ),
    ).toBe("MLHO8");
    // A requirement's contract is its post's: the secret key and the database owner with
    // triggers on (with triggers off it is left to the foreign keys, as they are).
    const { post } = await clientPost();
    expect(
      await refusedWithTriggers(
        `insert into public.roster_requirements (organisation_id, post_id, contract_id, site_id,
           effective_from, days_of_week, start_time, end_time, required_count)
         values ($1, $2, gen_random_uuid(), $3, current_date, '{1}', '08:00', '17:00', 1)`,
        [owner.orgId, post, clientSite],
      ),
    ).toBe("MLHO8");
    const office = await officePost(headOffice, `Desk ${randomUUID().slice(0, 4)}`);
    expect(
      await refusedRaw(
        `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, gen_random_uuid(), $3, current_date, now(), now() + interval '8 hours', 1)`,
        [owner.orgId, office, headOffice],
      ),
    ).toBe("MLHO4");
  });

  it("lists office posts in required_shifts with no contract", async () => {
    const post = await officePost(branch, "Branch desk");
    const { data, error } = await hr.client.rpc("required_shifts", {
      p_organisation_id: owner.orgId,
      p_from: WEEK_1,
      p_to: addDays(WEEK_1, 6),
    });
    expect(error).toBeNull();
    const rows = (data ?? []).filter((r) => r.post_id === post);
    expect(rows).toHaveLength(7);
    expect(rows.every((r) => r.contract_id === null && r.site_id === branch)).toBe(true);
    expect(rows.every((r) => r.required_count === 2)).toBe(true);
  });
});

describe("who rosters an office (owner decisions 1 to 5)", () => {
  it("lets HR roster an office and read its shifts, never a client's site", async () => {
    const post = await officePost(headOffice, `HR desk ${randomUUID().slice(0, 4)}`);
    const worker = await addEmployee(headOffice);
    const assigned = await assign(hr.client, post, WEEK_1, worker);
    expect(assigned.error).toBeNull();
    const { data: shifts } = await hr.client
      .from("shifts")
      .select("id, site_id")
      .eq("post_id", post);
    expect(shifts).toHaveLength(1);
    const { data: assignments } = await hr.client
      .from("shift_assignments")
      .select("id")
      .eq("worker_id", worker);
    expect(assignments).toHaveLength(1);

    // A client's post: HR is refused, and reads none of its shifts.
    const { post: gate, contract } = await clientPost();
    const field = await addEmployee(clientSite);
    expect((await assign(hr.client, gate, WEEK_1, field)).error?.code).toBe("42501");
    await seedRaw(
      `insert into public.shifts (organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5::date, $5::date + time '07:00', $5::date + time '19:00', 1)`,
      [owner.orgId, gate, contract, clientSite, WEEK_1],
    );
    const { data: clientShifts } = await hr.client
      .from("shifts")
      .select("id")
      .eq("site_id", clientSite);
    expect(clientShifts).toEqual([]);
    for (const fn of ["publish_roster", "copy_last_week"] as const) {
      const r = await hr.client.rpc(fn, {
        p_organisation_id: owner.orgId,
        p_site_id: clientSite,
        p_week_start: WEEK_1,
        p_dry_run: true,
      });
      expect(r.error?.code, fn).toBe("42501");
    }
    // Their manageable sites are the offices only.
    const sites = await hr.client.rpc("roster_manageable_sites", {
      p_organisation_id: owner.orgId,
    });
    expect(sites.error).toBeNull();
    expect((sites.data ?? []).every((s) => s.kind === "office" && s.scope === "office")).toBe(true);
    expect((sites.data ?? []).map((s) => s.site_id)).toContain(headOffice);
    // Finance rosters nothing.
    const none = await finance.client.rpc("roster_manageable_sites", {
      p_organisation_id: owner.orgId,
    });
    expect(none.data).toEqual([]);
  });

  it("lets a line manager roster their reportees at their team's office, and publish only their team's week", async () => {
    const post = await officePost(headOffice, `Team desk ${randomUUID().slice(0, 4)}`);
    const reportee = await addEmployee(headOffice, true);
    const outsider = await addEmployee(headOffice);

    const sites = await lm.client.rpc("roster_manageable_sites", {
      p_organisation_id: owner.orgId,
    });
    expect(sites.data).toEqual([expect.objectContaining({ site_id: headOffice, scope: "team" })]);

    expect((await assign(lm.client, post, WEEK_1, reportee)).error).toBeNull();
    expect((await assign(lm.client, post, WEEK_1, outsider)).error?.code).toBe("42501");
    const tuesday = addDays(WEEK_1, 1);
    expect((await assign(lm.client, post, tuesday, reportee)).error).toBeNull();

    // HR puts the outsider on Monday too: the line manager's publish of that week is refused.
    expect((await assign(hr.client, post, WEEK_1, outsider)).error).toBeNull();
    const refused = await lm.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: WEEK_1,
      p_dry_run: false,
    });
    expect(refused.error?.code).toBe("MLRPT");

    // Copying into the next week skips the outsider (MLRSM) and copies the reportee's days.
    const copied = await lm.client.rpc("copy_last_week", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: WEEK_2,
      p_dry_run: false,
    });
    expect(copied.error).toBeNull();
    const result = copied.data as { copied: number; outside_team: number };
    // Security review L2: counted, never named.
    expect(result.outside_team).toBeGreaterThanOrEqual(1);
    expect(JSON.stringify(copied.data)).not.toContain(outsider);
    expect(JSON.stringify(copied.data)).not.toContain("worker_name");
    expect(result.copied).toBeGreaterThanOrEqual(2);
    // The next week holds only the team, so the line manager publishes it.
    const published = await lm.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: WEEK_2,
      p_dry_run: false,
    });
    expect(published.error).toBeNull();
    // HR publishes the mixed week.
    const byHr = await hr.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: WEEK_1,
      p_dry_run: false,
    });
    expect(byHr.error).toBeNull();

    // A line manager still has no copy or publish at a client's site.
    const atClient = await lm.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: clientSite,
      p_week_start: WEEK_1,
      p_dry_run: true,
    });
    expect(atClient.error?.code).toBe("42501");
  });

  it("puts a field worker on an office shift, never someone mapped to an office on a client's (MLHO6)", async () => {
    const post = await officePost(headOffice, `Cover desk ${randomUUID().slice(0, 4)}`);
    const field = await addEmployee(clientSite);
    const r = await assign(ops.client, post, WEEK_1, field);
    expect(r.error).toBeNull();
    expect((r.data as { mapped: boolean }).mapped).toBe(false);

    const deskWorker = await addEmployee(headOffice);
    const refused = await admin.from("shift_assignments").insert({
      organisation_id: owner.orgId,
      shift_id: randomUUID(),
      site_id: clientSite,
      shift_date: TODAY,
      worker_id: deskWorker,
      starts_at: new Date(Date.now() + HOUR).toISOString(),
      ends_at: new Date(Date.now() + 9 * HOUR).toISOString(),
    });
    expect(refused.error?.code).toBe("MLHO6");
  });

  it("keeps office shifts when someone moves between offices", async () => {
    const post = await officePost(branch, `Move desk ${randomUUID().slice(0, 4)}`);
    const worker = await addEmployee(headOffice);
    const assigned = await assign(hr.client, post, WEEK_1, worker);
    expect(assigned.error).toBeNull();
    const moved = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_site_id: branch,
    });
    expect(moved.error).toBeNull();
    expect((moved.data as { released_shifts: unknown[] }).released_shifts).toEqual([]);
    const { rows } = await db.query<{ status: string }>(
      "select status from public.shift_assignments where id = $1",
      [(assigned.data as { assignment_id: string }).assignment_id],
    );
    expect(rows).toEqual([{ status: "assigned" }]);
  });
});

describe("clocking in on an office shift, and what it pays and bills", () => {
  it("meets the office shift (late and overtime against it), never a client's shift", async () => {
    const post = await officePost(headOffice, `Clock desk ${randomUUID().slice(0, 4)}`);
    const workerId = await addEmployee(headOffice);
    const client = await signIn(workerId);
    const now = Date.now();
    // An office shift that started 3 hours ago and ended 30 minutes ago, and a leftover client
    // shift from then until an hour from now (seeded with the office guard off, as before 6.11).
    // One worker can't hold two overlapping shifts, so the client shift starts as the office one
    // ends: the clock-out is inside it and nearer its start, and must still meet the office shift.
    const office = await officeShift(
      post,
      headOffice,
      workerId,
      new Date(now - 3 * HOUR),
      new Date(now - HOUR / 2),
    );
    const { post: gate, contract } = await clientPost();
    const leftoverShift = randomUUID();
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
        [
          leftoverShift,
          owner.orgId,
          gate,
          contract,
          clientSite,
          TODAY,
          new Date(now - HOUR / 2),
          new Date(now + HOUR),
        ],
      );
      await db.query(
        "alter table public.shift_assignments disable trigger shift_assignments_00_office_guard",
      );
      await db.query(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at)
       values ($1, $2, $3, $4, $5, $6, $7)`,
        [
          owner.orgId,
          leftoverShift,
          clientSite,
          TODAY,
          workerId,
          new Date(now - HOUR / 2),
          new Date(now + HOUR),
        ],
      );
      await db.query(
        "alter table public.shift_assignments enable always trigger shift_assignments_00_office_guard",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }

    const punch = (kind: "in" | "out", agoMs: number) =>
      client.rpc("record_punch", {
        p_expected_organisation_id: owner.orgId,
        p_expected_worker_id: workerId,
        p_client_event_id: randomUUID(),
        p_kind: kind,
        p_device_time: new Date(now - agoMs).toISOString(),
        p_sent_device_time: new Date(now).toISOString(),
        p_elapsed_ms: agoMs,
        p_site_id: headOffice,
        p_latitude: CENTRE.lat,
        p_longitude: CENTRE.lng,
        p_accuracy_m: 10,
        p_outside_reason: null as unknown as string,
        p_outside_note: null as unknown as string,
        p_has_selfie: false,
      });
    // In an hour late; out now, half an hour past the shift's end.
    const clockIn = await punch("in", 2 * HOUR);
    expect(clockIn.error).toBeNull();
    const inFlags = (clockIn.data as { flags: string[] }).flags;
    expect(inFlags).toContain("late");
    expect(inFlags).not.toContain("no_shift");
    const clockOut = await punch("out", 0);
    expect(clockOut.error).toBeNull();
    const ids = [(clockIn.data as { id: string }).id, (clockOut.data as { id: string }).id];
    const { rows } = await db.query<{ shift_assignment_id: string; site_id: string }>(
      `select shift_assignment_id::text, site_id::text from public.punches
       where id = any($1::uuid[]) order by recorded_at`,
      [ids],
    );
    expect(rows).toEqual([
      { shift_assignment_id: office, site_id: headOffice },
      { shift_assignment_id: office, site_id: headOffice },
    ]);

    // The day: on the office shift, then approved with no Work Unit. The day is the shift's own
    // date (the Lagos date it starts). Between midnight and 3 a.m. in Lagos the shift starts
    // yesterday while the clock-in is today, so refresh from the shift's date to the clock-in's.
    const { rows: dates } = await db.query<{ day: string; clocked: string }>(
      `select a.shift_date::text as day,
              (p.recorded_at at time zone 'Africa/Lagos')::date::text as clocked
         from public.shift_assignments a, public.punches p
        where a.id = $1 and p.id = $2`,
      [office, ids[0]],
    );
    const day = dates[0]!.day;
    const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_from: day,
      p_to: dates[0]!.clocked,
    });
    expect(refreshed.error).toBeNull();
    const { rows: lines } = await db.query<{
      id: string;
      ot_minutes: number;
      exceptions: string[];
    }>(
      "select id::text, ot_minutes, exceptions from public.timesheet_lines where shift_assignment_id = $1",
      [office],
    );
    expect(lines).toHaveLength(1);
    expect(lines[0]!.exceptions).toContain("late");
    const approved = await owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_reason: "Front desk, late start agreed",
    });
    expect(approved.error).toBeNull();
    const units = await db.query(
      "select 1 from public.work_units where organisation_id = $1 and worker_id = $2",
      [owner.orgId, workerId],
    );
    expect(units.rows).toEqual([]);
    // Security review L1: an approved day keeps its shift, for every role.
    const removed = await owner.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: office,
    });
    expect(removed.error?.code).toBe("MLRSA");

    // Payroll inputs carry the day as a shift day with its minutes.
    const periodStart =
      Number(day.slice(8, 10)) >= 20
        ? `${day.slice(0, 8)}20`
        : `${addDays(`${day.slice(0, 8)}01`, -1).slice(0, 8)}20`;
    const inputs = await owner.client.rpc("payroll_inputs", {
      p_organisation_id: owner.orgId,
      p_period_start: periodStart,
      p_worker_ids: [workerId],
    });
    expect(inputs.error).toBeNull();
    const parsed = parsePayrollInputs(inputs.data);
    const worker = parsed.workers.find((w) => w.workerId === workerId)!;
    const line = worker.lines.find((l) => l.id === lines[0]!.id)!;
    expect(line).toMatchObject({ hasShift: true, otMinutes: lines[0]!.ot_minutes });
    expect(line.workedMinutes).toBeGreaterThan(0);
  });

  it("never makes a Work Unit or an invoice line at an office (MLHO4), the secret key too", async () => {
    const worker = await addEmployee(headOffice);
    expect(
      await refusedRaw(
        `insert into public.work_units (organisation_id, contract_id, contract_type, site_id, worker_id,
           work_date, unit, quantity_minutes, billable)
         values ($1, gen_random_uuid(), 'manned_post', $2, $3, current_date, 'shift', 480, true)`,
        [owner.orgId, headOffice, worker],
      ),
    ).toBe("MLHO4");
  });

  it("fills and approves an office day by Lira's card with no Work Unit", async () => {
    const post = await officePost(headOffice, `Lira desk ${randomUUID().slice(0, 4)}`);
    const workerId = await addEmployee(headOffice);
    const day = addDays(TODAY, -3);
    const starts = new Date(`${day}T08:00:00+01:00`);
    const ends = new Date(`${day}T17:00:00+01:00`);
    const assignment = await officeShift(post, headOffice, workerId, starts, ends);
    // A clock-in and no clock-out.
    await db.query(
      `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
         shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
         clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
       values (gen_random_uuid(), $1, $2, 'in', 'self', $3, $4, $5, $6, $7, $7, $7, 'elapsed', 0,
         'inside', '{}', md5(gen_random_uuid()::text), $7)`,
      [
        owner.orgId,
        workerId,
        randomUUID(),
        randomUUID(),
        assignment,
        headOffice,
        new Date(starts.getTime() + 2 * 60_000),
      ],
    );
    const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_from: day,
      p_to: day,
    });
    expect(refreshed.error).toBeNull();
    const { rows } = await db.query<{
      id: string;
      status: string;
      scheduled_minutes: number;
      worked_minutes: number;
      ot_minutes: number;
      needs_review: boolean;
      exceptions: string[];
      in_punch_id: string | null;
      out_punch_id: string | null;
      shift_assignment_id: string | null;
      post_id: string | null;
    }>(
      `select id, status, scheduled_minutes, worked_minutes, ot_minutes, needs_review, exceptions,
         in_punch_id, out_punch_id, shift_assignment_id, post_id
       from public.timesheet_lines where shift_assignment_id = $1`,
      [assignment],
    );
    expect(rows).toHaveLength(1);
    const l = rows[0]!;
    expect(l.post_id).toBe(post);
    const filled = await owner.client.rpc("lira_fill_approve_day", {
      p_organisation_id: owner.orgId,
      p_line_id: l.id,
      p_kind: "fill",
      p_minutes: l.scheduled_minutes,
      p_pinned: {
        status: l.status,
        scheduled_minutes: l.scheduled_minutes,
        worked_minutes: l.worked_minutes,
        ot_minutes: l.ot_minutes,
        needs_review: l.needs_review,
        exceptions: [...l.exceptions].sort(),
        in_punch_id: l.in_punch_id,
        out_punch_id: l.out_punch_id,
        shift_assignment_id: l.shift_assignment_id,
        post_id: l.post_id,
      },
      p_reason: "Filled to rostered hours via Lira on request of Ada Obi",
      p_approve_reason: "Approved via Lira on request of Ada Obi",
    });
    expect(filled.error).toBeNull();
    const status = await db.query<{ status: string }>(
      "select status from public.timesheet_lines where id = $1",
      [l.id],
    );
    expect(status.rows).toEqual([{ status: "approved" }]);
    const units = await db.query(
      "select 1 from public.work_units where organisation_id = $1 and worker_id = $2",
      [owner.orgId, workerId],
    );
    expect(units.rows).toEqual([]);
  });
});

describe("security review of HO.2", () => {
  it("never lets HR put themselves on, or take themselves off, an office shift (M1)", async () => {
    const hrSelf = await createTestUser("or-hr-self");
    const own = await addEmployee(headOffice);
    const member = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: hrSelf.id, role: "hr", worker_id: own });
    expect(member.error).toBeNull();
    const post = await officePost(headOffice, `Self desk ${randomUUID().slice(0, 4)}`);
    const self = await assign(hrSelf.client, post, WEEK_1, own);
    expect(self.error?.code).toBe("42501");
    expect(self.error?.message).toBe(
      "You can't change your own shifts. Ask your operations manager.",
    );
    // Ops puts them on a shift that has started; HR can't take themselves off it.
    const now = Date.now();
    const started = await officeShift(
      post,
      headOffice,
      own,
      startedToday(now),
      new Date(now + 7 * HOUR),
    );
    const off = await hrSelf.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: started,
    });
    expect(off.error?.code).toBe("42501");
    // Another HR person can still take someone else off a started office shift.
    const other = await addEmployee(headOffice);
    const theirs = await officeShift(
      post,
      headOffice,
      other,
      startedToday(now),
      new Date(now + 7 * HOUR),
    );
    const byHr = await hr.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: theirs,
    });
    expect(byHr.error).toBeNull();
  });

  it("refuses a line manager taking a reportee off a started office shift (MLRS6)", async () => {
    const post = await officePost(headOffice, `Started desk ${randomUUID().slice(0, 4)}`);
    const reportee = await addEmployee(headOffice, true);
    const now = Date.now();
    const started = await officeShift(
      post,
      headOffice,
      reportee,
      startedToday(now),
      new Date(now + 7 * HOUR),
    );
    const off = await lm.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: started,
    });
    expect(off.error?.code).toBe("MLRS6");
  });

  it("keeps a shift in a submitted payroll run, for every role (L1)", async () => {
    const post = await officePost(headOffice, `Paid desk ${randomUUID().slice(0, 4)}`);
    const worker = await addEmployee(headOffice);
    const day = addDays(TODAY, 70);
    const assignment = await officeShift(
      post,
      headOffice,
      worker,
      new Date(`${day}T08:00:00+01:00`),
      new Date(`${day}T17:00:00+01:00`),
    );
    await reviewRunOver(day);
    const off = await owner.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: assignment,
    });
    expect(off.error?.code).toBe("MLRSP");
  });

  it("keeps a client shift on an approved or paid day when someone moves to an office (money L2)", async () => {
    const { post, contract } = await clientPost();
    const worker = await addEmployee(clientSite);
    const free = addDays(TODAY, 2);
    const approvedDay = addDays(TODAY, 3);
    const paidDay = addDays(TODAY, 130);
    const ids: Record<string, string> = {};
    const shifts: Record<string, string> = {};
    for (const day of [free, approvedDay, paidDay]) {
      const shift = randomUUID();
      shifts[day] = shift;
      ids[day] = randomUUID();
      await seedRaw(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, $3, $4, $5, $6::date, $6::date + time '08:00', $6::date + time '17:00', 1)`,
        [shift, owner.orgId, post, contract, clientSite, day],
      );
      await seedRaw(
        `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status)
         values ($1, $2, $3, $4, $5::date, $6, $5::date + time '08:00', $5::date + time '17:00',
           'assigned')`,
        [ids[day], owner.orgId, shift, clientSite, day, worker],
      );
    }
    await seedRaw(
      `insert into public.timesheet_lines (organisation_id, timesheet_id, worker_id, work_date,
         shift_assignment_id, shift_id, post_id, scheduled_minutes, worked_minutes, ot_minutes,
         status, exceptions)
       values ($1, gen_random_uuid(), $2, $3::date, $4, $5, $6, 540, 540, 0, 'approved', '{}')`,
      [owner.orgId, worker, approvedDay, ids[approvedDay], shifts[approvedDay], post],
    );
    await reviewRunOver(paidDay);

    const moved = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: worker,
      p_site_id: headOffice,
    });
    expect(moved.error).toBeNull();
    const returned = (
      moved.data as { released_shifts: { assignment_id: string; kept?: boolean }[] }
    ).released_shifts;
    // The kept shifts come back marked, after the released ones, and the audit row counts them.
    expect(returned).toEqual([
      expect.objectContaining({ assignment_id: ids[free] }),
      expect.objectContaining({ assignment_id: ids[approvedDay], kept: true }),
      expect.objectContaining({ assignment_id: ids[paidDay], kept: true }),
    ]);
    expect(returned[0]!.kept).toBeUndefined();
    const audit = await db.query<{ after: { count: number; kept: number } }>(
      `select after from public.audit_log
       where organisation_id = $1 and entity_id = $2 and action = 'roster.office_mapping_released'`,
      [owner.orgId, worker],
    );
    expect(audit.rows.map((r) => [r.after.count, r.after.kept])).toEqual([[1, 2]]);
    const { rows } = await db.query<{ id: string; status: string }>(
      "select id::text, status from public.shift_assignments where id = any($1::uuid[]) order by shift_date",
      [[ids[free], ids[approvedDay], ids[paidDay]]],
    );
    expect(rows).toEqual([
      { id: ids[free], status: "removed" },
      { id: ids[approvedDay], status: "assigned" },
      { id: ids[paidDay], status: "assigned" },
    ]);
  });

  it("answers another company's site with P0002 for HR and a line manager (L4)", async () => {
    const theirs = await officeOf(other.orgId);
    for (const as of [hr.client, lm.client]) {
      for (const fn of ["copy_last_week", "publish_roster"] as const) {
        const r = await as.rpc(fn, {
          p_organisation_id: owner.orgId,
          p_site_id: theirs,
          p_week_start: WEEK_1,
          p_dry_run: true,
        });
        expect(r.error?.code, fn).toBe("P0002");
      }
      const leave = await as.rpc("roster_leave", {
        p_organisation_id: owner.orgId,
        p_from: WEEK_1,
        p_to: addDays(WEEK_1, 6),
        p_site_id: theirs,
      });
      expect(leave.error?.code).toBe("P0002");
    }
  });

  it("reads a line manager's reportees only in assignment details, leave removals and leave (L4)", async () => {
    const post = await officePost(headOffice, `Read desk ${randomUUID().slice(0, 4)}`);
    const reportee = await addEmployee(headOffice, true);
    const outsider = await addEmployee(headOffice);
    const day = addDays(WEEK_2, 2);
    const mine = await assign(lm.client, post, day, reportee);
    expect(mine.error).toBeNull();
    const theirs = await assign(hr.client, post, day, outsider);
    expect(theirs.error).toBeNull();
    const details = await lm.client.rpc("roster_assignment_details", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_from: day,
      p_to: day,
    });
    expect(details.error).toBeNull();
    const ids = (details.data ?? []).map((r) => r.id);
    expect(ids).toContain((mine.data as { assignment_id: string }).assignment_id);
    expect(ids).not.toContain((theirs.data as { assignment_id: string }).assignment_id);

    // Both taken off for approved leave that day (seeded): the line manager sees their own.
    const leaveDay = addDays(WEEK_2, 3);
    const leaveType = randomUUID();
    for (const worker of [reportee, outsider]) {
      await seedRaw(
        `insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
           start_date, end_date, days, status)
         values ($1, $2, $3, extract(year from $4::date)::int, $4::date, $4::date, 1, 'approved')`,
        [owner.orgId, worker, leaveType, leaveDay],
      );
      const shift = randomUUID();
      await seedRaw(
        `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date,
           starts_at, ends_at, required_count)
         values ($1, $2, $3, null, $4, $5::date, $5::date + time '08:00', $5::date + time '17:00', 3)
         on conflict do nothing`,
        [shift, owner.orgId, post, headOffice, leaveDay],
      );
      const { rows } = await db.query<{ id: string }>(
        "select id::text from public.shifts where post_id = $1 and shift_date = $2",
        [post, leaveDay],
      );
      await seedRaw(
        `insert into public.shift_assignments (organisation_id, shift_id, site_id, shift_date,
           worker_id, starts_at, ends_at, status, removed_at, removed_reason)
         values ($1, $2, $3, $4::date, $5, $4::date + time '08:00', $4::date + time '17:00',
           'removed', now(), 'on_leave')`,
        [owner.orgId, rows[0]!.id, headOffice, leaveDay, worker],
      );
    }
    const removals = await lm.client.rpc("roster_leave_removals", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_from: leaveDay,
      p_to: leaveDay,
    });
    expect(removals.error).toBeNull();
    expect((removals.data ?? []).map((r) => r.worker_id)).toEqual([reportee]);
    const byHr = await hr.client.rpc("roster_leave_removals", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_from: leaveDay,
      p_to: leaveDay,
    });
    expect((byHr.data ?? []).map((r) => r.worker_id).sort()).toEqual([reportee, outsider].sort());
    const leave = await lm.client.rpc("roster_leave", {
      p_organisation_id: owner.orgId,
      p_from: leaveDay,
      p_to: leaveDay,
      p_site_id: headOffice,
    });
    expect(leave.error).toBeNull();
    expect((leave.data ?? []).map((r) => r.worker_id)).toEqual([reportee]);
  });

  it("gives a line manager their own team's publication counts only (owner, L3)", async () => {
    type Status = { assigned: number; open: number; workers_affected: number };
    const post = await officePost(headOffice, `Count desk ${randomUUID().slice(0, 4)}`);
    const reportee = await addEmployee(headOffice, true);
    const outsider = await addEmployee(headOffice);
    const week = addDays(WEEK_2, 21);
    expect((await assign(hr.client, post, week, reportee)).error).toBeNull();
    expect((await assign(hr.client, post, week, outsider)).error).toBeNull();
    const published = await hr.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: week,
      p_dry_run: false,
    });
    expect(published.error).toBeNull();
    const status = async (as: Client) => {
      const r = await as.rpc("roster_publication_status", {
        p_organisation_id: owner.orgId,
        p_site_id: headOffice,
        p_week_start: week,
      });
      expect(r.error).toBeNull();
      return r.data as unknown as Status;
    };

    // HR keeps the office-wide counts; the line manager's leave the outsider out: one place
    // fewer assigned, and the outsider's place counted as open.
    const byHr = await status(hr.client);
    const byLm = await status(lm.client);
    expect(byHr.assigned).toBe(2);
    expect(byLm.assigned).toBe(1);
    expect(byLm.open).toBe(byHr.open + 1);

    // HR takes the outsider off: a change for HR, none for the line manager's team.
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.shift_assignments where worker_id = $1 and shift_date = $2 and status = 'assigned'",
      [outsider, week],
    );
    const off = await hr.client.rpc("remove_assignment", {
      p_organisation_id: owner.orgId,
      p_assignment_id: rows[0]!.id,
    });
    expect(off.error).toBeNull();
    expect((await status(hr.client)).workers_affected).toBe(1);
    expect((await status(lm.client)).workers_affected).toBe(0);

    // On a week with only their team on it, the line manager's dry run counts their team (a week
    // with anyone else, now or in the version before, is refused: MLRPT).
    const teamWeek = addDays(week, 7);
    expect((await assign(lm.client, post, teamWeek, reportee)).error).toBeNull();
    const dry = await lm.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: teamWeek,
      p_dry_run: true,
    });
    expect(dry.error).toBeNull();
    expect(dry.data).toMatchObject({ assigned: 1 });
  });

  it("lets a finance user who line-manages roster their team at offices, like any line manager", async () => {
    const fin = await createTestUser("or-finance-lm");
    // A line manager isn't on the worker list, so the membership has no worker record.
    const member = await admin
      .from("memberships")
      .insert({ organisation_id: owner.orgId, user_id: fin.id, role: "finance" })
      .select("id")
      .single();
    expect(member.error).toBeNull();
    const reportee = await addEmployee(headOffice);
    const linked = await admin
      .from("workers")
      .update({ line_manager_membership_id: member.data!.id })
      .eq("id", reportee);
    expect(linked.error).toBeNull();
    const outsider = await addEmployee(headOffice);
    const post = await officePost(headOffice, `Finance desk ${randomUUID().slice(0, 4)}`);

    const sites = await fin.client.rpc("roster_manageable_sites", {
      p_organisation_id: owner.orgId,
    });
    expect(sites.data).toEqual([expect.objectContaining({ site_id: headOffice, scope: "team" })]);
    expect((await assign(fin.client, post, WEEK_2, reportee)).error).toBeNull();
    expect((await assign(fin.client, post, WEEK_2, outsider)).error?.code).toBe("42501");
    // A client's site stays closed to them.
    const atClient = await fin.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: clientSite,
      p_week_start: WEEK_2,
      p_dry_run: true,
    });
    expect(atClient.error?.code).toBe("42501");
    // HR adds the outsider to that week: the finance line manager's publish is refused (MLRPT).
    expect((await assign(hr.client, post, WEEK_2, outsider)).error).toBeNull();
    const refused = await fin.client.rpc("publish_roster", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_week_start: WEEK_2,
      p_dry_run: true,
    });
    expect(refused.error?.code).toBe("MLRPT");
  });
});
