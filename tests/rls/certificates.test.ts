/**
 * Slice L2.16: certificates and licences against the real database.
 * - Types: owner, admin, HR and ops_manager add and edit; Finance and line managers can't; another
 *   company reads none.
 * - Certificates: added only through add_worker_certificate (no direct insert), by an editor or
 *   the worker themselves; a new one of the same type replaces the active one; never edited or
 *   deleted (MLCF1); a type that needs a number refuses without one (MLCF4).
 * - Readers: editors read every certificate, a line manager their reportees', a worker their own;
 *   Finance and another company read none. certificate_readable_workers agrees.
 * - Reminders: editors only; at most once in 7 days per certificate ("recent"); each writes an
 *   inbox item for the worker.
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
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "ops" | "finance" | "lineManager", TestUser>;
let worker: { id: string; client: Client };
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
    p_number_enc: (extra.number ? "\\x0102030405" : null) as never,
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
  worker = { id: workerId, client };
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
    expect((await add(staff.ops.client, stranger, licence, { expires: addDays(today, 400) })).error).toBeNull();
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
    expect((await add(owner.client, reportee, numbered, { number: true })).error).toBeNull();
    expect((await add(owner.client, reportee, licence, { expires: addDays(today, -2) })).error).toBeNull();
  });

  it("lets a worker add and read their own, and nobody else's", async () => {
    expect((await add(worker.client, worker.id, licence)).error).toBeNull();
    const [mine] = await certificatesOf(worker.id);
    expect(mine).toMatchObject({ status: "active", source: "worker" });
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
        ((await c.rpc("certificate_readable_workers", {
          p_organisation_id: owner.orgId,
          p_worker_ids: ids,
        })).data ?? []) as string[],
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
    const inbox = await worker.client.from("inbox_items").select("id, kind").eq("id", sent!.item_id);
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
    expect((await user.client.rpc("accept_membership_invite", { p_token: token! })).error).toBeNull();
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
