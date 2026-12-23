/**
 * Slice 2.1, staff documents, against the real database (docs/PHASE_12_WAVE_2.md "2.1"):
 * - each role against an ordinary type, one line managers read, a restricted one and an "HR only" one,
 *   through every route: the tables, the page's read, opening a file, the file itself, Storage, exports;
 * - nobody handles their own record; another company reads and changes nothing; off hides it all;
 * - a wrong upload: the wrong person, their line manager and their data copy lose it at once, the right
 *   person gains it, and after a second wrong move too;
 * - a type made stricter closes its files; made more open it asks with the number of files;
 * - a person's own upload waits for somebody else; what they may upload; the limits;
 * - the change log never holds a file's place, and openings by managers are in it;
 * - the exports, the files in parts, and a closed company's deletion.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();
const REASON = "Put on the wrong person";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
/** Musa has a login and reports to the line manager. Chidi has a login. Ngozi has neither. */
const people = {} as Record<"musa" | "chidi" | "ngozi", string>;
const logins = {} as Record<"musa" | "chidi", { client: Client; userId: string }>;
const types = {} as Record<"id" | "reference" | "team" | "secret", string>;
let otherWorker: string;
let counter = 0;

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `SD-${String(counter).padStart(5, "0")}`,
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

async function workerLogin(org: string, workerId: string) {
  const email = `rls-sd-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: org,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return { client, userId: created.data.user!.id };
}

/** Uploads a small PDF and records it as `userId`'s, as the server does. */
async function upload(org: string, userId: string, text: string = randomUUID()): Promise<string> {
  const id = randomUUID();
  const bytes = Buffer.from(`%PDF-1.4\n${text}\n%%EOF\n`);
  const put = await admin.storage
    .from("staff-documents")
    .upload(`${org}/${id}.pdf`, bytes, { contentType: "application/pdf" });
  expect(put.error).toBeNull();
  const { error } = await admin.rpc("record_worker_document_file", {
    p_organisation_id: org,
    p_file_id: id,
    p_actor: userId,
    p_file_ext: "pdf",
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  expect(error).toBeNull();
  return id;
}

async function add(
  by: { client: Client; userId: string },
  workerId: string,
  typeId: string,
  extra: { expires?: string; own?: boolean; replaces?: string; file?: string } = {},
) {
  const file = extra.file ?? (await upload(owner.orgId, by.userId));
  return by.client.rpc("add_worker_document", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
    p_type_id: typeId,
    p_file_id: file,
    p_expires_on: extra.expires,
    p_replaces: extra.replaces,
    p_own: extra.own ?? false,
  });
}

const as = (u: TestUser) => ({ client: u.client, userId: u.id });

const open = (client: Client, id: string, own = false) =>
  client.rpc("open_worker_document", {
    p_organisation_id: owner.orgId,
    p_document_id: id,
    p_own: own,
  });
const file = (client: Client, id: string, own = false) =>
  client.rpc("worker_document_file", {
    p_organisation_id: owner.orgId,
    p_document_id: id,
    p_own: own,
  });

/** Whether this login gets the file's bytes by the app's own route. */
async function opens(client: Client, id: string, own = false): Promise<boolean> {
  const first = await open(client, id, own);
  const second = await file(client, id, own);
  expect(Boolean(first.error)).toBe(Boolean(second.error));
  return !first.error && second.data!.length === 1;
}

const sees = async (client: Client, id: string) =>
  ((await client.from("worker_documents").select("id").eq("id", id)).data ?? []).length === 1;

const correct = (
  client: Client,
  id: string,
  kind: string,
  extra: { to?: string; type?: string; expires?: string } = {},
) =>
  client.rpc("correct_worker_document", {
    p_organisation_id: owner.orgId,
    p_document_id: id,
    p_kind: kind,
    p_reason: REASON,
    p_to_worker_id: extra.to,
    p_to_type_id: extra.type,
    p_expires_on: extra.expires,
  });

const saveType = (
  client: Client,
  id: string | undefined,
  fields: Partial<{
    name: string;
    restricted: boolean;
    hrOnly: boolean;
    manager: boolean;
    needsExpiry: boolean;
    requiredOf: string;
    categories: string[];
    departments: string[];
    seen: number;
  }>,
) =>
  client.rpc("save_document_type", {
    p_organisation_id: owner.orgId,
    p_type_id: id,
    p_name: fields.name ?? "A paper",
    p_restricted: fields.restricted ?? true,
    p_hr_only: fields.hrOnly ?? false,
    p_manager_reads: fields.manager ?? false,
    p_needs_expiry: fields.needsExpiry ?? false,
    p_required_of: fields.requiredOf ?? "nobody",
    p_required_categories: fields.categories as never,
    p_required_department_ids: fields.departments as never,
    p_files_seen: fields.seen,
  });

/** The staff documents in a person's copy of their data, made by HR (a new login each time, for the hourly limit). */
async function filesInCopy(workerId: string): Promise<string[]> {
  const maker = await createTestUser("sd-copy");
  await insertMembership(admin, { organisation_id: owner.orgId, user_id: maker.id, role: "hr" });
  const by = maker.client;
  const begun = await by.rpc("begin_data_export", {
    p_organisation_id: owner.orgId,
    p_kind: "worker",
    p_worker_id: workerId,
  });
  expect(begun.error).toBeNull();
  const { data, error } = await by.rpc("data_export_worker_files", { p_export_id: begun.data! });
  expect(error).toBeNull();
  const audit = await by.rpc("data_export_worker_audit", { p_export_id: begun.data! });
  expect(audit.error).toBeNull();
  lastAudit = (audit.data ?? []) as unknown as Record<string, unknown>[];
  return data!.filter((f) => f.bucket === "staff-documents").map((f) => f.name);
}
let lastAudit: Record<string, unknown>[] = [];

const pathOf = async (documentId: string) =>
  (
    await db.query<{ p: string }>(
      `select f.storage_path as p from public.worker_documents d
       join public.worker_document_files f on f.id = d.file_id where d.id = $1`,
      [documentId],
    )
  ).rows[0]!.p;

const statusOf = async (id: string) =>
  (
    await db.query<{ s: string }>("select status as s from public.worker_documents where id = $1", [
      id,
    ])
  ).rows[0]!.s;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sd-owner", "Staff Documents Org");
  other = await createTenantUser("sd-other", "Other Documents Org");
  const roles = {
    hr: "hr",
    admin: "admin",
    ops: "ops_manager",
    finance: "finance",
    lineManager: "line_manager",
  } as const;
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`sd-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  staff.superAdmin = await createTestUser("sd-super");
  const superAdmin = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: staff.superAdmin.id,
    role: "super_admin",
  });
  expect(superAdmin.error).toBeNull();
  const lm = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.lineManager.id],
  );
  people.musa = await addWorker(owner.orgId, { line_manager_membership_id: lm.rows[0]!.id });
  people.chidi = await addWorker(owner.orgId);
  people.ngozi = await addWorker(owner.orgId);
  otherWorker = await addWorker(other.orgId);
  logins.musa = await workerLogin(owner.orgId, people.musa);
  logins.chidi = await workerLogin(owner.orgId, people.chidi);

  for (const t of [owner, other]) {
    const on = await t.client.rpc("set_staff_part", {
      p_organisation_id: t.orgId,
      p_part: "documents",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  }
  const seeded = await owner.client
    .from("document_types")
    .select("id, name, restricted, hr_only, manager_reads")
    .order("name");
  expect(seeded.data!.map((t) => [t.name, t.restricted])).toEqual([
    ["Guarantor form", true],
    ["ID copy", true],
    ["Reference letter", false],
    ["Signed contract", true],
  ]);
  types.id = seeded.data!.find((t) => t.name === "ID copy")!.id;
  types.reference = seeded.data!.find((t) => t.name === "Reference letter")!.id;
  const team = await saveType(staff.hr.client, undefined, {
    name: "Training note",
    restricted: false,
    manager: true,
  });
  expect(team.error).toBeNull();
  types.team = team.data!;
  const secret = await saveType(owner.client, undefined, { name: "Discipline", hrOnly: true });
  expect(secret.error).toBeNull();
  types.secret = secret.data!;
});

