/**
 * Slice L2.16: certificates and licences against the real database.
 * - Types: owner, admin, HR and ops_manager add and edit; Finance and line managers can't; another
 *   company reads none.
 * - Certificates: added only through add_worker_certificate (no direct insert), by an editor or
 *   the worker themselves; a new one of the same type replaces the active one; never edited or
 *   deleted (MLCF1); a type that needs a number refuses without one (MLCF4).
 * - Readers: editors read every certificate, a line manager their reportees', a worker their own;
 *   Finance and another company read none. certificate_readable_workers agrees.
 * - Reminders: editors only; at most once in 7 days per certificate ("recent") and 3 a worker in
 *   24 hours ("capped"); each writes an inbox item for the worker; never edited.
 * - A worker's own upload waits for a check (owner, 4 Dec 2026): it replaces nothing until an
 *   editor confirms it, never their own (MLCFA); a rejection keeps the one before; the digest
 *   counts it as waiting only.
 * - The number's ciphertext must be shaped as the server seals it (security review L2).
 * - Files: recorded with the secret key only, never by a worker for another worker, at most 20 a
 *   day (MLCF7), checked against the object (MLCF8); no signed-in upload into the bucket; signed
 *   only for current readers, so an uploader removed or demoted loses their old uploads (M1);
 *   unrecorded uploads are swept (M2).
 * - The area guard (CR.4): a custom role hiding People reads no certificates.
 * - The managers' digest counts are the secret key's only.
 */
import { randomUUID } from "node:crypto";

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

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "ops" | "finance" | "lineManager", TestUser>;
let worker: { id: string; userId: string; client: Client };
let reportee: string;
let stranger: string;
let licence: string;
let numbered: string;
let otherWorker: string;
const today = lagosToday();
let counter = 0;

async function addWorker(orgId: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `CF-${String(counter).padStart(4, "0")}`,
      first_name: "Bisi",
      last_name: `Ade ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/**
 * A value shaped as src/server/crypto/pii.ts seals a certificate number: key version 1, a 12-byte
 * IV, a 16-byte tag and the ciphertext (3 to 40 bytes), as PostgREST's `\x` hex.
 */
function sealedNumber(version = 1, ciphertextBytes = 8): string {
  const bytes = Buffer.concat([
    Buffer.from([version]),
    Buffer.alloc(12 + 16 + ciphertextBytes, 0xab),
  ]);
  return `\\x${bytes.toString("hex")}`;
}

const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

function add(
  by: Client,
  workerId: string,
  typeId: string,
  extra: { expires?: string | null; number?: boolean; org?: string } = {},
) {
  return by.rpc("add_worker_certificate", {
    p_organisation_id: extra.org ?? owner.orgId,
    p_certificate_id: randomUUID(),
    p_worker_id: workerId,
    p_certificate_type_id: typeId,
    p_number_enc: (extra.number ? sealedNumber() : null) as never,
    p_number_last4: (extra.number ? "0442" : null) as never,
    p_issued_on: null as never,
    p_expires_on: (extra.expires === undefined ? addDays(today, 10) : extra.expires) as never,
    p_file_id: null as never,
  });
}

async function certificatesOf(workerId: string) {
  const { data, error } = await admin
    .from("worker_certificates")
    .select("id, status, replaced_by, source")
    .eq("worker_id", workerId)
    .order("created_at");
  expect(error).toBeNull();
  return data!;
}

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("cert-owner", "Coastline Security");
  other = await createTenantUser("cert-other", "Harbour Guards");
  const roles = { hr: "hr", ops: "ops_manager", finance: "finance", lineManager: "line_manager" };
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`cert-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  const lm = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", staff.lineManager.id)
    .single();
  reportee = await addWorker(owner.orgId, { line_manager_membership_id: lm.data!.id });
  stranger = await addWorker(owner.orgId);
  otherWorker = await addWorker(other.orgId);

  // A worker with their own login.
  const workerId = await addWorker(owner.orgId);
  const email = `rls-cert-worker-${randomUUID()}@example.test`;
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
  // A worker's password login counts once it is trusted (as after a PIN or a sign-in link).
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  worker = { id: workerId, userId: created.data.user!.id, client };
});

afterAll(async () => {
  await worker?.client.auth.signOut();
});

