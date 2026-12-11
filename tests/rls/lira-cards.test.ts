/**
 * Lira stage 2, slice L2.2 (supabase/migrations/20261202120000_lira_cards.sql): confirmation
 * cards and the `lira` audit channel.
 * - Only the secret key issues, takes and finishes cards; signed-in users and anon can't.
 * - A card is issued only for a manager of a company with Lira on.
 * - Take is single use, for the same person and company, with the right token, unexpired: a
 *   tampered, foreign, expired or reused card is refused.
 * - Audit rows say `lira` only while the card is armed, for its company and person, and only with
 *   its arm token (never sent to the browser). A made-up token, another person, another company
 *   or a finished card get the usual channel.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import type { Database } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

let admin: Client;
let a: TenantUser;
let b: TenantUser;
let ops: TestUser;
let worker: TestUser;

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const secret = () => randomBytes(32).toString("base64url");

async function sql(text: string, params: unknown[] = []) {
  const db = await pgClient();
  try {
    return await db.query(text, params);
  } finally {
    await db.end();
  }
}

/** The person's own session, sending the card header as the app server does inside a card. */
async function withCard(user: TestUser, armToken: string): Promise<Client> {
  const { data } = await user.client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("no session");
  const { apiUrl, publishableKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { Authorization: `Bearer ${token}`, "x-metalira-lira-card": armToken } },
  });
}

function adminWithCard(armToken: string): Client {
  const { apiUrl, secretKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, secretKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { headers: { "x-metalira-channel": "web", "x-metalira-lira-card": armToken } },
  });
}

const INPUT = { name: "Coastline Logistics" };

async function issue(orgId: string, userId: string, tokenSecret: string, client = admin) {
  return client.rpc("lira_card_issue", {
    p_organisation_id: orgId,
    p_user_id: userId,
    p_capability: "clients.quick_add",
    p_input: INPUT,
    p_input_sha256: sha(JSON.stringify(INPUT)),
    p_token_sha256: sha(tokenSecret),
  });
}

function take(cardId: string, orgId: string, userId: string, tokenSecret: string, arm: string) {
  return admin.rpc("lira_card_take", {
    p_card_id: cardId,
    p_organisation_id: orgId,
    p_user_id: userId,
    p_token_sha256: sha(tokenSecret),
    p_arm_sha256: sha(arm),
  });
}

/** Inserts a client as `client` and returns the channel on its audit row. */
async function channelOf(client: Client, orgId: string): Promise<string> {
  const { data, error } = await client
    .from("clients")
    .insert({ organisation_id: orgId, name: `Card ${randomUUID().slice(0, 8)}` })
    .select("id")
    .single();
  if (error) throw new Error(error.message);
  const audit = await admin
    .from("audit_log")
    .select("channel")
    .eq("entity_id", data.id)
    .eq("action", "clients.insert")
    .single();
  if (audit.error) throw new Error(audit.error.message);
  return audit.data.channel;
}

beforeAll(async () => {
  admin = adminClient();
  a = await createTenantUser("cards-a", "Cards A");
  b = await createTenantUser("cards-b", "Cards B");
  ops = await createTestUser("cards-ops");
  worker = await createTestUser("cards-worker");
  const { error } = await admin.from("memberships").insert([
    { organisation_id: a.orgId, user_id: ops.id, role: "ops_manager" },
    { organisation_id: a.orgId, user_id: worker.id, role: "worker" },
  ] as never);
  if (error) throw new Error(error.message);
  for (const t of [a, b]) {
    const on = await t.client.rpc("set_company_lira", {
      p_organisation_id: t.orgId,
      p_enabled: true,
    });
    if (on.error) throw new Error(on.error.message);
  }
});

afterAll(async () => {
  await sql("delete from private.lira_cards where organisation_id = any($1::uuid[])", [
    [a.orgId, b.orgId],
  ]);
});