afterAll(async () => {
  await db?.end();
});

describe("who opens what", () => {
  const docs = {} as Record<keyof typeof types, string>;

  beforeAll(async () => {
    for (const key of ["id", "reference", "team", "secret"] as const) {
      const r = await add(as(staff.hr), people.musa, types[key], {
        expires: addDays(today, 400),
      });
      expect(r.error).toBeNull();
      docs[key] = r.data!;
    }
  });

  it.each([
    ["owner", { id: true, reference: true, team: true, secret: true }],
    ["superAdmin", { id: true, reference: true, team: true, secret: true }],
    ["hr", { id: true, reference: true, team: true, secret: true }],
    ["admin", { id: false, reference: true, team: true, secret: false }],
    ["ops", { id: false, reference: true, team: true, secret: false }],
    ["lineManager", { id: false, reference: false, team: true, secret: false }],
    ["finance", { id: false, reference: false, team: false, secret: false }],
    ["other", { id: false, reference: false, team: false, secret: false }],
    ["musa", { id: true, reference: true, team: true, secret: false }],
    ["chidi", { id: false, reference: false, team: false, secret: false }],
  ] as const)("%s", async (who, may) => {
    const own = who === "musa" || who === "chidi";
    const client =
      who === "owner"
        ? owner.client
        : who === "other"
          ? other.client
          : own
            ? logins[who].client
            : staff[who].client;
    for (const key of Object.keys(docs) as (keyof typeof docs)[]) {
      expect(await opens(client, docs[key], own), `${key} opened`).toBe(may[key]);
      expect(await sees(client, docs[key]), `${key} row`).toBe(may[key]);
      const { data } = await client
        .from("worker_document_files")
        .select("id")
        .eq("storage_path", await pathOf(docs[key]));
      expect(data!.length === 1, `${key} file row`).toBe(may[key]);
      // Nobody signed in reads the bucket, an owner included.
      const direct = await client.storage.from("staff-documents").download(await pathOf(docs[key]));
      expect(direct.error).not.toBeNull();
      const link = await client.storage
        .from("staff-documents")
        .createSignedUrl(await pathOf(docs[key]), 60);
      expect(link.error).not.toBeNull();
    }
    // Asking the other way round never helps: a manager isn't the person, nor the person a manager.
    if (own) expect(await opens(client, docs.reference, false)).toBe(false);
    else expect(await opens(client, docs.reference, true)).toBe(false);
  });

  it("an admin and an ops manager learn that a restricted paper is on file, and its expiry, only", async () => {
    for (const user of [staff.admin, staff.ops]) {
      const { data, error } = await user.client.rpc("person_documents", {
        p_organisation_id: owner.orgId,
        p_worker_id: people.musa,
      });
      expect(error).toBeNull();
      const rows = (data as { documents: Record<string, unknown>[] }).documents;
      const id = rows.find((r) => r.type_id === types.id)!;
      expect(Object.keys(id).sort()).toEqual([
        "expires_on",
        "id",
        "opens",
        "restricted",
        "status",
        "type",
        "type_id",
        "warn_days",
      ]);
      expect(id).toMatchObject({ opens: false, expires_on: addDays(today, 400) });
      expect((data as { types: { name: string }[] }).types.map((t) => t.name).sort()).toEqual([
        "Reference letter",
        "Training note",
      ]);
    }
    // A line manager's page has only what they open; Finance has no page at all.
    const team = await staff.lineManager.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: people.musa,
    });
    expect((team.data as { documents: { id: string }[] }).documents.map((d) => d.id)).toEqual([
      docs.team,
    ]);
    const notTheirs = await staff.lineManager.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: people.chidi,
    });
    expect(notTheirs.error?.code).toBe("MLSD2");
    const finance = await staff.finance.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: people.musa,
    });
    expect(finance.error?.code).toBe("42501");
    for (const fn of ["staff_documents", "staff_document_counts"] as const) {
      const r = await staff.finance.client.rpc(fn, {
        p_organisation_id: owner.orgId,
        ...(fn === "staff_documents" ? { p_list: "missing" } : {}),
      } as never);
      expect(r.error?.code).toBe("42501");
    }
  });

  it("the person's own page never says an HR only paper exists", async () => {
    const mine = await logins.musa.client.rpc("my_documents", { p_organisation_id: owner.orgId });
    expect(mine.error).toBeNull();
    const ids = (mine.data as { documents: { id: string }[] }).documents.map((d) => d.id);
    expect(ids.sort()).toEqual([docs.id, docs.reference, docs.team].sort());
    expect(JSON.stringify(mine.data)).not.toContain("Discipline");
    const names = await logins.musa.client.from("document_types").select("name");
    expect(names.data!.map((t) => t.name)).not.toContain("Discipline");
  });

  it("each opening by a manager is in the change log, with record numbers only", async () => {
    await open(staff.hr.client, docs.id);
    const { rows } = await db.query(
      `select actor_id::text, after from public.audit_log
       where entity = 'worker_documents' and entity_id = $1 and action = 'worker_document.opened'
       order by at desc limit 1`,
      [docs.id],
    );
    expect(rows).toEqual([
      { actor_id: staff.hr.id, after: { worker_id: people.musa, document_type_id: types.id } },
    ]);
    // Nothing in the log says where a file is, or its fingerprint.
    const { rows: leak } = await db.query(
      `select action from public.audit_log
       where organisation_id = $1 and (before::text || after::text || coalesce(after::text, '')) ~ '(storage_path|sha256|file_id)'
         and entity like 'worker_document%'`,
      [owner.orgId],
    );
    expect(leak).toEqual([]);
    // The person opening their own writes none.
    const { rows: own } = await db.query(
      `select 1 from public.audit_log where action = 'worker_document.opened' and actor_id = $1`,
      [logins.musa.userId],
    );
    expect(own).toEqual([]);
  });

  it("needs an opening of the last 2 minutes, and refuses the 61st in an hour", async () => {
    const reader = await createTestUser("sd-reader");
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: reader.id,
      role: "hr",
    });
    expect((await file(reader.client, docs.id)).error?.code).toBe("MLSD2");
    expect(await opens(reader.client, docs.id)).toBe(true);
    await db.query(
      "update private.staff_document_opens set at = now() - interval '3 minutes' where user_id = $1",
      [reader.id],
    );
    expect((await file(reader.client, docs.id)).error?.code).toBe("MLSD2");
    await db.query(
      `insert into private.staff_document_opens (user_id, at)
       select $1, now() - interval '30 minutes' from generate_series(1, 58)`,
      [reader.id],
    );
    expect((await open(reader.client, docs.id)).error).toBeNull();
    expect((await open(reader.client, docs.id)).error?.code).toBe("MLSD6");
  });

  it("a type made stricter closes its files at once, to somebody who has just opened one", async () => {
    const paper = await add(as(staff.hr), people.musa, types.team);
    expect((await open(staff.lineManager.client, paper.data!)).error).toBeNull();
    expect((await open(staff.admin.client, paper.data!)).error).toBeNull();
    const stricter = await saveType(staff.hr.client, types.team, { name: "Training note" });
    expect(stricter.error).toBeNull();
    expect((await file(staff.lineManager.client, paper.data!)).error?.code).toBe("MLSD2");
    expect((await file(staff.admin.client, paper.data!)).error?.code).toBe("MLSD2");
    expect(await sees(staff.admin.client, paper.data!)).toBe(false);

    // Opening it up again names how many files, and only that number is accepted.
    const back = { name: "Training note", restricted: false, manager: true };
    const asked = await saveType(staff.hr.client, types.team, back);
    expect(asked.error?.code).toBe("MLSD8");
    expect(asked.error?.message).toBe("This opens 2 files to more people. Check, then confirm.");
    expect((await saveType(staff.hr.client, types.team, { ...back, seen: 1 })).error?.code).toBe(
      "MLSD8",
    );
    expect((await saveType(staff.hr.client, types.team, { ...back, seen: 2 })).error).toBeNull();
    expect(await sees(staff.admin.client, paper.data!)).toBe(true);
  });

  it("only an owner, a super admin or HR sets the types", async () => {
    for (const user of [staff.admin, staff.ops, staff.lineManager, staff.finance]) {
      const r = await saveType(user.client, types.id, { name: "ID copy", restricted: false });
      expect(r.error?.code).toBe("42501");
      const direct = await user.client
        .from("document_types")
        .update({ restricted: false } as never)
        .eq("id", types.id);
      expect(direct.error?.code).toBe("42501");
    }
    const theirs = await other.client.rpc("save_document_type", {
      p_organisation_id: other.orgId,
      p_type_id: types.id,
      p_name: "ID copy",
      p_restricted: false,
      p_hr_only: false,
      p_manager_reads: false,
      p_needs_expiry: false,
      p_required_of: "nobody",
    });
    expect(theirs.error?.code).toBe("MLSD3");
  });
});

