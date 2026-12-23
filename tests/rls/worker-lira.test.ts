/**
 * Slice 9.6 (docs/PHASE_9.md "What 9.6 built"), against the real database (migration
 * 20261212170000_worker_lira_settings):
 * - The shipping gate: set_worker_lira refuses turning worker Lira on (MLWL8) until the Worker
 *   Privacy Notice's approved version is known AND the AI agreement setting is confirmed; it is
 *   opened here only inside this file, as the approval migrations will, and restored afterwards.
 * - The switch: owners only (MLWLA), never through Lira (MLWL0), insert-only and audited.
 * - lira_begin_worker_question: a worker's own employed login only; the company's switch (MLWL1),
 *   the notice read (MLWL7), the worker's own switch (MLWL6, at once), 5 a day (MLWL2), 30 a month
 *   (MLWL3) and the company's pool (MLWL4); another company's worker and a manager are refused.
 * - Worker questions stay out of the managers' allowance count.
 * - worker_lira_choices: the worker's own rows only; another worker and another company see none;
 *   insert-only (MLWL9) with a truncate guard.
 * - worker_lira_names_in: the secret key only.
 */
import { createHash, randomBytes } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkedNothing } from "./helpers/leave-room";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let companyAdmin: TestUser;
let counter = 0;
let knownDef = "";
let latestDef = "";

interface Worker {
  id: string;
  userId: string;
  client: Client;
}