describe("certificate_types (slice L2.16)", () => {
  it("lets owner, HR and ops_manager add types; not Finance, a line manager or a worker", async () => {
    const made = await owner.client
      .from("certificate_types")
      .insert({ organisation_id: owner.orgId, name: "Guard licence", needs_file: false })
      .select("id")
      .single();
    expect(made.error).toBeNull();
    licence = made.data!.id;
    const hr = await staff.hr.client
      .from("certificate_types")
      .insert({
        organisation_id: owner.orgId,
        name: "Firearms permit",
        needs_file: false,
        needs_number: true,
      })
      .select("id")
      .single();
    expect(hr.error).toBeNull();
    numbered = hr.data!.id;
    for (const who of ["finance", "lineManager"] as const) {
      const refused = await staff[who].client
        .from("certificate_types")
        .insert({ organisation_id: owner.orgId, name: `By ${who}` });
      expect(refused.error, who).not.toBeNull();
    }
    const byWorker = await worker.client
      .from("certificate_types")
      .insert({ organisation_id: owner.orgId, name: "By a worker" });
    expect(byWorker.error).not.toBeNull();
    const outsider = await other.client.from("certificate_types").select("id").eq("id", licence);
    expect(outsider.data ?? []).toEqual([]);
  });

  it("refuses a second active type with the same name, and never deletes one", async () => {
    const dup = await staff.ops.client
      .from("certificate_types")
      .insert({ organisation_id: owner.orgId, name: "guard LICENCE" });
    expect(dup.error).not.toBeNull();
    const del = await owner.client.from("certificate_types").delete().eq("id", licence).select();
    expect(del.data ?? []).toEqual([]);
    const still = await admin.from("certificate_types").select("id").eq("id", licence);
    expect(still.data?.length).toBe(1);
  });
});

