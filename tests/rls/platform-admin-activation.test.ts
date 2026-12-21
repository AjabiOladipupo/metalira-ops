/**
 * Slice 11.15, the admin portal's activation read against the real database (migration
 * 20261223110000_admin_activation; docs/PHASE_11.md "What 11.15 built"):
 * - Only an admin at aal2 reads it, in both modes; customers, aal1 sessions and Lira are refused;
 *   anon runs nothing and the milestone helper is closed to signed-in users.
 * - One company: five dates and nothing else (keys pinned); refused on the admin's own company
 *   (MLPAC) and on an unknown one (MLPAI). The funnel needs no own-company refusal.
 * - The funnel by sign-up month equals a hand-built fixture to the row (three companies, one test
 *   account left out), the Head office and a services company's "No fixed site" never count as a
 *   first site, a step after 30 days counts only in "ever", and src/lib/admin/activation.ts works
 *   out the same days and counts from the company reads.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  companyActivation,
  FUNNEL_WINDOWS,
  lagosDate,
  MILESTONES,
  type CompanyActivationInput,
} from "@/lib/admin/activation";

import {
  createTenantUser,
  createTestUser,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let db: pg.Client;
let ownerAdmin: TenantUser; // an owner admin who also owns a customer company
let billing: TestUser;
let readOnly: TestUser;
let support: TestUser;
let customer: TenantUser; // a customer company's owner, not an admin

type Level = "aal2" | "aal1";

async function as<T extends pg.QueryResultRow = Record<string, unknown>>(
  user: { id: string },
  sql: string,
  params: unknown[] = [],
  level: Level = "aal2",
  extra?: () => Promise<unknown>,
): Promise<pg.QueryResult<T>> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, {
      sub: user.id,
      role: "authenticated",
      aal: level,
      amr:
        level === "aal2"
          ? [
              { method: "totp", timestamp: 2 },
              { method: "password", timestamp: 1 },
            ]
          : [{ method: "password", timestamp: 1 }],
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra) await extra();
    await db.query("set local role authenticated");
    const result = await db.query<T>(sql, params);
    await db.query("commit");
    return result;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function makeAdmin(userId: string, role: string): Promise<void> {
  await db.query(
    "insert into private.platform_admins (user_id, role, since) values ($1, $2, now() - interval '1 minute')",
    [userId, role],
  );
}

type Window = { eligible: number } & Record<string, number>;
type Cohort = {
  month: string;
  signed_up: number;
  ever: Record<string, number>;
  windows: Record<string, Window>;
};

async function funnelOf(
  user: { id: string },
  months?: number,
): Promise<{ today: string; cohorts: Cohort[] }> {
  const { rows } = await as<{ f: { today: string; cohorts: Cohort[] } }>(
    user,
    months === undefined
      ? "select public.platform_admin_activation() as f"
      : "select public.platform_admin_activation(null, $1) as f",
    months === undefined ? [] : [months],
  );
  return rows[0]!.f;
}

async function companyOf(
  user: { id: string },
  orgId: string,
): Promise<Record<string, string | null>> {
  const { rows } = await as<{ c: Record<string, string | null> }>(
    user,
    "select public.platform_admin_activation($1) as c",
    [orgId],
  );
  return rows[0]!.c;
}

let today = "";
const DAY = 86_400_000;

/** The month five months back, day 10, 10:00 UTC: the sign-up instant of company A. */
function baseInstant(): number {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const index = y * 12 + (m - 1) - 5;
  return Date.UTC(Math.floor(index / 12), index % 12, 10, 10, 0, 0);
}
const iso = (ms: number) => new Date(ms).toISOString();
const monthOf = (ms: number) => `${iso(ms).slice(0, 7)}-01`;

/** Rows are written as the database owner with triggers and foreign keys off: dates are the test. */
async function asOwner(work: () => Promise<void>): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await work();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function setSignup(orgId: string, at: string): Promise<void> {
  await asOwner(async () => {
    await db.query("update public.organisations set created_at = $2 where id = $1", [orgId, at]);
    // The Head office every company gets on sign-up is made with the company.
    await db.query(
      "update public.sites set created_at = $2 where organisation_id = $1 and kind = 'office'",
      [orgId, at],
    );
  });
}

async function addClientSite(orgId: string, at: string, placeholder = false): Promise<void> {
  await asOwner(async () => {
    await db.query(
      `insert into public.sites (organisation_id, kind, client_id, name, is_placeholder, created_at)
       values ($1, 'client', $2, $3, $4, $5)`,
      [
        orgId,
        randomUUID(),
        placeholder ? "No fixed site" : `Site ${randomUUID().slice(0, 6)}`,
        placeholder,
        at,
      ],
    );
  });
}

