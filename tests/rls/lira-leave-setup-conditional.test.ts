/**
 * Role parity RP.HR-2 (migration 20261205193000): the conditional writes behind Lira's working
 * week, leave type, entitlement version and preset cards. Each saves only while the rows are still
 * what the card showed (otherwise MLLV8, MLLV9 or MLLV7 and nothing changes), for the leave-setup
 * roles only (a custom role that hides Settings and Leave is refused, MLAR1), in the caller's own
 * company. The working week is also refused while a pay run is in review or approved (MLLV6,
 * money review M1 and L1); a draft run doesn't stop it.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import type { Database, Json } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const PERMISSION_DENIED = "42501";
const AREA_HIDDEN = "MLAR1";
const ALL = [
  "roster",
  "attendance",
  "timesheets",
  "people",
  "team",
  "leave",
  "payroll",
  "clients",
  "projects",
  "unbilled",
  "invoices",
  "collections",
  "revenue",
  "settings",
];

const year = Number(lagosToday().slice(0, 4));
const nextJanuary = `${year + 1}-01-01`;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let lineManager: TestUser;
let hidden: TestUser;

async function join(user: TestUser, role: "hr" | "line_manager") {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

/** An HR custom role that hides Settings and Leave, and a member who holds it. */
async function joinHidingSettings(user: TestUser) {
  const { data: roleId, error } = await owner.client.rpc("create_custom_role", {
    p_organisation_id: owner.orgId,
    p_name: "HR without settings",
    p_packs: ["hr"] as Role[],
    p_areas: ALL.filter((a) => a !== "settings" && a !== "leave"),
  });
  expect(error).toBeNull();
  const { data: token, error: inviteError } = await owner.client.rpc("create_membership_invite", {
    p_organisation_id: owner.orgId,
    p_email: user.email,
    p_role: "custom",
    p_custom_role_id: roleId!,
  });
  expect(inviteError).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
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

/** A regular run for the company in the given state, seeded past the run guard (as office-rosters). */
async function seedRun(
  orgId: string,
  status: "draft" | "review" | "approved",
  periodStart: string,
) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
    const submitted = status !== "draft";
    const approved = status === "approved";
    await db.query(
      `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end,
         pay_date, rule_set_id, prepared_by, submitted_at, submitted_by, approved_at, approved_by,
         inputs_sha256)
       values ($1, 'regular', $2, $3::date, $3::date + 30, $3::date + 36,
         gen_random_uuid(), gen_random_uuid(),
         case when $4 then now() end, case when $4 then gen_random_uuid() end,
         case when $5 then now() end, case when $5 then gen_random_uuid() end,
         repeat('a', 64))`,
      [orgId, status, periodStart, submitted, approved],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  } finally {
    await db.query("alter table public.payroll_runs enable always trigger payroll_runs_guard");
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("lira-ls-owner", "Lira Leave Setup Org");
  other = await createTenantUser("lira-ls-other", "Other Lira Leave Org");
  hr = await createTestUser("lira-ls-hr");
  lineManager = await createTestUser("lira-ls-lm");
  hidden = await createTestUser("lira-ls-hidden");
  await join(hr, "hr");
  await join(lineManager, "line_manager");
  await joinHidingSettings(hidden);
});

afterAll(async () => {
  await db?.end();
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

  it("refuses a line manager, a role hiding Settings and Leave, and another company's people", async () => {
    const now = await workDays(owner.orgId);
    for (const [who, code] of [
      [lineManager, PERMISSION_DENIED],
      [hidden, AREA_HIDDEN],
      [other, PERMISSION_DENIED],
    ] as const) {
      const out = await who.client.rpc("lira_set_work_week", {
        p_organisation_id: owner.orgId,
        p_expected: now,
        p_days: [1],
      });
      expect(out.error?.code).toBe(code);
    }
    expect(await workDays(owner.orgId)).toEqual(now);
  });

  it("still saves while a regular run is only a draft", async () => {
    const now = await workDays(owner.orgId);
    await seedRun(owner.orgId, "draft", "2019-11-20");
    const { error } = await hr.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: now,
      p_days: [1, 2, 3, 4, 5],
    });
    expect(error).toBeNull();
    expect(await workDays(owner.orgId)).toEqual([1, 2, 3, 4, 5]);
  });

  it("refuses while a regular run of any period is in review (MLLV6)", async () => {
    const now = await workDays(owner.orgId);
    await seedRun(owner.orgId, "review", "2020-01-20");
    const out = await hr.client.rpc("lira_set_work_week", {
      p_organisation_id: owner.orgId,
      p_expected: now,
      p_days: [1, 2, 3, 4, 5],
    });
    expect(out.error?.code).toBe("MLLV6");
    expect(await workDays(owner.orgId)).toEqual(now);
  });

  it("refuses while a run is approved and waiting for release (MLLV6)", async () => {
    const now = await workDays(other.orgId);
    await seedRun(other.orgId, "approved", "2020-03-20");
    const out = await other.client.rpc("lira_set_work_week", {
      p_organisation_id: other.orgId,
      p_expected: now,
      p_days: [1, 2, 3, 4, 5, 6],
    });
    expect(out.error?.code).toBe("MLLV6");
    expect(await workDays(other.orgId)).toEqual(now);
  });
});