describe("adding", () => {
  it("restricted types are added by the owner, a super admin and HR; ordinary ones by admins and ops too", async () => {
    for (const user of [staff.admin, staff.ops]) {
      expect((await add(as(user), people.ngozi, types.id)).error?.code).toBe("42501");
      expect((await add(as(user), people.ngozi, types.reference)).error).toBeNull();
    }
    for (const user of [staff.lineManager, staff.finance]) {
      const f = await admin.rpc("record_worker_document_file", {
        p_organisation_id: owner.orgId,
        p_file_id: randomUUID(),
        p_actor: user.id,
        p_file_ext: "pdf",
        p_size_bytes: 10,
        p_sha256: "a".repeat(64),
      });
      expect(f.error?.code).toBe("42501");
      const r = await add(as(user), people.musa, types.team, { file: randomUUID() });
      expect(r.error?.code).toBe("42501");
    }
  });

  it("a file is the uploader's own, recorded, and used once", async () => {
    const mine = await upload(owner.orgId, staff.hr.id);
    // Somebody else's upload, another company's, and one never recorded.
    expect((await add(as(owner), people.ngozi, types.id, { file: mine })).error?.code).toBe(
      "MLSD4",
    );
    const elsewhere = await upload(other.orgId, other.id);
    expect((await add(as(owner), people.ngozi, types.id, { file: elsewhere })).error?.code).toBe(
      "MLSD4",
    );
    expect((await add(as(staff.hr), people.ngozi, types.id, { file: mine })).error).toBeNull();
    expect((await add(as(staff.hr), people.chidi, types.id, { file: mine })).error?.code).toBe(
      "MLSD4",
    );
    // Only the server records a file, and only as it was stored.
    const signedIn = await staff.hr.client.rpc("record_worker_document_file", {
      p_organisation_id: owner.orgId,
      p_file_id: randomUUID(),
      p_actor: staff.hr.id,
      p_file_ext: "pdf",
      p_size_bytes: 10,
      p_sha256: "a".repeat(64),
    });
    expect(signedIn.error).not.toBeNull();
    const id = randomUUID();
    await admin.storage
      .from("staff-documents")
      .upload(`${owner.orgId}/${id}.png`, Buffer.from("%PDF-1.4"), { contentType: "image/png" });
    const wrong = await admin.rpc("record_worker_document_file", {
      p_organisation_id: owner.orgId,
      p_file_id: id,
      p_actor: staff.hr.id,
      p_file_ext: "png",
      p_size_bytes: 9999,
      p_sha256: "a".repeat(64),
    });
    expect(wrong.error?.code).toBe("MLSD4");
    // Storage itself refuses a program, whatever its name.
    const program = await admin.storage
      .from("staff-documents")
      .upload(`${owner.orgId}/${randomUUID()}.pdf`, Buffer.from("MZ"), {
        contentType: "application/x-msdownload",
      });
    expect(program.error).not.toBeNull();
    // Nor does anybody signed in put a file there without the server's own upload token.
    const put = await owner.client.storage
      .from("staff-documents")
      .upload(`${owner.orgId}/${randomUUID()}.pdf`, Buffer.from("%PDF-1.4"), {
        contentType: "application/pdf",
      });
    expect(put.error).not.toBeNull();
  });

  it("no direct write, no edit and no delete, by anyone", async () => {
    const { data: paper } = await add(as(staff.hr), people.ngozi, types.reference);
    for (const t of [
      "worker_documents",
      "worker_document_files",
      "worker_document_requests",
    ] as const) {
      const ins = await owner.client.from(t).insert({ organisation_id: owner.orgId } as never);
      expect(ins.error?.code).toBe("42501");
      const del = await owner.client.from(t).delete().eq("organisation_id", owner.orgId);
      expect(del.error?.code).toBe("42501");
    }
    await expect(
      db.query("update public.worker_documents set worker_id = $2 where id = $1", [
        paper,
        people.chidi,
      ]),
    ).rejects.toMatchObject({ code: "MLSD1" });
    await expect(
      db.query("update public.worker_documents set expires_on = '2030-01-01' where id = $1", [
        paper,
      ]),
    ).rejects.toMatchObject({ code: "MLSD1" });
    await expect(
      db.query("delete from public.worker_documents where id = $1", [paper]),
    ).rejects.toMatchObject({ code: "MLSD1" });
    await expect(
      db.query("update public.worker_document_files set sha256 = $1", ["b".repeat(64)]),
    ).rejects.toMatchObject({ code: "MLSD1" });
    await expect(db.query("truncate public.worker_document_requests")).rejects.toMatchObject({
      code: "MLTRN",
    });
  });

  it("takes the place of a current paper only when told to, and of the same type and person", async () => {
    const first = (await add(as(staff.hr), people.ngozi, types.reference)).data!;
    const second = (await add(as(staff.hr), people.ngozi, types.reference)).data!;
    expect(await statusOf(first)).toBe("active");
    const third = await add(as(staff.hr), people.ngozi, types.reference, { replaces: first });
    expect(third.error).toBeNull();
    expect(await statusOf(first)).toBe("replaced");
    expect(await statusOf(second)).toBe("active");
    for (const [worker, type] of [
      [people.chidi, types.reference],
      [people.ngozi, types.id],
    ] as const) {
      const r = await add(as(staff.hr), worker, type, { replaces: second });
      expect(r.error?.code).toBe("MLSD2");
    }
  });

  it("dates that don't fit, and a type that needs one, are refused", async () => {
    const dated = await saveType(staff.hr.client, undefined, {
      name: "Medical form",
      needsExpiry: true,
    });
    expect((await add(as(staff.hr), people.ngozi, dated.data!)).error?.code).toBe("MLSD5");
    expect(
      (await add(as(staff.hr), people.ngozi, dated.data!, { expires: addDays(today, 40000) })).error
        ?.code,
    ).toBe("MLSD5");
  });

  it("20 a day and 100 current for one person", async () => {
    const seedPapers = async (worker: string, count: number, ago: string) => {
      await db.query(
        `with files as (
           insert into public.worker_document_files
             (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by, created_at)
           select g.id, $1::uuid, 'pdf', 'application/pdf', $1::text || '/' || g.id::text || '.pdf', 10,
             repeat('a', 64), $2, now() - interval '9 days'
           from (select gen_random_uuid() as id from generate_series(1, $5::int)) g
           returning id)
         insert into public.worker_documents
           (organisation_id, worker_id, document_type_id, file_id, source, status, created_by, created_at)
         select $1::uuid, $3, $4, files.id, 'manager', 'active', $2, now() - $6::interval from files`,
        [owner.orgId, staff.hr.id, worker, types.reference, count, ago],
      );
    };
    const full = await addWorker(owner.orgId);
    const busy = await addWorker(owner.orgId);
    await seedPapers(full, 100, "9 days");
    await seedPapers(busy, 20, "1 hour");
    const f = await upload(owner.orgId, staff.hr.id);
    const hundred = await add(as(staff.hr), full, types.reference, { file: f });
    expect(hundred.error?.code).toBe("MLSD6");
    expect(hundred.error?.message).toMatch(/100 current/);
    expect((await add(as(staff.hr), busy, types.reference, { file: f })).error?.message).toMatch(
      /20 documents for this person today/,
    );
  });
});

