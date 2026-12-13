/**
 * Slice 9.7 (docs/PHASE_9.md "What 9.7 built"), against the real database (migration
 * 20261212180000_worker_lira_tools, on 9.6's 20261212170000_worker_lira_settings):
 * - my_payslip_explain: the signed-in worker's own released payslip only, with its stored steps;
 *   another worker's payslip, a manager and an unknown id are refused (42501).
 * - The `me.*` reads run with the worker's own client: a worker id from anywhere but the session
 *   never widens what they read (the payslip read and the inbox count, with another worker's id).
 * - A worker's cards (lira_worker_card_issue / lira_worker_card_take): the secret key only; issued
 *   and taken only while worker Lira is allowed for that worker (the owner's switch, the gate, the
 *   notice read, their own switch on; MLLC4 otherwise); taken once (MLLC3), by the same worker
 *   (MLLC1); never taken as a manager's or a supervisor's card, nor theirs as a worker's (MLLC1).
 * The gate is opened only inside this file, as the approval migrations will, and restored after.
 */
import { createHash, randomBytes } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { readMyInboxCount, readMyPayslipExplain } from "@/server/lira/worker/reads";

import { addPayrollWorker } from "./helpers/payroll";
import { approveRun, releaseRun, submitRunFor } from "./helpers/payslips";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const secret = () => randomBytes(32).toString("base64url");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let knownDef = "";
let latestDef = "";

interface Login {
  workerId: string;
  userId: string;
  client: Client;
}

let a: Login;
let b: Login;
let slipA = "";
let slipB = "";

async function loginFor(workerId: string): Promise<Login> {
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
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  return { workerId, userId: login.data.user!.id, client };
}

async function openGate() {
  await db.query(`create or replace function private.legal_document_known(p_document text, p_version text)
    returns boolean language sql immutable set search_path = '' as $$
      select p_version !~ '^0\\.' and (p_document, p_version) in (values ('worker_privacy', '1.0'))
    $$`);
  // Review L5: the latest approved version, as the approval migration will restate it.
  await db.query(`create or replace function private.worker_privacy_latest_version()
    returns text language sql immutable set search_path = '' as $$ select '1.0'::text $$`);
  await db.query(
    "insert into private.settings (key, value) values ('lira_transfer_scc', 'confirmed') on conflict (key) do update set value = excluded.value",
  );
}

const issue = (client: Client, userId: string, rpc = "lira_worker_card_issue") =>
  client.rpc(rpc as "lira_worker_card_issue", {
    p_organisation_id: owner.orgId,
    p_user_id: userId,
    p_capability: "me.request_leave",
    p_input: { leaveTypeId: "00000000-0000-4000-8000-000000000001" },
    p_input_sha256: sha("input"),
    p_token_sha256: sha(`token-${userId}`),
  });

const take = (cardId: string, userId: string, rpc = "lira_worker_card_take") =>
  admin.rpc(rpc as "lira_worker_card_take", {
    p_card_id: cardId,
    p_organisation_id: owner.orgId,
    p_user_id: userId,
    p_token_sha256: sha(`token-${userId}`),
    p_arm_sha256: sha(secret()),
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ def: string }>(
    "select pg_get_functiondef('private.legal_document_known(text, text)'::regprocedure) as def",
  );
  knownDef = rows[0]!.def;
  latestDef = (
    await db.query<{ def: string }>(
      "select pg_get_functiondef('private.worker_privacy_latest_version()'::regprocedure) as def",
    )
  ).rows[0]!.def;
  owner = await createTenantUser("wlt-owner", "Worker Lira Tools Co");
  other = await createTenantUser("wlt-other", "Other Worker Lira Tools Co");
  // Slice AP.3 review M1: worker Lira needs the company's own Lira switch on.
  await db.query("update public.organisations set lira_enabled = true where id = any($1::uuid[])", [
    [owner.orgId, other.orgId],
  ]);
  hr = await createTestUser("wlt-hr");
  const finance = await createTestUser("wlt-fin");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
  ] as const) {
    expect(
      (await insertMembership(admin, { organisation_id: owner.orgId, user_id: user.id, role }))
        .error,
    ).toBeNull();
  }
  const pa = await addPayrollWorker(admin, owner.orgId, { first_name: "Tolu" });
  const pb = await addPayrollWorker(admin, owner.orgId, { first_name: "Other" });
  const runA = await submitRunFor(admin, owner, pa, "2026-09-20");
  await approveRun(admin, owner.orgId, runA, finance);
  await releaseRun(admin, owner, runA, finance);
  const runB = await submitRunFor(admin, owner, pb, "2026-08-20");
  await approveRun(admin, owner.orgId, runB, finance);
  await releaseRun(admin, owner, runB, finance);
  const slips = await db.query<{ id: string; worker_id: string }>(
    "select id::text, worker_id::text from public.payslips where run_id = any ($1::uuid[])",
    [[runA, runB]],
  );
  slipA = slips.rows.find((r) => r.worker_id === pa.workerId)!.id;
  slipB = slips.rows.find((r) => r.worker_id === pb.workerId)!.id;
  a = await loginFor(pa.workerId);
  b = await loginFor(pb.workerId);

  await openGate();
  const on = await owner.client.rpc("set_worker_lira", {
    p_organisation_id: owner.orgId,
    p_enabled: true,
    p_daily_cap: 100,
    p_privacy_version: "1.0",
  });
  expect(on.error).toBeNull();
  for (const w of [a, b]) {
    const read = await w.client.rpc("record_worker_lira_choice", {
      p_organisation_id: owner.orgId,
      p_kind: "notice_read",
      p_notice_version: "1.0",
    });
    expect(read.error).toBeNull();
  }
}, 180_000);