describe("the leave type, version and preset writes", () => {
  let typeId: string;
  let firstVersion: string;
  const details = () => ({
    name: "Study",
    counting: "working_days",
    paid: true,
    needs_certificate: false,
    min_service_months: 0,
    status: "active",
    latest_version_id: firstVersion,
  });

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
    const [first] = await versions();
    firstVersion = first!.id;
  });

  const save = (client: Client, expected: unknown, needsCertificate: boolean) =>
    client.rpc("lira_save_leave_type", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: typeId,
      p_expected: expected as Json,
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

  async function versions() {
    const { data, error } = await admin
      .from("leave_entitlements")
      .select("id, effective_from, days_per_year")
      .eq("leave_type_id", typeId)
      .order("effective_from");
    if (error) throw new Error(error.message);
    return data;
  }

  async function snapshot(): Promise<Record<string, unknown>> {
    const { data, error } = await admin
      .from("leave_types")
      .select(
        "id, code, name, counting, paid, needs_certificate, min_service_months, preset, source_label, status",
      )
      .eq("organisation_id", owner.orgId);
    if (error) throw new Error(error.message);
    const out: Record<string, unknown> = {};
    for (const t of data) {
      const { data: v } = await admin
        .from("leave_entitlements")
        .select("id, effective_from")
        .eq("leave_type_id", t.id)
        .order("effective_from", { ascending: false })
        .limit(1);
      out[t.id] = {
        code: t.code,
        name: t.name,
        counting: t.counting,
        paid: t.paid,
        needs_certificate: t.needs_certificate,
        min_service_months: t.min_service_months,
        preset: t.preset,
        source_label: t.source_label,
        status: t.status,
        latest: v?.[0]?.id ?? "none",
      };
    }
    return out;
  }

  it("saves a type only while its details and latest version are as expected", async () => {
    const moved = await save(hr.client, { ...details(), name: "Studies" }, true);
    expect(moved.error?.code).toBe("MLLV9");
    const staleVersion = await save(
      hr.client,
      { ...details(), latest_version_id: crypto.randomUUID() },
      true,
    );
    expect(staleVersion.error?.code).toBe("MLLV9");
    expect(await needsCertificate()).toBe(false);
    const { data, error } = await save(hr.client, details(), true);
    expect(error).toBeNull();
    expect(data).toBe(typeId);
    expect(await needsCertificate()).toBe(true);
    // The card that showed "no certificate" can't now save over the change.
    const stale = await save(hr.client, details(), false);
    expect(stale.error?.code).toBe("MLLV9");
    expect(await needsCertificate()).toBe(true);
  });

  it("refuses a type change from a line manager, a role hiding Settings and Leave, or another company", async () => {
    const current = { ...details(), needs_certificate: true };
    expect((await save(lineManager.client, current, false)).error?.code).toBe(PERMISSION_DENIED);
    expect((await save(hidden.client, current, false)).error?.code).toBe(AREA_HIDDEN);
    expect((await save(other.client, current, false)).error?.code).toBe(PERMISSION_DENIED);
    expect(await needsCertificate()).toBe(true);
  });

  it("adds a version only while the latest version is the one expected (MLLV7)", async () => {
    const [first] = await versions();
    const add = (client: Client, expected: string | null, days: number) =>
      client.rpc("lira_add_leave_entitlement_version", {
        p_organisation_id: owner.orgId,
        p_leave_type_id: typeId,
        p_expected_version: expected ?? undefined,
        p_from: nextJanuary,
        p_days_per_year: days,
        p_pay_percent: 100,
      });
    expect((await add(hr.client, null, 5)).error?.code).toBe("MLLV7");
    expect((await add(hidden.client, first!.id, 5)).error?.code).toBe(AREA_HIDDEN);
    expect((await add(lineManager.client, first!.id, 5)).error?.code).toBe(PERMISSION_DENIED);
    expect(await versions()).toHaveLength(1);
    const { error } = await add(hr.client, first!.id, 5);
    expect(error).toBeNull();
    const after = await versions();
    expect(after.at(-1)).toMatchObject({ effective_from: nextJanuary, days_per_year: 5 });
    // The card made before that change can't add over it.
    expect((await add(hr.client, first!.id, 7)).error?.code).toBe("MLLV7");
    expect((await versions()).at(-1)).toMatchObject({ days_per_year: 5 });
  });

  it("applies a preset only while every type is as expected (MLLV7)", async () => {
    const apply = (client: Client, expected: unknown) =>
      client.rpc("lira_apply_leave_preset", {
        p_organisation_id: owner.orgId,
        p_preset: "A",
        p_expected: expected as Json,
      });
    const expected = await snapshot();
    expect((await apply(hr.client, { ...expected, extra: {} })).error?.code).toBe("MLLV7");
    expect((await apply(hidden.client, expected)).error?.code).toBe(AREA_HIDDEN);
    expect((await apply(other.client, expected)).error?.code).toBe(PERMISSION_DENIED);
    // A type renamed on the screen after the card was made: the card can't apply over it.
    const renamed = await hr.client.rpc("save_leave_type", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: typeId,
      p_name: "Study days",
      p_counting: "working_days",
      p_paid: true,
      p_needs_certificate: true,
      p_min_service_months: 0,
      p_status: "active",
    });
    expect(renamed.error).toBeNull();
    expect((await apply(hr.client, expected)).error?.code).toBe("MLLV7");
    // Only a dated version added on the screen (no detail changed): still refused.
    const beforeVersion = await snapshot();
    const added = await hr.client.rpc("add_leave_entitlement_version", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: typeId,
      p_from: `${year + 2}-01-01`,
      p_days_per_year: 6,
      p_pay_percent: 100,
    });
    expect(added.error).toBeNull();
    expect((await apply(hr.client, beforeVersion)).error?.code).toBe("MLLV7");
    // As the card now shows them: the preset is written.
    const { error } = await apply(hr.client, await snapshot());
    expect(error).toBeNull();
    const { data: presetTypes, error: readError } = await admin
      .from("leave_types")
      .select("code, preset")
      .eq("organisation_id", owner.orgId)
      .eq("preset", "A");
    expect(readError).toBeNull();
    expect(presetTypes!.length).toBeGreaterThan(0);
  });
});
