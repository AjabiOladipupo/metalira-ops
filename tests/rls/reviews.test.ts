/**
 * Slice 5.1b, review rounds, against the real database (docs/PHASE_12_WAVE_5.md "5.1b"): off until
 * switched on; who reads each part; the manager's review unseen until shared; nobody does the company's
 * part of their own; a signed review never changes; nothing reaches pay.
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

const selfDue = addDays(lagosToday(), 7);
const due = addDays(lagosToday(), 30);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "admin" | "finance" | "lineManager" | "super", TestUser>;
/** Musa has a login and reports to the line manager. Chidi has a login. */
const people = {} as Record<"musa" | "chidi", string>;
const logins = {} as Record<"musa" | "chidi", Client>;
let counter = 0;

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `RV-${String(counter).padStart(5, "0")}`,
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
  const email = `rls-rv-${randomUUID()}@example.test`;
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

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rv-owner", "Reviews Company");
  other = await createTenantUser("rv-other", "Other Reviews Company");
  for (const [key, role] of [
    ["hr", "hr"],
    ["admin", "admin"],
    ["finance", "finance"],
    ["super", "super_admin"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`rv-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  const manager = (
    await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, staff.lineManager.id],
    )
  ).rows[0]!.id;
  people.musa = await addWorker(owner.orgId, { line_manager_membership_id: manager });
  people.chidi = await addWorker(owner.orgId);
  logins.musa = await workerLogin(people.musa);
  logins.chidi = await workerLogin(people.chidi);
}, 120_000);

afterAll(async () => {
  await db?.end();
});

const words = { q1: { words: "Turned up on time", score: "3" } };
let form: string;
let round: string;
const review = {} as Record<"musa" | "chidi", string>;

const rpc = <T>(p: PromiseLike<{ data: T; error: { code: string } | null }>) => p;
const startRound = (as: Client, ids: string[]) =>
  rpc(
    as.rpc("start_review_round", {
      p_organisation_id: owner.orgId,
      p_form_id: form,
      p_name: "December reviews",
      p_self_due_on: selfDue,
      p_due_on: due,
      p_audience: "people",
      p_worker_ids: ids,
    }),
  );
const self = (as: Client, id: string, submit: boolean) =>
  as.rpc("save_self_review", {
    p_organisation_id: owner.orgId,
    p_review_id: id,
    p_answers: { q1: { words: "I did well" } },
    p_submit: submit,
  });
const manager = async (as: Client, id: string, share: boolean) => {
  const row = await db.query<{ seen: string | null }>(
    "select to_json(manager_saved_at) #>> '{}' as seen from public.reviews where id = $1",
    [id],
  );
  return as.rpc("save_manager_review", {
    p_organisation_id: owner.orgId,
    p_review_id: id,
    p_answers: words,
    p_summary: "Good year",
    p_share: share,
    p_seen: row.rows[0]!.seen ?? undefined,
  });
};
const sign = (as: Client, id: string) =>
  as.rpc("sign_review", {
    p_organisation_id: owner.orgId,
    p_review_id: id,
    p_comment: "Thank you",
  });
const note = (as: Client, id: string, step: string) =>
  as.rpc("review_note", {
    p_organisation_id: owner.orgId,
    p_review_id: id,
    p_step: step,
    p_reason: "Wrong month",
    p_note: "It was November",
  });
const kinds = async (as: Client, id: string) =>
  ((await as.from("review_words").select("kind").eq("review_id", id)).data ?? [])
    .map((w) => w.kind)
    .sort();
const sees = async (as: Client, id: string) =>
  (await as.from("reviews").select("id").eq("id", id)).data?.length ?? 0;

/** An accepted clock-in link, as test set-up: the person's login is their own employee record. */
async function linkOwnRecord(userId: string, workerId: string): Promise<void> {
  // A link starts as pending, then is accepted.
  const link = await db.query<{ id: string }>(
    `insert into public.manager_clock_links (organisation_id, worker_id, membership_id,
       manager_user_id, requested_by, expires_at)
     select organisation_id, $1, id, user_id, user_id, now() + interval '1 day'
     from public.memberships where organisation_id = $2 and user_id = $3 returning id`,
    [workerId, owner.orgId, userId],
  );
  await db.query(
    "update public.manager_clock_links set status = 'accepted', accepted_at = now() where id = $1",
    [link.rows[0]!.id],
  );
  await db.query(
    "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
    [workerId, owner.orgId, userId],
  );
}

describe("review rounds", () => {
  it("is off until the company switches it on", async () => {
    const off = await owner.client.rpc("save_review_form", {
      p_organisation_id: owner.orgId,
      p_name: "Form",
      p_questions: [{ text: "How was it?", scored: true }],
      p_scale_name: "Rating",
      p_scale: ["Needs work", "Good", "Very good"],
    });
    expect(off.error).not.toBeNull();
    const on = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "reviews",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  });

  it("lets owner, super admin and HR make forms and start rounds, nobody else", async () => {
    for (const as of [staff.admin, staff.finance, staff.lineManager]) {
      const refused = await as.client.rpc("save_review_form", {
        p_organisation_id: owner.orgId,
        p_name: "Form",
        p_questions: [{ text: "How was it?" }],
      });
      expect(refused.error?.code).toBe("42501");
    }
    const made = await staff.hr.client.rpc("save_review_form", {
      p_organisation_id: owner.orgId,
      p_name: "Half year",
      p_questions: [{ text: "How was it?", scored: true }],
      p_scale_name: "Rating",
      p_scale: ["Needs work", "Good", "Very good"],
    });
    expect(made.error).toBeNull();
    form = made.data as string;
    expect((await startRound(staff.lineManager.client, [people.musa])).error?.code).toBe("42501");
    const started = await startRound(staff.super.client, [people.musa, people.chidi]);
    expect(started.error).toBeNull();
    expect(started.data).toMatchObject({ added: 2, skipped: 0 });
    round = (started.data as { roundId: string }).roundId;
    for (const who of ["musa", "chidi"] as const) {
      review[who] = (
        await db.query<{ id: string }>(
          "select id from public.reviews where round_id = $1 and worker_id = $2",
          [round, people[who]],
        )
      ).rows[0]!.id;
    }
  });

  it("is read by the person, their line manager, HR, owner and super admin only", async () => {
    for (const as of [
      owner.client,
      staff.super.client,
      staff.hr.client,
      staff.lineManager.client,
    ]) {
      expect(await sees(as, review.musa)).toBe(1);
    }
    expect(await sees(logins.musa, review.musa)).toBe(1);
    expect(await sees(logins.chidi, review.musa)).toBe(0);
    expect(await sees(staff.lineManager.client, review.chidi)).toBe(0);
    for (const as of [staff.admin.client, staff.finance.client, other.client]) {
      expect(await sees(as, review.musa)).toBe(0);
    }
    // The inbox notice is kept from admins, and so is its change-history row.
    for (const as of [staff.admin.client, staff.finance.client]) {
      const notices = await as.from("inbox_items").select("id").eq("kind", "review");
      expect(notices.data ?? []).toHaveLength(0);
      const logged = await as.from("audit_log").select("id").eq("entity", "reviews");
      expect(logged.data ?? []).toHaveLength(0);
    }
  });

  it("keeps each side's draft from the other", async () => {
    expect((await self(logins.musa, review.musa, false)).error).toBeNull();
    expect(await kinds(staff.lineManager.client, review.musa)).toEqual([]);
    expect(await kinds(owner.client, review.musa)).toEqual([]);
    expect((await manager(staff.lineManager.client, review.musa, false)).error).toBeNull();
    expect(await kinds(logins.musa, review.musa)).toEqual(["self"]);
    expect((await self(logins.musa, review.musa, true)).error).toBeNull();
    expect(await kinds(staff.lineManager.client, review.musa)).toEqual(["manager", "self"]);
    expect((await self(logins.musa, review.musa, true)).error?.code).toBe("MLRW3");
    expect((await self(logins.chidi, review.musa, true)).error?.code).toBe("MLRW1");
    expect((await sign(logins.musa, review.musa)).error?.code).toBe("MLRW3");
    expect((await manager(staff.lineManager.client, review.chidi, false)).error?.code).toBe(
      "MLRW1",
    );
  });

  it("shows the manager's review once shared, and lets only the person sign it", async () => {
    expect((await manager(staff.lineManager.client, review.musa, true)).error).toBeNull();
    expect(await kinds(logins.musa, review.musa)).toEqual(["manager", "self"]);
    expect((await manager(owner.client, review.musa, false)).error?.code).toBe("MLRW3");
    expect((await sign(owner.client, review.musa)).error).not.toBeNull();
    expect((await sign(logins.musa, review.musa)).error).toBeNull();
    expect(await kinds(owner.client, review.musa)).toEqual(["comment", "manager", "self"]);
  });

  it("never changes a signed review; a correction is a note with a reason", async () => {
    for (const sql of [
      "update public.reviews set status = 'open' where id = $1",
      "update public.reviews set closed_without_signature = true where id = $1",
      "update public.review_words set summary = 'x' where review_id = $1",
      "delete from public.review_words where review_id = $1",
    ]) {
      await expect(db.query(sql, [review.musa])).rejects.toMatchObject({ code: "MLRW3" });
    }
    expect((await note(staff.lineManager.client, review.musa, "cancelled")).error?.code).toBe(
      "42501",
    );
    expect((await note(staff.lineManager.client, review.musa, "correction")).error).toBeNull();
    const mine = await logins.musa.from("review_notes").select("note").eq("review_id", review.musa);
    expect(mine.data).toEqual([{ note: "It was November" }]);
    await expect(db.query("update public.review_notes set reason = 'x'")).rejects.toMatchObject({
      code: "MLRW3",
    });
    // What was written is never copied into the change log.
    const logged = await db.query(
      "select 1 from public.audit_log where organisation_id = $1 and (after::text like '%Good year%' or after::text like '%I did well%')",
      [owner.orgId],
    );
    expect(logged.rowCount).toBe(0);
  });

  it("never lets anyone do the company's part of their own review", async () => {
    // HR is also an employee, linked to their own record.
    const own = await addWorker(owner.orgId);
    await db.query(
      "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
      [own, owner.orgId, staff.hr.id],
    );
    expect((await startRound(owner.client, [own])).error).toBeNull();
    const id = (
      await db.query<{ id: string }>("select id from public.reviews where worker_id = $1", [own])
    ).rows[0]!.id;
    expect((await manager(staff.hr.client, id, true)).error?.code).toBe("MLRW4");
    expect((await note(staff.hr.client, id, "cancelled")).error?.code).toBe("MLRW4");
    expect((await manager(owner.client, id, false)).error).toBeNull();
    // Their own draft stays hidden from them though they are HR.
    expect(await kinds(staff.hr.client, id)).toEqual([]);
    await expect(
      db.query(
        `update public.reviews set status = 'shared', shared_at = now(), shared_by = $2 where id = $1`,
        [id, staff.hr.id],
      ),
    ).rejects.toMatchObject({ code: "MLRW4" });
  });

  it("closes without a signature or cancels only with a reason, by owner or HR", async () => {
    expect((await manager(owner.client, review.chidi, true)).error).toBeNull();
    expect((await note(owner.client, review.chidi, "closed")).error).toBeNull();
    const row = await db.query(
      "select status, closed_without_signature from public.reviews where id = $1",
      [review.chidi],
    );
    expect(row.rows[0]).toEqual({ status: "signed", closed_without_signature: true });
  });

  it("shows a role that hides People only the round its holder is reviewed in, and no form", async () => {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "HR without People",
      p_packs: ["hr"],
      p_areas: ["settings"],
    });
    expect(role.error).toBeNull();
    const holder = await createTestUser("rv-hidden");
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: holder.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    expect(
      (await holder.client.rpc("accept_membership_invite", { p_token: invite.data! })).error,
    ).toBeNull();
    const own = await addWorker(owner.orgId);
    await linkOwnRecord(holder.id, own);
    const theirs = await startRound(owner.client, [own]);
    expect(theirs.error).toBeNull();
    expect((await startRound(owner.client, [people.musa])).error).toBeNull();

    const rounds = await holder.client.from("review_rounds").select("id");
    expect(rounds.data).toEqual([{ id: (theirs.data as unknown as { roundId: string }).roundId }]);
    expect((await holder.client.from("review_forms").select("id")).data).toEqual([]);
  });

  it("keeps drafts out of exports while switched off", async () => {
    // A super admin who is also an employee, with an unshared manager's review of them.
    const own = await addWorker(owner.orgId);
    await linkOwnRecord(staff.super.id, own);
    expect((await startRound(owner.client, [own, people.chidi])).error).toBeNull();
    const idOf = async (worker: string) =>
      (
        await db.query<{ id: string }>(
          `select id from public.reviews where worker_id = $1 and status = 'open'
           order by created_at desc limit 1`,
          [worker],
        )
      ).rows[0]!.id;
    const mine = await idOf(own);
    const chidi = await idOf(people.chidi);
    expect((await manager(owner.client, mine, false)).error).toBeNull();
    expect((await manager(owner.client, chidi, false)).error).toBeNull();
    expect((await self(logins.chidi, chidi, false)).error).toBeNull();

    const off = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "reviews",
      p_enabled: false,
    });
    expect(off.error).toBeNull();

    const catalog = await owner.client.rpc("data_export_catalog");
    const keyed = (catalog.data ?? []).filter((c) => c.table_name.startsWith("review"));
    expect(
      keyed.filter((c) => c.worker_columns.includes("worker_id")).map((c) => c.table_name),
    ).toEqual(["review_notes", "review_words", "reviews"]);

    const words = async (by: Client, worker: string | null) => {
      const kind = worker ? "worker" : "company";
      const begun = await by.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: kind,
        p_worker_id: worker ?? undefined,
      });
      expect(begun.error).toBeNull();
      const got = await by.rpc("data_export_rows", {
        p_export_id: begun.data!,
        p_kind: kind,
        p_table: "review_words",
        p_worker_column: worker ? "worker_id" : undefined,
      });
      expect(got.error).toBeNull();
      return (got.data as unknown as { review_id: string; kind: string }[]).map(
        (w) => `${w.review_id} ${w.kind}`,
      );
    };
    const company = await words(staff.super.client, null);
    // Another person's manager draft is theirs to read on screen; nobody's unsent self-review is.
    expect(company).toContain(`${chidi} manager`);
    expect(company).not.toContain(`${chidi} self`);
    expect(company).not.toContain(`${mine} manager`);
    const person = await words(staff.hr.client, people.chidi);
    expect(person).not.toContain(`${chidi} manager`);
    expect(person).not.toContain(`${chidi} self`);
    expect(person).toContain(`${review.chidi} manager`);
  });

  it("reaches no pay function, and switched off shows nothing", async () => {
    const pay = await db.query(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.proname ~ '(payroll|payslip|pay_rate|pay_estimate)'
         and p.prosrc ~ '\\m(reviews|review_words|review_rounds)\\M'`,
    );
    expect(pay.rows).toEqual([]);
    const off = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "reviews",
      p_enabled: false,
    });
    expect(off.error).toBeNull();
    expect(await sees(owner.client, review.musa)).toBe(0);
    expect(await sees(logins.musa, review.musa)).toBe(0);
  });
});