describe("who may issue, take and finish cards", () => {
  it("refuses signed-in users and anon", async () => {
    const s = secret();
    for (const client of [a.client, ops.client]) {
      const issued = await issue(a.orgId, a.id, s, client);
      expect(issued.error?.code).toBe("42501");
      const taken = await client.rpc("lira_card_take", {
        p_card_id: randomUUID(),
        p_organisation_id: a.orgId,
        p_user_id: a.id,
        p_token_sha256: sha(s),
        p_arm_sha256: sha(secret()),
      });
      expect(taken.error?.code).toBe("42501");
      const finished = await client.rpc("lira_card_finish", {
        p_card_id: randomUUID(),
        p_outcome: "done",
      });
      expect(finished.error?.code).toBe("42501");
    }
  });

  it("issues only for a manager of a company with Lira on", async () => {
    expect((await issue(a.orgId, worker.id, secret())).error?.code).toBe("42501");
    expect((await issue(a.orgId, b.id, secret())).error?.code).toBe("42501");
    await b.client.rpc("set_company_lira", { p_organisation_id: b.orgId, p_enabled: false });
    expect((await issue(b.orgId, b.id, secret())).error?.code).toBe("MLLC4");
    await b.client.rpc("set_company_lira", { p_organisation_id: b.orgId, p_enabled: true });
    const ok = await issue(a.orgId, ops.id, secret());
    expect(ok.error).toBeNull();
  });

  it("keeps cards out of the Data API", async () => {
    const { rows } = await sql(
      "select has_table_privilege('authenticated', 'private.lira_cards', 'select') as r",
    );
    expect(rows[0].r).toBe(false);
  });
});

describe("taking a card", () => {
  it("is refused when tampered, foreign or expired, and works once", async () => {
    const s = secret();
    const { data: id, error } = await issue(a.orgId, ops.id, s);
    expect(error).toBeNull();
    const cardId = id as string;

    // A tampered token, another person, another company.
    expect((await take(cardId, a.orgId, ops.id, secret(), secret())).error?.code).toBe("MLLC1");
    expect((await take(cardId, a.orgId, a.id, s, secret())).error?.code).toBe("MLLC1");
    expect((await take(cardId, b.orgId, ops.id, s, secret())).error?.code).toBe("MLLC1");
    expect((await take(randomUUID(), a.orgId, ops.id, s, secret())).error?.code).toBe("MLLC1");

    // The right one: the capability and exact input, once.
    const first = await take(cardId, a.orgId, ops.id, s, secret());
    expect(first.error).toBeNull();
    expect(first.data).toEqual({
      capability: "clients.quick_add",
      input: INPUT,
      input_sha256: sha(JSON.stringify(INPUT)),
    });
    expect((await take(cardId, a.orgId, ops.id, s, secret())).error?.code).toBe("MLLC3");
  });

  it("refuses an expired card", async () => {
    const s = secret();
    const { data: id } = await issue(a.orgId, ops.id, s);
    await sql(
      "update private.lira_cards set expires_at = now() - interval '1 second' where id = $1",
      [id],
    );
    expect((await take(id as string, a.orgId, ops.id, s, secret())).error?.code).toBe("MLLC2");
  });
});

describe("keeping cards a day", () => {
  it("purges cards older than a day every day, and keeps newer ones", async () => {
    const { rows: jobs } = await sql(
      "select schedule, command from cron.job where jobname = 'purge-lira-cards'",
    );
    expect(jobs).toEqual([
      { schedule: "17 4 * * *", command: "select private.purge_lira_cards()" },
    ]);
    const { data: oldId } = await issue(a.orgId, ops.id, secret());
    const { data: newId } = await issue(a.orgId, ops.id, secret());
    await sql(
      "update private.lira_cards set created_at = now() - interval '25 hours' where id = $1",
      [oldId],
    );
    await sql("select private.purge_lira_cards()");
    const { rows } = await sql("select id from private.lira_cards where id = any($1::uuid[])", [
      [oldId, newId],
    ]);
    expect(rows.map((r) => r.id)).toEqual([newId]);
  });
});

