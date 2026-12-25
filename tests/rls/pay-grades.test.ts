/**
 * Slice 3.7, pay grades, against the real database: off until switched on; a person's pay written
 * from the table through add_pay_rate; a raise needs a second person and never overwrites a hand
 * change; nobody changes their own pay; admins and other companies see nothing.
 */
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let finance: TestUser;
let companyAdmin: TestUser;
let ada: string;
let bola: string;
let chi: string;
let grade: string;
let night: string;
let change: string;

const START = "2025-01-06";
const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

const rate = (basic: string, items: Record<string, string>[] = []) => ({
  basic_kobo: basic,
  housing_kobo: "1000000",
  transport_kobo: "500000",
  other_allowances_kobo: "0",
  items,
});

const org = () => ({ p_organisation_id: owner.orgId });
const propose = (user: Client, basic = "9000000", from = inDays(10)) =>
  user.rpc("propose_pay_grade_change", {
    ...org(),
    p_grade_id: grade,
    p_step: 2,
    p_from: from,
    p_rate: rate(basic),
  });
const decide = (user: Client, decision: string, ids: string[] = [], id = change) =>
  user.rpc("decide_pay_grade_change", {
    ...org(),
    p_change_id: id,
    p_decision: decision,
    p_worker_ids: ids,
  });
const assign = (user: Client, worker: string, from = START) =>
  user.rpc("assign_pay_grade", {
    ...org(),
    p_worker_id: worker,
    p_grade_id: grade,
    p_step: 2,
    p_from: from,
  });

async function rates(worker: string) {
  const { data, error } = await admin
    .from("pay_rates")
    .select("id, basic_kobo, effective_from, effective_to")
    .eq("worker_id", worker)
    .order("effective_from");
  expect(error).toBeNull();
  return data!;
}

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("pg-owner", "Grades Org");
  other = await createTenantUser("pg-other", "Grades Other Org");
  hr = await createTestUser("pg-hr");
  finance = await createTestUser("pg-fin");
  companyAdmin = await createTestUser("pg-admin");
  for (const [user, role] of [
    [hr, "hr"],
    [finance, "finance"],
    [companyAdmin, "admin"],
  ] as const) {
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: user.id, role });
  }
  const worker = async (first: string) => {
    const { data, error } = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: `PG-${randomUUID().slice(0, 6)}`,
        first_name: first,
        last_name: "Grade",
        employment_type: "permanent",
        start_date: START,
      } as never)
      .select("id")
      .single();
    if (error) throw new Error(error.message);
    return (data as { id: string }).id;
  };
  ada = await worker("Ada");
  bola = await worker("Bola");
  chi = await worker("Chi");
});

