/**
 * Slice 5.3b, pay reviews, against the real database: off until switched on; a raise proposed by one
 * person and approved by another writes dated pay rates and nothing else; nobody proposes or approves
 * their own pay; people on a pay grade are left alone; whoever proposed it can't approve the pay run
 * that first uses it; admins and other companies see nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import { approveRunSpec } from "@/server/payroll/runs";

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
  await startPay();
  c = await company("review", 3, 1);
  other = await createTenantUser("pr-other", "Review Other Org");
  boss = await createTestUser("pr-admin");
  await insertMembership(admin, { organisation_id: c.org, user_id: boss.id, role: "admin" });
  next = month(now, 1);
  from = today();
});
afterAll(endPay);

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
