/**
 * Slice 9.5 against the real database: company bank-details verification (migration
 * 20261212160000_bank_verification.sql; owner decision 3, 11 Dec 2026). Two people (the approver
 * is never the sender; Finance an owner hasn't confirmed can't approve, MLCR8), who may send and
 * approve, the names refused, one open verification an account, a changed account starting over,
 * the invoice read at a moment, the solo path with FP.3's rules (fresh password, 7-day hold, the
 * email before it counts, a second approver sending it back, the cancel link closing every solo
 * path for 30 days), private files, insert-only rows and their audit. Isolation across companies is
 * in tests/rls/tables/zzzzzzzzzzzzzzzzzzzzzzz_bank_verification.ts.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { verificationStatus, type DecisionRow } from "@/lib/bank-verification";
import type { Database } from "@/types/db";

import { makeLookup } from "./helpers/bank-lookup";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;

const enc = () => `\\x${randomBytes(48).toString("hex")}`;

async function addAccount(orgId: string, by: Client, last4: string) {
  const { data: who } = await by.auth.getUser();
  const lookup = await makeLookup(admin, {
    orgId,
    userId: who.user!.id,
    purpose: "company_bank",
    last4,
  });
  const { data, error } = await by.rpc("request_org_bank_account", {
    p_organisation_id: orgId,
    p_id: randomUUID(),
    p_bank_name: "GTBank",
    p_account_name: "Verify Test Ltd",
    p_bank_account_enc: enc(),
    p_bank_account_last4: last4,
    p_bank_code: lookup.bankCode,
    p_bank_lookup_id: lookup.id,
    p_bank_account_digest: lookup.digest,
    p_name_check: "match",
  });
  expect(error).toBeNull();
  return data![0]!;
}

/** Backdates every membership of a company (and approver_since), as the solo test does. */
async function joinedDaysAgo(orgId: string, days: number) {
  await db.query("begin");
  try {
    await db.query("alter table public.memberships disable trigger memberships_set_approver_since");
    await db.query(
      `update public.memberships
       set created_at = now() - make_interval(days => $2),
         approver_since = case when packs && array['owner','super_admin','finance']::public.membership_role[]
           then now() - make_interval(days => $2) end
       where organisation_id = $1`,
      [orgId, days],
    );
    await db.query(
      "alter table public.memberships enable always trigger memberships_set_approver_since",
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** A password chosen long ago (a recent one closes the solo path, FP.3 H1). */
async function passwordChosenLongAgo(userId: string) {
  await db.query(
    `update auth.users
     set email_confirmed_at = now() - interval '31 days',
       raw_app_meta_data = coalesce(raw_app_meta_data, '{}'::jsonb)
         || jsonb_build_object('password_set_at', to_char((now() - interval '30 days') at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
     where id = $1`,
    [userId],
  );
}

async function upload(client: Client, orgId: string): Promise<string> {
  const { data, error } = await client.rpc("start_bank_verification_upload", {
    p_organisation_id: orgId,
    p_file_ext: "pdf",
  });
  expect(error).toBeNull();
  return (data as { id: string }).id;
}

interface Submit {
  orgId: string;
  accountId: string;
  actor: TestUser;
  type?: "registered" | "unregistered";
  documentMatch?: "match" | "partial" | "mismatch";
  kind?: string;
  lookup?: "checked" | "not_available";
}

/** Sends a verification the way the server does: the person's upload, then the secret-key record. */
async function submit(s: Submit) {
  const fileId = await upload(s.actor.client, s.orgId);
  return admin.rpc("record_bank_verification", {
    p_actor: s.actor.id,
    p_organisation_id: s.orgId,
    p_account_id: s.accountId,
    p_business_type: s.type ?? "registered",
    p_document_name: "Verify Test Ltd",
    p_note: null as unknown as string,
    p_lookup_status: s.lookup ?? "checked",
    p_lookup_source: (s.lookup === "not_available" ? null : "bank") as unknown as string,
    p_lookup_account_name: (s.lookup === "not_available"
      ? null
      : "VERIFY TEST LIMITED") as unknown as string,
    p_document_match: s.documentMatch ?? "match",
    p_company_match: "match",
    p_document_company_match: "match",
    p_files: [
      {
        id: fileId,
        kind:
          s.kind ?? (s.type === "unregistered" ? "identity_document" : "registration_certificate"),
        file_ext: "pdf",
        file_name: "cac.pdf",
        size_bytes: 1200,
        sha256: createHash("sha256").update(fileId).digest("hex"),
      },
    ],
  });
}

function decide(
  by: Client,
  orgId: string,
  id: string,
  decision: "approve" | "reject",
  note?: string,
) {
  return by.rpc("decide_bank_verification", {
    p_organisation_id: orgId,
    p_verification_id: id,
    p_decision: decision,
    p_note: note,
  });
}

async function verifiedAt(orgId: string, accountId: string, at = new Date()) {
  const { data, error } = await admin.rpc("bank_verification_as_of", {
    p_organisation_id: orgId,
    p_account_id: accountId,
    p_at: at.toISOString(),
  });
  expect(error).toBeNull();
  return data ?? [];
}

async function sqlStatus(id: string): Promise<string> {
  const { rows } = await db.query<{ status: string }>(
    "select status from private.bank_verification_state($1, clock_timestamp())",
    [id],
  );
  return rows[0]!.status;
}

/** The TS rule on the same rows (the database's private.bank_verification_state). */
async function tsStatus(id: string): Promise<string> {
  const { rows } = await db.query<{
    id: string;
    decision: DecisionRow["decision"];
    created_at: Date;
    hold_ends_at: Date | null;
    notified_at: Date | null;
  }>(
    "select id, decision, created_at, hold_ends_at, notified_at from public.bank_verification_decisions where verification_id = $1",
    [id],
  );
  return verificationStatus(
    rows.map((r) => ({
      id: r.id,
      decision: r.decision,
      createdAt: r.created_at.toISOString(),
      holdEndsAt: r.hold_ends_at?.toISOString() ?? null,
      notifiedAt: r.notified_at?.toISOString() ?? null,
    })),
  ).status;
}

interface Company {
  owner: TenantUser;
  accountId: string;
  people: Record<"admin" | "finance" | "ops" | "hr" | "line" | "super", TestUser>;
}

async function company(label: string): Promise<Company> {
  const owner = await createTenantUser(`bv-${label}`, `Verify ${label} Ltd`);
  const first = await addAccount(owner.orgId, owner.client, "1111");
  expect(first.status).toBe("active");
  const roles: [keyof Company["people"], Role][] = [
    ["admin", "admin"],
    ["finance", "finance"],
    ["ops", "ops_manager"],
    ["hr", "hr"],
    ["line", "line_manager"],
    ["super", "super_admin"],
  ];
  const people = {} as Company["people"];
  for (const [key, role] of roles) {
    const user = await createTestUser(`bv-${label}-${key}`, `${key} person`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
    people[key] = user;
  }
  await joinedDaysAgo(owner.orgId, 8);
  return { owner, accountId: first.id, people };
}

let a: Company;
let b: Company;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  a = await company("a");
  b = await company("b");
}, 120_000);

afterAll(async () => {
  await db.end();
});

describe("sending documents", () => {
  it("members who may send record one through the server; other roles can't start an upload", async () => {
    for (const who of [a.people.hr, a.people.line]) {
      const { error } = await who.client.rpc("start_bank_verification_upload", {
        p_organisation_id: a.owner.orgId,
        p_file_ext: "pdf",
      });
      expect(error?.code).toBe("42501");
    }
    const sent = await submit({
      orgId: a.owner.orgId,
      accountId: a.accountId,
      actor: a.people.admin,
    });
    expect(sent.error).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("pending");
    expect(await tsStatus(sent.data!)).toBe("pending");
    // Readers: the members; HR and line managers read nothing.
    const seen = await a.people.ops.client
      .from("bank_verifications")
      .select("id")
      .eq("id", sent.data!);
    expect(seen.data).toHaveLength(1);
    for (const who of [a.people.hr, a.people.line]) {
      const none = await who.client.from("bank_verifications").select("id").eq("id", sent.data!);
      expect(none.data).toEqual([]);
    }
    // Another company's member reads nothing of it.
    const outside = await b.people.admin.client
      .from("bank_verification_files")
      .select("id")
      .eq("verification_id", sent.data!);
    expect(outside.data).toEqual([]);
    // Only the server records: a member calling the record function is refused.
    const self = await a.people.admin.client.rpc("record_bank_verification", {
      p_actor: a.people.admin.id,
      p_organisation_id: a.owner.orgId,
      p_account_id: a.accountId,
      p_business_type: "registered",
      p_document_name: "Verify Test Ltd",
      p_note: null as unknown as string,
      p_lookup_status: "not_available",
      p_lookup_source: null as unknown as string,
      p_lookup_account_name: null as unknown as string,
      p_document_match: "match",
      p_company_match: null as unknown as string,
      p_document_company_match: null as unknown as string,
      p_files: [],
    });
    expect(self.error).not.toBeNull();
  });

  it("one open verification an account (MLBV2); a mismatch, or a close identity name, is refused (MLBV3)", async () => {
    const again = await submit({
      orgId: a.owner.orgId,
      accountId: a.accountId,
      actor: a.people.finance,
    });
    expect(again.error?.code).toBe("MLBV2");
    const fresh = await company("names");
    const mismatch = await submit({
      orgId: fresh.owner.orgId,
      accountId: fresh.accountId,
      actor: fresh.people.admin,
      documentMatch: "mismatch",
    });
    expect(mismatch.error?.code).toBe("MLBV3");
    const closeId = await submit({
      orgId: fresh.owner.orgId,
      accountId: fresh.accountId,
      actor: fresh.people.admin,
      type: "unregistered",
      documentMatch: "partial",
    });
    expect(closeId.error?.code).toBe("MLBV3");
    // An unregistered business must show an identity document.
    const wrongKind = await submit({
      orgId: fresh.owner.orgId,
      accountId: fresh.accountId,
      actor: fresh.people.admin,
      type: "unregistered",
      kind: "registration_certificate",
    });
    expect(wrongKind.error?.code).toBe("MLBVC");
    // An upload someone else started can't be used.
    const fileId = await upload(fresh.people.finance.client, fresh.owner.orgId);
    const borrowed = await admin.rpc("record_bank_verification", {
      p_actor: fresh.people.admin.id,
      p_organisation_id: fresh.owner.orgId,
      p_account_id: fresh.accountId,
      p_business_type: "registered",
      p_document_name: "Verify Test Ltd",
      p_note: null as unknown as string,
      p_lookup_status: "not_available",
      p_lookup_source: null as unknown as string,
      p_lookup_account_name: null as unknown as string,
      p_document_match: "match",
      p_company_match: null as unknown as string,
      p_document_company_match: null as unknown as string,
      p_files: [
        {
          id: fileId,
          kind: "registration_certificate",
          file_ext: "pdf",
          file_name: "cac.pdf",
          size_bytes: 10,
          sha256: "0".repeat(64),
        },
      ],
    });
    expect(borrowed.error?.code).toBe("MLBVC");
  });
});

describe("deciding (two people)", () => {
  it("the sender can't decide their own; HR can't; a different approver can", async () => {
    const c = await company("decide");
    const sent = await submit({ orgId: c.owner.orgId, accountId: c.accountId, actor: c.owner });
    expect(sent.error).toBeNull();
    const own = await decide(c.owner.client, c.owner.orgId, sent.data!, "approve");
    expect(own.error?.code).toBe("MLBV4");
    const hr = await decide(c.people.hr.client, c.owner.orgId, sent.data!, "approve");
    expect(hr.error?.code).toBe("42501");
    const admin_ = await decide(c.people.admin.client, c.owner.orgId, sent.data!, "approve");
    expect(admin_.error?.code).toBe("42501");
    expect(await verifiedAt(c.owner.orgId, c.accountId)).toEqual([]);
    const ops = await decide(c.people.ops.client, c.owner.orgId, sent.data!, "approve");
    expect(ops.error).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("verified");
    expect(await tsStatus(sent.data!)).toBe("verified");
    const rows = await verifiedAt(c.owner.orgId, c.accountId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ business_type: "registered", lookup_source: "bank" });
    // Not before it was approved: an invoice posted earlier keeps the old line.
    expect(await verifiedAt(c.owner.orgId, c.accountId, new Date(Date.now() - 60_000))).toEqual([]);
    // Decided once.
    const twice = await decide(
      c.people.super.client,
      c.owner.orgId,
      sent.data!,
      "reject",
      "Not ours",
    );
    expect(twice.error?.code).toBe("MLBV6");
    // Members never read it for invoices.
    const direct = await c.owner.client.rpc("bank_verification_as_of", {
      p_organisation_id: c.owner.orgId,
      p_account_id: c.accountId,
      p_at: new Date().toISOString(),
    });
    expect(direct.error).not.toBeNull();
    // Audited.
    const { rows: audit } = await db.query<{ action: string }>(
      "select action from public.audit_log where organisation_id = $1 and action like 'bank_verification.%' order by at, action desc",
      [c.owner.orgId],
    );
    expect(audit.map((r) => r.action)).toEqual([
      "bank_verification.submitted",
      "bank_verification.approved",
    ]);
  });

  it("Finance a super admin gave can't approve until an owner confirms it (MLCR8)", async () => {
    const c = await company("mlcr8");
    await db.query(
      "update public.memberships set payroll_approver_confirmed_at = null, payroll_approver_confirmed_by = null where organisation_id = $1 and user_id = $2",
      [c.owner.orgId, c.people.finance.id],
    );
    const sent = await submit({
      orgId: c.owner.orgId,
      accountId: c.accountId,
      actor: c.people.admin,
    });
    expect(sent.error).toBeNull();
    const finance = await decide(c.people.finance.client, c.owner.orgId, sent.data!, "approve");
    expect(finance.error?.code).toBe("MLCR8");
  });

  it("a reject needs a reason; then a new version may be sent; a close match needs a note", async () => {
    const c = await company("reject");
    const sent = await submit({
      orgId: c.owner.orgId,
      accountId: c.accountId,
      actor: c.people.admin,
      documentMatch: "partial",
    });
    expect(sent.error).toBeNull();
    const bare = await decide(c.owner.client, c.owner.orgId, sent.data!, "reject");
    expect(bare.error?.code).toBe("MLBV7");
    const noNote = await decide(c.owner.client, c.owner.orgId, sent.data!, "approve");
    expect(noNote.error?.code).toBe("MLBV7");
    const rejected = await decide(
      c.owner.client,
      c.owner.orgId,
      sent.data!,
      "reject",
      "Blurred copy",
    );
    expect(rejected.error).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("rejected");
    const second = await submit({
      orgId: c.owner.orgId,
      accountId: c.accountId,
      actor: c.people.admin,
    });
    expect(second.error).toBeNull();
    const { rows } = await db.query<{ version: number }>(
      "select version from public.bank_verifications where id = $1",
      [second.data!],
    );
    expect(rows[0]!.version).toBe(2);
    // Only the sender withdraws it.
    const notMine = await c.people.finance.client.rpc("withdraw_bank_verification", {
      p_organisation_id: c.owner.orgId,
      p_verification_id: second.data!,
    });
    expect(notMine.error?.code).toBe("42501");
    const mine = await c.people.admin.client.rpc("withdraw_bank_verification", {
      p_organisation_id: c.owner.orgId,
      p_verification_id: second.data!,
    });
    expect(mine.error).toBeNull();
    expect(await sqlStatus(second.data!)).toBe("withdrawn");
  });
});

describe("a changed account starts over", () => {
  it("a new account has no verification; the old one keeps its own", async () => {
    const c = await company("change");
    const sent = await submit({
      orgId: c.owner.orgId,
      accountId: c.accountId,
      actor: c.people.admin,
    });
    expect((await decide(c.owner.client, c.owner.orgId, sent.data!, "approve")).error).toBeNull();
    expect(await verifiedAt(c.owner.orgId, c.accountId)).toHaveLength(1);

    const next = await addAccount(c.owner.orgId, c.people.admin.client, "2222");
    expect(next.status).toBe("pending");
    // A pending request can't be verified yet (MLBV8).
    const early = await submit({ orgId: c.owner.orgId, accountId: next.id, actor: c.people.admin });
    expect(early.error?.code).toBe("MLBV8");
    const approved = await c.owner.client.rpc("decide_org_bank_account", {
      p_organisation_id: c.owner.orgId,
      p_id: next.id,
      p_decision: "approve",
    });
    expect(approved.error).toBeNull();
    expect(await verifiedAt(c.owner.orgId, next.id)).toEqual([]);
    expect(await verifiedAt(c.owner.orgId, c.accountId)).toHaveLength(1);
    // The approved account (on hold) can be verified before it is in use.
    const onHold = await submit({
      orgId: c.owner.orgId,
      accountId: next.id,
      actor: c.people.admin,
    });
    expect(onHold.error).toBeNull();
  });
});

describe("rows are kept as written", () => {
  it("no update, delete or truncate, the table owner included; the bucket is private", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id from public.bank_verifications where organisation_id = $1 limit 1",
      [a.owner.orgId],
    );
    const id = rows[0]!.id;
    await expect(
      db.query("update public.bank_verifications set document_name = 'X Ltd' where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLBV1" });
    await expect(
      db.query("delete from public.bank_verifications where id = $1", [id]),
    ).rejects.toMatchObject({
      code: "MLBV1",
    });
    for (const table of [
      "bank_verifications",
      "bank_verification_files",
      "bank_verification_decisions",
      "bank_verification_uploads",
    ]) {
      await expect(db.query(`truncate public.${table} cascade`)).rejects.toMatchObject({
        code: "MLTRN",
      });
      const write = await a.owner.client
        .from(table as "bank_verifications")
        .delete()
        .eq("organisation_id", a.owner.orgId);
      expect(write.error).not.toBeNull();
    }
    const { rows: bucket } = await db.query<{ public: boolean }>(
      "select public from storage.buckets where id = 'bank-verification'",
    );
    expect(bucket[0]!.public).toBe(false);
    const path = `${a.owner.orgId}/${randomUUID()}.pdf`;
    const put = await admin.storage
      .from("bank-verification")
      .upload(path, new Blob(["%PDF-1.4 test"], { type: "application/pdf" }), {
        contentType: "application/pdf",
      });
    expect(put.error).toBeNull();
    for (const who of [a.owner, a.people.admin, b.owner]) {
      const got = await who.client.storage.from("bank-verification").download(path);
      expect(got.data).toBeNull();
    }
    await admin.storage.from("bank-verification").remove([path]);
  });
});

