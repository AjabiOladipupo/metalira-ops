/**
 * Slice 5.4a, openings and applicants, against the real database (docs/PHASE_12_WAVE_5.md): off until
 * switched on; owner, super admin and HR only; nobody works on their own application; the CV; keeping
 * and deleting; another company; the activity log holds no applicant's details.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"superAdmin" | "hr" | "admin" | "finance" | "lineManager", TestUser>;
let opening: string;

const save = (as: Client, title: string, id?: string) =>
  as.rpc("save_job_opening", {
    p_organisation_id: owner.orgId,
    p_title: title,
    p_opening_id: id,
  });
const add = (as: Client, email: string, openingId = opening) =>
  as.rpc("add_job_applicant", {
    p_organisation_id: owner.orgId,
    p_opening_id: openingId,
    p_first_name: "Zainab",
    p_last_name: "Quill",
    p_email: email,
    p_summary: "Five years on gates.",
  });
const move = (as: Client, id: string, stage: string) =>
  as.rpc("set_job_applicant_stage", {
    p_organisation_id: owner.orgId,
    p_applicant_id: id,
    p_stage: stage,
  });
const remove = (as: Client, id: string) =>
  as.rpc("delete_job_applicant", { p_organisation_id: owner.orgId, p_applicant_id: id });
const hold = (as: Client, id: string, reason?: string) =>
  as.rpc("set_job_applicant_hold", {
    p_organisation_id: owner.orgId,
    p_applicant_id: id,
    p_reason: reason,
  });
const cv = (as: Client, id: string) =>
  as.rpc("job_applicant_cv", { p_organisation_id: owner.orgId, p_applicant_id: id });
const read = async (as: Client) =>
  (await as.from("job_applicants").select("id").eq("organisation_id", owner.orgId)).data ?? [];

const newApplicant = async () => {
  const made = await add(owner.client, `${randomUUID()}@example.test`);
  expect(made.error).toBeNull();
  return made.data!;
};

/** Puts a PDF in the store and records it as the server does. */
async function attach(id: string, actor: string) {
  const fileId = randomUUID();
  const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
  const path = `${owner.orgId}/${fileId}.pdf`;
  const stored = await admin.storage
    .from("applicant-cvs")
    .upload(path, bytes, { contentType: "application/pdf" });
  expect(stored.error).toBeNull();
  const recorded = await admin.rpc("set_job_applicant_cv", {
    p_organisation_id: owner.orgId,
    p_applicant_id: id,
    p_actor: actor,
    p_file_id: fileId,
    p_file_name: "cv.pdf",
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  return { path, error: recorded.error };
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("hg-owner", "Hiring Org");
  other = await createTenantUser("hg-other", "Other Hiring Org");
  for (const [key, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`hg-${key.toLowerCase()}`);
    expect(
      (
        await insertMembership(admin, {
          organisation_id: owner.orgId,
          user_id: staff[key].id,
          role,
        })
      ).error,
    ).toBeNull();
  }
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the switch and who", () => {
  it("is off until an owner or admin turns it on", async () => {
    expect((await save(owner.client, "Guard")).error).not.toBeNull();
    const on = await owner.client.rpc("set_staff_part", {
      p_organisation_id: owner.orgId,
      p_part: "hiring",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
    const made = await save(staff.hr.client, "Guard");
    expect(made.error).toBeNull();
    opening = made.data!;
  });

  it("is for the owner, a super admin and HR only", async () => {
    const id = await newApplicant();
    for (const who of [staff.superAdmin, staff.hr]) {
      expect((await read(who.client)).map((r) => r.id)).toContain(id);
    }
    for (const who of [staff.admin, staff.finance, staff.lineManager]) {
      expect(await read(who.client)).toEqual([]);
      expect((await add(who.client, "x@example.test")).error).not.toBeNull();
      expect((await move(who.client, id, "interview")).error).not.toBeNull();
      expect((await cv(who.client, id)).error).not.toBeNull();
    }
    expect(await read(other.client)).toEqual([]);
    expect((await move(other.client, id, "hired")).error).not.toBeNull();
    // No direct writes, whoever asks.
    const direct = await owner.client
      .from("job_applicants")
      .update({ stage: "hired" })
      .eq("id", id)
      .select("id");
    expect(direct.error !== null || direct.data?.length === 0).toBe(true);
  });

  it("lets nobody work on their own application", async () => {
    const made = await add(staff.hr.client, staff.hr.email);
    expect(made.error?.code ?? null).toBe("MLHG4");
    const byOwner = await add(owner.client, staff.hr.email);
    expect(byOwner.error).toBeNull();
    const id = byOwner.data!;
    expect((await read(staff.hr.client)).map((r) => r.id)).not.toContain(id);
    expect((await move(staff.hr.client, id, "hired")).error).not.toBeNull();
    expect((await remove(staff.hr.client, id)).error).not.toBeNull();
  });
});

describe("keeping and deleting", () => {
  it("records a CV, opens it for those who may and swaps it", async () => {
    const id = await newApplicant();
    const first = await attach(id, staff.hr.id);
    expect(first.error).toBeNull();
    expect((await cv(staff.hr.client, id)).data?.[0]?.storage_path).toBe(first.path);
    expect((await attach(id, staff.admin.id)).error).not.toBeNull();
    expect(
      (await staff.hr.client.storage.from("applicant-cvs").download(first.path)).error,
    ).not.toBeNull();
  });

  it("deletes an unsuccessful application 6 months from the decision, unless kept", async () => {
    const gone = await newApplicant();
    const kept = await newApplicant();
    const recent = await newApplicant();
    const file = await attach(gone, owner.id);
    expect(file.error).toBeNull();
    for (const id of [gone, kept, recent]) {
      expect((await move(owner.client, id, "not_successful")).error).toBeNull();
    }
    expect((await hold(owner.client, kept, "A complaint is open")).error).toBeNull();
    await db.query(
      `update public.job_applicants set decided_at = now() - interval '6 months 1 day'
       where id = any ($1::uuid[])`,
      [[gone, kept]],
    );
    expect((await owner.client.rpc("purge_job_applicants", { p_limit: 500 })).error).not.toBeNull();
    expect((await admin.rpc("purge_job_applicants", { p_limit: 500 })).error).toBeNull();
    const left = (await read(owner.client)).map((r) => r.id);
    expect(left).not.toContain(gone);
    expect(left).toContain(kept);
    expect(left).toContain(recent);
    expect((await remove(owner.client, kept)).error?.code).toBe("MLHG3");
    expect((await hold(owner.client, kept)).error).toBeNull();
    expect((await remove(owner.client, kept)).error).toBeNull();

    // The deleted application's CV is now named by no row.
    await db.query(
      "update storage.objects set created_at = now() - interval '2 hours' where name = $1",
      [file.path],
    );
    const orphans = await admin.rpc("orphan_applicant_cv_objects", { p_limit: 500 });
    expect(orphans.error).toBeNull();
    expect(orphans.data).toContain(file.path);
  });

  it("closing an opening decides those still waiting, and an old untouched one is decided too", async () => {
    const made = await save(owner.client, "Cleaner");
    const id = (await add(owner.client, "waiting@example.test", made.data!)).data!;
    const offered = (await add(owner.client, "offered@example.test", made.data!)).data!;
    expect((await move(owner.client, offered, "offer")).error).toBeNull();
    const closed = await owner.client.rpc("set_job_opening_status", {
      p_organisation_id: owner.orgId,
      p_opening_id: made.data!,
      p_open: false,
    });
    expect(closed.data).toBe(1);
    expect((await move(owner.client, id, "interview")).error).not.toBeNull();
    expect((await add(owner.client, "late@example.test", made.data!)).error?.code).toBe("MLHG1");

    await db.query(
      "update public.job_applicants set stage_changed_at = now() - interval '13 months' where id = $1",
      [offered],
    );
    expect((await admin.rpc("purge_job_applicants", { p_limit: 500 })).error).toBeNull();
    const row = await db.query<{ stage: string }>(
      "select stage from public.job_applicants where id = $1",
      [offered],
    );
    expect(row.rows[0]?.stage).toBe("not_successful");
  });

  it("puts no applicant's name, address, note or file in the activity log", async () => {
    const id = await newApplicant();
    await owner.client.rpc("add_job_applicant_note", {
      p_organisation_id: owner.orgId,
      p_applicant_id: id,
      p_body: "Very punctual",
    });
    await attach(id, owner.id);
    await cv(owner.client, id);
    await remove(owner.client, id);
    const log = await db.query<{ text: string }>(
      `select coalesce(string_agg(to_jsonb(a)::text, ' '), '') as text from public.audit_log a
       where a.organisation_id = $1 and (a.action like 'applicant.%' or a.entity like 'job_applicant%')`,
      [owner.orgId],
    );
    expect(log.rows[0]!.text).toContain("applicant.deleted");
    expect(log.rows[0]!.text).not.toMatch(/Zainab|Quill|@example|punctual|cv\.pdf|gates/);
  });

  it("still deletes on time while Hiring is off", async () => {
    const id = await newApplicant();
    expect((await move(owner.client, id, "withdrawn")).error).toBeNull();
    await db.query(
      "update public.job_applicants set decided_at = now() - interval '7 months' where id = $1",
      [id],
    );
    await db.query("update public.organisations set hiring_enabled = false where id = $1", [
      owner.orgId,
    ]);
    expect((await admin.rpc("purge_job_applicants", { p_limit: 500 })).error).toBeNull();
    const row = await db.query("select 1 from public.job_applicants where id = $1", [id]);
    expect(row.rowCount).toBe(0);
    await db.query("update public.organisations set hiring_enabled = true where id = $1", [
      owner.orgId,
    ]);
  });

  it("names who attached a CV, and keeps the decision date between the two endings", async () => {
    const id = await newApplicant();
    expect((await attach(id, staff.hr.id)).error).toBeNull();
    const log = await db.query<{ actor_id: string }>(
      "select actor_id from public.audit_log where entity_id = $1 and action = 'applicant.cv_added'",
      [id],
    );
    expect(log.rows.map((r) => r.actor_id)).toEqual([staff.hr.id]);
    await move(owner.client, id, "not_successful");
    await db.query(
      "update public.job_applicants set decided_at = now() - interval '5 months' where id = $1",
      [id],
    );
    const when = async () =>
      (
        await db.query<{ d: string }>(
          "select decided_at::text as d from public.job_applicants where id = $1",
          [id],
        )
      ).rows[0]!.d;
    const first = await when();
    expect((await move(owner.client, id, "withdrawn")).error).toBeNull();
    expect(await when()).toBe(first);
  });

  it("keeps one's own application out of the log and the company copy, Hiring on or off", async () => {
    const own = (await add(owner.client, staff.superAdmin.email)).data!;
    expect(own).toBeTruthy();
    await owner.client.rpc("add_job_applicant_note", {
      p_organisation_id: owner.orgId,
      p_applicant_id: own,
      p_body: "Own note",
    });
    const file = await attach(own, owner.id);
    expect(file.error).toBeNull();
    const logged = async (as: Client) =>
      (
        (
          await as
            .from("audit_log")
            .select("id, entity")
            .eq("organisation_id", owner.orgId)
            .in("entity", ["job_applicants", "job_applicant_notes"])
            .eq("entity_id", own)
        ).data ?? []
      ).length;
    const noteRows = async (as: Client) =>
      (
        (
          await as
            .from("audit_log")
            .select("id")
            .eq("organisation_id", owner.orgId)
            .eq("entity", "job_applicant_notes")
            .eq("after->>applicant_id", own)
        ).data ?? []
      ).length;
    expect(await logged(owner.client)).toBeGreaterThan(0);
    expect(await noteRows(owner.client)).toBe(1);
    expect(await logged(staff.superAdmin.client)).toBe(0);
    expect(await noteRows(staff.superAdmin.client)).toBe(0);

    await db.query("update public.organisations set hiring_enabled = false where id = $1", [
      owner.orgId,
    ]);
    const copy = async (who: Client) => {
      const begun = await who.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "company",
        p_with_files: true,
      });
      expect(begun.error).toBeNull();
      const exportId = begun.data as unknown as string;
      const rows = async (table: string) => {
        const read = await who.rpc("data_export_rows", {
          p_export_id: exportId,
          p_kind: "company",
          p_table: table,
          p_worker_column: null as unknown as string,
          p_after: null as unknown as string,
          p_offset: 0,
          p_limit: 1000,
        });
        expect(read.error).toBeNull();
        return JSON.stringify(read.data);
      };
      const files = await who.rpc("data_export_storage_objects", {
        p_export_id: exportId,
      } as never);
      expect(files.error).toBeNull();
      return {
        applicants: await rows("job_applicants"),
        notes: await rows("job_applicant_notes"),
        files: JSON.stringify(files.data),
      };
    };
    const theirs = await copy(staff.superAdmin.client);
    expect(theirs.applicants).not.toContain(own);
    expect(theirs.notes).not.toContain(own);
    expect(theirs.files).not.toContain(file.path);
    const owners = await copy(owner.client);
    expect(owners.applicants).toContain(own);
    expect(owners.files).toContain(file.path);
    await db.query("update public.organisations set hiring_enabled = true where id = $1", [
      owner.orgId,
    ]);
  });

  it("support taking Hiring away hides it, and turning it back deletes nothing", async () => {
    const before = (await read(owner.client)).length;
    await db.query("update public.organisations set hiring_enabled = false where id = $1", [
      owner.orgId,
    ]);
    expect(await read(owner.client)).toEqual([]);
    await db.query("update public.organisations set hiring_enabled = true where id = $1", [
      owner.orgId,
    ]);
    expect((await read(owner.client)).length).toBe(before);
  });
});