describe("worker_certificates (slice L2.16)", () => {
  it("adds only through the function; a new one of the same type replaces the active one", async () => {
    const direct = await owner.client.from("worker_certificates").insert({
      id: randomUUID(),
      organisation_id: owner.orgId,
      worker_id: stranger,
      certificate_type_id: licence,
      source: "manager",
      created_by: owner.id,
    } as never);
    expect(direct.error).not.toBeNull();

    expect((await add(staff.hr.client, stranger, licence)).error).toBeNull();
    expect(
      (await add(staff.ops.client, stranger, licence, { expires: addDays(today, 400) })).error,
    ).toBeNull();
    const rows = await certificatesOf(stranger);
    expect(rows.map((r) => r.status)).toEqual(["replaced", "active"]);
    expect(rows[0]!.replaced_by).toBe(rows[1]!.id);
  });

  it("refuses Finance, a line manager, another company and a missing number", async () => {
    for (const who of ["finance", "lineManager"] as const) {
      const refused = await add(staff[who].client, reportee, licence);
      expect(refused.error, who).not.toBeNull();
    }
    const outsider = await add(other.client, stranger, licence);
    expect(outsider.error).not.toBeNull();
    const crossOrg = await add(owner.client, otherWorker, licence);
    expect(crossOrg.error).not.toBeNull();
    const noNumber = await add(owner.client, reportee, numbered);
    expect(noNumber.error?.code).toBe("MLCF4");
    // Security review L2: the number must be shaped as the server seals it, with its last four.
    const sealedBy = (enc: string | null, last4: string | null) =>
      owner.client.rpc("add_worker_certificate", {
        p_organisation_id: owner.orgId,
        p_certificate_id: randomUUID(),
        p_worker_id: reportee,
        p_certificate_type_id: numbered,
        p_number_enc: enc as never,
        p_number_last4: last4 as never,
        p_issued_on: null as never,
        p_expires_on: addDays(today, 10),
        p_file_id: null as never,
      });
    expect((await sealedBy("\\x0102030405", "0442")).error?.code).toBe("22023");
    expect((await sealedBy(sealedNumber(2), "0442")).error?.code).toBe("22023");
    expect((await sealedBy(sealedNumber(1, 2), "0442")).error?.code).toBe("22023");
    expect((await sealedBy(sealedNumber(1, 41), "0442")).error?.code).toBe("22023");
    expect((await sealedBy(sealedNumber(), null)).error?.code).toBe("22023");
    expect((await sealedBy(sealedNumber(), "04-2")).error?.code).toBe("22023");
    const madeUpLast4 = await owner.client.rpc("add_worker_certificate", {
      p_organisation_id: owner.orgId,
      p_certificate_id: randomUUID(),
      p_worker_id: reportee,
      p_certificate_type_id: licence,
      p_number_enc: null as never,
      p_number_last4: "0442",
      p_issued_on: null as never,
      p_expires_on: addDays(today, 10),
      p_file_id: null as never,
    });
    expect(madeUpLast4.error?.code).toBe("22023");
    expect((await add(owner.client, reportee, numbered, { number: true })).error).toBeNull();
    expect(
      (await add(owner.client, reportee, licence, { expires: addDays(today, -2) })).error,
    ).toBeNull();
  });

  it("lets a worker add and read their own, and nobody else's", async () => {
    expect((await add(worker.client, worker.id, licence)).error).toBeNull();
    const [mine] = await certificatesOf(worker.id);
    // Owner decision (4 Dec 2026): a worker's own upload waits for a check.
    expect(mine).toMatchObject({ status: "pending", source: "worker" });
    const someoneElse = await add(worker.client, stranger, licence);
    expect(someoneElse.error).not.toBeNull();
    const read = await worker.client.from("worker_certificates").select("worker_id");
    expect(new Set((read.data ?? []).map((r) => r.worker_id))).toEqual(new Set([worker.id]));
  });

  it("is read by editors, a line manager for reportees only, never Finance or another company", async () => {
    const ops = await staff.ops.client.from("worker_certificates").select("worker_id");
    expect(new Set((ops.data ?? []).map((r) => r.worker_id))).toEqual(
      new Set([stranger, reportee, worker.id]),
    );
    const lm = await staff.lineManager.client.from("worker_certificates").select("worker_id");
    expect(new Set((lm.data ?? []).map((r) => r.worker_id))).toEqual(new Set([reportee]));
    const finance = await staff.finance.client.from("worker_certificates").select("id");
    expect(finance.data ?? []).toEqual([]);
    const outsider = await other.client.from("worker_certificates").select("id");
    expect(outsider.data ?? []).toEqual([]);

    const ids = [stranger, reportee, worker.id];
    const readable = async (c: Client) =>
      new Set(
        ((
          await c.rpc("certificate_readable_workers", {
            p_organisation_id: owner.orgId,
            p_worker_ids: ids,
          })
        ).data ?? []) as string[],
      );
    expect(await readable(staff.hr.client)).toEqual(new Set(ids));
    expect(await readable(staff.lineManager.client)).toEqual(new Set([reportee]));
    expect(await readable(staff.finance.client)).toEqual(new Set());
    expect(await readable(other.client)).toEqual(new Set());
  });

  it("is never edited or deleted, even with the secret key", async () => {
    const [row] = (await certificatesOf(stranger)).filter((r) => r.status === "active");
    const edit = await admin
      .from("worker_certificates")
      .update({ expires_on: "2099-01-01" })
      .eq("id", row!.id);
    expect(edit.error?.code).toBe("MLCF1");
    const del = await admin.from("worker_certificates").delete().eq("id", row!.id);
    expect(del.error?.code).toBe("MLCF1");
  });

  it("removes with a reason, kept in the history; editors only", async () => {
    const [row] = (await certificatesOf(reportee)).filter((r) => r.status === "active");
    const lm = await staff.lineManager.client.rpc("remove_worker_certificate", {
      p_organisation_id: owner.orgId,
      p_certificate_id: row!.id,
      p_reason: "Wrong person",
    });
    expect(lm.error).not.toBeNull();
    const hr = await staff.hr.client.rpc("remove_worker_certificate", {
      p_organisation_id: owner.orgId,
      p_certificate_id: row!.id,
      p_reason: "Recorded in error",
    });
    expect(hr.error).toBeNull();
    const after = await admin
      .from("worker_certificates")
      .select("status, removed_reason")
      .eq("id", row!.id)
      .single();
    expect(after.data).toMatchObject({ status: "removed", removed_reason: "Recorded in error" });
  });
});