async function addOffice(orgId: string, at: string): Promise<void> {
  await asOwner(async () => {
    await db.query(
      `insert into public.sites (organisation_id, kind, name, created_at) values ($1, 'office', $2, $3)`,
      [orgId, `Branch ${randomUUID().slice(0, 6)}`, at],
    );
  });
}

async function addRoster(orgId: string, at: string): Promise<void> {
  await asOwner(async () => {
    await db.query(
      `insert into public.roster_publications (organisation_id, site_id, week_start, version, snapshot, published_at)
       values ($1, $2, date '2026-06-01', 1, '[]'::jsonb, $3)`,
      [orgId, randomUUID(), at],
    );
  });
}

async function addPunch(orgId: string, kind: "in" | "out", at: string): Promise<void> {
  await asOwner(async () => {
    await db.query(
      `insert into public.punches (
         organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time,
         recorded_at, time_source, clock_drift_seconds, geofence_result, flags, payload_hash
       ) values ($1::uuid, $2::uuid, $3::text, $4::uuid, $5::uuid, $6::timestamptz, $6::timestamptz,
         'elapsed', 0, 'unknown', array['no_shift', 'no_location', 'no_selfie'], md5($5::uuid::text))`,
      [orgId, randomUUID(), kind, randomUUID(), randomUUID(), at],
    );
  });
}

async function addInvoice(
  orgId: string,
  lifecycle: "draft" | "posted",
  at: string,
  number: number,
): Promise<void> {
  await asOwner(async () => {
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    const id = randomUUID();
    await db.query(
      `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from,
         period_to, priced_on, vat_treatment, vat_rate_bps, client_deducts_wht,
         client_withholds_vat, subtotal_kobo, vatable_kobo, vat_kobo, total_kobo,
         expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256, created_by)
       values ($1, $2, $3, $4, '2026-10-01', '2026-10-31', date '2026-10-31', 'not_registered', 750,
         'expected', false, 10000000, 0, 0, 10000000, 200000, 0, $5, $6)`,
      [id, orgId, randomUUID(), randomUUID(), "a".repeat(64), randomUUID()],
    );
    if (lifecycle === "posted") {
      await db.query(
        `update public.invoices
         set lifecycle = 'posted', number = $3, number_value = $4,
           issue_date = date '2026-10-31', due_date = date '2026-10-31' + 30,
           terms_days = 30, organisation_bank_account_id = $5, posted_by = $6, posted_at = $7::timestamptz,
           supplier_legal_name = 'Activation Test Ltd', supplier_tin = '12345678-0001',
           client_legal_name = 'Activation Client Ltd'
         where id = $1 and organisation_id = $2`,
        [
          id,
          orgId,
          `INV-${String(number).padStart(4, "0")}`,
          number,
          randomUUID(),
          randomUUID(),
          at,
        ],
      );
    }
  });
}

async function addReleasedRun(orgId: string, at: string, periodStart: string): Promise<void> {
  const [prepared, submitted, approved, released] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  // The payroll run guard (ENABLE ALWAYS) refuses a run written directly as released, so the
  // table's user triggers are off for this one insert and put back exactly as they were in the
  // same transaction (as tests/rls/margins.test.ts). Rule sets and people have no foreign keys here.
  const triggers = `select tgrelid::regclass::text as t, tgname, tgenabled
    from pg_trigger where not tgisinternal and tgrelid = 'public.payroll_runs'::regclass
    order by 1, 2`;
  const enable: Record<string, string> = {
    A: "enable always",
    O: "enable",
    R: "enable replica",
    D: "disable",
  };
  await asOwner(async () => {
    const before = (await db.query<{ t: string; tgname: string; tgenabled: string }>(triggers))
      .rows;
    await db.query("alter table public.payroll_runs disable trigger user");
    await db.query(
      `insert into public.payroll_runs (organisation_id, status, period_start, period_end, pay_date,
         rule_set_id, prepared_by, submitted_at, submitted_by, approved_at, approved_by,
         released_at, released_by)
       values ($1::uuid, 'released', $2::date, $2::date + 27, $2::date + 27, $3::uuid, $4::uuid,
         $5::timestamptz, $6::uuid, $5::timestamptz, $7::uuid, $5::timestamptz, $8::uuid)`,
      [orgId, periodStart, randomUUID(), prepared, at, submitted, approved, released],
    );
    for (const r of before) {
      await db.query(`alter table ${r.t} ${enable[r.tgenabled]} trigger "${r.tgname}"`);
    }
    expect((await db.query(triggers)).rows).toEqual(before);
  });
}