async function addWorker(org: TenantUser, inviter: TestUser): Promise<Worker> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org.orgId,
      staff_id: `WL-${String(counter).padStart(4, "0")}`,
      first_name: "Tolu",
      last_name: `Ade ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const workerId = data!.id;
  const invite = await inviter.client.rpc("create_worker_invites", {
    p_organisation_id: org.orgId,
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
  expect(link.error).toBeNull();
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  return { id: workerId, userId: login.data.user!.id, client };
}

const begin = (client: Client, org: string) =>
  client.rpc("lira_begin_worker_question", {
    p_organisation_id: org,
    p_model: "test/model",
    p_finish_hash: sha(randomBytes(16).toString("hex")),
  });

const setSwitch = (user: TestUser, org: string, enabled: boolean, cap: number | null = null) =>
  user.client.rpc("set_worker_lira", {
    p_organisation_id: org,
    p_enabled: enabled,
    p_daily_cap: cap as number,
    p_privacy_version: "1.0",
  });

const choose = (w: Worker, org: string, kind: string, version: string | null = null) =>
  w.client.rpc("record_worker_lira_choice", {
    p_organisation_id: org,
    p_kind: kind,
    p_notice_version: version as string,
  });

async function openGate() {
  await db.query(`create or replace function private.legal_document_known(p_document text, p_version text)
    returns boolean language sql immutable set search_path = '' as $$
      select p_version !~ '^0\\.' and (p_document, p_version) in (values ('worker_privacy', '1.0'))
    $$`);
  await setLatest("1.0");
  await db.query(
    "insert into private.settings (key, value) values ('lira_transfer_scc', 'confirmed') on conflict (key) do update set value = excluded.value",
  );
}

/** As the approval migration will (review L5): the latest approved Worker Privacy Notice version. */
async function setLatest(version: string) {
  await db.query(`create or replace function private.worker_privacy_latest_version()
    returns text language sql immutable set search_path = '' as $$ select '${version}'::text $$`);
}

async function closeGate() {
  if (knownDef) await db.query(knownDef);
  if (latestDef) await db.query(latestDef);
  await db.query("delete from private.settings where key = 'lira_transfer_scc'");
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  const { rows } = await db.query<{ def: string }>(
    "select pg_get_functiondef('private.legal_document_known(text, text)'::regprocedure) as def",
  );
  knownDef = rows[0]!.def;
  const latest = await db.query<{ def: string }>(
    "select pg_get_functiondef('private.worker_privacy_latest_version()'::regprocedure) as def",
  );
  latestDef = latest.rows[0]!.def;
  owner = await createTenantUser("wl-owner", "Worker Lira Co");
  other = await createTenantUser("wl-other", "Other Worker Lira Co");
  // Slice AP.3 review M1: worker Lira needs the company's own Lira switch on.
  await db.query("update public.organisations set lira_enabled = true where id = any($1::uuid[])", [
    [owner.orgId, other.orgId],
  ]);
  hr = await createTestUser("wl-hr");
  companyAdmin = await createTestUser("wl-admin");
  expect(
    (await insertMembership(admin, { organisation_id: owner.orgId, user_id: hr.id, role: "hr" }))
      .error,
  ).toBeNull();
  expect(
    (
      await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: companyAdmin.id,
        role: "admin",
      })
    ).error,
  ).toBeNull();
});

afterAll(async () => {
  await closeGate();
  await db.end();
});

describe("the shipping gate", () => {
  it("refuses turning worker Lira on while the privacy notice and the AI agreement wait", async () => {
    await closeGate();
    for (const version of ["0.1", "1.0"]) {
      const { error } = await owner.client.rpc("set_worker_lira", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
        p_daily_cap: 100,
        p_privacy_version: version,
      });
      expect(error?.code, version).toBe("MLWL8");
    }
    // Only one of the two is not enough either.
    await db.query(
      "insert into private.settings (key, value) values ('lira_transfer_scc', 'confirmed')",
    );
    expect((await setSwitch(owner, owner.orgId, true)).error?.code).toBe("MLWL8");
    await closeGate();
    const { rows } = await db.query<{ n: number }>(
      "select count(*)::int as n from public.worker_lira_settings where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows[0]!.n).toBe(0);
    // Turning it off is always allowed.
    expect((await setSwitch(owner, owner.orgId, false)).error).toBeNull();
  });

  it("refuses a worker's question while the gate is closed, even with the switch on", async () => {
    await openGate();
    expect((await setSwitch(owner, owner.orgId, true)).error).toBeNull();
    const w = await addWorker(owner, hr);
    expect((await choose(w, owner.orgId, "notice_read", "1.0")).error).toBeNull();
    await closeGate();
    expect((await begin(w.client, owner.orgId)).error?.code).toBe("MLWL8");
    await openGate();
    expect((await begin(w.client, owner.orgId)).error).toBeNull();
    // Review L5: a newer approved version means the switch must be turned on again under it.
    await setLatest("1.1");
    expect((await begin(w.client, owner.orgId)).error?.code).toBe("MLWL8");
    await setLatest("1.0");
    expect((await begin(w.client, owner.orgId)).error).toBeNull();
  });

  it("lets a worker read the notice or switch back on only while it is available (review L2)", async () => {
    await openGate();
    expect((await setSwitch(owner, owner.orgId, false)).error).toBeNull();
    const w = await addWorker(owner, hr);
    expect((await choose(w, owner.orgId, "notice_read", "1.0")).error?.code).toBe("MLWL8");
    expect((await choose(w, owner.orgId, "off")).error).toBeNull();
    expect((await choose(w, owner.orgId, "on")).error?.code).toBe("MLWL8");
    expect((await setSwitch(owner, owner.orgId, true)).error).toBeNull();
    await closeGate();
    expect((await choose(w, owner.orgId, "on")).error?.code).toBe("MLWL8");
    // Switching off is always possible (review L6).
    expect((await choose(w, owner.orgId, "off")).error).toBeNull();
    await openGate();
    expect((await choose(w, owner.orgId, "on")).error).toBeNull();
    expect((await choose(w, owner.orgId, "notice_read", "1.0")).error).toBeNull();
  });
});

describe("the owner's switch", () => {
  beforeAll(openGate);

  it("is the owner's alone and never through Lira", async () => {
    for (const user of [hr, companyAdmin, other]) {
      expect((await setSwitch(user, owner.orgId, true)).error?.code).toBe("MLWLA");
    }
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.set_worker_lira($1, true, 100, '1.0')", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLWL0" });
    } finally {
      await db.query("rollback");
    }
  });

  it("records each change once, audited, and is read by owners and admins only", async () => {
    const first = await setSwitch(owner, owner.orgId, true, 60);
    expect(first.error).toBeNull();
    expect(first.data).toMatchObject({ enabled: true, daily_cap: 60, changed: true });
    const again = await setSwitch(owner, owner.orgId, true, 60);
    expect(again.data).toMatchObject({ changed: false });
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity = 'worker_lira_settings'`,
      [owner.orgId],
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(1);
    const read = await companyAdmin.client
      .from("worker_lira_settings")
      .select("enabled")
      .eq("organisation_id", owner.orgId);
    expect(read.data!.length).toBeGreaterThan(0);
    const hrRead = await hr.client
      .from("worker_lira_settings")
      .select("enabled")
      .eq("organisation_id", owner.orgId);
    expect(hrRead.data).toEqual([]);
    const otherRead = await other.client
      .from("worker_lira_settings")
      .select("enabled")
      .eq("organisation_id", owner.orgId);
    expect(otherRead.data).toEqual([]);
  });

  it("is kept as written", async () => {
    await expect(
      db.query("update public.worker_lira_settings set daily_cap = 1 where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLWL9" });
    await expect(
      db.query("delete from public.worker_lira_settings where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLWL9" });
    await expect(db.query("truncate public.worker_lira_settings")).rejects.toBeTruthy();
  });
});