describe("the solo path (FP.3's rules)", () => {
  async function soloCompany(label: string) {
    const owner = await createTenantUser(`bvs-${label}`, `Solo Verify ${label} Ltd`);
    const first = await addAccount(owner.orgId, owner.client, "3333");
    await db.query("update public.organisations set setup_completed_at = now() where id = $1", [
      owner.orgId,
    ]);
    await joinedDaysAgo(owner.orgId, 8);
    await passwordChosenLongAgo(owner.id);
    return { owner, accountId: first.id };
  }

  function confirm(owner: TenantUser, id: string) {
    return owner.client.rpc("confirm_bank_verification_solo", {
      p_organisation_id: owner.orgId,
      p_verification_id: id,
    });
  }

  it("an owner with nobody else to approve confirms alone: 7 days, the email, then it counts", async () => {
    const s = await soloCompany("ok");
    const status = await s.owner.client.rpc("bank_verification_solo_status", {
      p_organisation_id: s.owner.orgId,
    });
    expect(status.data).toBe("open");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    expect(sent.error).toBeNull();
    const done = await confirm(s.owner, sent.data!);
    expect(done.error).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("on_hold");
    expect(await verifiedAt(s.owner.orgId, s.accountId)).toEqual([]);

    // The email went (the server marks it, while 24 hours are left), then the hold ends.
    const due = await admin.rpc("bank_verification_solo_notices_due");
    expect((due.data ?? []).some((r) => r.decision_id === done.data!.id)).toBe(true);
    const marked = await admin.rpc("mark_bank_verification_solo_notified", {
      p_decision_id: done.data!.id,
    });
    expect(marked.data).toBe(true);
    expect(
      (await admin.rpc("mark_bank_verification_solo_notified", { p_decision_id: done.data!.id }))
        .data,
    ).toBe(false);
    await db.query("begin");
    try {
      await db.query(
        "alter table public.bank_verification_decisions disable trigger bank_verification_decisions_guard",
      );
      await db.query(
        `update public.bank_verification_decisions
         set created_at = now() - interval '8 days', hold_ends_at = now() - interval '1 day',
           notified_at = now() - interval '8 days'
         where id = $1`,
        [done.data!.id],
      );
      await db.query(
        "alter table public.bank_verification_decisions enable always trigger bank_verification_decisions_guard",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    expect(await sqlStatus(sent.data!)).toBe("verified");
    expect(await tsStatus(sent.data!)).toBe("verified");
    expect(await verifiedAt(s.owner.orgId, s.accountId)).toHaveLength(1);
  });

  it("needs a password sign-in in the last 5 minutes (MLBVB), and is closed when someone else can approve", async () => {
    const s = await soloCompany("stale");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    const { data: session } = await s.owner.client.auth.getSession();
    const sid = JSON.parse(
      Buffer.from(session.session!.access_token.split(".")[1]!, "base64url").toString("utf8"),
    ).session_id as string;
    await db.query(
      "update auth.sessions set created_at = now() - interval '10 minutes' where id = $1",
      [sid],
    );
    const stale = await confirm(s.owner, sent.data!);
    expect(stale.error?.code).toBe("MLBVB");

    const c = await company("solo-closed");
    const mine = await submit({ orgId: c.owner.orgId, accountId: c.accountId, actor: c.owner });
    const closed = await confirm(c.owner, mine.data!);
    expect(closed.error?.code).toBe("MLBVA");
    // Not one's own: the solo path confirms only the owner's own documents.
    const other = await submit({
      orgId: s.owner.orgId,
      accountId: s.accountId,
      actor: s.owner,
    });
    expect(other.error?.code).toBe("MLBV2");
  });

  it("an ops manager joining sends a hold back to waiting for them", async () => {
    const s = await soloCompany("revert");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    expect((await confirm(s.owner, sent.data!)).error).toBeNull();
    const ops = await createTestUser("bvs-revert-ops", "Ops person");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: s.owner.orgId,
          user_id: ops.id,
          role: "ops_manager",
        })
      ).error,
    ).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("pending");
    expect(await tsStatus(sent.data!)).toBe("pending");
    const approved = await decide(ops.client, s.owner.orgId, sent.data!, "approve");
    expect(approved.error).toBeNull();
    // Review fix M4: the ops manager joined today, so their approval waits 7 days for the email.
    expect(await sqlStatus(sent.data!)).toBe("on_hold");
    expect(await tsStatus(sent.data!)).toBe("on_hold");
    expect(approved.data!.hold_ends_at).not.toBeNull();
    const due = await admin.rpc("bank_verification_solo_notices_due");
    expect(
      (due.data ?? []).some(
        (r) => r.decision_id === approved.data!.id && r.decision === "approved",
      ),
    ).toBe(true);
  });

  /** Clients and billing off for a company, past the switch's own conditions. */
  async function billingOff(orgId: string) {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.organisations set billing_enabled = false where id = $1", [
      orgId,
    ]);
    await db.query("commit");
  }

  it("with billing off, Finance joining still ends the solo hold (slice 12.0 review)", async () => {
    const s = await soloCompany("off-revert");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    expect((await confirm(s.owner, sent.data!)).error).toBeNull();
    await billingOff(s.owner.orgId);
    const finance = await createTestUser("bvs-off-fin", "Finance person");
    // By the owner's own hand, as Settings > Team does it, so the trigger runs as a signed-in write.
    const invited = await s.owner.client.rpc("create_membership_invite", {
      p_organisation_id: s.owner.orgId,
      p_email: finance.email,
      p_role: "finance",
    });
    expect(invited.error).toBeNull();
    const joined = await finance.client.rpc("accept_membership_invite", { p_token: invited.data! });
    expect(joined.error).toBeNull();
    const { rows } = await db.query<{ decision: string; decided_by: string | null }>(
      `select decision, decided_by::text from public.bank_verification_decisions
       where verification_id = $1 order by created_at`,
      [sent.data!],
    );
    expect(rows).toEqual([
      { decision: "solo_approved", decided_by: s.owner.id },
      { decision: "reverted", decided_by: null },
    ]);
    expect(await sqlStatus(sent.data!)).toBe("pending");
    // The exemption is the system's row only: nobody decides, or writes such a row, while it is off.
    const decided = await decide(finance.client, s.owner.orgId, sent.data!, "approve");
    expect(decided.error?.code).toBe("MLAR1");
    for (const user of [s.owner, finance]) {
      const own = await user.client.from("bank_verification_decisions").insert({
        organisation_id: s.owner.orgId,
        verification_id: sent.data!,
        decision: "reverted",
        decided_by: null,
      } as never);
      expect(own.error).not.toBeNull();
      expect(["42501", "MLAR1"]).toContain(own.error!.code);
    }
    const count = await db.query(
      "select 1 from public.bank_verification_decisions where verification_id = $1",
      [sent.data!],
    );
    expect(count.rowCount).toBe(2);
  });

  it("with billing off, the emailed link still cancels a solo hold (slice 12.0 review)", async () => {
    const s = await soloCompany("off-cancel");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    const done = await confirm(s.owner, sent.data!);
    expect(done.error).toBeNull();
    const secret = randomBytes(32).toString("base64url");
    const hash = `\\x${createHash("sha256").update(secret).digest("hex")}`;
    await billingOff(s.owner.orgId);
    const issued = await admin.rpc("issue_bank_verification_cancel_token", {
      p_decision_id: done.data!.id,
      p_user_id: s.owner.id,
      p_token_id: randomUUID(),
      p_token_hash: hash,
    });
    expect(issued.error).toBeNull();
    const cancelled = await admin.rpc("cancel_bank_verification_by_token", {
      p_token_id: issued.data!,
      p_token_hash: hash,
    });
    expect(cancelled.error).toBeNull();
    const { rows } = await db.query<{ decision: string }>(
      `select decision from public.bank_verification_decisions
       where verification_id = $1 order by created_at desc limit 1`,
      [sent.data!],
    );
    expect(rows[0]!.decision).toMatch(/cancel/);
  });

  it("the emailed link cancels it once, signs the owner out and closes every solo path for 30 days", async () => {
    const s = await soloCompany("cancel");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    const done = await confirm(s.owner, sent.data!);
    expect(done.error).toBeNull();
    const secret = randomBytes(32).toString("base64url");
    const hash = `\\x${createHash("sha256").update(secret).digest("hex")}`;
    const issued = await admin.rpc("issue_bank_verification_cancel_token", {
      p_decision_id: done.data!.id,
      p_user_id: s.owner.id,
      p_token_id: randomUUID(),
      p_token_hash: hash,
    });
    expect(issued.error).toBeNull();
    const wrong = await admin.rpc("cancel_bank_verification_by_token", {
      p_token_id: issued.data!,
      p_token_hash: `\\x${"00".repeat(32)}`,
    });
    expect(wrong.error?.code).toBe("MLOS6");
    // FP.3's own cancel never acts on this link.
    const fp3 = await admin.rpc("cancel_solo_bank_change_by_token", {
      p_token_id: issued.data!,
      p_token_hash: hash,
    });
    expect(fp3.error).not.toBeNull();
    const used = await admin.rpc("cancel_bank_verification_by_token", {
      p_token_id: issued.data!,
      p_token_hash: hash,
    });
    expect(used.error).toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("cancelled");
    const again = await admin.rpc("cancel_bank_verification_by_token", {
      p_token_id: issued.data!,
      p_token_hash: hash,
    });
    expect(again.error?.code).toBe("MLOS6");
    const { rows: sessions } = await db.query("select 1 from auth.sessions where user_id = $1", [
      s.owner.id,
    ]);
    expect(sessions).toEqual([]);
    const { rows: blocker } = await db.query<{ b: string }>(
      "select private.solo_bank_change_blocker($1, $2) as b",
      [s.owner.orgId, s.owner.id],
    );
    expect(blocker[0]!.b).toBe("cancelled_by_link");
    const { rows: verificationBlocker } = await db.query<{ b: string }>(
      "select private.bank_verification_solo_blocker($1, $2) as b",
      [s.owner.orgId, s.owner.id],
    );
    expect(verificationBlocker[0]!.b).toBe("cancelled_by_link");
  });

  const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

  async function waitingOnLock(watch: pg.Client, text: string): Promise<boolean> {
    for (let i = 0; i < 100; i += 1) {
      await sleep(100);
      const { rows } = await watch.query<{ n: number }>(
        `select count(*)::int as n from pg_stat_activity
         where wait_event_type = 'Lock' and query ilike $1`,
        [`%${text}%`],
      );
      if (rows[0]!.n > 0) return true;
    }
    return false;
  }

  it("a confirm while an approver joins: refused when the joiner is first (re-review M-1)", async () => {
    const s = await soloCompany("race-a");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    expect(sent.error).toBeNull();
    const ops = await createTestUser("bvs-race-a-ops", "Ops person");
    const other = await pgClient();
    try {
      // The ops manager's insert: the revert trigger takes the company row lock and holds it.
      await other.query("begin");
      await other.query(
        `insert into public.memberships (organisation_id, user_id, role)
         values ($1, $2, 'ops_manager'::public.membership_role)`,
        [s.owner.orgId, ops.id],
      );
      const pending = confirm(s.owner, sent.data!).then((r) => r);
      expect(await waitingOnLock(db, "confirm_bank_verification_solo")).toBe(true);
      await other.query("commit");
      const result = await pending;
      expect(result.error?.code).toBe("MLBVA");
      expect(result.error?.message).toContain("other_approver");
    } finally {
      await other.end();
    }
    expect(await sqlStatus(sent.data!)).toBe("pending");
  });

  it("a confirm while an approver joins: reverted when the confirm is first (re-review M-1)", async () => {
    const s = await soloCompany("race-b");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    expect(sent.error).toBeNull();
    const ops = await createTestUser("bvs-race-b-ops", "Ops person");
    const other = await pgClient();
    const joiner = await pgClient();
    try {
      // A confirm in flight: it holds the company lock (as confirm_bank_verification_solo does)
      // and writes its solo approval, not yet committed.
      await other.query("begin");
      await other.query("select 1 from public.organisations where id = $1 for no key update", [
        s.owner.orgId,
      ]);
      await other.query(
        `insert into public.bank_verification_decisions
           (organisation_id, verification_id, decision, decided_by, hold_ends_at)
         values ($1, $2, 'solo_approved', $3, clock_timestamp() + interval '7 days')`,
        [s.owner.orgId, sent.data!, s.owner.id],
      );
      // The ops manager joins meanwhile: their revert trigger waits for the company row.
      const joining = joiner.query(
        `insert into public.memberships (organisation_id, user_id, role)
         values ($1, $2, 'ops_manager'::public.membership_role)`,
        [s.owner.orgId, ops.id],
      );
      expect(await waitingOnLock(db, "insert into public.memberships")).toBe(true);
      await other.query("commit");
      await joining;
    } finally {
      await other.end();
      await joiner.end();
    }
    // The trigger read the states after the confirm committed: the hold went back to waiting.
    expect(await sqlStatus(sent.data!)).toBe("pending");
    const { rows } = await db.query<{ decision: string }>(
      "select decision from public.bank_verification_decisions where verification_id = $1 order by created_at",
      [sent.data!],
    );
    expect(rows.map((r) => r.decision)).toEqual(["solo_approved", "reverted"]);
  });

  async function blocker(orgId: string, userId: string): Promise<string | null> {
    const { rows } = await db.query<{ b: string | null }>(
      "select private.bank_verification_solo_blocker($1, $2) as b",
      [orgId, userId],
    );
    return rows[0]!.b;
  }

  it("keeps every FP.3 closure (review fix M1): recent recovery, too new, a used link", async () => {
    const s = await soloCompany("m1");
    expect(await blocker(s.owner.orgId, s.owner.id)).toBeNull();
    // A password chosen from an emailed link today.
    await db.query(
      `update auth.users set raw_app_meta_data = raw_app_meta_data
         || jsonb_build_object('password_set_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [s.owner.id],
    );
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("recent_recovery");
    await passwordChosenLongAgo(s.owner.id);
    // An owner for 3 days only.
    await joinedDaysAgo(s.owner.orgId, 3);
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("too_new");
    await joinedDaysAgo(s.owner.orgId, 8);
    // FP.3's own account change cancelled by link in the last 30 days (written as the server does).
    const { rows: acct } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1 limit 1",
      [s.owner.orgId],
    );
    await db.query(
      `insert into private.solo_bank_cancel_tokens (id, organisation_id, account_id, user_id, token_hash, expires_at, used_at)
       values (gen_random_uuid(), $1, $2, $3, decode(repeat('ab', 32), 'hex'), now() + interval '1 day', now())`,
      [s.owner.orgId, acct[0]!.id, s.owner.id],
    );
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("cancelled_by_link");
  });

  it("an ops manager removed in the last 30 days closes it (review fix M2)", async () => {
    const s = await soloCompany("m2");
    const ops = await createTestUser("bvs-m2-ops", "Ops person");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: s.owner.orgId,
          user_id: ops.id,
          role: "ops_manager",
        })
      ).error,
    ).toBeNull();
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("other_approver");
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      s.owner.orgId,
      ops.id,
    ]);
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("approver_left");
    const { rows } = await db.query<{ kind: string }>(
      "select kind from private.bank_verification_approver_events where organisation_id = $1 order by at",
      [s.owner.orgId],
    );
    expect(rows.map((r) => r.kind)).toEqual(["left"]);
    await expect(
      db.query("delete from private.bank_verification_approver_events where organisation_id = $1", [
        s.owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLBV1" });
  });

  /** The owner changes the company account alone (FP.3), then sends that account's documents. */
  async function soloChangedAccount(s: { owner: TenantUser }, last4: string) {
    const changed = await addAccount(s.owner.orgId, s.owner.client, last4);
    expect(changed.status).toBe("pending");
    const solo = await s.owner.client.rpc("confirm_solo_org_bank_account", {
      p_organisation_id: s.owner.orgId,
      p_id: changed.id,
    });
    expect(solo.error).toBeNull();
    expect(solo.data![0]).toMatchObject({ status: "approved" });
    const { rows } = await db.query<{ solo_change: boolean }>(
      "select solo_change from public.organisation_bank_accounts where id = $1",
      [changed.id],
    );
    expect(rows[0]!.solo_change).toBe(true);
    const sent = await submit({ orgId: s.owner.orgId, accountId: changed.id, actor: s.owner });
    expect(sent.error).toBeNull();
    return { accountId: changed.id, verificationId: sent.data! };
  }

  it("an account changed alone (FP.3) may be verified alone, on the hold with its cancel link (owner, 12 Dec 2026, supersedes M3)", async () => {
    const s = await soloCompany("m3");
    const { verificationId } = await soloChangedAccount(s, "4444");
    const done = await confirm(s.owner, verificationId);
    expect(done.error).toBeNull();
    expect(done.data).toMatchObject({ decision: "solo_approved", decided_by: s.owner.id });
    // The 7-day hold still applies: not verified yet.
    const holdDays =
      (new Date(done.data!.hold_ends_at!).getTime() - new Date(done.data!.created_at).getTime()) /
      86_400_000;
    expect(holdDays).toBeGreaterThan(6.99);
    expect(holdDays).toBeLessThan(7.01);
    expect(await sqlStatus(verificationId)).toBe("on_hold");
    expect(await tsStatus(verificationId)).toBe("on_hold");
    // The email with the cancel link is still due, and the link still cancels it.
    const due = await admin.rpc("bank_verification_solo_notices_due");
    expect((due.data ?? []).some((r) => r.decision_id === done.data!.id)).toBe(true);
    const secret = randomBytes(32).toString("base64url");
    const hash = `\\x${createHash("sha256").update(secret).digest("hex")}`;
    const issued = await admin.rpc("issue_bank_verification_cancel_token", {
      p_decision_id: done.data!.id,
      p_user_id: s.owner.id,
      p_token_id: randomUUID(),
      p_token_hash: hash,
    });
    expect(issued.error).toBeNull();
    const used = await admin.rpc("cancel_bank_verification_by_token", {
      p_token_id: issued.data!,
      p_token_hash: hash,
    });
    expect(used.error).toBeNull();
    expect(await sqlStatus(verificationId)).toBe("cancelled");
    expect(await blocker(s.owner.orgId, s.owner.id)).toBe("cancelled_by_link");
  });

  it("on a solo-changed account every other closure still refuses (MLBVA, MLBVB)", async () => {
    const refusedWith = async (owner: TenantUser, id: string, reason: string) => {
      const result = await confirm(owner, id);
      expect(result.error?.code).toBe("MLBVA");
      expect(result.error?.message).toContain(`(${reason})`);
    };

    // One company: too new, an email change, a recent recovery, a used cancel link.
    const a = await soloCompany("m3-closures");
    const va = await soloChangedAccount(a, "5555");
    await joinedDaysAgo(a.owner.orgId, 3);
    await refusedWith(a.owner, va.verificationId, "too_new");
    await joinedDaysAgo(a.owner.orgId, 8);
    await db.query("update auth.users set email_change_sent_at = now() where id = $1", [
      a.owner.id,
    ]);
    await refusedWith(a.owner, va.verificationId, "email_changed");
    await db.query("update auth.users set email_change_sent_at = null where id = $1", [a.owner.id]);
    await db.query(
      `update auth.users set raw_app_meta_data = raw_app_meta_data
         || jsonb_build_object('password_set_at', to_char(now() at time zone 'utc', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [a.owner.id],
    );
    await refusedWith(a.owner, va.verificationId, "recent_recovery");
    await passwordChosenLongAgo(a.owner.id);
    // With every closure cleared, the fresh password is still required (MLBVB).
    const { data: session } = await a.owner.client.auth.getSession();
    const sid = JSON.parse(
      Buffer.from(session.session!.access_token.split(".")[1]!, "base64url").toString("utf8"),
    ).session_id as string;
    const { rows: was } = await db.query<{ created_at: Date }>(
      "select created_at from auth.sessions where id = $1",
      [sid],
    );
    await db.query(
      "update auth.sessions set created_at = now() - interval '10 minutes' where id = $1",
      [sid],
    );
    expect((await confirm(a.owner, va.verificationId)).error?.code).toBe("MLBVB");
    await db.query("update auth.sessions set created_at = $2 where id = $1", [
      sid,
      was[0]!.created_at,
    ]);
    await db.query(
      `insert into private.solo_bank_cancel_tokens (id, organisation_id, account_id, user_id, token_hash, expires_at, used_at)
       values (gen_random_uuid(), $1, $2, $3, decode(repeat('cd', 32), 'hex'), now() + interval '1 day', now())`,
      [a.owner.orgId, va.accountId, a.owner.id],
    );
    await refusedWith(a.owner, va.verificationId, "cancelled_by_link");
    expect(await sqlStatus(va.verificationId)).toBe("pending");

    // Another company: someone else could approve, then an approver left in the last 30 days.
    const b = await soloCompany("m3-approvers");
    const vb = await soloChangedAccount(b, "6666");
    const ops = await createTestUser("bvs-m3-ops", "Ops person");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: b.owner.orgId,
          user_id: ops.id,
          role: "ops_manager",
        })
      ).error,
    ).toBeNull();
    await refusedWith(b.owner, vb.verificationId, "other_approver");
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      b.owner.orgId,
      ops.id,
    ]);
    await refusedWith(b.owner, vb.verificationId, "approver_left");
    expect(await sqlStatus(vb.verificationId)).toBe("pending");
  });

  it("a cancel link of a verification is never read or used by FP.3's own functions (review fix L4)", async () => {
    const s = await soloCompany("l4");
    const sent = await submit({ orgId: s.owner.orgId, accountId: s.accountId, actor: s.owner });
    const done = await confirm(s.owner, sent.data!);
    expect(done.error).toBeNull();
    const issued = await admin.rpc("issue_bank_verification_cancel_token", {
      p_decision_id: done.data!.id,
      p_user_id: s.owner.id,
      p_token_id: randomUUID(),
      p_token_hash: `\\x${"cd".repeat(32)}`,
    });
    expect(issued.error).toBeNull();
    const fp3 = await admin.rpc("solo_bank_cancel_token_lookup", { p_token_id: issued.data! });
    expect(fp3.data ?? []).toEqual([]);
    const own = await admin.rpc("bank_verification_cancel_token_lookup", {
      p_token_id: issued.data!,
    });
    expect(own.data).toHaveLength(1);
  });
});

