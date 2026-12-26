/**
 * Slice 5.2, training, against the real database (docs/PHASE_12_WAVE_5.md "5.2"): off until switched
 * on; who keeps, assigns, confirms and reads; nobody confirms their own; a line manager never adds a
 * certificate; another company; limited branch managers; support can take the part away.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"superAdmin" | "hr" | "admin" | "finance" | "lineManager", TestUser>;
/** Musa has a login and reports to the line manager. Chidi has a login. Ngozi has neither. */
const people = {} as Record<"musa" | "chidi" | "ngozi", string>;
const logins = {} as Record<"musa" | "chidi", Client>;
let certificateType: string;
let course: string;
let certified: string;
let counter = 0;

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `TR-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerLogin(workerId: string): Promise<Client> {
  const email = `rls-tr-${randomUUID()}@example.test`;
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
  return client;
}

const assign = (as: Client, courseId: string, ids: string[], due?: string) =>
  as.rpc("assign_training", {
    p_organisation_id: owner.orgId,
    p_course_id: courseId,
    p_worker_ids: ids,
    p_due_on: due,
  });
const confirm = (as: Client, ids: string[]) =>
  as.rpc("confirm_training", { p_organisation_id: owner.orgId, p_assignment_ids: ids });
const open = async (courseId: string, worker: string): Promise<string> =>
  (
    await db.query<{ id: string }>(
      `select id from public.training_assignments
       where course_id = $1 and worker_id = $2 and status in ('assigned', 'waiting')`,
      [courseId, worker],
    )
  ).rows[0]!.id;
const rows = async (as: Client) =>
  (await as.from("training_assignments").select("id, worker_id")).data ?? [];
const save = (as: Client, name: string, extra: Record<string, unknown> = {}) =>
  as.rpc("save_training_course", {
    p_organisation_id: owner.orgId,
    p_name: name,
    ...extra,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tr-owner", "Training Org");
  other = await createTenantUser("tr-other", "Other Training Org");
  for (const [key, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    const user = await createTestUser(`tr-${role}`);
    if (role === "super_admin") {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.memberships (organisation_id, user_id, role, packs)
         values ($1, $2, 'super_admin', array['owner','super_admin']::public.membership_role[])`,
        [owner.orgId, user.id],
      );
      await db.query("commit");
    } else {
      const { error } = await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: user.id,
        role,
      });
      expect(error).toBeNull();
    }
    staff[key] = user;
  }
  const manager = (
    await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, staff.lineManager.id],
    )
  ).rows[0]!.id;
  people.musa = await addWorker(owner.orgId, { line_manager_membership_id: manager });
  people.chidi = await addWorker(owner.orgId);
  people.ngozi = await addWorker(owner.orgId);
  logins.musa = await workerLogin(people.musa);
  logins.chidi = await workerLogin(people.chidi);
  const type = await owner.client
    .from("certificate_types")
    .insert({ organisation_id: owner.orgId, name: "Fire", needs_file: false })
    .select("id")
    .single();
  expect(type.error).toBeNull();
  certificateType = type.data!.id;
});

afterAll(async () => {
  await db?.end();
});

const certificate = async (worker: string) =>
  (
    await db.query<{ status: string; removed_reason: string | null }>(
      `select status, removed_reason from public.worker_certificates
       where worker_id = $1 order by created_at, id`,
      [worker],
    )
  ).rows;

describe("training is off until the company switches it on", () => {
  it("refuses everything while off, and an admin may turn it on", async () => {
    expect((await save(owner.client, "Fire safety")).error?.code).toBe("MLAR1");
    const on = await staff.admin.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "training",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });
});

describe("courses", () => {
  it("are kept by owner, super admin and HR only", async () => {
    for (const as of [staff.admin, staff.finance, staff.lineManager]) {
      expect((await save(as.client, "Nope")).error?.code).toBe("42501");
    }
    const made = await save(staff.hr.client, "Fire safety");
    expect(made.error).toBeNull();
    course = made.data!;
    const withCertificate = await save(staff.superAdmin.client, "First aid", {
      p_certificate_type_id: certificateType,
      p_valid_months: 12,
      p_link: "https://example.com/first-aid",
    });
    expect(withCertificate.error).toBeNull();
    certified = withCertificate.data!;
    for (const link of ["http://example.com", "javascript:alert(1)", "https://a@example.com"]) {
      expect((await save(owner.client, "Bad link", { p_link: link })).error).not.toBeNull();
    }
    expect((await save(owner.client, "fire SAFETY")).error?.code).toBe("MLTN2");
  });
});