describe("one's own record", () => {
  let hrWorker: string;
  let ownerWorker: string;
  let saWorker: string;
  let onHr: string;

  beforeAll(async () => {
    hrWorker = await addWorker(owner.orgId);
    ownerWorker = await addWorker(owner.orgId);
    saWorker = await addWorker(owner.orgId);
    // A manager's record, by an accepted link (MC.1).
    for (const [user, worker] of [
      [staff.hr, hrWorker],
      [owner, ownerWorker],
      [staff.superAdmin, saWorker],
    ] as const) {
      await db.query("set session_replication_role = replica");
      await db.query(
        `insert into public.manager_clock_links
           (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at, accepted_at)
         select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days', null
         from public.memberships m where m.organisation_id = $1 and m.user_id = $3`,
        [owner.orgId, worker, user.id, staff.admin.id],
      );
      await db.query(
        "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
        [worker],
      );
      await db.query(
        "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
        [owner.orgId, user.id, worker],
      );
      await db.query("set session_replication_role = origin");
    }
    onHr = (await add(as(owner), hrWorker, types.id)).data!;
    expect(onHr).toBeTruthy();
  });

  it("nobody adds to, corrects or moves a paper onto their own, an owner included", async () => {
    expect((await add(as(staff.hr), hrWorker, types.reference)).error?.code).toBe("MLSD7");
    expect((await add(as(owner), ownerWorker, types.reference)).error?.code).toBe("MLSD7");
    expect((await add(as(staff.superAdmin), saWorker, types.reference)).error?.code).toBe("MLSD7");
    expect((await correct(staff.hr.client, onHr, "wrong_file")).error?.code).toBe("MLSD7");
    const paper = (await add(as(owner), people.ngozi, types.id)).data!;
    expect(
      (await correct(staff.hr.client, paper, "wrong_person", { to: hrWorker })).error?.code,
    ).toBe("MLSD7");
    expect(
      (await correct(owner.client, paper, "wrong_person", { to: ownerWorker })).error?.code,
    ).toBe("MLSD7");
  });

  it("HR reads their own as an employee does, and only an owner from the manager side", async () => {
    expect(await opens(staff.hr.client, onHr, false)).toBe(false);
    expect(await opens(staff.hr.client, onHr, true)).toBe(true);
    const secret = (await add(as(owner), hrWorker, types.secret)).data!;
    expect(await opens(staff.hr.client, secret, false)).toBe(false);
    expect(await opens(staff.hr.client, secret, true)).toBe(false);
    expect(await sees(staff.hr.client, secret)).toBe(false);
    const page = await staff.hr.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: hrWorker,
    });
    expect(page.data).toMatchObject({ own: true, documents: [], types: [] });
    const onOwner = (await add(as(staff.hr), ownerWorker, types.secret)).data!;
    expect(await opens(owner.client, onOwner, false)).toBe(true);
  });

  it("their own upload waits for somebody else", async () => {
    const asked = await owner.client.rpc("request_worker_documents", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [hrWorker],
      p_type_ids: [types.reference],
    });
    expect(asked.data).toMatchObject([{ status: "sent" }]);
    const own = await add(as(staff.hr), hrWorker, types.reference, { own: true });
    expect(own.error).toBeNull();
    const check = (client: Client) =>
      client.rpc("check_worker_document", {
        p_organisation_id: owner.orgId,
        p_document_id: own.data!,
        p_accept: true,
      });
    expect((await check(staff.hr.client)).error?.code).toBe("MLSD7");
    expect((await check(staff.finance.client)).error?.code).toBe("42501");
    expect((await check(staff.admin.client)).error).toBeNull();
  });

  it("a super admin's company copy leaves out their own papers; an owner's has every file", async () => {
    const mine = (await add(as(owner), saWorker, types.id)).data!;
    const listed = async (client: Client) => {
      const begun = await client.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "company",
      });
      expect(begun.error).toBeNull();
      const { data } = await client.rpc("data_export_storage_objects", {
        p_export_id: begun.data!,
      });
      return data!.filter((o) => o.bucket === "staff-documents").map((o) => o.name);
    };
    const path = await pathOf(mine);
    expect(await listed(staff.superAdmin.client)).not.toContain(path);
    const all = await listed(owner.client);
    expect(all).toContain(path);
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.worker_document_files where organisation_id = $1 and size_bytes > 10",
      [owner.orgId],
    );
    expect(all).toHaveLength(rows[0]!.n);
  });
});