describe("a worker's own upload waits for a check (owner decision, 4 Dec 2026)", () => {
  const confirm = (by: Client, id: string) =>
    by.rpc("confirm_worker_certificate", { p_organisation_id: owner.orgId, p_certificate_id: id });
  const reject = (by: Client, id: string, reason: string) =>
    by.rpc("reject_worker_certificate", {
      p_organisation_id: owner.orgId,
      p_certificate_id: id,
      p_reason: reason,
    });

  it("replaces nothing until an editor confirms it; never the worker, a line manager or another company", async () => {
    // A manager's certificate for the worker: it stays active while the upload waits.
    expect((await add(staff.hr.client, worker.id, licence)).error).toBeNull();
    let rows = await certificatesOf(worker.id);
    const pending = rows.find((r) => r.status === "pending")!;
    const before = rows.find((r) => r.status === "active")!;
    expect(pending).toBeDefined();
    expect(before).toBeDefined();

    expect((await confirm(worker.client, pending.id)).error?.code).toBe("42501");
    expect((await confirm(staff.lineManager.client, pending.id)).error?.code).toBe("42501");
    expect((await confirm(staff.finance.client, pending.id)).error?.code).toBe("42501");
    expect((await confirm(other.client, pending.id)).error?.code).toBe("42501");

    expect((await confirm(staff.hr.client, pending.id)).error).toBeNull();
    rows = await certificatesOf(worker.id);
    expect(rows.find((r) => r.id === pending.id)).toMatchObject({ status: "active" });
    expect(rows.find((r) => r.id === before.id)).toMatchObject({
      status: "replaced",
      replaced_by: pending.id,
    });
    const checked = await admin
      .from("worker_certificates")
      .select("checked_by, checked_at")
      .eq("id", pending.id)
      .single();
    expect(checked.data?.checked_by).toBe(staff.hr.id);
    expect(checked.data?.checked_at).not.toBeNull();
    expect((await confirm(staff.ops.client, pending.id)).error?.code).toBe("MLCF2");
  });

  it("rejects with a reason the worker reads; the one before stays", async () => {
    const [active] = (await certificatesOf(worker.id)).filter((r) => r.status === "active");
    expect(
      (await add(worker.client, worker.id, licence, { expires: addDays(today, 400) })).error,
    ).toBeNull();
    // A newer upload of the type replaces the older one waiting, never the active one.
    expect(
      (await add(worker.client, worker.id, licence, { expires: addDays(today, 401) })).error,
    ).toBeNull();
    let rows = await certificatesOf(worker.id);
    const waiting = rows.filter((r) => r.status === "pending");
    expect(waiting).toHaveLength(1);
    expect(rows.find((r) => r.id === active!.id)?.status).toBe("active");

    expect((await reject(staff.ops.client, waiting[0]!.id, "  ")).error?.code).toBe("22023");
    expect((await reject(worker.client, waiting[0]!.id, "Mine is fine")).error?.code).toBe("42501");
    expect(
      (await reject(staff.ops.client, waiting[0]!.id, "The photo is blurred")).error,
    ).toBeNull();
    rows = await certificatesOf(worker.id);
    expect(rows.find((r) => r.id === active!.id)?.status).toBe("active");
    const read = await worker.client
      .from("worker_certificates")
      .select("status, rejected_reason")
      .eq("id", waiting[0]!.id)
      .single();
    expect(read.data).toEqual({ status: "rejected", rejected_reason: "The photo is blurred" });
    expect((await confirm(staff.hr.client, waiting[0]!.id)).error?.code).toBe("MLCF2");
    // Never edited: a rejected upload stays rejected, even with the secret key.
    const edit = await admin
      .from("worker_certificates")
      .update({ status: "active" })
      .eq("id", waiting[0]!.id);
    expect(edit.error?.code).toBe("MLCF2");
  });

  it("an editor's own certificate waits for someone else's check (MLCFA)", async () => {
    const self = await addWorker(owner.orgId);
    const hrWorker = await createTestUser("cert-hr-self");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: owner.orgId,
          user_id: hrWorker.id,
          role: "hr",
          worker_id: self,
        })
      ).error,
    ).toBeNull();
    expect((await add(hrWorker.client, self, licence)).error).toBeNull();
    const [mine] = await certificatesOf(self);
    expect(mine).toMatchObject({ status: "pending", source: "worker" });
    expect((await confirm(hrWorker.client, mine!.id)).error?.code).toBe("MLCFA");
    expect((await confirm(staff.hr.client, mine!.id)).error).toBeNull();
  });

  it("refuses to confirm an upload whose type was archived since (MLCF3)", async () => {
    const type = await owner.client
      .from("certificate_types")
      .insert({ organisation_id: owner.orgId, name: "First aid", needs_file: false })
      .select("id")
      .single();
    expect(type.error).toBeNull();
    expect((await add(worker.client, worker.id, type.data!.id)).error).toBeNull();
    const pending = (await certificatesOf(worker.id)).find((r) => r.status === "pending")!;
    expect(
      (
        await owner.client
          .from("certificate_types")
          .update({ status: "archived" })
          .eq("id", type.data!.id)
      ).error,
    ).toBeNull();
    const refused = await confirm(staff.hr.client, pending.id);
    expect(refused.error?.code).toBe("MLCF3");
    expect(refused.error?.message).toContain("archived");
    // It can still be rejected.
    expect(
      (await reject(staff.hr.client, pending.id, "That type is no longer used")).error,
    ).toBeNull();
  });

  it("counts in the digest as waiting, never in the expiry counts", async () => {
    // An upload expiring in 5 days waits; the active certificate's expiry is what counts.
    expect(
      (await add(worker.client, worker.id, licence, { expires: addDays(today, 5) })).error,
    ).toBeNull();
    const { data, error } = await admin.rpc("certificate_digest_counts");
    expect(error).toBeNull();
    const row = (data ?? []).find((r) => r.organisation_id === owner.orgId);
    expect(row).toBeDefined();
    expect(row!.waiting).toBeGreaterThanOrEqual(1);
    expect(row!.waiting_new).toBeGreaterThanOrEqual(1);
    const active = await admin
      .from("worker_certificates")
      .select("expires_on")
      .eq("organisation_id", owner.orgId)
      .eq("status", "active")
      .not("expires_on", "is", null);
    const horizon = addDays(today, 30);
    const expiring = (active.data ?? []).filter(
      (r) => r.expires_on! >= today && r.expires_on! <= horizon,
    ).length;
    expect(row!.expiring).toBe(expiring);
    // It isn't reminded either: only active certificates are.
    const [waiting] = (await certificatesOf(worker.id)).filter((r) => r.status === "pending");
    const remind = await staff.hr.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: [waiting!.id],
    });
    expect((remind.data as { status: string }[])[0]!.status).toBe("not_current");
  });
});

