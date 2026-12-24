/**
 * Slice 2.6a: two-step sign-in for managers. Real codes against the local Supabase Auth.
 *
 * The first part is the one that matters most: for every kind of login that exists today, the check every
 * access rule reads answers what it answered before.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  freshSession,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
} from "./helpers/supabase";
import {
  addDevice,
  confirmEmail,
  claimsOf,
  makeLogin,
  member,
  oldCheckAs,
  signIn,
  turnOn,
  typeCode,
  withClaims,
  type Device,
  type Login,
} from "./helpers/two-step";

let db: pg.Client;
let co: TenantUser;

const now = () => Math.floor(Date.now() / 1000);
const PASSWORD = () => [{ method: "password", timestamp: now() }];
const LINK = () => [{ method: "otp", timestamp: now() }];
const GOOGLE = () => [{ method: "oauth", timestamp: now() }];
const CODE = () => ({ method: "totp", timestamp: now() });

/** Raw claims for a login: a live session of its own unless `session_id` is given. */
const claims = (id: string, amr: unknown, extra: Record<string, unknown> = {}) => ({
  sub: id,
  role: "authenticated",
  aal: "aal1",
  amr,
  ...extra,
});

async function on(id: string): Promise<void> {
  await db.query("insert into private.two_step_logins (user_id) values ($1)", [id]);
}
async function device(id: string, status: "verified" | "unverified"): Promise<void> {
  await db.query(
    `insert into auth.mfa_factors (id, user_id, friendly_name, factor_type, status, created_at, updated_at, secret)
     values (gen_random_uuid(), $1, $2, 'totp', $3::auth.factor_status, now(), now(), 'x')`,
    [id, randomUUID(), status],
  );
}
async function google(id: string, email: string): Promise<void> {
  await db.query(
    `insert into auth.identities (id, provider_id, user_id, provider, identity_data, created_at, updated_at)
     values (gen_random_uuid(), $1, $2, 'google', $3, now(), now())`,
    [`g-${randomUUID()}`, id, JSON.stringify({ sub: id, email, email_verified: true })],
  );
}
async function rule(who: string, daysAgo: number, orgId = co.orgId): Promise<void> {
  await db.query(
    `insert into public.two_step_rules (organisation_id, who, created_by, created_at)
     values ($1, $2, $3, now() - make_interval(days => $4))`,
    [orgId, who, co.id, daysAgo],
  );
}
async function joined(id: string, daysAgo: number): Promise<void> {
  await db.query(
    "update public.memberships set created_at = now() - make_interval(days => $2) where user_id = $1",
    [id, daysAgo],
  );
}
const trusted = async () =>
  (await db.query<{ ok: boolean }>("select private.session_trusted() as ok")).rows[0]!.ok;

const code = (r: { error: { code?: string } | null }) => r.error?.code ?? null;
const sha = (t: string) => createHash("sha256").update(t).digest("hex");
const bytea = (t: string) => `\\x${sha(t)}`;
const orgsSeen = async (client: Client) =>
  ((await client.from("memberships").select("id")).data ?? []).length;

beforeAll(async () => {
  db = await pgClient();
  co = await createTenantUser("two-step-owner", "Two Step Services");
});
afterAll(async () => {
  await db?.end();
});