afterAll(async () => {
  if (knownDef) await db.query(knownDef);
  if (latestDef) await db.query(latestDef);
  await db.query("delete from private.settings where key = 'lira_transfer_scc'");
  await db.end();
});

describe("my_payslip_explain", () => {
  it("gives the worker their own released payslip's stored steps", async () => {
    const { data, error } = await a.client.rpc("my_payslip_explain", {
      p_organisation_id: owner.orgId,
      p_payslip_id: slipA,
    });
    expect(error).toBeNull();
    const out = data as { steps: { label: unknown; value_kobo: unknown }[]; period_start: string };
    expect(out.period_start).toBe("2026-09-20");
    expect(Array.isArray(out.steps)).toBe(true);
    // Only the step's own fields: no names, nothing personal.
    for (const s of out.steps) {
      expect(Object.keys(s).sort()).toEqual(["formula", "inputs", "label", "step", "value_kobo"]);
    }
  });

  it("refuses another worker's payslip, a manager and an unknown id", async () => {
    for (const [client, id] of [
      [a.client, slipB],
      [b.client, slipA],
      [hr.client, slipA],
      [other.client, slipA],
      [a.client, "00000000-0000-4000-8000-000000000999"],
    ] as const) {
      const { error } = await client.rpc("my_payslip_explain", {
        p_organisation_id: owner.orgId,
        p_payslip_id: id,
      });
      expect(error?.code).toBe("42501");
    }
  });
});

describe("the me.* reads", () => {
  it("read the session's own record, whatever worker id they are handed", async () => {
    const mine = await readMyPayslipExplain(
      { supabase: a.client, organisationId: owner.orgId, workerId: b.workerId },
      {},
    );
    expect(mine).toMatchObject({ found: true });
    expect(JSON.stringify(mine)).not.toMatch(/last4|bank|rsa|pfa/i);
    // B's inbox is not A's to count: row-level security returns nothing.
    await admin.from("inbox_items").insert({
      organisation_id: owner.orgId,
      worker_id: b.workerId,
      kind: "general",
      title: "For B",
      body: "Only B reads this.",
    });
    expect(
      await readMyInboxCount({
        supabase: a.client,
        organisationId: owner.orgId,
        workerId: b.workerId,
      }),
    ).toEqual({ unread: 0 });
    const own = await readMyInboxCount({
      supabase: b.client,
      organisationId: owner.orgId,
      workerId: b.workerId,
    });
    expect((own as { unread: number }).unread).toBeGreaterThanOrEqual(1);
  });
});

describe("a worker's cards", () => {
  it("are issued and taken by the secret key only", async () => {
    expect((await issue(a.client, a.userId)).error).not.toBeNull();
    const issued = await issue(admin, a.userId);
    expect(issued.error).toBeNull();
    const asUser = await a.client.rpc("lira_worker_card_take", {
      p_card_id: issued.data!,
      p_organisation_id: owner.orgId,
      p_user_id: a.userId,
      p_token_sha256: sha(`token-${a.userId}`),
      p_arm_sha256: sha(secret()),
    });
    expect(asUser.error).not.toBeNull();
  });

  it("are taken once, by the same worker, and never as another audience's card", async () => {
    const id = (await issue(admin, a.userId)).data!;
    expect((await take(id, b.userId)).error?.code).toBe("MLLC1");
    expect((await take(id, a.userId, "lira_supervisor_card_take")).error?.code).toBe("MLLC1");
    expect((await take(id, a.userId, "lira_card_take")).error?.code).toBe("MLLC1");
    const taken = await take(id, a.userId);
    expect(taken.error).toBeNull();
    expect(taken.data).toMatchObject({ capability: "me.request_leave" });
    expect((await take(id, a.userId)).error?.code).toBe("MLLC3");
  });

  it("stop when the worker switches Lira off or the owner does", async () => {
    const id = (await issue(admin, b.userId)).data!;
    const off = await b.client.rpc("record_worker_lira_choice", {
      p_organisation_id: owner.orgId,
      p_kind: "off",
      p_notice_version: null as unknown as string,
    });
    expect(off.error).toBeNull();
    expect((await take(id, b.userId)).error?.code).toBe("MLLC4");
    expect((await issue(admin, b.userId)).error?.code).toBe("MLLC4");
    await b.client.rpc("record_worker_lira_choice", {
      p_organisation_id: owner.orgId,
      p_kind: "on",
      p_notice_version: null as unknown as string,
    });
    expect((await issue(admin, b.userId)).error).toBeNull();

    const switchOff = await owner.client.rpc("set_worker_lira", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
      p_daily_cap: null as unknown as number,
      p_privacy_version: "1.0",
    });
    expect(switchOff.error).toBeNull();
    expect((await issue(admin, a.userId)).error?.code).toBe("MLLC4");
    await owner.client.rpc("set_worker_lira", {
      p_organisation_id: owner.orgId,
      p_enabled: true,
      p_daily_cap: null as unknown as number,
      p_privacy_version: "1.0",
    });
  });

  it("are refused for a manager login and another company's user", async () => {
    expect((await issue(admin, hr.id)).error?.code).toBe("MLLC4");
    expect((await issue(admin, other.id)).error?.code).toBe("MLLC4");
  });
});