describe("review fixes M4, L1 and L3", () => {
  it("a sender who joined less than 7 days ago gets the 7-day hold; a long-standing pair doesn't", async () => {
    const c = await company("m4");
    const fresh = await createTestUser("bv-m4-new", "New admin");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: c.owner.orgId,
          user_id: fresh.id,
          role: "admin",
        })
      ).error,
    ).toBeNull();
    const sent = await submit({ orgId: c.owner.orgId, accountId: c.accountId, actor: fresh });
    expect(sent.error).toBeNull();
    const approved = await decide(c.people.ops.client, c.owner.orgId, sent.data!, "approve");
    expect(approved.error).toBeNull();
    expect(approved.data!.hold_ends_at).not.toBeNull();
    expect(await sqlStatus(sent.data!)).toBe("on_hold");
    // Held until the email went and the 7 days passed; a member who gained the ops manager pack
    // today is new too (the event table).
    const other = await company("m4b");
    await db.query(
      "update public.memberships set role = 'ops_manager' where organisation_id = $1 and user_id = $2",
      [other.owner.orgId, other.people.hr.id],
    );
    const { rows } = await db.query<{ kind: string }>(
      "select kind from private.bank_verification_approver_events where organisation_id = $1 and user_id = $2",
      [other.owner.orgId, other.people.hr.id],
    );
    expect(rows.map((r) => r.kind)).toEqual(["gained"]);
    const sent2 = await submit({
      orgId: other.owner.orgId,
      accountId: other.accountId,
      actor: other.people.admin,
    });
    const byNewOps = await decide(
      other.people.hr.client,
      other.owner.orgId,
      sent2.data!,
      "approve",
    );
    expect(byNewOps.error).toBeNull();
    expect(byNewOps.data!.hold_ends_at).not.toBeNull();
    // A long-standing pair: verified at once.
    const plain = await company("m4c");
    const sent3 = await submit({
      orgId: plain.owner.orgId,
      accountId: plain.accountId,
      actor: plain.people.admin,
    });
    const at = await decide(plain.people.ops.client, plain.owner.orgId, sent3.data!, "approve");
    expect(at.data!.hold_ends_at).toBeNull();
    expect(await sqlStatus(sent3.data!)).toBe("verified");
  });

  it("documents open only for approvers and the sender; admins see the status (L1)", async () => {
    const c = await company("l1");
    const byOps = await submit({
      orgId: c.owner.orgId,
      accountId: c.accountId,
      actor: c.people.ops,
    });
    expect(byOps.error).toBeNull();
    const files = (who: TestUser) =>
      who.client
        .from("bank_verification_files")
        .select("id, file_name")
        .eq("verification_id", byOps.data!);
    expect((await files(c.people.admin)).data).toEqual([]);
    expect((await files(c.people.ops)).data).toHaveLength(1);
    expect((await files(c.people.super)).data).toHaveLength(1);
    expect(
      (await c.people.admin.client.from("bank_verifications").select("id").eq("id", byOps.data!))
        .data,
    ).toHaveLength(1);
    // Finance an owner hasn't confirmed reads no documents.
    await db.query(
      "update public.memberships set payroll_approver_confirmed_at = null where organisation_id = $1 and user_id = $2",
      [c.owner.orgId, c.people.finance.id],
    );
    expect((await files(c.people.finance)).data).toEqual([]);
    // L2: a file name holding a personal number is refused.
    const withdrawn = await c.people.ops.client.rpc("withdraw_bank_verification", {
      p_organisation_id: c.owner.orgId,
      p_verification_id: byOps.data!,
    });
    expect(withdrawn.error).toBeNull();
    const fileId = await upload(c.people.admin.client, c.owner.orgId);
    const named = await admin.rpc("record_bank_verification", {
      p_actor: c.people.admin.id,
      p_organisation_id: c.owner.orgId,
      p_account_id: c.accountId,
      p_business_type: "registered",
      p_document_name: "Verify Test Ltd",
      p_note: null as unknown as string,
      p_lookup_status: "not_available",
      p_lookup_source: null as unknown as string,
      p_lookup_account_name: null as unknown as string,
      p_document_match: "match",
      p_company_match: null as unknown as string,
      p_document_company_match: null as unknown as string,
      p_files: [
        {
          id: fileId,
          kind: "registration_certificate",
          file_ext: "pdf",
          file_name: "nin-12345678901.pdf",
          size_bytes: 10,
          sha256: "0".repeat(64),
        },
      ],
    });
    expect(named.error?.code).toBe("MLBVC");
  });

  it("the dry run refuses before a lookup is spent (L3)", async () => {
    const c = await company("l3");
    const pending = await addAccount(c.owner.orgId, c.people.admin.client, "5555");
    const early = await c.people.admin.client.rpc("bank_verification_send_check", {
      p_organisation_id: c.owner.orgId,
      p_account_id: pending.id,
    });
    expect(early.error?.code).toBe("MLBV8");
    const ok = await c.people.admin.client.rpc("bank_verification_send_check", {
      p_organisation_id: c.owner.orgId,
      p_account_id: c.accountId,
    });
    expect(ok.error).toBeNull();
    expect(
      (await submit({ orgId: c.owner.orgId, accountId: c.accountId, actor: c.people.admin })).error,
    ).toBeNull();
    const again = await c.people.admin.client.rpc("bank_verification_send_check", {
      p_organisation_id: c.owner.orgId,
      p_account_id: c.accountId,
    });
    expect(again.error?.code).toBe("MLBV2");
    const hr = await c.people.hr.client.rpc("bank_verification_send_check", {
      p_organisation_id: c.owner.orgId,
      p_account_id: c.accountId,
    });
    expect(hr.error?.code).toBe("42501");
    // An ops manager's name check now counts against the lookup limits (company_bank).
    const { error } = await admin.rpc("begin_bank_account_lookup", {
      p_organisation_id: c.owner.orgId,
      p_user_id: c.people.ops.id,
      p_purpose: "company_bank",
      p_worker_id: null as unknown as string,
      p_bank_code: "058",
      p_bank_account_digest: "a".repeat(64),
      p_bank_account_last4: "1111",
    });
    expect(error).toBeNull();
  });
});