// The hand-built fixture: days from each company's sign-up (Lagos calendar days).
const FIXTURE = {
  a: { signUpDay: 0, hour: 10, minute: 0, site: 3, roster: 5, clock: 9, invoice: 20, payroll: 40 },
  b: {
    signUpDay: 1,
    hour: 23,
    minute: 30,
    site: 8,
    roster: null,
    clock: 14,
    invoice: 31,
    payroll: null,
  },
  c: {
    signUpDay: 2,
    hour: 10,
    minute: 0,
    site: null,
    roster: null,
    clock: null,
    invoice: null,
    payroll: null,
  },
} as const;

let A: TenantUser;
let B: TenantUser;
let C: TenantUser;
let T: TenantUser; // a test account with every step reached: never counted
let baseline: Cohort;

function signupAt(f: { signUpDay: number; hour: number; minute: number }): number {
  return baseInstant() + f.signUpDay * DAY + (f.hour - 10) * 3_600_000 + f.minute * 60_000;
}

beforeAll(async () => {
  db = await pgClient();
  const suffix = randomUUID().slice(0, 6);
  ownerAdmin = await createTenantUser("act-owner", `Activation Admin Own Co ${suffix}`);
  billing = await createTestUser("act-billing");
  readOnly = await createTestUser("act-readonly");
  support = await createTestUser("act-support");
  customer = await createTenantUser("act-customer", `Activation Customer Co ${suffix}`);
  await makeAdmin(ownerAdmin.id, "owner");
  await makeAdmin(billing.id, "billing");
  await makeAdmin(readOnly.id, "read_only");
  await makeAdmin(support.id, "support");
  today = (await db.query<{ d: string }>("select private.subscription_today()::text as d")).rows[0]!
    .d;

  const before = await funnelOf(readOnly, 12);
  baseline = before.cohorts.find((c) => c.month === monthOf(baseInstant()))!;

  A = await createTenantUser("act-a", `Activation A ${suffix}`);
  B = await createTenantUser("act-b", `Activation B ${suffix}`);
  C = await createTenantUser("act-c", `Activation C ${suffix}`);
  T = await createTenantUser("act-t", `Activation Test Account ${suffix}`);

  const signup = {
    a: iso(signupAt(FIXTURE.a)),
    b: iso(signupAt(FIXTURE.b)),
    c: iso(signupAt(FIXTURE.c)),
  };
  await setSignup(A.orgId, signup.a);
  await setSignup(B.orgId, signup.b);
  await setSignup(C.orgId, signup.c);
  await setSignup(T.orgId, signup.a);

  const plus = (base: string, days: number) => iso(Date.parse(base) + days * DAY);

  // Company A: every step. Also: the earlier things that must not count.
  await addClientSite(A.orgId, plus(signup.a, 1), true); // "No fixed site": never a first site
  await addClientSite(A.orgId, plus(signup.a, FIXTURE.a.site));
  await addClientSite(A.orgId, plus(signup.a, 30)); // a later site changes nothing
  await addRoster(A.orgId, plus(signup.a, FIXTURE.a.roster));
  await addRoster(A.orgId, plus(signup.a, 12));
  await addPunch(A.orgId, "out", plus(signup.a, 2)); // a clock-out is not a clock-in
  await addPunch(A.orgId, "in", plus(signup.a, FIXTURE.a.clock));
  await addPunch(A.orgId, "in", plus(signup.a, 31));
  await addInvoice(A.orgId, "draft", plus(signup.a, 4), 1); // a draft is not posted
  await addInvoice(A.orgId, "posted", plus(signup.a, FIXTURE.a.invoice), 2);
  await addInvoice(A.orgId, "posted", plus(signup.a, 25), 3);
  await addReleasedRun(A.orgId, plus(signup.a, FIXTURE.a.payroll), "2026-01-01");

  // Company B: a second office (not the Head office), a clock-in on day 14, an invoice on day 31.
  await addClientSite(B.orgId, plus(signup.b, 1), true);
  await addOffice(B.orgId, plus(signup.b, FIXTURE.b.site));
  await addPunch(B.orgId, "in", plus(signup.b, FIXTURE.b.clock));
  await addInvoice(B.orgId, "posted", plus(signup.b, FIXTURE.b.invoice), 1);

  // Company C: only its Head office. Company T: every step, labelled a test account.
  await addClientSite(T.orgId, plus(signup.a, 1));
  await addRoster(T.orgId, plus(signup.a, 1));
  await addPunch(T.orgId, "in", plus(signup.a, 1));
  await addInvoice(T.orgId, "posted", plus(signup.a, 1), 1);
  await addReleasedRun(T.orgId, plus(signup.a, 1), "2026-01-01");
  await db.query(
    "insert into private.platform_company_labels (subject_organisation_id, kind, added_by) values ($1, 'test', $2)",
    [T.orgId, ownerAdmin.id],
  );
});

