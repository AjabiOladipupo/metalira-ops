/**
 * Slice PE.1: the worker's pay estimate read (`public.my_pay_estimate_inputs`, migration
 * 20261206010000) against the real database.
 * - A worker gets their own inputs only: the read takes no worker id, finds the caller's own
 *   worker record from the session, and nothing of another worker's comes back.
 * - Another company, a manager without a worker record, and a signed-out caller get 42501.
 * - The payroll gate stays shut outside the read: right after it, the same worker still can't
 *   call payroll_inputs, payroll_rotation_days or payroll_tax_context themselves.
 * - No company figure reaches the phone: the headcount is 0 and the ITF turnover is null.
 * - The engine runs on what comes back (an estimate for a monthly worker on ₦120,000).
 */
import { beforeAll, describe, expect, it } from "vitest";

import { estimatePay } from "@/lib/payroll/pay-estimate";

import { addPayrollWorker } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let owner: TenantUser;
let outsider: TenantUser;
let hr: TestUser;
let musaUser: TestUser;
let graceUser: TestUser;
let musa: { workerId: string; payRateId: string };
let grace: { workerId: string; payRateId: string };

async function addMember(user: TestUser, role: string, orgId: string, workerId?: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role: role as "owner",
    worker_id: workerId ?? null,
  });
  expect(error).toBeNull();
}

const estimate = (client: Client, orgId = owner.orgId) =>
  client.rpc("my_pay_estimate_inputs", { p_organisation_id: orgId });

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("pe-owner", "Pay Estimate Org");
  outsider = await createTenantUser("pe-outsider", "Pay Estimate Other Org");
  hr = await createTestUser("pe-hr");
  musaUser = await createTestUser("pe-musa");
  graceUser = await createTestUser("pe-grace");
  await addMember(hr, "hr", owner.orgId);
  musa = await addPayrollWorker(admin, owner.orgId);
  grace = await addPayrollWorker(admin, owner.orgId, { first_name: "Grace", last_name: "Edet" });
  await addMember(musaUser, "worker", owner.orgId, musa.workerId);
  await addMember(graceUser, "worker", owner.orgId, grace.workerId);
});

describe("a worker's own pay estimate", () => {
  it("returns the caller's own inputs only, and the engine estimates from them", async () => {
    const { data, error } = await estimate(musaUser.client);
    expect(error).toBeNull();
    const raw = data as Record<string, unknown>;
    expect(raw.worker_id).toBe(musa.workerId);
    const inputs = raw.inputs as { workers: { worker_id: string }[] };
    expect(inputs.workers.map((w) => w.worker_id)).toEqual([musa.workerId]);
    const text = JSON.stringify(raw);
    expect(text).not.toContain(grace.workerId);
    expect(text).not.toContain(grace.payRateId);
    // No company figures.
    const tax = raw.tax as Record<string, unknown>;
    expect(tax.headcount).toBe(0);
    expect(tax.itf_turnover_over_50m).toBeNull();

    const e = estimatePay(raw);
    expect(e.kind).toBe("estimate");
    if (e.kind === "estimate") {
      expect(e.payType).toBe("monthly");
      expect(e.grossKobo).toBe(12_000_000n);
      expect(e.netKobo).toBeLessThan(e.grossKobo);
    }
  });

  it("gives Grace hers, never Musa's", async () => {
    const { data, error } = await estimate(graceUser.client);
    expect(error).toBeNull();
    const raw = data as Record<string, unknown>;
    expect(raw.worker_id).toBe(grace.workerId);
    expect(JSON.stringify(raw)).not.toContain(musa.workerId);
  });

  it("refuses another company, a manager with no worker record and a signed-out caller", async () => {
    expect((await estimate(musaUser.client, outsider.orgId)).error?.code).toBe("42501");
    expect((await estimate(outsider.client)).error?.code).toBe("42501");
    expect((await estimate(hr.client)).error?.code).toBe("42501");
    expect((await estimate(anonClient())).error).not.toBeNull();
  });

  it("leaves the payroll gate shut for the worker outside the read", async () => {
    expect((await estimate(musaUser.client)).error).toBeNull();
    const period = await admin.rpc("payroll_period", {
      p_organisation_id: owner.orgId,
      p_date: new Date().toISOString().slice(0, 10),
    });
    expect(period.error).toBeNull();
    const start = period.data![0]!.period_start;
    const payDate = period.data![0]!.pay_date;
    const inputs = await musaUser.client.rpc("payroll_inputs", {
      p_organisation_id: owner.orgId,
      p_period_start: start,
      p_worker_ids: [musa.workerId],
    });
    expect(inputs.error?.code).toBe("42501");
    const rotation = await musaUser.client.rpc("payroll_rotation_days", {
      p_organisation_id: owner.orgId,
      p_period_start: start,
      p_worker_ids: [musa.workerId],
    });
    expect(rotation.error?.code).toBe("42501");
    const tax = await musaUser.client.rpc("payroll_tax_context", {
      p_organisation_id: owner.orgId,
      p_pay_date: payDate,
      p_worker_ids: [musa.workerId],
    });
    expect(tax.error?.code).toBe("42501");
  });
});