describe("a wrong upload", () => {
  it("wrong person: closed to them at once, on the right person's file, and in one data copy only", async () => {
    const before = (await add(as(staff.hr), people.musa, types.id)).data!;
    const f = await upload(owner.orgId, staff.hr.id, "Chidi's ID");
    const wrong = (await add(as(staff.hr), people.musa, types.id, { file: f, replaces: before }))
      .data!;
    expect(await opens(logins.musa.client, wrong, true)).toBe(true);
    expect(await statusOf(before)).toBe("replaced");
    const path = await pathOf(wrong);
    expect(await filesInCopy(people.musa)).toContain(path);

    // Only the owner, a super admin and HR correct.
    for (const user of [staff.admin, staff.ops, staff.lineManager, staff.finance]) {
      expect(
        (await correct(user.client, wrong, "wrong_person", { to: people.chidi })).error?.code,
      ).toBe("42501");
    }
    const moved = await correct(staff.hr.client, wrong, "wrong_person", { to: people.chidi });
    expect(moved.error).toBeNull();
    const right = moved.data!;
    expect(await pathOf(right)).toBe(path);

    // The old entry opens for nobody, and Musa's side holds nothing of it.
    for (const c of [owner.client, staff.hr.client, staff.superAdmin.client]) {
      expect(await opens(c, wrong)).toBe(false);
    }
    expect(await opens(logins.musa.client, wrong, true)).toBe(false);
    expect(await opens(logins.musa.client, right, true)).toBe(false);
    expect(await sees(logins.musa.client, wrong)).toBe(false);
    expect(
      (await logins.musa.client.from("worker_document_files").select("id").eq("storage_path", path))
        .data,
    ).toEqual([]);
    // Musa's own ID, replaced by the mistake, is his current one again.
    expect(await statusOf(before)).toBe("active");
    const musas = await filesInCopy(people.musa);
    expect(musas).not.toContain(path);
    expect(musas).toContain(await pathOf(before));
    expect(JSON.stringify(lastAudit)).not.toContain(wrong);
    expect(JSON.stringify(lastAudit)).not.toContain(right);
    expect(JSON.stringify(lastAudit)).not.toContain(REASON);

    // Chidi has it, and his copy says nothing of Musa.
    expect(await opens(logins.chidi.client, right, true)).toBe(true);
    expect(await filesInCopy(people.chidi)).toContain(path);
    expect(JSON.stringify(lastAudit)).not.toContain(people.musa);

    // HR sees who moved it, when and why.
    const page = await staff.hr.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: people.musa,
    });
    const old = (page.data as { documents: Record<string, unknown>[] }).documents.find(
      (d) => d.id === wrong,
    );
    expect(old).toMatchObject({
      status: "withdrawn",
      withdrawn_kind: "wrong_person",
      reason: REASON,
      opens: false,
    });
    expect(old!.ended_at).toBeTruthy();
    const { rows } = await db.query(
      `select actor_id::text, reason, after ->> 'worker_id' as w from public.audit_log
       where entity_id = $1 and action = 'worker_document.withdrawn'`,
      [wrong],
    );
    expect(rows).toEqual([{ actor_id: staff.hr.id, reason: REASON, w: people.musa }]);
  });

  it("moved a second time: only the last person has it", async () => {
    const f = await upload(owner.orgId, staff.hr.id, "Ngozi's ID");
    const one = (await add(as(staff.hr), people.musa, types.id, { file: f })).data!;
    const two = (await correct(staff.hr.client, one, "wrong_person", { to: people.chidi })).data!;
    const three = (await correct(owner.client, two, "wrong_person", { to: people.ngozi })).data!;
    const path = await pathOf(three);
    expect([await statusOf(one), await statusOf(two), await statusOf(three)]).toEqual([
      "withdrawn",
      "withdrawn",
      "active",
    ]);
    expect(await opens(logins.musa.client, one, true)).toBe(false);
    expect(await opens(logins.chidi.client, two, true)).toBe(false);
    expect(await opens(staff.hr.client, two)).toBe(false);
    expect(await opens(staff.hr.client, three)).toBe(true);
    expect(await filesInCopy(people.musa)).not.toContain(path);
    expect(await filesInCopy(people.chidi)).not.toContain(path);
    expect(await filesInCopy(people.ngozi)).toContain(path);
    // And back to the first: a new entry again, and his old ones stay closed.
    const four = await correct(owner.client, three, "wrong_person", { to: people.musa });
    expect(four.error).toBeNull();
    expect(await opens(logins.musa.client, four.data!, true)).toBe(true);
    expect(await opens(logins.musa.client, one, true)).toBe(false);
    expect(await filesInCopy(people.musa)).toContain(path);
    // The company's copy has the file once.
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.worker_document_files where storage_path = $1",
      [path],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("wrong file: nothing takes its place, and it opens for nobody", async () => {
    const paper = (await add(as(staff.hr), people.musa, types.reference)).data!;
    expect((await correct(staff.hr.client, paper, "wrong_file")).error).toBeNull();
    expect(await opens(owner.client, paper)).toBe(false);
    expect(await sees(staff.admin.client, paper)).toBe(false);
    expect(await sees(staff.hr.client, paper)).toBe(true);
    expect((await correct(staff.hr.client, paper, "wrong_file")).error?.code).toBe("MLSD2");
  });

  it("wrong type or dates: a new entry on the same person, under the new type's rules", async () => {
    const paper = (await add(as(staff.hr), people.musa, types.reference)).data!;
    expect(await opens(staff.admin.client, paper)).toBe(true);
    const fixed = await correct(staff.hr.client, paper, "wrong_details", {
      type: types.id,
      expires: addDays(today, 90),
    });
    expect(fixed.error).toBeNull();
    expect(await opens(staff.admin.client, fixed.data!)).toBe(false);
    expect(await opens(staff.hr.client, fixed.data!)).toBe(true);
  });

  it("the person it belongs to is chosen, in the company, and isn't the same one", async () => {
    const paper = (await add(as(staff.hr), people.musa, types.reference)).data!;
    for (const to of [undefined, people.musa, otherWorker]) {
      expect((await correct(staff.hr.client, paper, "wrong_person", { to })).error?.code).toBe(
        "MLSD3",
      );
    }
    // A reason with a personal number in it is refused.
    const nin = await staff.hr.client.rpc("correct_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: paper,
      p_kind: "wrong_file",
      p_reason: "NIN 12345678901",
    });
    expect(nin.error?.code).toBe("22023");
    expect(await statusOf(paper)).toBe("active");
  });
});