describe("nothing changes for a login that hasn't switched it on", () => {
  it("answers as before for every kind of login and session", async () => {
    const hr = await member(co.orgId, await makeLogin("kinds-hr"), "hr");
    const { data: made } = await adminClient().auth.admin.createUser({
      email: `w-${randomUUID()}@worker.invalid`,
      password: `${randomUUID()}a1`,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    const worker = made.user!.id;
    const untrusted = await makeLogin("kinds-untrusted");
    await adminClient().auth.admin.updateUserById(untrusted.id, {
      app_metadata: { password_set_at: null },
    });
    const pin = { app_metadata: { login: "worker" } };

    const cases: [string, Record<string, unknown> | null, boolean, (() => Promise<unknown>)?][] = [
      ["signed out", null, true],
      ["the secret key", { role: "service_role" }, true],
      ["password", claims(hr.id, PASSWORD()), true],
      ["password chosen before the address was confirmed", claims(untrusted.id, PASSWORD()), false],
      ["emailed link", claims(untrusted.id, LINK()), true],
      ["password reset link", claims(untrusted.id, [{ method: "recovery" }]), true],
      ["invite link", claims(untrusted.id, [{ method: "invite" }]), true],
      ["Google", claims(hr.id, GOOGLE()), true, () => google(hr.id, hr.email)],
      ["Google, not linked", claims(hr.id, GOOGLE()), false],
      ["worker with a PIN", claims(worker, LINK(), pin), true],
      ["supervisor with a PIN", claims(worker, PASSWORD(), pin), true],
      ["worker with Google", claims(worker, GOOGLE(), pin), false],
      ["a code alone", claims(untrusted.id, [CODE()], { aal: "aal2" }), false],
      [
        "admin portal, password and code",
        claims(hr.id, [...PASSWORD(), CODE()], { aal: "aal2" }),
        true,
      ],
      // Live today: a Metalira admin's phone app, on a login that never switched this on.
      [
        "password, with a phone app",
        claims(hr.id, PASSWORD()),
        true,
        () => device(hr.id, "verified"),
      ],
      [
        "Google, with a phone app",
        claims(hr.id, GOOGLE()),
        true,
        async () => {
          await google(hr.id, hr.email);
          await device(hr.id, "verified");
        },
      ],
      [
        "a half-finished phone app",
        claims(hr.id, PASSWORD()),
        true,
        () => device(hr.id, "unverified"),
      ],
      ["no methods in the token", claims(untrusted.id, []), false],
      ["a revoked session", claims(hr.id, PASSWORD(), { session_id: randomUUID() }), false],
      ["a session with no id", claims(hr.id, PASSWORD(), { session_id: "nonsense" }), false],
      [
        "a banned company",
        claims(hr.id, PASSWORD()),
        false,
        () =>
          db.query(
            `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
           values ($1, 'ban', 'Test ban', $2)`,
            [co.orgId, co.id],
          ),
      ],
    ];
    for (const [name, c, expected, setup] of cases) {
      const answers = await withClaims(
        db,
        c,
        async () => {
          await db.query(oldCheckAs("private.session_trusted_before"));
          const { rows } = await db.query<{ was: boolean; is: boolean }>(
            "select private.session_trusted_before() as was, private.session_trusted() as is",
          );
          return rows[0]!;
        },
        setup,
      );
      expect({ name, ...answers }).toEqual({ name, was: expected, is: expected });
    }
  });

  it("an emailed link with a code is still an emailed link, which it wasn't before", async () => {
    const u = await makeLogin("kinds-link-code");
    await adminClient().auth.admin.updateUserById(u.id, {
      app_metadata: { password_set_at: null },
    });
    const c = claims(u.id, [...LINK(), CODE()], { aal: "aal2" });
    expect(await withClaims(db, c, trusted)).toBe(true);
  });
});

describe("a login that has it on", () => {
  let login: Login;
  let phone: Device;

  beforeAll(async () => {
    login = await member(co.orgId, await makeLogin("on"), "admin");
    phone = await turnOn(await signIn(login));
  });

  it("reads and changes nothing before the code, in any table, and works after it", async () => {
    const client = await signIn(login);
    expect(await orgsSeen(client)).toBe(0);
    expect((await client.from("organisations").select("id")).data).toEqual([]);
    expect(code(await client.rpc("create_organisation", { p_name: "Sneaky" }))).toBe("42501");

    // Every table and view a signed-in person may read: not one row of any, their own name included.
    const { rows: tables } = await db.query<{ t: string; w: boolean }>(
      `select c.oid::regclass::text as t,
         has_table_privilege('authenticated', c.oid, 'update')
           or has_any_column_privilege('authenticated', c.oid, 'update') as w
       from pg_class c join pg_namespace n on n.oid = c.relnamespace
       where n.nspname = 'public' and c.relkind in ('r', 'v', 'p')
         and has_table_privilege('authenticated', c.oid, 'select')
         and not exists (select 1 from pg_depend d where d.objid = c.oid and d.deptype = 'e')
       union all select 'storage.objects', true`,
    );
    expect(tables.length).toBeGreaterThan(150);
    const read = async (c: Record<string, unknown>) =>
      withClaims(db, c, async () => {
        await db.query("set local role authenticated");
        const out: Record<string, number> = {};
        for (const { t } of tables) {
          const { rows } = await db.query<{ n: string }>(`select count(*) as n from ${t}`);
          out[t] = Number(rows[0]!.n);
        }
        return out;
      });
    const before = await read(claims(login.id, PASSWORD()));
    expect(Object.entries(before).filter(([, n]) => n > 0)).toEqual([]);
    const full = await read(claims(login.id, [...PASSWORD(), CODE()], { aal: "aal2" }));
    expect(full["organisations"]).toBe(1);

    await typeCode(client, phone);
    expect(await orgsSeen(client)).toBeGreaterThan(0);
  });

  it("takes no write before the code: a sample over the tables a manager writes directly", async () => {
    const c = claims(login.id, PASSWORD());
    const { rows: targets } = await db.query<{ t: string; col: string }>(
      `select distinct on (p.tablename) p.tablename as t, g.column_name as col
       from pg_policies p
       join information_schema.column_privileges g on g.table_schema = 'public' and g.table_name = p.tablename
         and g.grantee = 'authenticated' and g.privilege_type = 'UPDATE'
       where p.schemaname = 'public' and p.cmd in ('UPDATE', 'ALL') and p.permissive = 'PERMISSIVE'
       order by p.tablename, g.column_name`,
    );
    expect(targets.length).toBeGreaterThan(20);
    for (const { t, col } of targets) {
      const n = await withClaims(db, c, async () => {
        await db.query("set local role authenticated");
        return db.query(`update public.${t} set ${col} = ${col}`).then(
          (done) => done.rowCount,
          (e: { code: string }) => e.code,
        );
      });
      expect([0, "42501"], `${t}: ${n}`).toContain(n);
    }
    const bad = await withClaims(db, c, async () => {
      await db.query("set local role authenticated");
      return db
        .query("insert into public.departments (organisation_id, name) values ($1, 'X')", [
          co.orgId,
        ])
        .then(
          () => "in",
          (e: { code: string }) => e.code,
        );
    });
    expect(bad).toBe("42501");
  });

  it("asks after an emailed link and after Google too, and counts both once the code is in", async () => {
    const link = await freshSession(login.email);
    expect(await orgsSeen(link)).toBe(0);
    await typeCode(link, phone);
    expect(await orgsSeen(link)).toBeGreaterThan(0);

    const g = () => google(login.id, login.email);
    expect(await withClaims(db, claims(login.id, GOOGLE()), trusted, g)).toBe(false);
    const both = claims(login.id, [...GOOGLE(), CODE()], { aal: "aal2" });
    expect(await withClaims(db, both, trusted, g)).toBe(true);
  });

  it("a reset link can't change the password without the code", async () => {
    const link = await adminClient().auth.admin.generateLink({
      type: "recovery",
      email: login.email,
    });
    const client = anonClient();
    await client.auth.verifyOtp({
      type: "recovery",
      token_hash: link.data.properties!.hashed_token,
    });
    const refused = await client.auth.updateUser({ password: `${randomUUID()}a1` });
    expect(refused.error).not.toBeNull();
    await typeCode(client, phone);
    const changed = await client.auth.updateUser({ password: `${login.password}2` });
    expect(changed.error).toBeNull();
    // The app's next step, which needs a session that counts.
    expect((await client.rpc("end_other_sessions")).error).toBeNull();
    await adminClient().auth.admin.updateUserById(login.id, { password: login.password });
  });

  it("a revoked session stays revoked with the code in it", async () => {
    const client = await signIn(login);
    await typeCode(client, phone);
    const { session_id } = await claimsOf(client);
    await db.query("delete from auth.sessions where id = $1", [session_id]);
    expect(await orgsSeen(client)).toBe(0);
  });

  it("'typed the password in the last 5 minutes' needs the code, and still counts after it", async () => {
    const fresh = async (amr: unknown[], aal: string) =>
      withClaims(db, claims(login.id, amr, { aal }), async () => {
        const { rows } = await db.query<{ ok: boolean }>(
          "select private.fresh_password_sign_in(interval '5 minutes') as ok",
        );
        return rows[0]!.ok;
      });
    expect(await fresh(PASSWORD(), "aal1")).toBe(false);
    expect(await fresh([...PASSWORD(), CODE()], "aal2")).toBe(true);
    expect(await fresh([{ method: "password", timestamp: now() - 400 }, CODE()], "aal2")).toBe(
      false,
    );
    // The same through Supabase Auth itself: the session is the same one before and after the code.
    const client = await signIn(login);
    const before = await claimsOf(client);
    await typeCode(client, phone);
    const after = await claimsOf(client);
    expect(after.session_id).toBe(before.session_id);
    expect((after.amr as { method: string }[]).map((a) => a.method).sort()).toEqual([
      "password",
      "totp",
    ]);
  });
});

describe("switching it on and off", () => {
  it("needs a finished phone app and a code; signs the login's other sessions out", async () => {
    const login = await member(co.orgId, await makeLogin("switch"), "hr");
    const old = await signIn(login);
    const client = await signIn(login);
    expect(code(await client.rpc("two_step_turn_on"))).toBe("MLTW2");
    const half = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Half" });
    expect(half.error).toBeNull();
    // Half finished: still in, everywhere.
    expect(await orgsSeen(client)).toBeGreaterThan(0);
    expect(await orgsSeen(await signIn(login))).toBeGreaterThan(0);

    const phone = await turnOn(client);
    expect((await client.rpc("my_two_step")).data![0]).toMatchObject({ is_on: true, passed: true });
    expect(await orgsSeen(client)).toBeGreaterThan(0);
    expect(await orgsSeen(old)).toBe(0);
    expect((await old.auth.refreshSession()).error).not.toBeNull();
    const { rows } = await db.query<{ action: string }>(
      "select action from public.audit_log where actor_id = $1 and action like 'two_step.%'",
      [login.id],
    );
    expect(rows.map((r) => r.action)).toEqual(["two_step.on"]);

    // Off: not on yesterday's code; then the phone app goes too.
    const c = await claimsOf(client);
    const stale = {
      ...c,
      amr: [...PASSWORD(), { method: "totp", timestamp: now() - 400 }],
    };
    await expect(
      withClaims(db, stale, () => db.query("select private.two_step_turn_off()")),
    ).rejects.toMatchObject({ code: "MLTW2" });
    await typeCode(client, phone);
    expect((await client.rpc("two_step_turn_off")).data).toBe(true);
    expect(await orgsSeen(await signIn(login))).toBeGreaterThan(0);
    const left = await adminClient().auth.admin.mfa.listFactors({ userId: login.id });
    expect(left.data!.factors).toEqual([]);
  });

  it("a spare device works as well as the first; losing the first leaves the spare", async () => {
    const login = await member(co.orgId, await makeLogin("spare"), "finance");
    const client = await signIn(login);
    const phone = await turnOn(client);
    const spare = await addDevice(client, "Spare");
    expect((await client.auth.mfa.unenroll({ factorId: phone.id })).error).toBeNull();
    const next = await signIn(login);
    expect(await orgsSeen(next)).toBe(0);
    // Without the code nobody adds or removes a device.
    expect(
      (await next.auth.mfa.enroll({ factorType: "totp", friendlyName: "x" })).error,
    ).not.toBeNull();
    expect((await next.auth.mfa.unenroll({ factorId: spare.id })).error).not.toBeNull();
    await typeCode(next, spare);
    expect(await orgsSeen(next)).toBeGreaterThan(0);
  });

  it("a Metalira admin: their device stays when they turn it off, and the portal keeps its own rule", async () => {
    const login = await member(co.orgId, await makeLogin("metalira"), "ops_manager");
    await db.query(
      `insert into private.platform_admins (user_id, role, since) values ($1, 'support', now() - interval '1 day')`,
      [login.id],
    );
    try {
      const client = await signIn(login);
      const phone = await addDevice(client, "Metalira admin portal");
      // The device alone asks nothing of the manager app.
      const aal1 = await signIn(login);
      expect(await orgsSeen(aal1)).toBeGreaterThan(0);
      await confirmEmail(client);
      expect((await client.rpc("two_step_turn_on")).data).toBe(true);
      // The portal still finds its admin before the code, and opens only after it.
      const portal = await signIn(login);
      expect((await portal.rpc("platform_admin_me")).data).toBe("support");
      expect(code(await portal.rpc("platform_admins_list"))).toBe("MLPA1");
      await typeCode(portal, phone);
      expect((await portal.rpc("platform_admins_list")).error).toBeNull();

      const cleared = await db.query<{ t: string }>(
        "select private.two_step_clear_login($1) as t",
        [login.email],
      );
      expect(cleared.rows[0]!.t).toContain("Its phone app stays");
      const again = await signIn(login);
      await confirmEmail(again);
      await typeCode(again, phone);
      expect((await again.rpc("two_step_turn_on")).data).toBe(true);

      expect((await again.rpc("two_step_turn_off")).data).toBe(true);
      const kept = await adminClient().auth.admin.mfa.listFactors({ userId: login.id });
      expect(kept.data!.factors.map((f) => f.id)).toEqual([phone.id]);
      expect(await orgsSeen(await signIn(login))).toBeGreaterThan(0);
    } finally {
      await db.query(
        "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where user_id = $1",
        [login.id],
      );
    }
  });

  it("is never for a staff ID and PIN login, and never through Lira", async () => {
    const { data } = await adminClient().auth.admin.createUser({
      email: `w-${randomUUID()}@worker.invalid`,
      password: `${randomUUID()}a1`,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    const id = data.user!.id;
    const c = claims(id, [...PASSWORD(), CODE()], {
      aal: "aal2",
      app_metadata: { login: "worker" },
    });
    await expect(
      withClaims(db, c, () => db.query("select private.two_step_turn_on()")),
    ).rejects.toMatchObject({ code: "MLTW1" });
    // Even with a row and a device planted, a PIN login is never asked.
    const planted = async () => {
      await on(id);
      await device(id, "verified");
    };
    const pin = claims(id, PASSWORD(), { app_metadata: { login: "worker" } });
    expect(await withClaims(db, pin, trusted, planted)).toBe(true);

    const owner = claims(co.id, [...PASSWORD(), CODE()], { aal: "aal2" });
    for (const sql of [
      "select private.two_step_turn_on()",
      "select private.two_step_turn_off()",
      `select private.set_two_step_rule('${co.orgId}', 'everyone')`,
      `select private.reset_two_step('${co.orgId}', '${id}', 'Lost it')`,
    ]) {
      await expect(
        withClaims(
          db,
          owner,
          () => db.query(sql),
          () =>
            db.query(`select set_config('request.headers', '{"x-metalira-lira-card":"1"}', true)`),
        ),
        sql,
      ).rejects.toMatchObject({ code: "MLTW0" });
    }
  });
});

describe("phone apps changed straight through Supabase (review M1)", () => {
  /** A session whose code was typed hours ago, as a stolen browser's would be. */
  async function oldSession(client: Client): Promise<void> {
    const { session_id } = await claimsOf(client);
    await db.query(
      `update auth.mfa_amr_claims set created_at = now() - interval '3 hours', updated_at = now() - interval '3 hours'
       where session_id = $1 and authentication_method = 'totp'`,
      [session_id],
    );
    await client.auth.refreshSession();
  }
  const events = async (id: string) =>
    (
      await db.query<{ kind: string }>(
        "select kind from private.two_step_device_events where user_id = $1 order by created_at",
        [id],
      )
    ).rows.map((r) => r.kind);
  const solo = async (id: string) =>
    (await db.query<{ v: boolean }>("select private.solo_recent_recovery($1) as v", [id])).rows[0]!
      .v;

  it("the last one can't go while it is on, for the person or the secret key; Supabase says no and changes nothing", async () => {
    const login = await member(co.orgId, await makeLogin("direct-last"), "admin");
    const client = await signIn(login);
    const phone = await turnOn(client);
    await oldSession(client);
    const mine = await client.auth.mfa.unenroll({ factorId: phone.id });
    expect(mine.error?.status).toBe(500);
    const keyed = await adminClient().auth.admin.mfa.deleteFactor({
      id: phone.id,
      userId: login.id,
    });
    expect(keyed.error).not.toBeNull();
    const left = await adminClient().auth.admin.mfa.listFactors({ userId: login.id });
    expect(left.data!.factors.map((f) => [f.id, f.status])).toEqual([[phone.id, "verified"]]);
    expect(await orgsSeen(await signIn(login))).toBe(0);
    expect(await events(login.id)).toEqual([]);
    // An unfinished one comes and goes as it likes.
    const half = await client.auth.mfa.enroll({ factorType: "totp", friendlyName: "Half" });
    expect((await client.auth.mfa.unenroll({ factorId: half.data!.id })).error).toBeNull();
    // Deleting the whole login goes through.
    const gone = await makeLogin("direct-delete");
    await turnOn(await signIn(gone));
    expect((await adminClient().auth.admin.deleteUser(gone.id)).error).toBeNull();
  });

  it("two removed together leave one", async () => {
    const login = await makeLogin("direct-race");
    const client = await signIn(login);
    const a = await turnOn(client);
    const b = await addDevice(client, "Spare");
    const admin = adminClient();
    const gone = await Promise.all(
      [a, b].map((d) => admin.auth.admin.mfa.deleteFactor({ id: d.id, userId: login.id })),
    );
    expect(gone.filter((g) => g.error)).toHaveLength(1);
    expect(
      (await admin.auth.admin.mfa.listFactors({ userId: login.id })).data!.factors,
    ).toHaveLength(1);
  });

  it("one added or removed is in the history, told once, and closes the solo paths for 14 days", async () => {
    const login = await member(co.orgId, await makeLogin("direct-spare"), "finance");
    // A password of long ago: only the phone apps decide the solo paths here.
    await db.query(
      `update auth.users set email_confirmed_at = now() - interval '40 days', raw_app_meta_data = raw_app_meta_data
         || jsonb_build_object('password_set_at', to_char(now() - interval '30 days', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'))
       where id = $1`,
      [login.id],
    );
    await db.query("delete from private.password_changes where user_id = $1", [login.id]);
    const client = await signIn(login);
    const first = await turnOn(client);
    expect(await events(login.id)).toEqual([]);
    expect(await solo(login.id)).toBe(false);
    // The spare we ask for, in the same sitting: recorded, and nothing closes. The next one does close.
    const spare = await addDevice(client, "Spare");
    expect(await events(login.id)).toEqual(["added"]);
    expect(await solo(login.id)).toBe(false);
    await client.auth.mfa.unenroll({ factorId: spare.id });
    expect(await solo(login.id)).toBe(true);
    // Removing the one it last used lowers a session, and any right code ends the login's lowered ones.
    await typeCode(client, first);
    await db.query("truncate private.two_step_device_events");
    // Another sign-in has passed the code by now, or an hour is over: a first spare closes them too.
    for (const later of [
      async () => typeCode(await signIn(login), first),
      async () => {
        await db.query("delete from auth.sessions where user_id = $1 and id <> $2", [
          login.id,
          (await claimsOf(client)).session_id,
        ]);
        await db.query(
          "update private.two_step_logins set turned_on_at = now() - interval '2 hours' where user_id = $1",
          [login.id],
        );
      },
    ]) {
      await later();
      const extra = await addDevice(client, `Late ${Math.random()}`);
      expect(await solo(login.id)).toBe(true);
      await client.auth.mfa.unenroll({ factorId: extra.id });
      await typeCode(client, first);
      await db.query("truncate private.two_step_device_events");
    }
    await oldSession(client);
    await addDevice(client, "Spare");
    expect(await events(login.id)).toEqual(["added"]);
    expect(await solo(login.id)).toBe(true);
    await client.auth.mfa.unenroll({ factorId: first.id });
    expect(await events(login.id)).toEqual(["added", "removed"]);
    const { rows } = await db.query<{ action: string }>(
      "select action from public.audit_log where after ->> 'user_id' = $1 and action like 'two_step.device%' order by at",
      [login.id],
    );
    expect(rows.slice(-2).map((r) => r.action)).toEqual([
      "two_step.device_added",
      "two_step.device_removed",
    ]);
    const admin = adminClient();
    const told = (await admin.rpc("two_step_device_notices")).data!.filter(
      (n) => n.user_id === login.id,
    );
    expect(told.map((t) => t.kind).sort()).toEqual(["added", "removed"]);
    expect(
      (await admin.rpc("two_step_device_notices")).data!.filter((n) => n.user_id === login.id),
    ).toEqual([]);
  });

  it("a record that fails never stops Supabase, so never a sign-in", async () => {
    const login = await member(co.orgId, await makeLogin("direct-broken"), "admin");
    const client = await signIn(login);
    const phone = await turnOn(client);
    await db.query(
      "alter table private.two_step_device_events add constraint broken_on_purpose check (false) not valid",
    );
    try {
      await addDevice(client, "Spare");
      const next = await signIn(login);
      await typeCode(next, phone);
      expect(await orgsSeen(next)).toBeGreaterThan(0);
    } finally {
      await db.query(
        "alter table private.two_step_device_events drop constraint broken_on_purpose",
      );
    }
  });
});

describe("the admin portal's clean start (review M2)", () => {
  it("keeps the phone apps of a login with two-step on, and records and signs out when it takes others", async () => {
    const admin = adminClient();
    const login = await member(co.orgId, await makeLogin("portal-clear"), "admin");
    const client = await signIn(login);
    await turnOn(client);
    const args = { p_user_id: login.id, p_reason: "invited to the admin portal" };
    expect((await admin.rpc("platform_admin_clear_devices", args)).data).toBeNull();
    expect(await orgsSeen(client)).toBeGreaterThan(0);
    expect(await orgsSeen(await signIn(login))).toBe(0);

    const plain = await member(co.orgId, await makeLogin("portal-plain"), "admin");
    const c = await signIn(plain);
    await addDevice(c, "Metalira admin portal");
    expect(
      (await admin.rpc("platform_admin_clear_devices", { ...args, p_user_id: plain.id })).data,
    ).toBe(1);
    expect(await orgsSeen(c)).toBe(0);
    const { rows } = await db.query(
      "select 1 from public.audit_log where after ->> 'user_id' = $1 and action = 'metalira_support.phone_app_removed'",
      [plain.id],
    );
    expect(rows).toHaveLength(1);
    expect(code(await c.rpc("platform_admin_clear_devices", args))).toBe("42501");
  });
});

describe("somebody else's phone app on the login (review N1)", () => {
  /** With only the password: a finished phone app, never switched on. */
  async function strangersPhone(label: string, role: string) {
    const login = await member(co.orgId, await makeLogin(label), role);
    const thief = await signIn(login);
    await addDevice(thief);
    return { login, thief };
  }

  it("goes once the person typed the emailed code, and they set up their own", async () => {
    const { login, thief } = await strangersPhone("stray-self", "hr");
    const person = await signIn(login);
    expect((await person.auth.mfa.enroll({ factorType: "totp" })).error?.code).toBe(
      "insufficient_aal",
    );
    expect(code(await person.rpc("two_step_start_clean"))).toBe("MLTWF");
    expect(code(await thief.rpc("two_step_start_clean"))).toBe("MLTWF");
    await confirmEmail(person);
    expect((await person.rpc("two_step_start_clean")).data).toBe(1);
    expect(await orgsSeen(thief)).toBe(0);
    await addDevice(person, "Mine");
    expect((await person.rpc("two_step_turn_on")).data).toBe(true);
    // On: nothing of it goes this way any more.
    await confirmEmail(person);
    expect((await person.rpc("two_step_start_clean")).data).toBe(0);
    expect(await orgsSeen(person)).toBeGreaterThan(0);
  });

  it("an owner's reset, support and the SQL line take it off as well", async () => {
    const one = await strangersPhone("stray-owner", "hr");
    const team = (await co.client.rpc("two_step_team", { p_organisation_id: co.orgId })).data!;
    expect(team.find((t) => t.user_id === one.login.id)).toMatchObject({
      is_on: false,
      can_reset: true,
    });
    expect(
      (
        await co.client.rpc("reset_two_step", {
          p_organisation_id: co.orgId,
          p_user_id: one.login.id,
          p_reason: "Not their phone",
        })
      ).error,
    ).toBeNull();
    const two = await strangersPhone("stray-sql", "hr");
    await db.query("select private.two_step_clear_login($1)", [two.login.email]);
    for (const { login } of [one, two]) {
      expect(
        (await (await signIn(login)).auth.mfa.enroll({ factorType: "totp" })).error,
      ).toBeNull();
    }
  });
});

describe("the code to the person's own email (review M3)", () => {
  it("is for the session that typed it, 5 tries a code and 5 codes an hour", async () => {
    const login = await member(co.orgId, await makeLogin("email-code"), "hr");
    const thief = await signIn(login);
    const person = await signIn(login);
    await confirmEmail(person);
    await addDevice(thief);
    // The person confirmed; whoever else is signed in with the password didn't.
    expect(code(await thief.rpc("two_step_turn_on"))).toBe("MLTWF");
    const admin = adminClient();
    const issue = (n: string) =>
      admin.rpc("two_step_email_code_issue", { p_user_id: login.id, p_code_hash: bytea(n) });
    expect((await issue("11111111")).data).toBe(login.email);
    for (let i = 0; i < 5; i += 1) {
      expect((await thief.rpc("two_step_confirm_email", { p_code: "22222222" })).data).toBe(false);
    }
    expect((await thief.rpc("two_step_confirm_email", { p_code: "11111111" })).data).toBe(false);
    expect((await issue("33333333")).data).toBe(login.email);
    expect((await issue("44444444")).data).toBe(login.email);
    expect((await issue("55555555")).data).toBe(login.email);
    expect((await issue("66666666")).data).toBeNull();
    expect(
      code(
        await person.rpc("two_step_email_code_issue", {
          p_user_id: login.id,
          p_code_hash: bytea("1"),
        }),
      ),
    ).toBe("42501");
  });
});

describe("5 wrong codes in 15 minutes", () => {
  it("locks the code step for 15 minutes, also when tries come together, and tells the right people once", async () => {
    const login = await member(co.orgId, await makeLogin("lock", "Musa Bello"), "line_manager");
    const phone = await turnOn(await signIn(login));
    const client = await signIn(login);
    const tries = await Promise.all(
      Array.from({ length: 12 }, () => client.rpc("two_step_try_code")),
    );
    expect(tries.map((t) => t.data).filter(Boolean)).toHaveLength(5);
    expect((await client.rpc("two_step_code_wrong")).data).toBe(true);
    const state = (await client.rpc("my_two_step")).data![0]!;
    const wait = Date.parse(state.locked_until!) - Date.now();
    expect(wait).toBeGreaterThan(14 * 60_000);
    expect(wait).toBeLessThan(15 * 60_000 + 5_000);
    // Another session of the same login is locked as well.
    expect((await (await signIn(login)).rpc("two_step_try_code")).data).toBe(false);

    const admin = adminClient();
    const first = (await admin.rpc("two_step_lock_notices")).data!.filter(
      (n) => n.user_id === login.id,
    );
    expect(first).toHaveLength(1);
    expect(
      (await admin.rpc("two_step_lock_notices")).data!.some((n) => n.user_id === login.id),
    ).toBe(false);
    const people = (await admin.rpc("two_step_people", { p_user_id: login.id })).data!;
    expect(people.map((p) => [p.email, p.is_person]).sort()).toEqual(
      [
        [login.email, true],
        [co.email, false],
      ].sort(),
    );
    expect(people[0]!.person_name).toBe("Musa Bello");

    // After it, the right code goes through and the count starts again.
    await db.query("update private.mfa_locks set locked_until = now() where user_id = $1", [
      login.id,
    ]);
    await db.query(
      "update private.mfa_verification_failures set at = at - interval '16 minutes' where user_id = $1",
      [login.id],
    );
    expect((await client.rpc("two_step_try_code")).data).toBe(true);
    expect(code(await client.rpc("two_step_code_right"))).toBe("MLTW2");
    await typeCode(client, phone);
    expect((await client.rpc("two_step_code_right")).error).toBeNull();
    const { rows } = await db.query(
      "select 1 from private.mfa_verification_failures where user_id = $1",
      [login.id],
    );
    expect(rows).toEqual([]);
  });
});

describe("an owner requires it", () => {
  it("only an owner, with their own on first; the change history has it", async () => {
    const admin = await member(co.orgId, await makeLogin("rule-admin"), "admin");
    const asAdmin = await signIn(admin);
    const args = { p_organisation_id: co.orgId, p_who: "everyone" };
    expect(code(await asAdmin.rpc("set_two_step_rule", args))).toBe("MLTW5");
    expect(code(await co.client.rpc("set_two_step_rule", args))).toBe("MLTW6");
    expect(
      code(
        await asAdmin.from("two_step_rules").insert({
          organisation_id: co.orgId,
          who: "everyone",
          created_by: admin.id,
        } as never),
      ),
    ).toBe("42501");
    const boss = await makeLogin("rule-owner");
    const bossClient = await signIn(boss);
    const { data: orgId } = await bossClient.rpc("create_organisation", { p_name: "Rule Co" });
    const phone = await turnOn(bossClient);
    const mine = { p_organisation_id: orgId!, p_who: "pay" };
    expect((await bossClient.rpc("set_two_step_rule", mine)).error).toBeNull();
    expect((await bossClient.rpc("set_two_step_rule", mine)).error).toBeNull();
    const rows = (await bossClient.from("two_step_rules").select("who")).data!;
    expect(rows).toEqual([{ who: "pay" }]);
    // Required: it can't be turned off, not even by the owner who asked for it.
    expect(code(await bossClient.rpc("two_step_turn_off"))).toBe("MLTW4");
    // Asking less of people needs a code typed now, not one from this morning.
    const old = {
      ...(await claimsOf(bossClient)),
      amr: [...PASSWORD(), { method: "totp", timestamp: now() - 400 }],
    };
    await expect(
      withClaims(db, old, () =>
        db.query("select private.set_two_step_rule($1, 'nobody')", [orgId]),
      ),
    ).rejects.toMatchObject({ code: "MLTW2" });
    expect((await bossClient.rpc("set_two_step_rule", { ...mine, p_who: "everyone" })).data).toBe(
      false,
    );
    expect((await bossClient.rpc("set_two_step_rule", mine)).data).toBe(true);
    expect((await bossClient.rpc("set_two_step_rule", { ...mine, p_who: "nobody" })).data).toBe(
      true,
    );
    expect(
      (await adminClient().rpc("two_step_owner_emails", { p_organisation_id: orgId! })).data,
    ).toEqual([boss.email]);
    await typeCode(bossClient, phone);
    expect((await bossClient.rpc("two_step_turn_off")).data).toBe(true);
    await expect(db.query("update public.two_step_rules set who = 'pay'")).rejects.toMatchObject({
      code: "MLTWE",
    });
    await expect(db.query("delete from public.two_step_rules")).rejects.toMatchObject({
      code: "MLTWE",
    });
  });

  it("gives each person 14 days, then opens nothing until it is set up", async () => {
    const hr = await member(co.orgId, await makeLogin("due-hr"), "hr");
    const ops = await member(co.orgId, await makeLogin("due-ops"), "ops_manager");
    const check = (login: Login, setup: () => Promise<unknown>) =>
      withClaims(
        db,
        claims(login.id, PASSWORD()),
        async () => {
          const { rows } = await db.query<{
            overdue: boolean;
            days: number | null;
            passed: boolean;
          }>(
            `select overdue, passed, round(extract(epoch from due_at - now()) / 86400)::int as days
           from private.my_two_step()`,
          );
          return { ok: await trusted(), ...rows[0]! };
        },
        setup,
      );
    const both =
      (ruleDays: number, joinDays: number, who = "pay") =>
      async () => {
        await rule(who, ruleDays);
        await joined(hr.id, joinDays);
        await joined(ops.id, joinDays);
      };
    expect(await check(hr, both(13, 100))).toEqual({
      ok: true,
      overdue: false,
      passed: true,
      days: 1,
    });
    expect(await check(hr, both(15, 100))).toEqual({
      ok: false,
      overdue: true,
      passed: false,
      days: -1,
    });
    // Joined after the rule: 14 days from joining.
    expect(await check(hr, both(100, 2))).toEqual({
      ok: true,
      overdue: false,
      passed: true,
      days: 12,
    });
    // An ops manager doesn't see pay, so only "every manager" asks them.
    expect(await check(ops, both(15, 100))).toEqual({
      ok: true,
      overdue: false,
      passed: true,
      days: null,
    });
    expect(await check(ops, both(15, 100, "everyone"))).toMatchObject({ ok: false, overdue: true });
    // Widened yesterday: HR's days go on from the first rule, the ops manager's start now.
    const widened = async () => {
      await both(15, 100)();
      await rule("everyone", 1);
    };
    expect(await check(hr, widened)).toMatchObject({ ok: false, days: -1 });
    expect(await check(ops, widened)).toMatchObject({ ok: true, days: 13 });
    // Began to see pay yesterday, under a rule of long ago: 14 days from then, and only from then.
    const promoted = async () => {
      await both(100, 200)();
      await db.query("update public.memberships set role = 'hr' where user_id = $1", [ops.id]);
      await db.query(
        `update private.two_step_pay_since p set since = p.since - interval '1 day'
         from public.memberships m where m.id = p.membership_id and m.user_id = $1`,
        [ops.id],
      );
    };
    expect(await check(ops, promoted)).toMatchObject({ ok: true, days: 13 });
    // HR taken away and given back under the same rule: the days left then, never a fresh 14 (review P1).
    const backAgain = (ruleDays: number, awayDays: number) => async () => {
      await both(ruleDays, 400)();
      await db.query("update public.memberships set role = 'ops_manager' where user_id = $1", [
        hr.id,
      ]);
      await db.query(
        `update private.two_step_pay_since p set lost_at = p.lost_at - make_interval(days => $2)
         from public.memberships m where m.id = p.membership_id and m.user_id = $1`,
        [hr.id, awayDays],
      );
      await db.query("update public.memberships set role = 'hr' where user_id = $1", [hr.id]);
    };
    // The rule was 5 days old when they left for 180: 9 days, as then.
    expect(await check(hr, backAgain(185, 180))).toMatchObject({ ok: true, days: 9 });
    // Straight there and back gains nothing.
    expect(await check(hr, backAgain(5, 0))).toMatchObject({ ok: true, days: 9 });
    // None left: a day, not a stop the same minute.
    expect(await check(hr, backAgain(15, 0))).toMatchObject({ ok: true, days: 1 });
    expect(await check(hr, backAgain(300, 100))).toMatchObject({ ok: true, days: 1 });
    // The rule came while they were away: 14 days like anybody it newly asks.
    expect(await check(hr, backAgain(20, 60))).toMatchObject({ ok: true, days: 14 });
    // Already asked as a manager: a new role gives no more time.
    const askedBefore = async () => {
      await both(100, 200, "everyone")();
      await db.query("update public.memberships set role = 'hr' where user_id = $1", [ops.id]);
    };
    expect(await check(ops, askedBefore)).toMatchObject({ ok: false, overdue: true });
    // Taken back: nobody is asked.
    const back = async () => {
      await both(15, 100)();
      await rule("nobody", 0);
    };
    expect(await check(hr, back)).toMatchObject({ ok: true, days: null });

    // Past the date, for real: signs in, sees nothing, sets it up, works.
    await rule("pay", 15);
    await joined(hr.id, 100);
    try {
      const client = await signIn(hr);
      expect(await orgsSeen(client)).toBe(0);
      expect((await client.rpc("my_two_step")).data![0]).toMatchObject({
        is_on: false,
        overdue: true,
      });
      // A phone of whoever has the password isn't enough: the code from the person's own email is.
      await addDevice(client);
      expect(await orgsSeen(client)).toBe(0);
      expect(code(await client.rpc("two_step_turn_on"))).toBe("MLTWF");
      expect((await client.rpc("two_step_confirm_email", { p_code: "12345678" })).data).toBe(false);
      await confirmEmail(client);
      expect((await client.rpc("two_step_turn_on")).data).toBe(true);
      expect(await orgsSeen(client)).toBeGreaterThan(0);
    } finally {
      await rule("nobody", 0);
    }
  });
});

describe("a custom role that begins to show pay (review M4)", () => {
  it("gives its holders 14 days from then", async () => {
    const owner = await createTenantUser("two-step-role", "Role Co");
    const ops = await makeLogin("role-ops");
    const role = {
      p_organisation_id: owner.orgId,
      p_name: "Site lead",
      p_packs: ["ops_manager"],
      p_areas: ["people", "roster"],
    };
    const made = await owner.client.rpc("create_custom_role", role as never);
    expect(made.error).toBeNull();
    const { rows } = await db.query<{ id: string }>(
      "select id from public.custom_roles where organisation_id = $1",
      [owner.orgId],
    );
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, custom_role_id, created_at)
       values ($1, $2, 'custom', $3, now() - interval '200 days')`,
      [owner.orgId, ops.id, rows[0]!.id],
    );
    await rule("pay", 100, owner.orgId);
    const due = async () =>
      (
        await db.query<{ d: number | null }>(
          "select round(extract(epoch from private.two_step_due_at($1) - now()) / 86400)::int as d",
          [ops.id],
        )
      ).rows[0]!.d;
    expect(await due()).toBeNull();
    const edited = await owner.client.rpc("update_custom_role", {
      ...role,
      p_custom_role_id: rows[0]!.id,
      p_packs: ["ops_manager", "hr"],
      p_areas: ["people", "roster", "payroll"],
    } as never);
    expect(edited.error).toBeNull();
    expect(await due()).toBe(14);
  });
});

describe("a lost phone", () => {
  it("who may reset whom", async () => {
    const org = await createTenantUser("reset-who", "Reset Co");
    const make = async (role: string) => {
      const l = await member(org.orgId, await makeLogin(`reset-${role}`), role);
      return { ...l, client: await signIn(l) };
    };
    const [second, sup, admin, hr] = [
      await make("owner"),
      await make("super_admin"),
      await make("admin"),
      await make("hr"),
    ];
    const refusal = async (
      actor: { id: string },
      target: { id: string },
      setup?: () => Promise<unknown>,
    ) =>
      withClaims(
        db,
        null,
        async () => {
          const { rows } = await db.query<{ r: string | null }>(
            "select private.two_step_reset_refusal($1, $2, $3) as r",
            [org.orgId, actor.id, target.id],
          );
          return rows[0]!.r;
        },
        setup,
      );
    expect(await refusal(org, hr)).toBeNull();
    expect(await refusal(org, second)).toBeNull();
    expect(await refusal(sup, admin)).toBeNull();
    expect(await refusal(sup, second)).toBe("MLTW7");
    expect(await refusal(admin, hr)).toBe("MLTW7");
    expect(await refusal(hr, admin)).toBe("MLTW7");
    expect(await refusal(org, org)).toBe("MLTW8");
    expect(await refusal(org, co)).toBe("MLTW7");
    expect(await refusal(co, hr)).toBe("MLTW7");
    // Another company of theirs, or Metalira's own team: not an owner's to take off.
    expect(
      await refusal(org, hr, () =>
        db.query(
          "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'line_manager')",
          [co.orgId, hr.id],
        ),
      ),
    ).toBe("MLTW9");
    expect(
      await refusal(org, hr, () =>
        db.query(
          "insert into private.platform_admins (user_id, role, since) values ($1, 'support', now())",
          [hr.id],
        ),
      ),
    ).toBe("MLTW9");

    // The reset itself.
    const args = { p_organisation_id: org.orgId, p_user_id: hr.id, p_reason: "Lost her phone" };
    expect(code(await org.client.rpc("reset_two_step", args))).toBe("MLTWA");
    for (let i = 0; i < 3; i += 1) {
      const c = await signIn(hr);
      await turnOn(c);
      expect(code(await admin.client.rpc("reset_two_step", args))).toBe("MLTW7");
      expect((await org.client.rpc("reset_two_step", args)).error).toBeNull();
      expect(await orgsSeen(c)).toBe(0); // signed out everywhere
      const back = await signIn(hr);
      expect(await orgsSeen(back)).toBeGreaterThan(0); // the password is enough again
    }
    await turnOn(await signIn(hr));
    expect(code(await org.client.rpc("reset_two_step", args))).toBe("MLTWB");
    const team = (await org.client.rpc("two_step_team", { p_organisation_id: org.orgId })).data!;
    expect(team.find((t) => t.user_id === hr.id)).toMatchObject({ is_on: true, can_reset: true });
    expect(team.find((t) => t.user_id === org.id)).toMatchObject({
      is_on: false,
      can_reset: false,
    });
    expect(
      (await hr.client.rpc("two_step_team", { p_organisation_id: org.orgId })).data ?? [],
    ).toEqual([]);
    const kept = await db.query("select reason from private.two_step_resets where user_id = $1", [
      hr.id,
    ]);
    expect(kept.rows).toEqual([{ reason: null }, { reason: null }, { reason: null }]);
    const { rows } = await db.query<{ n: string }>(
      "select count(*) as n from public.audit_log where organisation_id = $1 and action = 'two_step.reset' and reason = 'Lost her phone'",
      [org.orgId],
    );
    expect(rows[0]!.n).toBe("3");
    // A reset closes the solo paths for 14 days.
    const { rows: solo } = await db.query<{ ok: boolean }>(
      "select private.solo_recent_recovery($1) as ok",
      [hr.id],
    );
    expect(solo[0]!.ok).toBe(true);
    await expect(db.query("delete from private.two_step_resets")).rejects.toMatchObject({
      code: "MLTWE",
    });
  });

  describe("the only owner, through Metalira support", () => {
    let support: Login;
    let supportClient: Client;
    beforeAll(async () => {
      support = await makeLogin("ts-support");
      await db.query(
        "insert into private.platform_admins (user_id, role, since) values ($1, 'support', now() - interval '1 day')",
        [support.id],
      );
      supportClient = await signIn(support);
      await addDevice(supportClient);
    });
    afterAll(async () => {
      await db.query(
        "update private.platform_admins set removed_at = now(), removed_reason = 'removed' where user_id = $1",
        [support.id],
      );
    });

    async function soleOwner(label: string) {
      const login = await makeLogin(label);
      const client = await signIn(login);
      const { data: orgId } = await client.rpc("create_organisation", { p_name: "Sole Co" });
      const phone = await turnOn(client);
      return { login, client, orgId: orgId!, phone };
    }
    const start = (orgId: string, userId: string) =>
      supportClient.rpc("platform_admin_support_two_step_start", {
        p_organisation_id: orgId,
        p_user_id: userId,
        p_reason: "Phone stolen, called us",
      });
    async function confirmed(orgId: string, userId: string) {
      const started = await start(orgId, userId);
      expect(started.error).toBeNull();
      const id = (started.data as { reset_id: string }).reset_id;
      const [a, b] = [randomUUID(), randomUUID()];
      const admin = adminClient();
      expect(
        (
          await admin.rpc("two_step_support_reset_issue", {
            p_reset_id: id,
            p_confirm_hash: bytea(a),
          })
        ).data,
      ).toHaveLength(1);
      const done = await admin.rpc("two_step_support_reset_confirm", {
        p_reset_id: id,
        p_confirm_hash: bytea(a),
        p_cancel_hash: bytea(b),
      });
      expect(done.error).toBeNull();
      return { id, confirm: a, cancel: b, due: done.data![0]!.due_at };
    }
    const age = (id: string) =>
      // As three days passing: the guard keeps a confirmed step, so it is off for this one line.
      db.query("begin").then(async () => {
        await db.query(
          "alter table private.two_step_support_resets disable trigger two_step_support_resets_guard",
        );
        await db.query(
          "update private.two_step_support_resets set due_at = now() - interval '1 minute' where id = $1",
          [id],
        );
        await db.query(
          "alter table private.two_step_support_resets enable trigger two_step_support_resets_guard",
        );
        await db.query("commit");
      });

    it("changes nothing until confirmed and 3 days later; then the password alone opens the app", async () => {
      const s = await soleOwner("sole-1");
      const r = await confirmed(s.orgId, s.login.id);
      expect(Date.parse(r.due) - Date.now()).toBeGreaterThan(71.9 * 3_600_000);
      const early = await signIn(s.login);
      expect((await early.rpc("two_step_apply_my_reset")).data).toBe(false);
      expect((await adminClient().rpc("two_step_support_resets_due")).data).not.toContain(
        s.login.id,
      );
      expect(await orgsSeen(early)).toBe(0);
      await age(r.id);
      expect((await early.rpc("two_step_apply_my_reset")).data).toBe(true);
      expect(await orgsSeen(early)).toBeGreaterThan(0);
      expect(await orgsSeen(s.client)).toBe(0);
      const { rows } = await db.query<{ b: string }>(
        "select private.solo_recent_recovery($1)::text as b",
        [s.login.id],
      );
      expect(rows[0]!.b).toBe("true");
      const log = await db.query<{ action: string; actor_id: string | null }>(
        "select action, actor_id from public.audit_log where organisation_id = $1 and action like 'metalira_support.two_step%' order by at",
        [s.orgId],
      );
      expect(log.rows).toEqual([
        { action: "metalira_support.two_step_reset_started", actor_id: null },
        { action: "metalira_support.two_step_reset_done", actor_id: null },
      ]);
    });

    it("the daily job does the same", async () => {
      const s = await soleOwner("sole-job");
      const r = await confirmed(s.orgId, s.login.id);
      await age(r.id);
      expect((await adminClient().rpc("two_step_support_resets_due")).data).toContain(s.login.id);
      expect(await orgsSeen(await signIn(s.login))).toBeGreaterThan(0);
    });

    it("stops from the cancel link, and when a code is typed", async () => {
      const s = await soleOwner("sole-2");
      const admin = adminClient();
      const r = await confirmed(s.orgId, s.login.id);
      expect(
        (
          await admin.rpc("two_step_support_reset_lookup", {
            p_reset_id: r.id,
            p_hash: bytea(r.confirm),
          })
        ).data,
      ).toEqual([]);
      expect(
        (
          await admin.rpc("two_step_support_reset_lookup", {
            p_reset_id: r.id,
            p_hash: bytea(r.cancel),
          })
        ).data,
      ).toMatchObject([{ step: "cancel" }]);
      expect(
        code(
          await admin.rpc("two_step_support_reset_cancel", {
            p_reset_id: r.id,
            p_cancel_hash: bytea("wrong"),
          }),
        ),
      ).toBe("MLTWC");
      expect(
        (
          await admin.rpc("two_step_support_reset_cancel", {
            p_reset_id: r.id,
            p_cancel_hash: bytea(r.cancel),
          })
        ).data,
      ).toBe(s.login.id);
      expect(
        code(
          await admin.rpc("two_step_support_reset_cancel", {
            p_reset_id: r.id,
            p_cancel_hash: bytea(r.cancel),
          }),
        ),
      ).toBe("MLTWC");
      expect(
        code(
          await admin.rpc("two_step_support_reset_confirm", {
            p_reset_id: r.id,
            p_confirm_hash: bytea(r.confirm),
            p_cancel_hash: bytea("x"),
          }),
        ),
      ).toBe("MLTWC");

      const again = await confirmed(s.orgId, s.login.id);
      const client = await signIn(s.login);
      await typeCode(client, s.phone);
      await client.rpc("two_step_code_right");
      // Younger than 14 days: the phone may be a thief's, so its code stops nothing (review M3).
      expect(
        (
          await admin.rpc("two_step_support_reset_lookup", {
            p_reset_id: again.id,
            p_hash: bytea(again.cancel),
          })
        ).data,
      ).toHaveLength(1);
      await db.query(
        "update private.two_step_logins set turned_on_at = now() - interval '15 days' where user_id = $1",
        [s.login.id],
      );
      await client.rpc("two_step_code_right");
      expect(
        (
          await admin.rpc("two_step_support_reset_lookup", {
            p_reset_id: again.id,
            p_hash: bytea(again.cancel),
          })
        ).data,
      ).toEqual([]);
      expect(await orgsSeen(client)).toBeGreaterThan(0);
    });

    it("has no reason left once two-step was turned off, on again or cleared (review L1)", async () => {
      const s = await soleOwner("sole-stale");
      const r = await confirmed(s.orgId, s.login.id);
      await typeCode(s.client, s.phone);
      expect((await s.client.rpc("two_step_turn_off")).data).toBe(true);
      await turnOn(s.client);
      const { rows } = await db.query(
        "select cancelled_how from private.two_step_support_resets where id = $1",
        [r.id],
      );
      expect(rows).toEqual([{ cancelled_how: "changed" }]);
      const next = await confirmed(s.orgId, s.login.id);
      await db.query("select private.two_step_clear_login($1)", [s.login.email]);
      const after = await db.query(
        "select cancelled_how from private.two_step_support_resets where id = $1",
        [next.id],
      );
      expect(after.rows).toEqual([{ cancelled_how: "reset" }]);
    });

    it("helps when everybody who could is stuck as well (review L2)", async () => {
      const s = await soleOwner("sole-both");
      const other = await member(s.orgId, await makeLogin("sole-both-2"), "owner");
      const otherClient = await signIn(other);
      await turnOn(otherClient);
      // The other owner's sign-in from today can still help.
      expect(code(await start(s.orgId, s.login.id))).toBe("MLTWD");
      // Ending their sessions, which takes only their password, changes nothing.
      await db.query("delete from auth.sessions where user_id = $1", [other.id]);
      await signIn(other);
      expect(code(await start(s.orgId, s.login.id))).toBe("MLTWD");
      await db.query(
        "update private.two_step_logins set last_code_at = now() - interval '15 days' where user_id = $1",
        [other.id],
      );
      expect((await start(s.orgId, s.login.id)).error).toBeNull();
    });

    it("isn't for someone the company can help, and nobody but the server uses the links", async () => {
      const s = await soleOwner("sole-3");
      const helper = await member(s.orgId, await makeLogin("sole-3-second"), "owner");
      expect(code(await start(s.orgId, s.login.id))).toBe("MLTWD");
      expect(code(await start(s.orgId, helper.id))).toBe("MLTWA");
      for (const c of [s.client, supportClient, anonClient()]) {
        expect(code(await c.rpc("two_step_support_resets_due"))).toBe("42501");
        expect(code(await c.rpc("two_step_people", { p_user_id: s.login.id }))).toBe("42501");
      }
      expect(
        code(
          await s.client.rpc("platform_admin_support_two_step_start", {
            p_organisation_id: s.orgId,
            p_user_id: s.login.id,
            p_reason: "Let me in please",
          }),
        ),
      ).toBe("MLPA1");
    });
  });

  it("the database owner can clear one login; no API role can", async () => {
    const login = await member(co.orgId, await makeLogin("clear"), "admin");
    await turnOn(await signIn(login));
    for (const r of ["anon", "authenticated", "service_role"]) {
      const { rows } = await db.query<{ ok: boolean }>(
        "select has_function_privilege($1, 'private.two_step_clear_login(text)', 'execute') as ok",
        [r],
      );
      expect(rows[0]!.ok).toBe(false);
    }
    const { rows } = await db.query<{ t: string }>("select private.two_step_clear_login($1) as t", [
      login.email.toUpperCase(),
    ]);
    expect(rows[0]!.t).toContain("off for that login");
    expect(await orgsSeen(await signIn(login))).toBeGreaterThan(0);
  });
});

describe("what a session may still call before the code", () => {
  it("nothing in private but the doors opened on purpose", async () => {
    const { rows } = await db.query<{ f: string }>(
      `select p.oid::regprocedure::text as f from pg_proc p
       where p.pronamespace = 'private'::regnamespace and p.proname like '%two\\_step%'
         and has_function_privilege('authenticated', p.oid, 'execute') order by 1`,
    );
    expect(rows.map((r) => r.f.replace("private.", ""))).toEqual([
      "my_two_step()",
      "platform_admin_support_two_step_start(uuid,uuid,text)",
      "reset_two_step(uuid,uuid,text)",
      "set_two_step_rule(uuid,text)",
      "two_step_apply_my_reset()",
      "two_step_code_right()",
      "two_step_code_wrong()",
      "two_step_confirm_email(text)",
      "two_step_start_clean()",
      "two_step_team(uuid)",
      "two_step_try_code()",
      "two_step_turn_off()",
      "two_step_turn_on()",
    ]);
    // liveClaims is what every other suite signs in with: a login with no session row is nobody.
    expect(
      await withClaims(db, JSON.parse(await liveClaims(db, { role: "service_role" })), trusted),
    ).toBe(true);
  });
});
