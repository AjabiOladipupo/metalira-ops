/**
 * Role parity RP.HR-2 (migration 20261205193000): the conditional writes behind Lira's working
 * week and leave type cards. Each saves only while the row is still what the card showed, for the
 * leave-setup roles only, in the caller's own company; otherwise MLLV8 or MLLV9 and nothing changes.
 */
import { beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const PERMISSION_DENIED = "42501";

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let lineManager: TestUser;

async function join(user: TestUser, role: "hr" | "line_manager") {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

async function workDays(orgId: string): Promise<number[]> {
  const { data, error } = await admin
    .from("organisations")
    .select("default_work_days")
    .eq("id", orgId)
    .single();
  if (error) throw new Error(error.message);
  return data.default_work_days as number[];
}

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("lira-ls-owner", "Lira Leave Setup Org");
  other = await createTenantUser("lira-ls-other", "Other Lira Leave Org");
  hr = await createTestUser("lira-ls-hr");
  lineManager = await createTestUser("lira-ls-lm");
  await join(hr, "hr");
  await join(lineManager, "line_manager");
});


describe("lira_set_work_week", () => {
  it("saves only while the week is the one expected", async () => {
    const before = await workDays(owner.orgId);
    const moved = await hr.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: [1, 2, 3],
      p_days: [1, 2, 3, 4, 5, 6],
    });
    expect(moved.error?.code).toBe("MLLV8");
    expect(await workDays(owner.orgId)).toEqual(before);

    const { data, error } = await hr.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: [...before].reverse(),
      p_days: [6, 1, 2, 3, 4, 5],
    });
    expect(error).toBeNull();
    expect(data).toEqual([1, 2, 3, 4, 5, 6]);
    expect(await workDays(owner.orgId)).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it("refuses a line manager and another company's people", async () => {
    const now = await workDays(owner.orgId);
    const lm = await lineManager.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: now,
      p_days: [1],
    });
    expect(lm.error?.code).toBe(PERMISSION_DENIED);
    const outsider = await other.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: now,
      p_days: [1],
    });
    expect(outsider.error?.code).toBe(PERMISSION_DENIED);
    expect(await workDays(owner.orgId)).toEqual(now);
  });
});

describe("lira_save_leave_type", () => {
  let typeId: string;
  const details = {
    name: "Study",
    counting: "working_days",
    paid: true,
    needs_certificate: false,
    min_service_months: 0,
    status: "active",
  };

  beforeAll(async () => {
    const { data, error } = await hr.client.rpc("save_leave_type", {
      p_organisation_id: owner.orgId,
      p_name: "Study",
      p_counting: "working_days",
      p_paid: true,
      p_needs_certificate: false,
      p_min_service_months: 0,
      p_status: "active",
      p_days_per_year: 3,
    });
    expect(error).toBeNull();
    typeId = data!;
  });

  const save = (client: Client, expected: unknown, needsCertificate: boolean) =>
    client.rpc("lira_save_leave_type", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: typeId,
      p_expected: expected as never,
      p_name: "Study",
      p_counting: "working_days",
      p_paid: true,
      p_needs_certificate: needsCertificate,
      p_min_service_months: 0,
      p_status: "active",
    });

  async function needsCertificate(): Promise<boolean> {
    const { data, error } = await admin
      .from("leave_types")
      .select("needs_certificate")
      .eq("id", typeId)
      .single();
    if (error) throw new Error(error.message);
    return data.needs_certificate;
  }

  it("refuses when the type moved, and saves when it is as expected", async () => {
    const moved = await save(hr.client, { ...details, name: "Studies" }, true);
    expect(moved.error?.code).toBe("MLLV9");
    expect(await needsCertificate()).toBe(false);
    const { data, error } = await save(hr.client, details, true);
    expect(error).toBeNull();
    expect(data).toBe(typeId);
    expect(await needsCertificate()).toBe(true);
    // The card that showed "no certificate" can't now save over the change.
    const stale = await save(hr.client, details, false);
    expect(stale.error?.code).toBe("MLLV9");
    expect(await needsCertificate()).toBe(true);
  });

  it("refuses a line manager and another company's people", async () => {
    const current = { ...details, needs_certificate: true };
    expect((await save(lineManager.client, current, false)).error?.code).toBe(PERMISSION_DENIED);
    expect((await save(other.client, current, false)).error?.code).toBe(PERMISSION_DENIED);
    expect(await needsCertificate()).toBe(true);
  });
});