describe("asked for, sent and checked", () => {
  const ask = (client: Client, workers: string[], typeIds: string[]) =>
    client.rpc("request_worker_documents", {
      p_organisation_id: owner.orgId,
      p_worker_ids: workers,
      p_type_ids: typeIds,
    });

  it("a person sends only what was asked for, and it waits for a check", async () => {
    expect(
      (await add(logins.chidi, people.chidi, types.reference, { own: true })).error?.code,
    ).toBe("MLSD9");
    // Never for somebody else, nor as a manager.
    expect((await add(logins.chidi, people.musa, types.reference, { own: true })).error?.code).toBe(
      "42501",
    );
    expect((await add(logins.chidi, people.chidi, types.reference)).error?.code).toBe("42501");

    const asked = await ask(staff.admin.client, [people.chidi, people.ngozi], [types.reference]);
    expect(asked.error).toBeNull();
    expect((asked.data as { status: string }[]).map((r) => r.status)).toEqual(["sent", "sent"]);
    const inbox = await logins.chidi.client.from("inbox_items").select("title, body, link_path");
    expect(inbox.data![0]).toMatchObject({
      title: "Your company asks for a document",
      link_path: "/m/me/documents",
    });
    // Not again within 3 days.
    expect((await ask(staff.hr.client, [people.chidi], [types.reference])).data).toMatchObject([
      { status: "asked" },
    ]);

    const first = await add(logins.chidi, people.chidi, types.reference, { own: true });
    expect(first.error).toBeNull();
    const second = await add(logins.chidi, people.chidi, types.reference, { own: true });
    expect(await statusOf(first.data!)).toBe("replaced");
    expect(await statusOf(second.data!)).toBe("waiting");
    const counts = await staff.ops.client.rpc("staff_document_counts", {
      p_organisation_id: owner.orgId,
    });
    expect(counts.data).toMatchObject({ waiting: 1 });

    const rejected = await staff.ops.client.rpc("check_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: second.data!,
      p_accept: false,
      p_reason: "The photo is blurred",
    });
    expect(rejected.data).toMatchObject({ status: "rejected", worker_id: people.chidi });
    const mine = await logins.chidi.client.rpc("my_documents", { p_organisation_id: owner.orgId });
    const page = mine.data as {
      asked: { type_id: string }[];
      documents: { id: string; reason: string | null }[];
    };
    expect(page.documents.find((d) => d.id === second.data)!.reason).toBe("The photo is blurred");
    // Still asked for, so it can be sent again; accepted, the request is answered.
    expect(page.asked.map((a) => a.type_id)).toContain(types.reference);
    const third = await add(logins.chidi, people.chidi, types.reference, { own: true });
    const ok = await staff.hr.client.rpc("check_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: third.data!,
      p_accept: true,
      p_expires_on: addDays(today, 20),
    });
    expect(ok.error).toBeNull();
    const { rows } = await db.query(
      `select status, document_id::text as d from public.worker_document_requests
       where worker_id = $1 and document_type_id = $2`,
      [people.chidi, types.reference],
    );
    expect(rows).toEqual([{ status: "answered", d: third.data }]);
    // The reason somebody's upload was turned down stays out of the log admins read.
    const { rows: log } = await db.query(
      "select reason, after from public.audit_log where entity_id = $1 and action = 'worker_document.rejected'",
      [second.data],
    );
    expect(log).toHaveLength(1);
    expect(JSON.stringify(log)).not.toContain("blurred");
  });

  it("an admin neither asks for nor checks a restricted one, nor learns one is waiting", async () => {
    expect((await ask(staff.admin.client, [people.chidi], [types.id])).error?.code).toBe("MLSD3");
    expect((await ask(staff.hr.client, [people.chidi], [types.secret])).error?.code).toBe("MLSD3");
    expect((await ask(staff.hr.client, [people.chidi], [types.id])).error).toBeNull();
    const sent = await add(logins.chidi, people.chidi, types.id, { own: true });
    expect(sent.error).toBeNull();
    const check = await staff.admin.client.rpc("check_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: sent.data!,
      p_accept: true,
    });
    expect(check.error?.code).toBe("MLSD2");
    const list = async (client: Client) =>
      (await client.rpc("staff_documents", { p_organisation_id: owner.orgId, p_list: "waiting" }))
        .data as { total: number; not_named: number; rows: { id: string }[] };
    expect((await list(staff.hr.client)).rows.map((r) => r.id)).toContain(sent.data);
    expect(await list(staff.admin.client)).toMatchObject({ total: 0, rows: [] });
    await staff.hr.client.rpc("check_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: sent.data!,
      p_accept: true,
    });
  });

  it("at most 3 notices a person a day, and people who left are skipped", async () => {
    const person = await addWorker(owner.orgId);
    const gone = await addWorker(owner.orgId, { status: "ended", end_date: today });
    const more: string[] = [];
    for (const name of ["Form A", "Form B", "Form C", "Form D"]) {
      more.push((await saveType(staff.hr.client, undefined, { name })).data!);
    }
    for (const t of more.slice(0, 3)) {
      expect((await ask(staff.hr.client, [person], [t])).data).toMatchObject([{ status: "sent" }]);
    }
    expect((await ask(staff.hr.client, [person], [more[3]!])).data).toMatchObject([
      { status: "capped" },
    ]);
    const rest = await ask(staff.hr.client, [gone, otherWorker], [more[3]!]);
    expect((rest.data as { status: string }[]).map((r) => r.status)).toEqual(["left", "left"]);
  });
});