afterAll(async () => {
  if (db) {
    await db.query(
      `update private.platform_admins set removed_at = now(), removed_reason = 'removed'
       where removed_at is null and user_id = any($1::uuid[])`,
      [[ownerAdmin?.id, billing?.id, readOnly?.id, support?.id].filter(Boolean)],
    );
    await db.end();
  }
});

describe("who reads", () => {
  it("a customer, an aal1 admin session and Lira are refused, in both modes", async () => {
    for (const sql of [
      "select public.platform_admin_activation()",
      `select public.platform_admin_activation('${A.orgId}')`,
    ]) {
      await expect(as(customer, sql)).rejects.toMatchObject({ code: "MLPA1" });
      await expect(as(readOnly, sql, [], "aal1")).rejects.toMatchObject({ code: "MLPA1" });
      await expect(
        as(readOnly, sql, [], "aal2", () =>
          db.query("select set_config('metalira.audit_channel', 'lira', true)"),
        ),
      ).rejects.toMatchObject({ code: "MLPA0" });
    }
  });

  it("anon executes none of it and the milestone helper is closed to signed-in users", async () => {
    const { rows } = await db.query<{ f: string; anon: boolean; auth: boolean }>(
      `select p.oid::regprocedure::text as f,
         has_function_privilege('anon', p.oid, 'execute') as anon,
         has_function_privilege('authenticated', p.oid, 'execute') as auth
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private')
         and p.proname in ('platform_admin_activation', 'platform_admin_milestones')`,
    );
    expect(rows.length).toBe(3);
    expect(rows.filter((r) => r.anon)).toEqual([]);
    expect(
      rows
        .filter((r) => r.auth)
        .map((r) => r.f)
        .sort(),
    ).toEqual([
      "platform_admin_activation(uuid,integer)",
      "private.platform_admin_activation(uuid,integer)",
    ]);
  });

  it("every admin role reads the funnel and a customer's dates", async () => {
    for (const admin of [ownerAdmin, billing, readOnly, support]) {
      expect((await funnelOf(admin)).cohorts.length).toBe(12);
      expect((await companyOf(admin, A.orgId)).signed_up_at).toBeTruthy();
    }
  });
});

describe("one company", () => {
  it("returns the five dates and nothing else", async () => {
    const a = await companyOf(readOnly, A.orgId);
    expect(Object.keys(a).sort()).toEqual([
      "first_clock_in_at",
      "first_invoice_at",
      "first_payroll_at",
      "first_roster_at",
      "first_site_at",
      "organisation_id",
      "signed_up_at",
      "today",
    ]);
  });

  it("gives the days of the hand-built fixture", async () => {
    const days = async (org: TenantUser) =>
      companyActivation(
        (await companyOf(readOnly, org.orgId)) as unknown as CompanyActivationInput,
      ).rows.map((r) => r.days);
    expect(await days(A)).toEqual([3, 5, 9, 20, 40]);
    // B signed up at 23:30 UTC, which is the next calendar day in Lagos: its days count from there.
    expect(await days(B)).toEqual([8, null, 14, 31, null]);
    expect(await days(C)).toEqual([null, null, null, null, null]);
    // 23:30 UTC on day 1 is day 2 in Lagos.
    expect(lagosDate(iso(signupAt(FIXTURE.b)))).toBe(lagosDate(iso(baseInstant() + 2 * DAY)));
  });

  it("is refused on the admin's own company (MLPAC) and on an unknown one (MLPAI), and reads a test account", async () => {
    await expect(companyOf(ownerAdmin, ownerAdmin.orgId)).rejects.toMatchObject({ code: "MLPAC" });
    await expect(companyOf(readOnly, randomUUID())).rejects.toMatchObject({ code: "MLPAI" });
    expect((await companyOf(readOnly, T.orgId)).first_payroll_at).toBeTruthy();
  });

  it("the funnel needs no own-company refusal and writes nothing", async () => {
    const log = async () =>
      Number(
        (await db.query<{ n: string }>("select count(*) as n from private.platform_admin_actions"))
          .rows[0]!.n,
      );
    const before = await log();
    await funnelOf(ownerAdmin);
    await companyOf(readOnly, A.orgId);
    expect(await log()).toBe(before);
  });
});