describe("pay grades", () => {
  it("is off until an owner switches it on", async () => {
    const off = await owner.client.rpc("add_pay_grade", { ...org(), p_name: "Grade 4" });
    expect(off.error?.code).toBe("MLPG1");
    const byHr = await hr.client.rpc("set_pay_grades", { ...org(), p_enabled: true });
    expect(byHr.error?.code).toBe("42501");
    const on = await owner.client.rpc("set_pay_grades", { ...org(), p_enabled: true });
    expect(on.error).toBeNull();
  });

  it("keeps the table and writes a person's pay from it", async () => {
    const item = await hr.client.rpc("add_pay_item", {
      ...org(),
      p_name: "Night allowance",
      p_pensionable: false,
    });
    night = item.data!;
    const added = await hr.client.rpc("add_pay_grade", { ...org(), p_name: "Grade 4" });
    expect(added.error).toBeNull();
    grade = added.data!;
    const step = () =>
      hr.client.rpc("add_pay_grade_step", {
        ...org(),
        p_grade_id: grade,
        p_step: 2,
        p_from: START,
        p_rate: rate("8000000", [{ pay_item_id: night, amount_kobo: "200000" }]),
      });
    expect((await step()).error).toBeNull();
    expect((await step()).error?.code).toBe("MLPG3");

    expect((await assign(finance.client, ada)).error?.code).toBe("42501");
    for (const w of [ada, bola, chi]) expect((await assign(hr.client, w)).error).toBeNull();
    expect((await rates(ada)).map((r) => r.basic_kobo)).toEqual([8000000]);
    const items = await admin.from("pay_rate_items").select("amount_kobo").eq("worker_id", ada);
    expect(items.data).toEqual([{ amount_kobo: 200000 }]);

    // Chi's pay is changed by hand afterwards.
    const hand = await hr.client.rpc("add_pay_rate", {
      ...org(),
      p_worker_id: chi,
      p_rate: {
        pay_type: "monthly",
        basic_kobo: "8800000",
        housing_kobo: "1000000",
        transport_kobo: "500000",
        other_allowances_kobo: "0",
        daily_rate_kobo: null,
        hourly_rate_kobo: null,
        effective_from: inDays(1),
      } as never,
    });
    expect(hand.error).toBeNull();
  });

  it("needs a second person, the list they saw, and leaves a hand change alone", async () => {
    const made = await propose(hr.client);
    expect(made.error).toBeNull();
    change = made.data!;
    expect((await propose(owner.client)).error?.code).toBe("MLPG3");
    expect((await rates(ada)).length).toBe(1);

    const seen = await finance.client.rpc("pay_grade_change_people", {
      ...org(),
      p_change_id: change,
    });
    const people = seen.data as { worker_id: string; state: string; new_kobo: string }[];
    expect(people.map((p) => [p.worker_id, p.state])).toEqual([
      [ada, "raise"],
      [bola, "raise"],
      [chi, "changed"],
    ]);
    // The new step drops the allowance the old one gave.
    expect(people[0]!.new_kobo).toBe("10500000");

    expect((await decide(hr.client, "approved", [ada, bola])).error?.code).toBe("MLPG4");
    expect((await decide(companyAdmin.client, "approved", [ada, bola])).error?.code).toBe("42501");
    expect((await decide(finance.client, "approved", [ada])).error?.code).toBe("MLPG6");
    const done = await decide(finance.client, "approved", [ada, bola]);
    expect(done.error).toBeNull();
    expect(done.data).toBe(2);

    const adaRates = await rates(ada);
    expect(adaRates.map((r) => r.basic_kobo)).toEqual([8000000, 9000000]);
    expect(adaRates[0]!.effective_to).toBe(inDays(9));
    expect((await rates(chi)).map((r) => r.basic_kobo)).toEqual([8000000, 8800000]);
    const items = await admin.from("pay_rate_items").select("pay_rate_id").eq("worker_id", ada);
    expect(items.data).toEqual([{ pay_rate_id: adaRates[0]!.id }]);
    expect((await decide(owner.client, "rejected")).error?.code).toBe("MLPG7");
  });

  it("refuses a raise that includes the proposer's or approver's own pay", async () => {
    const byHr = await propose(hr.client, "9500000", inDays(20));
    expect(byHr.error).toBeNull();
    // HR's login is linked to Ada's record after the proposal.
    const link = await admin
      .from("memberships")
      .update({ worker_id: ada })
      .eq("organisation_id", owner.orgId)
      .eq("user_id", hr.id);
    expect(link.error).toBeNull();
    expect((await decide(owner.client, "approved", [ada, bola], byHr.data!)).error?.code).toBe(
      "MLPG9",
    );
    expect((await decide(hr.client, "withdrawn", [], byHr.data!)).error).toBeNull();

    const byOwner = await propose(owner.client, "9500000", inDays(20));
    expect(byOwner.error).toBeNull();
    expect((await decide(hr.client, "approved", [ada, bola], byOwner.data!)).error?.code).toBe(
      "MLPOW",
    );
    expect((await assign(hr.client, ada, inDays(30))).error?.code).toBe("MLPOW");
    expect((await decide(owner.client, "withdrawn", [], byOwner.data!)).error).toBeNull();
    expect((await propose(hr.client, "9600000", inDays(20))).error?.code).toBe("MLPOW");
  });

  it("shows nothing to an admin or another company, and can't be edited", async () => {
    for (const user of [companyAdmin.client, other.client]) {
      for (const table of ["pay_grades", "pay_grade_steps", "pay_grade_changes"] as const) {
        expect(
          (await user.from(table).select("id").eq("organisation_id", owner.orgId)).data,
        ).toEqual([]);
      }
    }
    const edit = await owner.client
      .from("pay_grade_steps")
      .update({ basic_kobo: 1 })
      .eq("grade_id", grade);
    expect(edit.error).not.toBeNull();
  });
});