describe("missing and expiring", () => {
  it("lists who must have it and hasn't, by department with those under it, and what runs out", async () => {
    const dep = async (name: string, parent?: string) =>
      (
        await db.query<{ id: string }>(
          "insert into public.departments (organisation_id, name, parent_id) values ($1, $2, $3) returning id",
          [owner.orgId, name, parent ?? null],
        )
      ).rows[0]!.id;
    const transport = await dep("Transport");
    const drivers = await dep("Drivers", transport);
    const a = await addWorker(owner.orgId, { department_id: drivers });
    const b = await addWorker(owner.orgId, { department_id: transport });
    const type = await saveType(staff.hr.client, undefined, {
      name: "Driver medical",
      requiredOf: "departments",
      departments: [transport],
    });
    expect(type.error).toBeNull();
    const list = async (client: Client, extra: Record<string, unknown>) =>
      (
        await client.rpc("staff_documents", {
          p_organisation_id: owner.orgId,
          p_type_id: type.data!,
          ...extra,
        } as never)
      ).data as unknown as {
        total: number;
        not_named: number;
        rows: { worker_id: string; type: string; opens: boolean }[];
      };
    const missing = await list(staff.hr.client, { p_list: "missing" });
    expect(missing.rows.map((r) => r.worker_id).sort()).toEqual([a, b].sort());
    expect(
      (await list(staff.hr.client, { p_list: "missing", p_department_id: drivers })).total,
    ).toBe(1);
    // An admin sees that it is missing; Lira is told only how many.
    expect((await list(staff.admin.client, { p_list: "missing" })).total).toBe(2);
    expect(await list(staff.admin.client, { p_list: "missing", p_lira: true })).toMatchObject({
      total: 0,
      not_named: 2,
      rows: [],
    });
    const paper = await add(as(staff.hr), a, type.data!, { expires: addDays(today, 10) });
    expect(paper.error).toBeNull();
    expect((await list(staff.hr.client, { p_list: "missing" })).total).toBe(1);
    expect((await list(staff.hr.client, { p_list: "expiring" })).rows).toMatchObject([
      { worker_id: a, expires_on: addDays(today, 10) },
    ]);
    // A newer one covers it.
    await add(as(staff.hr), a, type.data!, { expires: addDays(today, 300) });
    expect((await list(staff.hr.client, { p_list: "expiring" })).total).toBe(0);
  });

  it("another company reads and changes nothing", async () => {
    for (const call of [
      other.client.rpc("person_documents", {
        p_organisation_id: owner.orgId,
        p_worker_id: people.musa,
      }),
      other.client.rpc("staff_documents", { p_organisation_id: owner.orgId, p_list: "missing" }),
      other.client.rpc("staff_document_counts", { p_organisation_id: owner.orgId }),
      other.client.rpc("data_export_parts", { p_organisation_id: owner.orgId }),
      other.client.rpc("begin_data_export_part", {
        p_organisation_id: owner.orgId,
        p_part: "2026-1",
      }),
    ]) {
      expect((await call).error?.code).toBe("42501");
    }
    const crossed = await other.client.rpc("person_documents", {
      p_organisation_id: other.orgId,
      p_worker_id: people.musa,
    });
    expect(crossed.error?.code).toBe("MLSD2");
  });
});