describe("a worker's questions", () => {
  let w: Worker;
  let mate: Worker;

  beforeAll(async () => {
    await openGate();
    expect((await setSwitch(owner, owner.orgId, true, 100)).error).toBeNull();
    w = await addWorker(owner, hr);
    mate = await addWorker(owner, hr);
  });

  it("need the Lira notice read, a known version", async () => {
    expect((await begin(w.client, owner.orgId)).error?.code).toBe("MLWL7");
    expect((await choose(w, owner.orgId, "notice_read", "9.9")).error?.code).toBe("MLWLC");
    expect((await choose(w, owner.orgId, "consent")).error?.code).toBe("MLWLC");
    const read = await choose(w, owner.orgId, "notice_read", "1.0");
    expect(read.error).toBeNull();
    // A repeat returns the same reading.
    expect((await choose(w, owner.orgId, "notice_read", "1.0")).data).toBe(read.data);
    const state = await w.client.rpc("worker_lira_state", { p_organisation_id: owner.orgId });
    expect(state.data).toMatchObject({
      available: true,
      notice_version: "1.0",
      switched_off: false,
      used_today: 0,
    });
  });

  it("stop at once when the worker switches Lira off, and start again when on", async () => {
    expect((await choose(w, owner.orgId, "off")).error).toBeNull();
    expect((await begin(w.client, owner.orgId)).error?.code).toBe("MLWL6");
    expect((await choose(w, owner.orgId, "on")).error).toBeNull();
    expect((await begin(w.client, owner.orgId)).error).toBeNull();
  });

  it("stop at 5 a day", async () => {
    // One asked in the test above.
    for (let i = 0; i < 4; i += 1) expect((await begin(w.client, owner.orgId)).error).toBeNull();
    const sixth = await begin(w.client, owner.orgId);
    expect(sixth.error?.code).toBe("MLWL2");
    const state = await w.client.rpc("worker_lira_state", { p_organisation_id: owner.orgId });
    expect(state.data).toMatchObject({ used_today: 5 });
  });

  it("stop at 30 a month", async (ctx) => {
    expect((await choose(mate, owner.orgId, "notice_read", "1.0")).error).toBeNull();
    const { rows } = await db.query<{ day_start: Date; month_start: Date }>(
      "select day_start, month_start from private.worker_lira_day_month($1)",
      [owner.orgId],
    );
    const { day_start: dayStart, month_start: monthStart } = rows[0]!;
    // On the 1st there is no earlier day this month to have asked on.
    if (dayStart.getTime() === monthStart.getTime()) checkedNothing(ctx, "today is the 1st");
    await db.query(
      `insert into public.lira_usage (organisation_id, user_id, model, audience, created_at, status)
       select $1, $2, 'test/model', 'worker', $3::timestamptz + interval '1 minute', 'answered'
       from generate_series(1, 30)`,
      [owner.orgId, mate.userId, monthStart],
    );
    expect((await begin(mate.client, owner.orgId)).error?.code).toBe("MLWL3");
    await db.query("delete from public.lira_usage where organisation_id = $1 and user_id = $2", [
      owner.orgId,
      mate.userId,
    ]);
  });

  it("stop when the company's worker pool for the day is used", async () => {
    // Five asked today by w; a pool of 5 is used up for everyone else.
    expect((await setSwitch(owner, owner.orgId, true, 5)).error).toBeNull();
    expect((await begin(mate.client, owner.orgId)).error?.code).toBe("MLWL4");
    expect((await setSwitch(owner, owner.orgId, true, 100)).error).toBeNull();
    // The pool is also never more than 2 a day for each employed worker: fill it to that bound.
    const { rows } = await db.query<{ employed: number; used: number }>(
      `select (select count(*)::int from public.workers w where w.organisation_id = $1
                 and w.status = 'active' and (w.end_date is null or w.end_date >= current_date)) as employed,
              (select count(*)::int from public.lira_usage u, private.worker_lira_day_month($1) b
               where u.organisation_id = $1 and u.audience = 'worker' and u.created_at >= b.day_start) as used`,
      [owner.orgId],
    );
    const { employed, used } = rows[0]!;
    await db.query(
      `insert into public.lira_usage (organisation_id, user_id, model, audience, status)
       select $1, $2, 'test/model', 'worker', 'answered' from generate_series(1, $3::int)`,
      [owner.orgId, w.userId, Math.max(0, 2 * employed - used)],
    );
    expect((await begin(mate.client, owner.orgId)).error?.code).toBe("MLWL4");
    await addWorker(owner, hr);
    await addWorker(owner, hr);
    expect((await begin(mate.client, owner.orgId)).error).toBeNull();
  });

  it("stop when the owner switches worker Lira off", async () => {
    expect((await setSwitch(owner, owner.orgId, false)).error).toBeNull();
    expect((await begin(mate.client, owner.orgId)).error?.code).toBe("MLWL1");
    expect((await setSwitch(owner, owner.orgId, true)).error).toBeNull();
  });

  it("are a worker's own: another company's worker, a manager and no login are refused", async () => {
    const outsider = await addWorker(other, other);
    expect((await begin(outsider.client, owner.orgId)).error?.code).toBe("42501");
    expect((await begin(hr.client, owner.orgId)).error?.code).toBe("42501");
    expect((await begin(anonClient(), owner.orgId)).error).not.toBeNull();
    // A worker's state is their own.
    expect(
      (await outsider.client.rpc("worker_lira_state", { p_organisation_id: owner.orgId })).error
        ?.code,
    ).toBe("42501");
  });

  it("stay out of the managers' monthly allowance", async () => {
    const { rows } = await db.query<{ used: number }>(
      "select used from private.subscription_lira_allowance($1)",
      [owner.orgId],
    );
    expect(rows[0]!.used).toBe(0);
  });

  it("leave each worker's choices readable by that worker, HR and the owner only", async () => {
    const own = await w.client
      .from("worker_lira_choices")
      .select("worker_id")
      .eq("organisation_id", owner.orgId);
    expect(own.data!.length).toBeGreaterThan(0);
    expect(own.data!.every((r) => r.worker_id === w.id)).toBe(true);
    const asOwner = await owner.client
      .from("worker_lira_choices")
      .select("worker_id")
      .eq("organisation_id", owner.orgId);
    const seen = new Set(asOwner.data!.map((r) => r.worker_id));
    expect(seen.has(w.id) && seen.has(mate.id)).toBe(true);
    const asOther = await other.client
      .from("worker_lira_choices")
      .select("worker_id")
      .eq("organisation_id", owner.orgId);
    expect(asOther.data).toEqual([]);
    await expect(
      db.query("update public.worker_lira_choices set kind = 'on' where worker_id = $1", [w.id]),
    ).rejects.toMatchObject({ code: "MLWL9" });
    await expect(db.query("truncate public.worker_lira_choices")).rejects.toBeTruthy();
  });
});