describe("the lira channel", () => {
  it("labels writes lira only while the card is armed, for its person and company", async () => {
    const s = secret();
    const arm = secret();
    const { data: id } = await issue(a.orgId, ops.id, s);
    const cardId = id as string;

    // Before the card is taken, its arm token means nothing.
    expect(await channelOf(await withCard(ops, arm), a.orgId)).toBe("web");

    expect((await take(cardId, a.orgId, ops.id, s, arm)).error).toBeNull();
    expect(await channelOf(await withCard(ops, arm), a.orgId)).toBe("lira");
    // The secret key's own writes inside the card (invoice drafts) are lira too.
    expect(await channelOf(adminWithCard(arm), a.orgId)).toBe("lira");

    // A made-up token, another person in the same company, another company: never lira.
    expect(await channelOf(await withCard(ops, secret()), a.orgId)).toBe("web");
    expect(await channelOf(await withCard(a, arm), a.orgId)).toBe("web");
    expect(await channelOf(await withCard(b, arm), b.orgId)).toBe("web");

    // Finished: the arm token stops working at once.
    expect(
      (await admin.rpc("lira_card_finish", { p_card_id: cardId, p_outcome: "done" })).error,
    ).toBeNull();
    expect(await channelOf(await withCard(ops, arm), a.orgId)).toBe("web");
  });

  it("ignores the card header on an anon request, without running the check anon may not run", async () => {
    const s = secret();
    const arm = secret();
    const { data: id } = await issue(a.orgId, ops.id, s);
    await take(id as string, a.orgId, ops.id, s, arm);
    const { rows: grant } = await sql(
      "select has_function_privilege('anon', 'private.lira_card_armed(text, uuid)', 'execute') as ok",
    );
    expect(grant[0]?.ok).toBe(false);
    // An armed token in the header of a request whose JWT role is anon: no error, never lira.
    const db = await pgClient();
    try {
      await db.query("begin");
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { role: "anon" }),
      ]);
      await db.query("select set_config('request.headers', $1, true)", [
        JSON.stringify({ "x-metalira-lira-card": arm }),
      ]);
      const { rows } = await db.query(
        "insert into public.audit_log (organisation_id, action, entity) values ($1, 'test.anon_card', 'test') returning channel",
        [a.orgId],
      );
      expect(rows[0]?.channel).not.toBe("lira");
    } finally {
      await db.query("rollback");
      await db.end();
    }
  });

  it("an owner's import with any card header never skips the second approver (L2.5, fails closed)", async () => {
    // Armed now.
    const armed = secret();
    const s1 = secret();
    const { data: id1 } = await issue(a.orgId, a.id, s1);
    expect((await take(id1 as string, a.orgId, a.id, s1, armed)).error).toBeNull();
    // Taken, then its arm window passed.
    const expired = secret();
    const s2 = secret();
    const { data: id2 } = await issue(a.orgId, a.id, s2);
    expect((await take(id2 as string, a.orgId, a.id, s2, expired)).error).toBeNull();
    await sql(
      "update private.lira_cards set armed_until = now() - interval '1 second' where id = $1",
      [id2],
    );
    // Taken, then finished (its arm hash is cleared).
    const finished = secret();
    const s3 = secret();
    const { data: id3 } = await issue(a.orgId, a.id, s3);
    expect((await take(id3 as string, a.orgId, a.id, s3, finished)).error).toBeNull();
    expect(
      (await admin.rpc("lira_card_finish", { p_card_id: id3 as string, p_outcome: "done" })).error,
    ).toBeNull();
    const { rows: cleared } = await sql("select arm_sha256 from private.lira_cards where id = $1", [
      id3,
    ]);
    expect(cleared[0]?.arm_sha256).toBeNull();

    const db = await pgClient();
    const singleApprover = async (headers: Record<string, string> | string) => {
      await db.query("select set_config('request.headers', $1, true)", [
        typeof headers === "string" ? headers : JSON.stringify(headers),
      ]);
      const { rows } = await db.query("select private.import_single_approver($1, $2) as ok", [
        a.orgId,
        randomUUID(),
      ]);
      return rows[0]?.ok as boolean;
    };
    try {
      await db.query("begin");
      // The owner's first import while setup is unfinished (owner decision 20).
      await db.query("update public.organisations set setup_completed_at = null where id = $1", [
        a.orgId,
      ]);
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { sub: a.id, role: "authenticated" }),
      ]);
      expect(await singleApprover({})).toBe(true);
      const header = (value: string) => ({ "x-metalira-lira-card": value });
      expect(await singleApprover(header(armed))).toBe(false);
      expect(await singleApprover(header(expired))).toBe(false);
      expect(await singleApprover(header(finished))).toBe(false);
      expect(await singleApprover(header(secret()))).toBe(false);
      expect(await singleApprover(header("x"))).toBe(false);
      // Headers that can't be read also say no.
      expect(await singleApprover("not json")).toBe(false);
    } finally {
      await db.query("rollback");
      await db.end();
    }
  });

  it("stops labelling when the arm window has passed", async () => {
    const s = secret();
    const arm = secret();
    const { data: id } = await issue(a.orgId, ops.id, s);
    await take(id as string, a.orgId, ops.id, s, arm);
    await sql(
      "update private.lira_cards set armed_until = now() - interval '1 second' where id = $1",
      [id],
    );
    expect(await channelOf(await withCard(ops, arm), a.orgId)).toBe("web");
  });
});
