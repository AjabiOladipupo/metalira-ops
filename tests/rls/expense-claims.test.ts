/**
 * Slice 3.2, expense claims, against the real database (docs/PHASE_12_WAVE_3.md "3.2"):
 * - off until the company switches it on; only an owner or super admin switches it;
 * - the claimant's own record only, sent by the server after the photo arrives;
 * - the line manager, then above the limit a second person (Finance); never one's own claim, also a
 *   manager linked to their own record; never the same person twice; two answers at once;
 * - the same receipt once; claims and answers are never edited;
 * - an approved claim is a cost, rebilled only through the existing rules; cancelling reverses it;
 * - another company and other roles see nothing.
 */
import { randomBytes, randomUUID } from "node:crypto";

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
const staff = {} as Record<"lineManager" | "finance" | "hr" | "admin" | "otherManager", TestUser>;
const people = {} as Record<"musa" | "chidi", string>;
const logins = {} as Record<"musa" | "chidi", { client: Client; userId: string }>;
let counter = 0;
let site: string;

async function addWorker(org: string, fields: Record<string, unknown> = {}) {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `EX-${String(counter).padStart(5, "0")}`,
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
  const email = `rls-ex-${randomUUID()}@example.test`;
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

async function member(role: string) {
  const user = await createTestUser(`ex-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role: role as never,
  });
  expect(error).toBeNull();
  return user;
}

const sha = () => randomBytes(32).toString("hex");

/** The photo as the server leaves it in the bucket, then the claim. */
async function send(
  actor: string,
  amountKobo: string,
  x: { sha?: string; on?: string; note?: string; site?: string; replaces?: string } = {},
) {
  const receipt = randomUUID();
  await db.query(
    `insert into storage.objects (bucket_id, name, metadata)
     values ('expense-receipts', $1, '{"size": 100, "mimetype": "image/jpeg"}'::jsonb)`,
    [`${owner.orgId}/${receipt}.jpg`],
  );
  return admin.rpc("submit_expense_claim", {
    p_actor: actor,
    p_organisation_id: owner.orgId,
    p_category: "transport",
    p_amount_kobo: amountKobo,
    p_spent_on: x.on ?? today,
    p_note: x.note ?? "Bus to the Apapa site",
    p_receipt_id: receipt,
    p_mime_type: "image/jpeg",
    p_size_bytes: 100,
    p_sha256: x.sha ?? sha(),
    p_site_id: x.site,
    p_replaces_id: x.replaces,
  });
}

async function claim(
  who: "musa" | "chidi",
  amountKobo = "450000",
  x: Parameters<typeof send>[2] = {},
) {
  const sent = await send(logins[who].userId, amountKobo, x);
  expect(sent.error).toBeNull();
  return (sent.data as { id: string }).id;
}

const decide = (
  client: Client,
  id: string,
  step: "manager" | "finance",
  approve = true,
  x: { reason?: string; tag?: string; tagId?: string; rebill?: boolean } = {},
) =>
  client.rpc("decide_expense_claim", {
    p_organisation_id: owner.orgId,
    p_claim_id: id,
    p_step: step,
    p_approve: approve,
    p_reason: x.reason,
    p_tag_kind: x.tag,
    p_tag_id: x.tagId,
    p_rebillable: x.rebill,
    p_business: true,
  });

const code = async (p: PromiseLike<{ error: { code: string } | null }>) => (await p).error?.code;

async function status(id: string) {
  const { data, error } = await owner.client.rpc("expense_claims_list", {
    p_organisation_id: owner.orgId,
    p_claim_id: id,
  });
  expect(error).toBeNull();
  return (data as { rows: { status: string; can: string | null }[] }).rows[0]!;
}

async function costs(id: string) {
  const { rows } = await db.query<{ amount_kobo: string; tag_kind: string; rebillable: boolean }>(
    `select e.amount_kobo, e.tag_kind, e.rebillable from public.cost_entries e
     where e.id in (select cost_entry_id from public.expense_claim_decisions where claim_id = $1)
        or e.reverses_id in (select cost_entry_id from public.expense_claim_decisions where claim_id = $1)
     order by e.created_at, e.amount_kobo desc`,
    [id],
  );
  return rows.map((r) => [Number(r.amount_kobo), r.tag_kind, r.rebillable]);
}

const settings = (client: Client, enabled: boolean, limit = 5_000_000) =>
  client.rpc("set_expense_settings", {
    p_organisation_id: owner.orgId,
    p_enabled: enabled,
    p_finance_limit_kobo: limit,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ex-owner", "Expense Guards");
  other = await createTenantUser("ex-other", "Other Guards");
  for (const [key, role] of [
    ["lineManager", "line_manager"],
    ["otherManager", "line_manager"],
    ["finance", "finance"],
    ["hr", "hr"],
    ["admin", "admin"],
  ] as const) {
    staff[key] = await member(role);
  }
  await db.query(
    "update public.memberships set payroll_approver_confirmed_at = now() where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.finance.id],
  );
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.lineManager.id],
  );
  for (const key of ["musa", "chidi"] as const) {
    people[key] = await addWorker(owner.orgId, { line_manager_membership_id: rows[0]!.id });
    logins[key] = await workerLogin(owner.orgId, people[key]);
  }
  const { data: made, error } = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, name: "Ikeja office", kind: "office" })
    .select("id")
    .single();
  expect(error).toBeNull();
  site = made!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("the switch", () => {
  it("is off until an owner turns it on, and nobody else can", async () => {
    expect(await code(send(logins.musa.userId, "450000"))).toBe("MLEX2");
    for (const user of [staff.finance, staff.hr, staff.admin, staff.lineManager]) {
      expect(await code(settings(user.client, true))).toBe("42501");
    }
    expect(await code(settings(other.client, true))).toBe("42501");
    expect(await code(settings(owner.client, true))).toBeUndefined();
    const state = await logins.musa.client.rpc("expense_state", { p_organisation_id: owner.orgId });
    expect(state.data).toMatchObject({
      enabled: true,
      finance_limit_kobo: 5_000_000,
      worker_id: people.musa,
    });
  });

  it("only the server records a claim, for the actor's own record", async () => {
    const direct = await logins.musa.client.rpc("submit_expense_claim", {
      p_actor: logins.chidi.userId,
      p_organisation_id: owner.orgId,
      p_category: "meals",
      p_amount_kobo: "100",
      p_spent_on: today,
      p_note: "Lunch",
      p_receipt_id: randomUUID(),
      p_mime_type: "image/jpeg",
      p_size_bytes: 1,
      p_sha256: sha(),
    });
    expect(direct.error).not.toBeNull();
    // A manager with no employee record has nothing to claim for.
    expect(await code(send(staff.hr.id, "450000"))).toBe("MLEX3");
  });

  it("refuses a future date, a silly amount, personal numbers and another's site", async () => {
    expect(await code(send(logins.musa.userId, "450000", { on: addDays(today, 1) }))).toBe("MLEX5");
    expect(await code(send(logins.musa.userId, "0"))).toBe("MLEX5");
    expect(await code(send(logins.musa.userId, "100", { note: "BVN 22212345678" }))).toBe("22023");
    expect(await code(send(logins.musa.userId, "100", { site }))).toBe("MLEXA");
  });
});

describe("approval", () => {
  it("the line manager approves a small claim, and it becomes a cost once", async () => {
    const id = await claim("musa");
    expect(await code(decide(staff.otherManager.client, id, "manager"))).toBe("42501");
    expect(await code(decide(staff.finance.client, id, "manager"))).toBe("42501");
    expect(await code(decide(staff.hr.client, id, "manager"))).toBe("42501");
    expect(await code(decide(logins.musa.client, id, "manager"))).toBe("42501");
    expect(await code(decide(logins.chidi.client, id, "manager"))).toBe("42501");
    expect(await code(decide(other.client, id, "manager"))).toBeDefined();
    const [a, b] = await Promise.all([
      decide(staff.lineManager.client, id, "manager"),
      decide(owner.client, id, "manager"),
    ]);
    expect([a.error?.code, b.error?.code].filter(Boolean)).toEqual(["MLEX6"]);
    expect((await status(id)).status).toBe("approved");
    expect(await costs(id)).toEqual([[450000, "overhead", false]]);
    const inbox = await db.query(
      "select title, body from public.inbox_items where worker_id = $1 and kind = 'expense_claim'",
      [people.musa],
    );
    expect(inbox.rows[0]).toEqual({
      title: "Your expense claim was approved",
      body: "Open Expenses to see it.",
    });
  });

  it("a large claim needs a second, different person", async () => {
    const id = await claim("musa", "5000001");
    expect(await code(decide(staff.finance.client, id, "finance"))).toBe("MLEX6");
    expect(await code(decide(owner.client, id, "manager"))).toBeUndefined();
    expect((await status(id)).status).toBe("waiting_finance");
    expect(await costs(id)).toEqual([]);
    expect(await code(decide(owner.client, id, "finance"))).toBe("MLEX8");
    expect(await code(decide(staff.lineManager.client, id, "finance"))).toBe("42501");
    expect(await code(decide(staff.hr.client, id, "finance"))).toBe("42501");
    expect(await code(decide(staff.finance.client, id, "finance"))).toBeUndefined();
    expect((await status(id)).status).toBe("approved");
  });

  it("unconfirmed Finance can't finish one", async () => {
    const id = await claim("musa", "6000000");
    await decide(staff.lineManager.client, id, "manager");
    const set = (at: string) =>
      db.query(
        `update public.memberships set payroll_approver_confirmed_at = ${at} where organisation_id = $1 and user_id = $2`,
        [owner.orgId, staff.finance.id],
      );
    await set("null");
    expect(await code(decide(staff.finance.client, id, "finance"))).toBe("42501");
    await set("now()");
    expect(await code(decide(staff.finance.client, id, "finance", false))).toBe("22023");
    expect(
      await code(decide(staff.finance.client, id, "finance", false, { reason: "Not work travel" })),
    ).toBeUndefined();
    expect((await status(id)).status).toBe("rejected");
    expect(await costs(id)).toEqual([]);
  });

  it("nobody approves their own, also a manager linked to their record", async () => {
    // Finance has an employee record with the same email: their own claim.
    const worker = await addWorker(owner.orgId, { email: staff.finance.email });
    const login = await workerLogin(owner.orgId, worker);
    const sent = await send(login.userId, "6000000");
    expect(sent.error).toBeNull();
    const id = (sent.data as { id: string }).id;
    await decide(owner.client, id, "manager");
    expect(await code(decide(staff.finance.client, id, "finance"))).toBe("MLEX7");

    // The line manager as their own claimant, by the record's email.
    const lm = await addWorker(owner.orgId, { email: staff.lineManager.email });
    const lmLogin = await workerLogin(owner.orgId, lm);
    const second = await send(lmLogin.userId, "100");
    const lmClaim = (second.data as { id: string }).id;
    await db.query(
      `update public.workers set line_manager_membership_id =
         (select id from public.memberships where organisation_id = $2 and user_id = $3) where id = $1`,
      [lm, owner.orgId, staff.lineManager.id],
    );
    expect(await code(decide(staff.lineManager.client, lmClaim, "manager"))).toBe("MLEX7");
  });

  it("needs the approver's confirmation, which is kept", async () => {
    const id = await claim("musa");
    const unticked = await staff.lineManager.client.rpc("decide_expense_claim", {
      p_organisation_id: owner.orgId,
      p_claim_id: id,
      p_step: "manager",
      p_approve: true,
    });
    expect(unticked.error?.code).toBe("MLEXE");
    expect(await code(decide(staff.lineManager.client, id, "manager"))).toBeUndefined();
    const { rows } = await db.query(
      "select business_confirmed from public.expense_claim_decisions where claim_id = $1",
      [id],
    );
    expect(rows).toEqual([{ business_confirmed: true }]);
  });

  it("never through Lira", async () => {
    const id = await claim("musa");
    await expect(
      db.query(
        `select set_config('metalira.audit_channel', 'lira', false);
         select private.decide_expense_claim('${owner.orgId}', '${id}', 'manager', true)`,
      ),
    ).rejects.toMatchObject({ code: "MLEX0" });
    await db.query("select set_config('metalira.audit_channel', '', false)");
  });
});

describe("the receipt and the record", () => {
  it("claims one photo once, and again only after the first is closed", async () => {
    const photo = sha();
    const id = await claim("musa", "200000", { sha: photo });
    expect(await code(send(logins.musa.userId, "200000", { sha: photo }))).toBe("MLEX4");
    expect(await code(send(logins.chidi.userId, "300000", { sha: photo }))).toBe("MLEX4");
    const withdraw = (client: Client) =>
      client.rpc("withdraw_expense_claim", { p_organisation_id: owner.orgId, p_claim_id: id });
    expect(await code(withdraw(logins.chidi.client))).toBe("P0002");
    expect(await code(withdraw(owner.client))).toBe("P0002");
    expect(await code(withdraw(logins.musa.client))).toBeUndefined();
    expect(await code(withdraw(logins.musa.client))).toBe("MLEX6");
    expect(
      await code(send(logins.musa.userId, "200000", { sha: photo, replaces: id })),
    ).toBeUndefined();
  });

  it("two sends of one photo at once make one claim", async () => {
    const photo = sha();
    const results = await Promise.all([
      send(logins.musa.userId, "1000", { sha: photo }),
      send(logins.musa.userId, "1000", { sha: photo }),
    ]);
    expect(results.filter((r) => !r.error)).toHaveLength(1);
  });

  it("is never edited or deleted, even by the database owner", async () => {
    for (const table of [
      "expense_settings",
      "expense_receipts",
      "expense_claims",
      "expense_claim_decisions",
    ]) {
      await expect(db.query(`update public.${table} set created_at = now()`)).rejects.toMatchObject(
        { code: "MLEX1" },
      );
      await expect(db.query(`delete from public.${table}`)).rejects.toMatchObject({
        code: "MLEX1",
      });
      await expect(db.query(`truncate public.${table} cascade`)).rejects.toBeTruthy();
    }
  });

  it("is read by the claimant and those who decide, not by others", async () => {
    const id = await claim("musa");
    const path = (client: Client) =>
      client.rpc("expense_receipt_path", { p_organisation_id: owner.orgId, p_claim_id: id });
    for (const client of [logins.musa.client, staff.lineManager.client, staff.hr.client]) {
      expect((await path(client)).data).toContain(owner.orgId);
    }
    for (const client of [
      logins.chidi.client,
      staff.otherManager.client,
      staff.admin.client,
      other.client,
    ]) {
      expect((await path(client)).error).not.toBeNull();
    }
    const mine = await logins.chidi.client.rpc("my_expense_claims", {
      p_organisation_id: owner.orgId,
    });
    expect((mine.data as { rows: { id: string }[] }).rows.map((r) => r.id)).not.toContain(id);
    const list = await staff.otherManager.client.rpc("expense_claims_list", {
      p_organisation_id: owner.orgId,
    });
    expect((list.data as { total: number }).total).toBe(0);
    for (const client of [
      logins.musa.client,
      staff.lineManager.client,
      staff.admin.client,
      other.client,
    ]) {
      expect((await client.from("expense_claims").select("id")).data ?? []).toEqual([]);
    }
  });
});

describe("costs and billing", () => {
  const costing = (client: Client, id: string) =>
    client.rpc("set_expense_claim_costing", {
      p_organisation_id: owner.orgId,
      p_claim_id: id,
      p_tag_kind: "site",
      p_tag_id: site,
      p_rebillable: true,
    });

  it("a line manager can't bill a claim on; Finance can, and cancelling reverses it", async () => {
    const id = await claim("musa", "700000");
    expect(
      await code(
        decide(staff.lineManager.client, id, "manager", true, { tag: "site", tagId: site }),
      ),
    ).toBe("MLEXA");
    expect(await code(decide(staff.lineManager.client, id, "manager"))).toBeUndefined();
    expect(await code(costing(staff.lineManager.client, id))).toBe("42501");
    expect(await code(costing(staff.hr.client, id))).toBe("42501");
    expect(await code(costing(staff.finance.client, id))).toBeUndefined();
    expect(await costs(id)).toEqual(
      expect.arrayContaining([
        [700000, "overhead", false],
        [-700000, "overhead", false],
        [700000, "site", true],
      ]),
    );
    const cancel = (client: Client) =>
      client.rpc("cancel_expense_claim", {
        p_organisation_id: owner.orgId,
        p_claim_id: id,
        p_reason: "Paid from petty cash",
      });
    expect(await code(cancel(staff.lineManager.client))).toBe("42501");
    expect(await code(cancel(staff.finance.client))).toBeUndefined();
    expect((await status(id)).status).toBe("cancelled");
    const all = await costs(id);
    expect(all.reduce((sum, [amount]) => sum + (amount as number), 0)).toBe(0);
  });
});