describe("the name lookup", () => {
  it("answers the secret key only", async () => {
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.workers where organisation_id = $1 order by created_at limit 2",
      [owner.orgId],
    );
    const [asker, boss] = rows.map((r) => r.id);
    await db.query("update public.workers set line_manager_worker_id = $1 where id = $2", [
      boss,
      asker,
    ]);
    const args = { p_organisation_id: owner.orgId, p_worker_id: asker!, p_texts: ["Is tolu in?"] };
    const { error } = await owner.client.rpc("worker_lira_names_in", args);
    expect(error).not.toBeNull();
    const { data, error: adminError } = await admin.rpc("worker_lira_names_in", args);
    expect(adminError).toBeNull();
    const kinds = new Set(data!.map((r) => r.kind));
    expect(kinds).toEqual(new Set(["self", "supervisor", "worker"]));
    expect(data!.every((r) => r.name.startsWith("Tolu Ade"))).toBe(true);
    // Review L1: the worker asking and their supervisor first.
    expect(data!.slice(0, 2).map((r) => r.kind)).toEqual(["self", "supervisor"]);
    expect(data!.every((r) => r.truncated === false)).toBe(true);
    // Review M1: a possessive, a curly apostrophe and one word of a two-word first name.
    await admin.from("workers").insert([
      {
        organisation_id: owner.orgId,
        staff_id: "WL-AMAKA",
        first_name: "Amaka",
        last_name: "Okafor",
        employment_type: "permanent",
        start_date: "2025-01-06",
      },
      {
        organisation_id: owner.orgId,
        staff_id: "WL-MARY",
        first_name: "Mary Jane",
        last_name: "Obi",
        employment_type: "permanent",
        start_date: "2025-01-06",
      },
    ]);
    for (const [text, want] of [
      ["Amaka's shift", "Amaka Okafor"],
      ["Amaka’s shift", "Amaka Okafor"],
      ["Is Jane in today?", "Mary Jane Obi"],
    ] as const) {
      const found = await admin.rpc("worker_lira_names_in", { ...args, p_texts: [text] });
      expect(found.error).toBeNull();
      expect(
        found.data!.some((r) => r.kind === "worker" && r.name === want),
        text,
      ).toBe(true);
    }
    // Nothing of the company comes back for another company's call.
    const none = await admin.rpc("worker_lira_names_in", {
      ...args,
      p_organisation_id: other.orgId,
    });
    expect(none.data!.filter((r) => r.kind !== "worker")).toEqual([]);
  });
});