describe("the funnel equals the hand-built fixture", () => {
  const cohortOf = async () => {
    const f = await funnelOf(readOnly, 12);
    return f.cohorts.find((c) => c.month === monthOf(baseInstant()))!;
  };

  it("counts three companies five months back, left to right by step and window", async () => {
    const m = await cohortOf();
    expect(m.signed_up - baseline.signed_up).toBe(3);
    const grew = (key: string) => m.ever[key]! - baseline.ever[key]!;
    expect(MILESTONES.map((k) => grew(k.key))).toEqual([2, 1, 2, 2, 1]);
    const win = (n: number) => {
      const w = m.windows[String(n)]!;
      const b = baseline.windows[String(n)];
      return {
        eligible: w.eligible - (b?.eligible ?? 0),
        ...Object.fromEntries(MILESTONES.map((k) => [k.key, w[k.key]! - (b?.[k.key] ?? 0)])),
      };
    };
    expect(win(7)).toEqual({
      eligible: 3,
      first_site: 1,
      first_roster: 1,
      first_clock_in: 0,
      first_invoice: 0,
      first_payroll: 0,
    });
    expect(win(14)).toEqual({
      eligible: 3,
      first_site: 2,
      first_roster: 1,
      first_clock_in: 2,
      first_invoice: 0,
      first_payroll: 0,
    });
    expect(win(30)).toEqual({
      eligible: 3,
      first_site: 2,
      first_roster: 1,
      first_clock_in: 2,
      first_invoice: 1,
      first_payroll: 0,
    });
  });

  it("agrees with src/lib/admin/activation.ts worked out from the three company reads", async () => {
    const inputs = [A, B, C].map(
      async (org) => (await companyOf(readOnly, org.orgId)) as unknown as CompanyActivationInput,
    );
    const rows = (await Promise.all(inputs)).map((i) => companyActivation(i));
    const m = await cohortOf();
    for (const n of FUNNEL_WINDOWS) {
      const w = m.windows[String(n)]!;
      const b = baseline.windows[String(n)];
      for (const k of MILESTONES) {
        const fromTs = rows.filter((r) => {
          const d = r.rows.find((x) => x.key === k.key)!.days;
          return r.ageDays >= n && d !== null && d <= n;
        }).length;
        expect(w[k.key]! - (b?.[k.key] ?? 0)).toBe(fromTs);
      }
    }
  });

  it("leaves a test-labelled account out of every count", async () => {
    const m = await cohortOf();
    expect(m.signed_up - baseline.signed_up).toBe(3); // A, B and C, not T
    await db.query(
      "update private.platform_company_labels set removed_at = now(), removed_by = $2 where subject_organisation_id = $1",
      [T.orgId, ownerAdmin.id],
    );
    try {
      const after = await cohortOf();
      expect(after.signed_up - baseline.signed_up).toBe(4);
      expect(after.ever.first_payroll! - baseline.ever.first_payroll!).toBe(2);
    } finally {
      await db.query(
        "insert into private.platform_company_labels (subject_organisation_id, kind, added_by) values ($1, 'test', $2)",
        [T.orgId, ownerAdmin.id],
      );
    }
  });

  it("counts a company signed up today in its month but in no window yet", async () => {
    const f = await funnelOf(readOnly, 12);
    const current = f.cohorts.at(-1)!;
    expect(current.month).toBe(`${today.slice(0, 7)}-01`);
    // This file's own customer and admin companies were made today.
    expect(current.signed_up).toBeGreaterThanOrEqual(2);
    for (const n of FUNNEL_WINDOWS) {
      // A company made today is never old enough, whatever it has done.
      const w = current.windows[String(n)];
      expect(w?.eligible ?? 0).toBeLessThanOrEqual(current.signed_up - 2);
    }
  });

  it("returns the months asked for, between 1 and 24", async () => {
    expect((await funnelOf(readOnly, 1)).cohorts.length).toBe(1);
    expect((await funnelOf(readOnly, 0)).cohorts.length).toBe(1);
    expect((await funnelOf(readOnly, 100)).cohorts.length).toBe(24);
    const six = (await funnelOf(readOnly, 6)).cohorts.map((c) => c.month);
    expect(six).toEqual([...six].sort()); // oldest month first, all ISO dates
  });
});