describe("assigning, saying done and confirming", () => {
  it("a line manager assigns only their own team; a second assignment is skipped", async () => {
    const mine = await assign(
      staff.lineManager.client,
      course,
      [people.musa, people.chidi],
      addDays(today, 30),
    );
    expect(mine.data).toEqual({ assigned: 1, skipped: 1 });
    expect((await assign(owner.client, course, [people.musa, people.chidi])).data).toEqual({
      assigned: 1,
      skipped: 1,
    });
    expect(
      (await assign(owner.client, course, [people.ngozi], addDays(today, -1))).error?.code,
    ).toBe("MLTN2");
    const inbox = await db.query(
      "select 1 from public.inbox_items where worker_id = $1 and kind = 'training'",
      [people.musa],
    );
    expect(inbox.rowCount).toBe(1);
  });

  it("who reads what", async () => {
    expect((await rows(owner.client)).length).toBe(2);
    expect((await rows(staff.hr.client)).length).toBe(2);
    expect((await rows(staff.lineManager.client)).map((r) => r.worker_id)).toEqual([people.musa]);
    expect((await rows(logins.musa)).map((r) => r.worker_id)).toEqual([people.musa]);
    expect(await rows(staff.admin.client)).toEqual([]);
    expect(await rows(staff.finance.client)).toEqual([]);
    expect(await rows(other.client)).toEqual([]);
    const counts = await staff.lineManager.client.rpc("training_counts", {
      p_organisation_id: owner.orgId,
    });
    expect(counts.data).toEqual([{ course_id: course, open: 1, waiting: 0, late: 0, done: 0 }]);
  });

  it("keeps course notices from admins, on the worker's inbox and in the log", async () => {
    const inbox = (as: Client) => as.from("inbox_items").select("id").eq("kind", "training");
    const log = (as: Client) =>
      as
        .from("audit_log")
        .select("id")
        .eq("entity", "inbox_items")
        .filter("after->>kind", "eq", "training");
    expect((await inbox(staff.hr.client)).data?.length).toBeGreaterThan(0);
    expect((await inbox(logins.musa)).data?.length).toBeGreaterThan(0);
    expect((await log(owner.client)).data?.length).toBeGreaterThan(0);
    expect((await inbox(staff.admin.client)).data).toEqual([]);
    expect((await log(staff.admin.client)).data).toEqual([]);
  });

  it("the worker says done, the manager sends it back, then confirms", async () => {
    const id = await open(course, people.musa);
    const say = (as: Client) =>
      as.rpc("training_said_done", {
        p_organisation_id: owner.orgId,
        p_assignment_id: id,
        p_note: "Done on Monday",
      });
    expect((await say(logins.chidi)).error?.code).toBe("MLTN1");
    expect((await say(logins.musa)).error).toBeNull();
    const back = await staff.lineManager.client.rpc("refuse_training", {
      p_organisation_id: owner.orgId,
      p_assignment_id: id,
      p_reason: "Which session?",
      p_cancel: false,
    });
    expect(back.error).toBeNull();
    expect((await say(logins.musa)).error).toBeNull();
    expect((await confirm(logins.musa, [id])).error?.code).toBe("42501");
    expect((await confirm(staff.lineManager.client, [id])).data).toMatchObject({ done: 1 });
    // A finished one is struck out by an owner or HR only.
    const strike = await staff.lineManager.client.rpc("refuse_training", {
      p_organisation_id: owner.orgId,
      p_assignment_id: id,
      p_reason: "No",
      p_cancel: true,
    });
    expect(strike.error?.code).toBe("MLTN3");
  });

  it("only owner or HR confirm a course that adds a certificate, which gets an expiry", async () => {
    expect((await assign(owner.client, certified, [people.musa])).error).toBeNull();
    const id = await open(certified, people.musa);
    expect((await confirm(staff.lineManager.client, [id])).data).toMatchObject({
      done: 0,
      needs_hr: 1,
    });
    expect((await confirm(staff.hr.client, [id])).data).toMatchObject({
      done: 1,
      certificates_added: 1,
    });
    const made = await db.query<{ expires: string; months: boolean }>(
      `select c.expires_on::text as expires,
              c.expires_on = (c.issued_on + interval '12 months')::date as months
       from public.worker_certificates c where c.worker_id = $1 and c.status = 'active'`,
      [people.musa],
    );
    expect(made.rows).toHaveLength(1);
    expect(made.rows[0]!.months).toBe(true);
    // Done again the same day: the certificate that lasts as long stays.
    expect((await assign(owner.client, certified, [people.musa])).error).toBeNull();
    expect((await confirm(owner.client, [await open(certified, people.musa)])).data).toMatchObject({
      done: 1,
      certificates_added: 0,
      certificates_kept: 1,
    });
  });

  it("striking out a finished course removes the certificate it added, and no other", async () => {
    expect((await assign(owner.client, certified, [people.chidi])).data).toMatchObject({
      assigned: 1,
    });
    const id = await open(certified, people.chidi);
    expect((await confirm(owner.client, [id])).data).toMatchObject({ certificates_added: 1 });
    const struck = await staff.hr.client.rpc("refuse_training", {
      p_organisation_id: owner.orgId,
      p_assignment_id: id,
      p_reason: "Wrong person signed the sheet",
      p_cancel: true,
    });
    expect(struck.error).toBeNull();
    expect(await certificate(people.chidi)).toEqual([
      { status: "removed", removed_reason: "Wrong person signed the sheet" },
    ]);
    // Musa's, from the other courses, stands.
    expect((await certificate(people.musa)).map((c) => c.status)).toContain("active");
  });

  it("says nothing about the company to somebody outside it", async () => {
    const id = await open(course, people.musa).catch(() => randomUUID());
    const asked = await other.client.rpc("training_said_done", {
      p_organisation_id: owner.orgId,
      p_assignment_id: id,
    });
    expect(asked.error?.code).not.toBe("MLAR1");
    expect(asked.error).not.toBeNull();
  });

  it("stays in the person's copy of their data while Training is off", async () => {
    const part = (on: boolean) =>
      owner.client.rpc("set_staff_part", {
        p_organisation_id: owner.orgId,
        p_part: "training",
        p_enabled: on,
      });
    expect((await part(false)).error).toBeNull();
    const begun = await staff.hr.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: people.musa,
    });
    expect(begun.error).toBeNull();
    const off = await staff.hr.client.rpc("data_export_off_tables", {
      p_export_id: begun.data!,
      p_kind: "worker",
    });
    expect(off.data).toEqual(
      expect.arrayContaining([{ table_name: "training_assignments", part: "training" }]),
    );
    const copied = await staff.hr.client.rpc("data_export_rows", {
      p_export_id: begun.data!,
      p_kind: "worker",
      p_table: "training_assignments",
      p_worker_column: "worker_id",
    });
    expect(copied.error).toBeNull();
    const found = copied.data as unknown as { worker_id: string }[];
    expect(found.length).toBeGreaterThan(0);
    expect(new Set(found.map((r) => r.worker_id))).toEqual(new Set([people.musa]));
    // The certificates are People's own, so they are read as usual.
    const held = await staff.hr.client
      .from("worker_certificates")
      .select("id")
      .eq("worker_id", people.musa);
    expect(held.data!.length).toBeGreaterThan(0);
    expect((await part(true)).error).toBeNull();
  });

  it("a branch-limited login sees none of it and changes nothing", async () => {
    const limited = await createTestUser("tr-limited");
    const added = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: limited.id,
      role: "ops_manager",
    });
    expect(added.error).toBeNull();
    const membership = (
      await db.query<{ id: string }>(
        "select id from public.memberships where organisation_id = $1 and user_id = $2",
        [owner.orgId, limited.id],
      )
    ).rows[0]!.id;
    const set = await owner.client.rpc("set_branch_limit", {
      p_organisation_id: owner.orgId,
      p_membership_id: membership,
      p_limited: true,
      p_site_ids: [],
    });
    expect(set.error).toBeNull();
    expect(await rows(limited.client)).toEqual([]);
    expect((await limited.client.from("training_courses").select("id")).data ?? []).toEqual([]);
    expect((await assign(limited.client, course, [people.ngozi])).error).not.toBeNull();
    expect(
      (await limited.client.rpc("training_counts", { p_organisation_id: owner.orgId })).data ?? [],
    ).toEqual([]);
  });

  it("nobody confirms or cancels their own, for any writer", async () => {
    // HR's own record: linked, then assigned.
    const mine = await addWorker(owner.orgId);
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.manager_clock_links
         (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at)
       select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days'
       from public.memberships m where m.organisation_id = $1 and m.user_id = $3`,
      [owner.orgId, mine, staff.hr.id, staff.admin.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [mine],
    );
    await db.query(
      "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
      [owner.orgId, staff.hr.id, mine],
    );
    await db.query("commit");
    expect((await assign(staff.hr.client, course, [mine])).data).toMatchObject({ assigned: 1 });
    const id = await open(course, mine);
    expect((await confirm(staff.hr.client, [id])).data).toMatchObject({ done: 0, own: 1 });
    const cancel = await staff.hr.client.rpc("refuse_training", {
      p_organisation_id: owner.orgId,
      p_assignment_id: id,
      p_reason: "Not needed",
      p_cancel: true,
    });
    expect(cancel.error?.code).toBe("MLTN4");
    await expect(
      db.query(
        `update public.training_assignments set status = 'completed', completed_on = current_date,
           confirmed_by = $2, confirmed_at = now() where id = $1`,
        [id, staff.hr.id],
      ),
    ).rejects.toMatchObject({ code: "MLTN4" });
    expect((await confirm(owner.client, [id])).data).toMatchObject({ done: 1 });
  });

  it("nothing is written around the functions, or through Lira", async () => {
    const direct = await owner.client
      .from("training_assignments")
      .update({ status: "cancelled" })
      .eq("organisation_id", owner.orgId);
    expect(direct.error?.code).toBe("42501");
    await db.query("begin");
    await db.query("select set_config('metalira.audit_channel', 'lira', true)");
    await expect(
      db.query("select public.assign_training($1, $2, $3, null)", [
        owner.orgId,
        course,
        [people.ngozi],
      ]),
    ).rejects.toMatchObject({ code: "MLTN0" });
    await db.query("rollback");
  });

  it("Metalira support can take the part away, and the company can't switch it back", async () => {
    const lock = (locked: string[], on: boolean) =>
      db.query(
        "update public.organisations set modules_locked = $2, training_enabled = $3 where id = $1",
        [owner.orgId, locked, on],
      );
    await lock(["training"], false);
    expect(await rows(owner.client)).toEqual([]);
    const back = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "training",
      p_enabled: true,
    });
    expect(back.error?.code).toBe("MLMO5");
    await lock([], true);
  });

  it("goes with a closed company's deletion, certificate and all", async () => {
    const co = await createTenantUser("tr-leaving", "Leaving Training Co");
    await db.query("update public.organisations set training_enabled = true where id = $1", [
      co.orgId,
    ]);
    const worker = await addWorker(co.orgId);
    const type = await co.client
      .from("certificate_types")
      .insert({ organisation_id: co.orgId, name: "Fire", needs_file: false })
      .select("id")
      .single();
    const made = await co.client.rpc("save_training_course", {
      p_organisation_id: co.orgId,
      p_name: "First aid",
      p_certificate_type_id: type.data!.id,
    });
    expect(made.error).toBeNull();
    const given = await co.client.rpc("assign_training", {
      p_organisation_id: co.orgId,
      p_course_id: made.data!,
      p_worker_ids: [worker],
    });
    expect(given.error).toBeNull();
    const id = (
      await db.query<{ id: string }>(
        "select id from public.training_assignments where organisation_id = $1",
        [co.orgId],
      )
    ).rows[0]!.id;
    const done = await co.client.rpc("confirm_training", {
      p_organisation_id: co.orgId,
      p_assignment_ids: [id],
    });
    expect(done.data).toMatchObject({ certificates_added: 1 });
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - interval '13 months',
         (current_date - interval '13 months' + interval '12 months')::date)`,
      [co.orgId, co.id],
    );
    const gone = await admin.rpc("delete_company_data", {
      p_organisation_id: co.orgId,
      p_confirm: co.orgId,
    });
    expect(gone.error).toBeNull();
    for (const table of ["training_courses", "training_assignments", "worker_certificates"]) {
      const left = await db.query<{ n: number }>(
        `select count(*)::int as n from public.${table} where organisation_id = $1`,
        [co.orgId],
      );
      expect(left.rows[0]!.n).toBe(0);
    }
  });

  it("off again: hidden, refused, nothing deleted", async () => {
    await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "training",
      p_enabled: false,
    });
    expect(await rows(owner.client)).toEqual([]);
    expect(await rows(logins.musa)).toEqual([]);
    expect((await assign(owner.client, course, [people.ngozi])).error?.code).toBe("MLAR1");
    const kept = await db.query<{ n: number }>(
      "select count(*)::int as n from public.training_assignments where organisation_id = $1",
      [owner.orgId],
    );
    expect(kept.rows[0]!.n).toBeGreaterThan(0);
  });
});
