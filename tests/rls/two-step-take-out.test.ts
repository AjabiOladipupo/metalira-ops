/**
 * Slice 2.6a: the way back out (supabase/take-out/two-step-sign-in.sql, docs/OPERATIONS.md). Run in a
 * transaction that is rolled back, so the rest of the suite keeps the check.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { createTenantUser, pgClient, type TenantUser } from "./helpers/supabase";
import {
  inside,
  makeLogin,
  member,
  PUT_BACK,
  signIn,
  TAKE_OUT,
  turnOn,
  withClaims,
} from "./helpers/two-step";

/** The body slice GS.1 left in force on the live database (24 Dec 2026), as md5(prosrc). */
const BEFORE = "b81eccf37865592a7d6eadd194528590";

let db: pg.Client;
let co: TenantUser;

beforeAll(async () => {
  db = await pgClient();
  co = await createTenantUser("take-out", "Take Out Co");
});
afterAll(async () => {
  await db?.end();
});

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.query<{ v: T }>(sql, params)).rows[0]!.v;

describe("the take-out file", () => {
  it("puts the whole old check back, word for word, and the app stops asking", async () => {
    await withClaims(db, null, async () => {
      expect(
        await one(
          "select md5(prosrc) as v from pg_proc where oid = 'private.session_trusted()'::regprocedure",
        ),
      ).not.toBe(BEFORE);
      await db.query(inside(TAKE_OUT));
      const { rows } = await db.query<{ src: string; def: boolean; vol: string; acl: string }>(
        `select prosrc as src, prosecdef as def, provolatile as vol, proacl::text as acl
         from pg_proc where oid = 'private.session_trusted()'::regprocedure`,
      );
      expect(createHash("md5").update(rows[0]!.src).digest("hex")).toBe(BEFORE);
      expect(rows[0]).toMatchObject({ def: true, vol: "s" });
      expect(rows[0]!.acl).toContain("authenticated=X");
      expect(rows[0]!.src).toContain("private.session_live()");
      expect(rows[0]!.src).toContain("private.login_banned(t.uid)");
      expect(rows[0]!.src).toContain("private.google_session_trusted()");
      expect(await one("select private.two_step_enforced() as v")).toBe(false);
    });
  });

  it("lets someone half way through the code page in, and keeps a ban, a revoked session and Google's rule", async () => {
    const login = await member(co.orgId, await makeLogin("half-way"), "admin");
    await turnOn(await signIn(login));
    const half = await signIn(login); // password typed, no code yet
    const { data } = await half.auth.getSession();
    const token = JSON.parse(
      Buffer.from(data.session!.access_token.split(".")[1]!, "base64url").toString("utf8"),
    ) as Record<string, unknown>;
    const trusted = () => one<boolean>("select private.session_trusted() as v");
    const google = { ...token, amr: [{ method: "oauth", timestamp: 1 }] };
    await withClaims(db, token, async () => {
      expect(await trusted()).toBe(false);
      // The same connection, its plans already made.
      await db.query(inside(TAKE_OUT));
      expect(await trusted()).toBe(true);
      expect(await one("select count(*)::int as v from private.my_two_step()")).toBe(0);
      expect(await one("select private.fresh_password_sign_in(interval '5 minutes') as v")).toBe(
        true,
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(google)]);
      expect(await trusted()).toBe(false); // no Google account on this login
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ ...token, session_id: randomUUID() }),
      ]);
      expect(await trusted()).toBe(false);
      await db.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify(token)]);
      await db.query("savepoint banned");
      await db.query(
        `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by)
         values ($1, 'ban', 'Test ban', $2)`,
        [co.orgId, co.id],
      );
      expect(await trusted()).toBe(false);
      await db.query("rollback to banned");
      // The admin portal still wants its own code.
      expect(await one("select private.platform_admin_role() as v")).toBeNull();
    });
  });

  it("goes back in with the other file, and gives everybody their 14 days again", async () => {
    const hr = await member(co.orgId, await makeLogin("put-back"), "hr");
    const claims = {
      sub: hr.id,
      role: "authenticated",
      aal: "aal1",
      amr: [{ method: "password", timestamp: 1 }],
    };
    const trusted = () => one<boolean>("select private.session_trusted() as v");
    const now = () =>
      one("select prosrc as v from pg_proc where oid = 'private.session_trusted()'::regprocedure");
    await withClaims(
      db,
      claims,
      async () => {
        const with26a = await now();
        expect(await trusted()).toBe(false); // 15 days after the rule
        await db.query(inside(TAKE_OUT));
        expect(await trusted()).toBe(true);
        await db.query(inside(PUT_BACK));
        expect(await now()).toBe(with26a);
        expect(await one("select private.two_step_enforced() as v")).toBe(true);
        expect(await trusted()).toBe(true);
        expect(
          await one(
            "select round(extract(epoch from private.two_step_due_at($1) - now()) / 86400)::int as v",
            [hr.id],
          ),
        ).toBe(14);
        // Somebody who has it on is asked again at once.
        await db.query("insert into private.two_step_logins (user_id) values ($1)", [hr.id]);
        await db.query(
          `insert into auth.mfa_factors (id, user_id, factor_type, status, created_at, updated_at, secret)
           values (gen_random_uuid(), $1, 'totp', 'verified', now(), now(), 'x')`,
          [hr.id],
        );
        expect(await trusted()).toBe(false);
      },
      async () => {
        await db.query(
          `insert into public.two_step_rules (organisation_id, who, created_by, created_at)
           values ($1, 'pay', $2, now() - interval '15 days')`,
          [co.orgId, co.id],
        );
        await db.query(
          "update public.memberships set created_at = now() - interval '90 days' where user_id = $1",
          [hr.id],
        );
      },
    );
  });

  it("is one step: begin first, commit last, and it isn't a migration", () => {
    for (const file of [TAKE_OUT, PUT_BACK]) {
      const lines = file.split("\n").filter((l) => l.trim() && !l.startsWith("--"));
      expect(lines[0]).toBe("begin;");
      expect(lines.at(-1)).toBe("commit;");
    }
  });
});