describe("hidden and switched off", () => {
  it("a role that hides People sees none of it, whatever its packs", async () => {
    const user = await createTestUser("sd-custom");
    const role = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs, areas, created_by)
       values ($1, 'HR without People', array['hr']::public.membership_role[], array['leave'], $2) returning id`,
      [owner.orgId, owner.id],
    );
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'custom', $3)",
      [owner.orgId, user.id, role.rows[0]!.id],
    );
    const paper = (await add(as(staff.hr), people.ngozi, types.reference)).data!;
    expect(await opens(user.client, paper)).toBe(false);
    for (const t of ["worker_documents", "worker_document_files", "document_types"] as const) {
      expect((await user.client.from(t).select("id")).data).toEqual([]);
    }
    const r = await user.client.rpc("person_documents", {
      p_organisation_id: owner.orgId,
      p_worker_id: people.ngozi,
    });
    expect(r.error?.code).toBe("MLAR1");
  });

  it("off: nothing is read, opened or added by anyone; the exports still carry it; on again, it is all there", async () => {
    const paper = (await add(as(staff.hr), people.musa, types.reference)).data!;
    const path = await pathOf(paper);
    const loose = await upload(owner.orgId, staff.hr.id);
    const set = (on: boolean) =>
      owner.client.rpc("set_staff_part", {
        p_organisation_id: owner.orgId,
        p_part: "documents",
        p_enabled: on,
      });
    expect((await set(false)).error).toBeNull();
    try {
      for (const t of [
        "document_types",
        "worker_documents",
        "worker_document_files",
        "worker_document_requests",
      ] as const) {
        expect((await owner.client.from(t).select("id")).data).toEqual([]);
      }
      expect(await opens(owner.client, paper)).toBe(false);
      expect(await opens(logins.musa.client, paper, true)).toBe(false);
      expect(
        (await add(as(staff.hr), people.musa, types.reference, { file: loose })).error?.code,
      ).toBe("MLAR1");
      const mine = await logins.musa.client.rpc("my_documents", { p_organisation_id: owner.orgId });
      expect(mine.error?.code).toBe("MLAR1");
      const recorded = await admin.rpc("record_worker_document_file", {
        p_organisation_id: owner.orgId,
        p_file_id: randomUUID(),
        p_actor: staff.hr.id,
        p_file_ext: "pdf",
        p_size_bytes: 10,
        p_sha256: "a".repeat(64),
      });
      expect(recorded.error).not.toBeNull();

      expect(await filesInCopy(people.musa)).toContain(path);
      const begun = await staff.hr.client.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "worker",
        p_worker_id: people.musa,
      });
      const off = await staff.hr.client.rpc("data_export_off_tables", {
        p_export_id: begun.data!,
        p_kind: "worker",
      });
      expect(off.data).toEqual(
        expect.arrayContaining([{ table_name: "worker_documents", part: "documents" }]),
      );
      const rows = await staff.hr.client.rpc("data_export_rows", {
        p_export_id: begun.data!,
        p_kind: "worker",
        p_table: "worker_documents",
        p_worker_column: "worker_id",
      });
      expect(rows.error).toBeNull();
      const statuses = (rows.data as unknown as { status: string }[]).map((r) => r.status);
      expect(statuses.length).toBeGreaterThan(0);
      expect(statuses).not.toContain("withdrawn");
    } finally {
      expect((await set(true)).error).toBeNull();
    }
    expect(await opens(owner.client, paper)).toBe(true);
    // Turned on a second time, nothing is seeded again.
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.document_types where organisation_id = $1 and name = 'ID copy'",
      [owner.orgId],
    );
    expect(rows[0]!.n).toBe(1);
  });

  it("never through Lira, but for the one list", async () => {
    await db.query("begin");
    try {
      await db.query(
        "select set_config('request.headers', '{\"x-metalira-lira-card\":\"1\"}', true)",
      );
      for (const sql of [
        "select private.staff_documents_caller($1, array['owner'])",
        "select private.open_worker_document($1, gen_random_uuid(), false)",
        "select * from private.worker_document_file($1, gen_random_uuid(), true)",
        "select private.assert_may_add_staff_document($1, gen_random_uuid(), gen_random_uuid(), true)",
      ]) {
        await db.query("savepoint s");
        await expect(db.query(sql, [owner.orgId])).rejects.toMatchObject({ code: "MLSD0" });
        await db.query("rollback to savepoint s");
      }
    } finally {
      await db.query("rollback");
    }
  });
});

describe("files in parts, and deletion", () => {
  it("the parts add up to every file, and each lists only its own", async () => {
    const org = await createTenantUser("sd-parts", "Documents In Parts");
    // 2 years, one of them past a part's size: sizes are what Storage says they are.
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata, created_at)
       select 'contract-docs', $1::text || '/c/' || g || '.pdf', jsonb_build_object('size', 9000000),
         timestamptz '2025-03-01' + g * interval '1 hour'
       from generate_series(1, 130) g
       union all
       select 'contract-docs', $1::text || '/d/' || g || '.pdf', jsonb_build_object('size', 1000),
         timestamptz '2026-02-01' + g * interval '1 hour'
       from generate_series(1, 7) g`,
      [org.orgId],
    );
    const parts = await org.client.rpc("data_export_parts", { p_organisation_id: org.orgId });
    expect(parts.error).toBeNull();
    expect(parts.data!.map((p) => [p.part, Number(p.files)])).toEqual([
      ["2025-1", 56],
      ["2025-2", 56],
      ["2025-3", 18],
      ["2026-1", 7],
    ]);
    const seen: string[] = [];
    for (const p of parts.data!) {
      const begun = await org.client.rpc("begin_data_export_part", {
        p_organisation_id: org.orgId,
        p_part: p.part,
      });
      expect(begun.error).toBeNull();
      const page = await org.client.rpc("data_export_storage_objects", {
        p_export_id: begun.data!,
      });
      expect(page.data).toHaveLength(Number(p.files));
      seen.push(...page.data!.map((o) => o.name));
    }
    const summary = await org.client.rpc("data_export_storage_summary", {
      p_organisation_id: org.orgId,
    });
    expect(new Set(seen).size).toBe(Number(summary.data![0]!.files));
    expect(seen).toHaveLength(137);
    // Parts have their own limit: the whole export's 2 an hour are still there.
    for (let i = 0; i < 2; i += 1) {
      const whole = await org.client.rpc("begin_data_export", {
        p_organisation_id: org.orgId,
        p_kind: "company",
      });
      expect(whole.error).toBeNull();
    }
    await db.query(
      `insert into public.data_exports (organisation_id, kind, with_files, part, built_by)
       select $1, 'company', true, '2025-1', $2 from generate_series(1, 26)`,
      [org.orgId, org.id],
    );
    const tooMany = await org.client.rpc("begin_data_export_part", {
      p_organisation_id: org.orgId,
      p_part: "2025-1",
    });
    expect(tooMany.error?.code).toBe("MLDX4");
    await db.query("select set_config('storage.allow_delete_query', 'true', false)");
    await db.query("delete from storage.objects where name like $1", [`${org.orgId}/%`]);
  });

  it("a closed company's documents go with everything else, and their files are listed for clearing", async () => {
    const org = await createTenantUser("sd-gone", "Documents Gone");
    await org.client.rpc("set_staff_part", {
      p_organisation_id: org.orgId,
      p_part: "documents",
      p_enabled: true,
    });
    const worker = await addWorker(org.orgId);
    const chosen = await org.client
      .from("document_types")
      .select("id")
      .eq("name", "ID copy")
      .single();
    const f = await upload(org.orgId, org.id);
    const paper = await org.client.rpc("add_worker_document", {
      p_organisation_id: org.orgId,
      p_worker_id: worker,
      p_type_id: chosen.data!.id,
      p_file_id: f,
    });
    expect(paper.error).toBeNull();
    const right = await addWorker(org.orgId);
    const moved = await org.client.rpc("correct_worker_document", {
      p_organisation_id: org.orgId,
      p_document_id: paper.data!,
      p_kind: "wrong_person",
      p_reason: REASON,
      p_to_worker_id: right,
    });
    expect(moved.error).toBeNull();
    const asked = await org.client.rpc("request_worker_documents", {
      p_organisation_id: org.orgId,
      p_worker_ids: [worker],
      p_type_ids: [chosen.data!.id],
    });
    expect(asked.error).toBeNull();
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - 400, current_date - 35)`,
      [org.orgId, org.id],
    );
    const deleted = await admin.rpc("delete_company_data", {
      p_organisation_id: org.orgId,
      p_confirm: org.orgId,
    });
    expect(deleted.error).toBeNull();
    for (const t of [
      "document_types",
      "worker_documents",
      "worker_document_files",
      "worker_document_requests",
    ]) {
      const { rows } = await db.query(`select 1 from public.${t} where organisation_id = $1`, [
        org.orgId,
      ]);
      expect(rows, t).toEqual([]);
    }
    const clear = await admin.rpc("company_storage_to_clear");
    expect(JSON.stringify(clear.data)).toContain(org.orgId);
  });

  it("counts the company's files as the export's own check does, one at a time", async () => {
    for (const id of [owner.id, staff.superAdmin.id]) {
      await db.query("begin");
      try {
        const claims = await liveClaims(db, { sub: id, role: "authenticated" });
        await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
        const { rows } = await db.query<{ n: number; differ: number }>(
          `with whole as (select bucket, name from private.data_export_shown_objects($1)),
             each as (
               select o.bucket_id as bucket, o.name from storage.objects o
               where o.bucket_id = any (private.data_export_buckets())
                 and o.name like $1::uuid::text || '/%'
                 and private.data_export_object_shown($1, o.bucket_id, o.name))
           select (select count(*)::int from whole) as n,
             (select count(*)::int from
               ((select * from whole except select * from each) union all
                (select * from each except select * from whole)) x) as differ`,
          [owner.orgId],
        );
        expect(rows[0]!.n).toBeGreaterThan(20);
        expect(rows[0]!.differ).toBe(0);
      } finally {
        await db.query("rollback");
      }
    }
  });

  it("Metalira support gets a count and a size, and no function of theirs reads more", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('private', 'public') and p.proname like 'platform_%'
         and p.prosrc ~ '(worker_document|document_types|staff-documents)' order by 1`,
    );
    expect(rows.map((r) => r.f)).toEqual(["private.platform_admin_customer(uuid)"]);
  });

  it("uploads never used are listed for the sweep, by the server only", async () => {
    expect((await owner.client.rpc("orphan_staff_document_objects")).error).not.toBeNull();
    const name = `${owner.orgId}/${randomUUID()}.pdf`;
    await db.query(
      `insert into storage.objects (bucket_id, name, metadata, created_at)
       values ('staff-documents', $1, '{"size": 5}', now() - interval '3 hours')`,
      [name],
    );
    const orphans = await admin.rpc("orphan_staff_document_objects");
    expect(orphans.error).toBeNull();
    expect(orphans.data as unknown as string[]).toContain(name);
  });
});