describe("certificate files and the bucket (security review M1, M2, L4)", () => {
  const recordArgs = (fields: {
    worker: string;
    fileId: string;
    actor: string;
    ext?: string;
    size?: number;
  }) => ({
    p_organisation_id: owner.orgId,
    p_worker_id: fields.worker,
    p_file_id: fields.fileId,
    p_actor: fields.actor,
    p_file_ext: fields.ext ?? "pdf",
    p_file_name: "licence.pdf",
    p_size_bytes: fields.size ?? PDF.length,
    p_sha256: "c".repeat(64),
  });
  const pathOf = (workerId: string, fileId: string, ext = "pdf") =>
    `${owner.orgId}/${workerId}/${fileId}.${ext}`;

  async function upload(
    workerId: string,
    fileId: string,
    ext = "pdf",
    contentType = "application/pdf",
  ) {
    const up = await admin.storage
      .from("certificates")
      .upload(pathOf(workerId, fileId, ext), PDF, { contentType });
    expect(up.error).toBeNull();
  }

  async function recorded(actor: string): Promise<string> {
    const fileId = randomUUID();
    await upload(stranger, fileId);
    const { error } = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId, actor }),
    );
    expect(error).toBeNull();
    return fileId;
  }

  const signs = async (c: Client, path: string) =>
    !(await c.storage.from("certificates").createSignedUrl(path, 60)).error;
  const readsRow = async (c: Client, fileId: string) =>
    ((await c.from("certificate_files").select("id").eq("id", fileId)).data ?? []).length === 1;

  it("records only with the secret key, never for another worker by a worker", async () => {
    const fileId = randomUUID();
    await upload(stranger, fileId);
    const signedIn = await owner.client.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId, actor: owner.id }),
    );
    expect(signedIn.error).not.toBeNull();
    const forAnother = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId, actor: worker.userId }),
    );
    expect(forAnother.error?.code).toBe("42501");
  });

  it("refuses an object whose size or type doesn't match (MLCF8)", async () => {
    const sized = randomUUID();
    await upload(stranger, sized);
    const wrongSize = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId: sized, actor: owner.id, size: PDF.length + 1 }),
    );
    expect(wrongSize.error?.code).toBe("MLCF8");
    const typed = randomUUID();
    await upload(stranger, typed, "png", "application/pdf");
    const wrongType = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId: typed, actor: owner.id, ext: "png" }),
    );
    expect(wrongType.error?.code).toBe("MLCF8");
  });

  it("refuses an upload more than 90 minutes old, before the sweep could take it (MLCF8)", async () => {
    const fileId = randomUUID();
    await upload(stranger, fileId);
    const db = await pgClient();
    try {
      await db.query(
        "update storage.objects set created_at = now() - interval '100 minutes' where bucket_id = 'certificates' and name = $1",
        [pathOf(stranger, fileId)],
      );
    } finally {
      await db.end();
    }
    const stale = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId, actor: owner.id }),
    );
    expect(stale.error?.code).toBe("MLCF8");
    expect(stale.error?.message).toContain("Choose it again");
  });

  it("records at most 20 files a person in 24 hours (MLCF7)", async () => {
    const db = await pgClient();
    try {
      for (let i = 0; i < 20; i += 1) {
        const id = randomUUID();
        await db.query(
          `insert into public.certificate_files
             (id, organisation_id, worker_id, file_name, file_ext, mime_type, storage_path,
              size_bytes, sha256, uploaded_by)
           values ($1, $2, $3, 'licence.pdf', 'pdf', 'application/pdf', $4, 10, $5, $6)`,
          [id, owner.orgId, stranger, pathOf(stranger, id), "d".repeat(64), staff.ops.id],
        );
      }
    } finally {
      await db.end();
    }
    const fileId = randomUUID();
    await upload(stranger, fileId);
    const capped = await admin.rpc(
      "record_certificate_file",
      recordArgs({ worker: stranger, fileId, actor: staff.ops.id }),
    );
    expect(capped.error?.code).toBe("MLCF7");
  });

  it("refuses a signed-in upload straight into the bucket", async () => {
    for (const c of [owner.client, staff.hr.client, worker.client]) {
      const up = await c.storage
        .from("certificates")
        .upload(pathOf(worker.id, randomUUID()), PDF, { contentType: "application/pdf" });
      expect(up.error).not.toBeNull();
    }
  });

  it("signs a file only for its readers: not another company, Finance or a stranger's worker", async () => {
    const fileId = await recorded(staff.hr.id);
    const path = pathOf(stranger, fileId);
    expect(await signs(staff.hr.client, path)).toBe(true);
    expect(await signs(owner.client, path)).toBe(true);
    expect(await signs(other.client, path)).toBe(false);
    expect(await signs(staff.finance.client, path)).toBe(false);
    expect(await signs(staff.lineManager.client, path)).toBe(false);
    expect(await signs(worker.client, path)).toBe(false);
    expect(await readsRow(other.client, fileId)).toBe(false);
    expect(await readsRow(staff.finance.client, fileId)).toBe(false);
  });

  it("an uploader removed or demoted reads and signs none of their old uploads (M1)", async () => {
    const demoted = await createTestUser("cert-up-demoted");
    const removed = await createTestUser("cert-up-removed");
    for (const u of [demoted, removed]) {
      const { error } = await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: u.id,
        role: "hr",
      });
      expect(error).toBeNull();
    }
    const demotedFile = await recorded(demoted.id);
    const removedFile = await recorded(removed.id);
    expect(await readsRow(demoted.client, demotedFile)).toBe(true);
    expect(await signs(demoted.client, pathOf(stranger, demotedFile))).toBe(true);
    expect(await readsRow(removed.client, removedFile)).toBe(true);

    const db = await pgClient();
    try {
      await db.query(
        "update public.memberships set role = 'finance' where organisation_id = $1 and user_id = $2",
        [owner.orgId, demoted.id],
      );
      await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
        owner.orgId,
        removed.id,
      ]);
    } finally {
      await db.end();
    }
    expect(await readsRow(demoted.client, demotedFile)).toBe(false);
    expect(await signs(demoted.client, pathOf(stranger, demotedFile))).toBe(false);
    expect(await readsRow(removed.client, removedFile)).toBe(false);
    expect(await signs(removed.client, pathOf(stranger, removedFile))).toBe(false);
  });

  it("sweeps uploads at least 2 hours old that no file row names, for the secret key only (M2)", async () => {
    const args = { p_older_than_minutes: 120, p_limit: 500 };
    expect((await owner.client.rpc("orphan_certificate_objects", args)).error).not.toBeNull();
    const orphan = randomUUID();
    await upload(stranger, orphan);
    const kept = await recorded(owner.id);
    const db = await pgClient();
    try {
      await db.query(
        "update storage.objects set created_at = now() - interval '3 hours' where bucket_id = 'certificates' and name = any($1)",
        [[pathOf(stranger, orphan), pathOf(stranger, kept)]],
      );
    } finally {
      await db.end();
    }
    const { data: due, error } = await admin.rpc("orphan_certificate_objects", args);
    expect(error).toBeNull();
    expect(due).toContain(pathOf(stranger, orphan));
    expect(due).not.toContain(pathOf(stranger, kept));
  });
});

