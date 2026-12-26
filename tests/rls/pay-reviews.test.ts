/**
 * Slice 5.3b, pay reviews, against the real database: off until switched on; a raise proposed by one
 * person and approved by another writes dated pay rates and nothing else; nobody proposes or approves
 * their own pay; people on a pay grade are left alone; whoever proposed it can't approve the pay run
 * that first uses it; admins and other companies see nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec, recalculateRunSpec, TWO_PERSON_MESSAGE } from "@/server/payroll/runs";

import {
  admin,
  approve,
  company,
  ctx,
  db,
  endPay,
  month,
  now,
  prepare,
  raw,
  startPay,
  submit,
  type Company,
} from "./helpers/pay-company";
import {
  createTenantUser,
  createTestUser,
  insertMembership,
  type Client,
  type TestUser,
} from "./helpers/supabase";

beforeAll(startPay);
afterAll(endPay);

let c: Company;
let boss: TestUser;
let other: Awaited<ReturnType<typeof createTenantUser>>;
let next: string;
let from: string;

const org = () => ({ p_organisation_id: c.org });
const today = () => new Date(Date.now() + 3_600_000).toISOString().slice(0, 10);

const preview = (user: Client, ids: string[], extra: Record<string, unknown> = {}) =>
  user.rpc("preview_pay_review", {
    ...org(),
    p_from: from,
    p_method: "percent",
    p_percent_bps: 833,
    p_worker_ids: ids,
    ...extra,
  } as never);
const propose = (user: Client, ids: string[], extra: Record<string, unknown> = {}) =>
  user.rpc("propose_pay_review", {
    ...org(),
    p_title: "December raise",
    p_from: from,
    p_method: "percent",
    p_percent_bps: 833,
    p_worker_ids: ids,
    ...extra,
  } as never);
const decide = (user: Client, id: string, decision = "approved", known = false) =>
  user.rpc("decide_pay_review", {
    ...org(),
    p_review_id: id,
    p_decision: decision,
    p_no_approver_known: known,
  });

interface Line {
  worker_id: string;
  state: string;
  new_monthly_kobo: string | null;
  new_rate: { basic_kobo: string; housing_kobo: string } | null;
}

async function rates(worker: string) {
  const { data, error } = await admin
    .from("pay_rates")
    .select("basic_kobo, effective_from, effective_to")
    .eq("worker_id", worker)
    .order("effective_from");
  expect(error).toBeNull();
  return data!;
}

beforeAll(async () => {
  c = await company("review", 3, 1);
  other = await createTenantUser("pr-other", "Review Other Org");
  boss = await createTestUser("pr-admin");
  await insertMembership(admin, { organisation_id: c.org, user_id: boss.id, role: "admin" });
  next = month(now, 1);
  from = today();
});

describe("pay reviews", () => {
  it("is off until the company switches it on", async () => {
    expect((await preview(c.hr.client, c.people)).error).not.toBeNull();
    const on = await c.owner.client.rpc("set_staff_part", {
      ...org(),
      p_part: "pay_reviews",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
    expect((await preview(c.hr.client, c.people)).error).toBeNull();
  });

  it("works out the new pay to the kobo, half up, and refuses the wrong people", async () => {
    const seen = await preview(c.hr.client, c.people);
    const lines = seen.data as unknown as Line[];
    expect(lines.map((l) => l.state)).toEqual(["raise", "raise", "raise"]);
    // ₦100,000.01 x 1.0833 = 10833001.0833 kobo, rounded half up.
    const first = lines.find((l) => l.worker_id === c.people[0])!;
    expect(first.new_rate?.basic_kobo).toBe("10833001");
    expect(first.new_monthly_kobo).toBe("10833001");
    for (const user of [c.fin, boss, other]) {
      expect((await preview(user.client, c.people)).error?.code).toBe("42501");
    }
    const past = await preview(c.hr.client, c.people, { p_from: "2025-02-01" });
    expect(past.error?.code).toBe("MLPV5");
  });

  it("needs a second person, and writes dated rates without touching the old ones", async () => {
    // Finance proposes nothing; the owner proposes for this one.
    expect((await propose(c.fin.client, c.people)).error?.code).toBe("42501");
    const made = await propose(c.owner.client, c.people);
    expect(made.error).toBeNull();
    const id = made.data as string;
    expect((await propose(c.hr.client, [c.people[0]!])).error?.code).toBe("MLPV3");
    expect((await rates(c.people[0]!)).length).toBe(1);
    expect((await decide(c.owner.client, id)).error?.code).toBe("MLPV4");
    expect((await decide(c.hr.client, id)).error?.code).toBe("42501");
    expect((await decide(boss.client, id)).error?.code).toBe("42501");

    // A hand change in between: all or nothing.
    const later = await c.hr.client.rpc("add_pay_rate", {
      ...org(),
      p_worker_id: c.people[2]!,
      p_rate: {
        pay_type: "monthly",
        basic_kobo: "20000000",
        housing_kobo: "0",
        transport_kobo: "0",
        other_allowances_kobo: "0",
        effective_from: from,
      },
    });
    expect(later.error).toBeNull();
    expect((await decide(c.fin.client, id)).error?.code).toBe("MLPV6");
    expect((await rates(c.people[0]!)).length).toBe(1);
    expect((await decide(c.owner.client, id, "withdrawn")).error).toBeNull();
    expect((await decide(c.fin.client, id)).error?.code).toBe("MLPV9");

    const again = await propose(c.owner.client, c.people.slice(0, 2));
    expect(again.error).toBeNull();
    const done = await decide(c.fin.client, again.data as string);
    expect(done.error).toBeNull();
    expect(done.data).toBe(2);
    const after = await rates(c.people[0]!);
    expect(after.map((r) => Number(r.basic_kobo))).toEqual([10000001, 10833001]);
    expect(after[1]!.effective_from).toBe(from);

    // Kept as written, for anyone.
    await expect(
      db.query("update public.pay_reviews set title = 'x' where organisation_id = $1", [c.org]),
    ).rejects.toMatchObject({ code: "MLPV9" });
    await expect(
      db.query("delete from public.pay_review_people where organisation_id = $1", [c.org]),
    ).rejects.toMatchObject({ code: "MLPV9" });

    const hidden = await boss.client.from("pay_reviews").select("id");
    expect(hidden.data).toEqual([]);
    const log = await boss.client
      .from("audit_log")
      .select("id")
      .in("entity", ["pay_reviews", "pay_review_people"]);
    expect(log.data).toEqual([]);
    const theirs = await other.client.from("pay_review_people").select("id");
    expect(theirs.data).toEqual([]);
  });

  it("stops the proposer approving the run that first uses the new pay", async () => {
    const run = await prepare(c, next);
    await submit(c, run);
    await expect(
      runMutation(ctx(c, c.owner, "owner"), approveRunSpec, { runId: run }),
    ).rejects.toBeDefined();
    await approve(c, run);
  });

  it("leaves out your own pay, and adds an amount to monthly basic only", async () => {
    from = month(now, 3);
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.memberships set worker_id = $1 where organisation_id = $2 and user_id = $3",
        [c.people[0], c.org, c.hr.id],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const seen = await preview(c.hr.client, c.people, {
      p_method: "amount",
      p_percent_bps: undefined,
      p_amount_kobo: 500_000,
    });
    const lines = seen.data as unknown as Line[];
    expect(lines.find((l) => l.worker_id === c.people[0])!.state).toBe("own");
    expect(lines.find((l) => l.worker_id === c.people[1])!.new_rate).toMatchObject({
      basic_kobo: "11333002",
      housing_kobo: "0",
    });
    expect((await propose(c.hr.client, c.people)).error?.code).toBe("MLPOW");
  });

  it("is refused while the company is read-only", async () => {
    const status = (value: string) =>
      db.query("update public.company_subscriptions set status = $1 where organisation_id = $2", [
        value,
        c.org,
      ]);
    await status("read_only");
    try {
      expect((await propose(c.owner.client, [c.people[2]!])).error?.code).toBe("MLSU1");
    } finally {
      await status("trialing");
    }
  });

  it("is refused through Lira", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await expect(
        db.query("select private.pay_reviews_scope($1, array['owner'])", [c.org]),
      ).rejects.toMatchObject({ code: "MLPV0" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("pay reviews with people paid by the week or not paid here", () => {
  let w: Company;
  const who = () => ({ p_organisation_id: w.org });
  const ownerApproves = (runId: string) =>
    runMutation(ctx(w, w.owner, "owner"), approveRunSpec, { runId }).then(
      () => "approved",
      (error: Error) => error.message,
    );
  const barred = async (start: string, end: string) =>
    (
      await db.query(
        "select * from private.pay_review_authors($1, null, 'regular', $2, $3, null)",
        [w.org, start, end],
      )
    ).rowCount;

  beforeAll(async () => {
    w = await company("weekly", 3, 1);
    for (const [fn, args] of [
      ["set_staff_part", { p_part: "pay_reviews", p_enabled: true }],
      ["set_weekly_pay", { p_enabled: true }],
    ] as const) {
      expect((await w.owner.client.rpc(fn, { ...who(), ...args } as never)).error).toBeNull();
    }
    // The company's one rate is monthly and dated long ago: make this person's a day rate.
    // Its guards off for one statement, then back exactly as they were.
    await raw(async () => {
      const { rows } = await db.query<{ name: string; on: string }>(
        `select quote_ident(tgname) as name, tgenabled::text as on from pg_trigger
         where tgrelid = 'public.pay_rates'::regclass and not tgisinternal`,
      );
      for (const t of rows)
        await db.query(`alter table public.pay_rates disable trigger ${t.name}`);
      await db.query(
        `update public.pay_rates set pay_type = 'daily', basic_kobo = null, housing_kobo = null,
           transport_kobo = null, other_allowances_kobo = null, daily_rate_kobo = 500000
         where worker_id = $1`,
        [w.people[1]],
      );
      for (const t of rows) {
        await db.query(
          `alter table public.pay_rates enable ${t.on === "A" ? "always" : ""} trigger ${t.name}`,
        );
      }
    });
    const weekly = await w.hr.client.rpc("set_worker_weekly_pay", {
      ...who(),
      p_worker_id: w.people[1]!,
      p_weekly: true,
      p_effective_from: now,
    });
    expect(weekly.error).toBeNull();
  });

  it("keeps someone not paid here out of the raise, and a weekly person in it", async () => {
    const out = await w.hr.client.rpc("set_worker_pay_exclusion", {
      ...who(),
      p_worker_id: w.people[2]!,
      p_excluded: true,
      p_effective_from: now,
      p_reason: "Paid by the head office",
      p_dry_run: false,
      p_no_approver_known: true,
    });
    expect(out.error).toBeNull();
    const seen = await w.hr.client.rpc("preview_pay_review", {
      ...who(),
      p_from: today(),
      p_method: "percent",
      p_percent_bps: 500,
      p_worker_ids: w.people,
    });
    const lines = seen.data as unknown as Line[];
    expect(w.people.map((id) => lines.find((l) => l.worker_id === id)!.state)).toEqual([
      "raise",
      "raise",
      "not_paid_here",
    ]);
  });

  it("bars the proposer from the first weekly and monthly runs only", async () => {
    // An approved review of all three from the cycle that ended, written as the database's owner so
    // that runs already due use it.
    const review = await db.query<{ id: string }>(
      `insert into public.pay_reviews (organisation_id, title, effective_from, method, percent_bps,
         people_count, monthly_now_kobo, monthly_new_kobo, unpriced_count, proposed_by, status,
         decided_by, decided_at)
       values ($1, 'Raise', $2, 'percent', 500, 3, 100, 105, 1, $3, 'approved', $4, now())
       returning id`,
      [w.org, now, w.owner.id, w.fin.id],
    );
    await db.query(
      `insert into public.pay_review_people (organisation_id, review_id, worker_id, pay_type,
         pay_rate_id, now_rate, new_rate)
       select $1, $2, x, 'monthly', gen_random_uuid(), '{}', '{}' from unnest($3::uuid[]) x`,
      [w.org, review.rows[0]!.id, w.people],
    );
    const monday = addDays(now, (8 - new Date(`${now}T00:00:00Z`).getUTCDay()) % 7);
    const week = async (start: string) => {
      const made = await w.hr.client.rpc("create_weekly_run", {
        ...who(),
        p_week_start: start,
        p_pay_date: addDays(start, 8),
      });
      expect(made.error).toBeNull();
      await runMutation(ctx(w, w.hr, "hr"), recalculateRunSpec, { runId: made.data! });
      await submit(w, made.data!);
      return made.data!;
    };
    const firstWeek = await week(monday);
    expect(await ownerApproves(firstWeek)).toBe(TWO_PERSON_MESSAGE);
    await approve(w, firstWeek);
    expect(await ownerApproves(await week(addDays(monday, 7)))).toBe("approved");

    const month1 = await prepare(w, now);
    await submit(w, month1);
    expect(await ownerApproves(month1)).toBe(TWO_PERSON_MESSAGE);
    await approve(w, month1);
    // The weekly and the left-out person never appear on a monthly run, and don't keep the bar up.
    expect(await barred(month(now, 1), addDays(month(now, 2), -1))).toBe(0);
    const month2 = await prepare(w, month(now, 1));
    await submit(w, month2);
    expect(await ownerApproves(month2)).toBe("approved");
  }, 120_000);
});

describe("pay reviews against runs already worked out", () => {
  it("refuses dates a run pays, naming who, and a role that hides People", async () => {
    const f = await company("floor", 2, 1);
    const who = { p_organisation_id: f.org };
    const on = await f.owner.client.rpc("set_staff_part", {
      ...who,
      p_part: "pay_reviews",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
    const made = await f.owner.client.rpc("propose_pay_review", {
      ...who,
      p_title: "Raise",
      p_from: today(),
      p_method: "percent",
      p_percent_bps: 500,
      p_worker_ids: [f.people[0]!],
    });
    expect(made.error).toBeNull();
    const decideIt = (user: Client) =>
      user.rpc("decide_pay_review", {
        ...who,
        p_review_id: made.data!,
        p_decision: "approved",
        p_no_approver_known: true,
      });

    const role = await f.owner.client.rpc("create_custom_role", {
      ...who,
      p_name: "Pay only",
      p_packs: ["finance"],
      p_areas: ["payroll"],
    });
    expect(role.error).toBeNull();
    const narrow = await createTestUser("pr-hidden");
    const invite = await f.owner.client.rpc("create_membership_invite", {
      ...who,
      p_email: narrow.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    } as never);
    expect(invite.error).toBeNull();
    const joined = await narrow.client.rpc("accept_membership_invite", {
      p_token: invite.data as unknown as string,
    });
    expect(joined.error).toBeNull();
    const hidden = await decideIt(narrow.client);
    expect(hidden.error?.code).toBe("MLAR1");
    expect(hidden.error?.message).toContain("hides People");

    // The current cycle's run, waiting for approval and then approved, pays days from today.
    const run = await prepare(f, month(now, 1));
    await submit(f, run);
    for (let i = 0; i < 2; i += 1) {
      const refused = await decideIt(f.fin.client);
      expect(refused.error?.code).toBe(i === 0 ? "MLPV7" : "MLPV5");
      if (i === 1) expect(refused.error?.message).toContain("Worker1");
      if (i === 0) await approve(f, run);
    }
    const { data } = await admin.from("pay_rates").select("id").eq("worker_id", f.people[0]!);
    expect(data).toHaveLength(1);
  }, 120_000);
});