describe("remind_certificate_renewals (slice L2.16)", () => {
  it("reminds once in 7 days, with an inbox item; editors only", async () => {
    const [row] = (await certificatesOf(worker.id)).filter((r) => r.status === "active");
    for (const who of ["finance", "lineManager"] as const) {
      const refused = await staff[who].client.rpc("remind_certificate_renewals", {
        p_organisation_id: owner.orgId,
        p_certificate_ids: [row!.id],
      });
      expect(refused.error?.code, who).toBe("42501");
    }
    const first = await staff.hr.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: [row!.id],
    });
    expect(first.error).toBeNull();
    const [sent] = first.data as { status: string; item_id: string; body: string }[];
    expect(sent!.status).toBe("sent");
    expect(sent!.body).toContain("Guard licence");
    const inbox = await worker.client
      .from("inbox_items")
      .select("id, kind")
      .eq("id", sent!.item_id);
    expect(inbox.data).toEqual([{ id: sent!.item_id, kind: "certificate_renewal" }]);

    const again = await staff.ops.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: [row!.id],
    });
    expect((again.data as { status: string }[])[0]!.status).toBe("recent");

    const outsider = await other.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: [row!.id],
    });
    expect(outsider.error?.code).toBe("42501");
  });

  it("sends at most 3 a worker in 24 hours, and is never edited (security review L5)", async () => {
    const busy = await addWorker(owner.orgId);
    const ids: string[] = [];
    for (const name of ["Cap A", "Cap B", "Cap C", "Cap D"]) {
      const type = await owner.client
        .from("certificate_types")
        .insert({ organisation_id: owner.orgId, name, needs_file: false })
        .select("id")
        .single();
      expect(type.error).toBeNull();
      expect((await add(owner.client, busy, type.data!.id)).error).toBeNull();
    }
    for (const r of await certificatesOf(busy)) ids.push(r.id);
    const sent = await staff.hr.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: ids,
    });
    expect(sent.error).toBeNull();
    const statuses = (sent.data as { status: string }[]).map((s) => s.status).sort();
    expect(statuses).toEqual(["capped", "sent", "sent", "sent"]);
    const reminders = await admin.from("certificate_reminders").select("id").eq("worker_id", busy);
    expect(reminders.data).toHaveLength(3);
    const edit = await admin
      .from("certificate_reminders")
      .update({ created_at: "2000-01-01T00:00:00Z" })
      .eq("id", reminders.data![0]!.id);
    expect(edit.error?.code).toBe("MLCF1");
    expect(edit.error?.message).toContain("Renewal reminders");
  });
});

describe("areas and the digest (slice L2.16)", () => {
  it("a custom role hiding People, My team and Roster reads no certificates", async () => {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Site desk",
      p_packs: ["ops_manager"],
      p_areas: ["clients"],
    });
    expect(role.error).toBeNull();
    const user = await createTestUser("cert-custom");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    const read = await user.client.from("worker_certificates").select("id");
    expect(read.data ?? []).toEqual([]);
    const remind = await user.client.rpc("remind_certificate_renewals", {
      p_organisation_id: owner.orgId,
      p_certificate_ids: [randomUUID()],
    });
    expect(remind.error?.code).toBe("MLAR1");
  });

  it("gives the digest counts to the secret key only", async () => {
    const refused = await owner.client.rpc("certificate_digest_counts");
    expect(refused.error).not.toBeNull();
    const counts = await admin.rpc("certificate_digest_counts");
    expect(counts.error).toBeNull();
  });
});
