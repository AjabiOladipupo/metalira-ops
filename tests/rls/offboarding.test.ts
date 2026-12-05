/**
 * Slice L2.14: offboarding preset A against the real database.
 * - The database's preset rows, notice days and notice end are src/lib/offboarding/presets.ts's,
 *   edges included (exactly 3 months, 2 years and 5 years in the longer band).
 * - end_employment_with_notice: owner, admin and HR end employment with a leaving reason and preset
 *   A's notice; each ending writes one insert-only worker_offboardings row and audit rows. Finance
 *   and line managers are refused; one's own record is refused (MLOB5); a redundancy needs the s.20
 *   confirmation and nothing else takes it (MLOB3); changed notice days need a reason (MLOB4).
 * - The offboarding policy: owner and HR set the notice during probation from today as a dated
 *   version; admins and Finance read; line managers and another company read nothing; a past date
 *   and an edited version are refused.
 * - worker_offboardings is never edited or removed (MLOB1), and members never write it directly.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import {
  NOTICE_BANDS,
  noticeEndsOn,
  noticeOutcome,
  noticePrefill,
} from "@/lib/offboarding/presets";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "admin" | "finance" | "lineManager" | "selfHr", TestUser>;
const today = lagosToday();
let counter = 0;
let selfWorker = "";

async function addWorker(orgId: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `OB-${String(counter).padStart(4, "0")}`,
      first_name: "Bisi",
      last_name: `Ade ${counter}`,
      employment_type: "permanent",
      start_date: addDays(today, -400),
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

const end = (
  who: Client,
  workerIds: string[],
  over: Partial<{
    endDate: string;
    category: string;
    reason: string;
    noticeDays: number | null;
    noticeReason: string | null;
    redundancy: boolean;
  }> = {},
) =>
  who.rpc("end_employment_with_notice", {
    p_organisation_id: owner.orgId,
    p_worker_ids: workerIds,
    p_end_date: over.endDate ?? addDays(today, 30),
    p_category: over.category ?? "end_of_season",
    p_reason: over.reason ?? "Season over at the site",
    p_notice_days: (over.noticeDays ?? null) as never,
    p_notice_reason: (over.noticeReason ?? null) as never,
    p_redundancy_confirmed: over.redundancy ?? false,
  });

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("ob-owner", "Coastline Security");
  other = await createTenantUser("ob-other", "Harbour Guards");
  selfWorker = await addWorker(owner.orgId);
  const roles = {
    hr: "hr",
    admin: "admin",
    finance: "finance",
    lineManager: "line_manager",
    selfHr: "hr",
  };
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`ob-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
      ...(key === "selfHr" ? { worker_id: selfWorker } : {}),
    } as never);
    expect(error).toBeNull();
  }
});

describe("preset A in the database", () => {
  it("has the same bands as the app", async () => {
    const { data, error } = await owner.client.rpc("offboarding_preset_rows");
    expect(error).toBeNull();
    expect(data).toEqual(
      NOTICE_BANDS.map((b) => ({
        from_months: b.fromMonths,
        to_months: b.toMonths,
        notice: b.notice,
        days: b.days,
      })),
    );
  });

  it("gives the same months, days and notice end as the app, edges included", async () => {
    const cases: [string, string, number][] = [
      ["2026-01-01", "2026-03-31", 1],
      ["2026-01-01", "2026-04-01", 1],
      ["2026-01-31", "2026-04-30", 3],
      ["2024-06-10", "2026-06-09", 1],
      ["2024-06-10", "2026-06-10", 1],
      ["2021-06-10", "2026-06-09", 1],
      ["2021-06-10", "2026-06-10", 1],
      ["2026-11-01", "2026-12-04", 5],
      ["2026-11-01", "2026-12-04", 90],
    ];
    for (const [start, on, probation] of cases) {
      const want = noticePrefill(start, on, probation);
      const { data, error } = await owner.client.rpc("offboarding_notice_days", {
        p_start: start,
        p_notice_on: on,
        p_probation_days: probation,
      });
      expect(error).toBeNull();
      expect(data, `${start} ${on}`).toEqual([{ months: want.months, days: want.days }]);
    }
    for (const days of [0, 1, 4, 5, 7, 10, 19, 20, 21, 260]) {
      for (const on of ["2026-12-04", "2027-01-31", "2028-02-29"]) {
        const { data } = await owner.client.rpc("offboarding_notice_ends_on", {
          p_notice_on: on,
          p_days: days,
        });
        expect(data, `${on} ${days}`).toBe(noticeEndsOn(on, days));
      }
    }
  });
});

describe("ending employment with notice", () => {
  it("lets HR end people with preset A's notice, one insert-only row each, audited", async () => {
    const a = await addWorker(owner.orgId);
    const b = await addWorker(owner.orgId, { start_date: addDays(today, -20) });
    const endDate = addDays(today, 3);
    const { data, error } = await end(staff.hr.client, [a, b], { endDate });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ended: 2, end_date: endDate, notice_on: today });

    const { data: rows } = await admin
      .from("worker_offboardings")
      .select(
        "worker_id, category, service_months, preset_notice_days, notice_days, notice_ends_on, notice_outcome, final_pay_due_on, redundancy_confirmed",
      )
      .in("worker_id", [a, b]);
    expect(rows).toHaveLength(2);
    for (const r of rows!) {
      const start = r.worker_id === a ? addDays(today, -400) : addDays(today, -20);
      const want = noticePrefill(start, today, 1);
      expect(r).toMatchObject({
        category: "end_of_season",
        service_months: want.months,
        preset_notice_days: want.days,
        notice_days: want.days,
        notice_ends_on: noticeEndsOn(today, want.days),
        notice_outcome: noticeOutcome(endDate, today, want.days),
        final_pay_due_on: endDate,
        redundancy_confirmed: false,
      });
    }
    // 13 months of service: 1 week, not worked by a last day 3 days on, so paid in lieu.
    expect(rows!.find((r) => r.worker_id === a)!.notice_outcome).toBe("in_lieu");

    const { data: workers } = await admin
      .from("workers")
      .select("id, status, end_date")
      .in("id", [a, b]);
    for (const w of workers!) expect(w.end_date).toBe(endDate);

    const db = await pgClient();
    try {
      const audit = await db.query<{ action: string }>(
        "select action from public.audit_log where organisation_id = $1 and entity_id = any($2::uuid[]) and action = 'people.employment_ended'",
        [owner.orgId, [a, b]],
      );
      expect(audit.rowCount).toBeGreaterThanOrEqual(2);
      // Never edited or removed, even with the secret key's table rights.
      await expect(
        db.query("update public.worker_offboardings set notice_days = 0 where worker_id = $1", [a]),
      ).rejects.toMatchObject({ code: "MLOB1" });
      await expect(
        db.query("delete from public.worker_offboardings where worker_id = $1", [a]),
      ).rejects.toMatchObject({ code: "MLOB1" });
    } finally {
      await db.end();
    }
  });

  it("takes HR's notice days only with a reason, and records them", async () => {
    const w = await addWorker(owner.orgId);
    const bare = await end(staff.hr.client, [w], { noticeDays: 10 });
    expect(bare.error?.code).toBe("MLOB4");
    const tooMany = await end(staff.hr.client, [w], { noticeDays: 300, noticeReason: "Contract" });
    expect(tooMany.error?.code).toBe("MLOB4");
    const ok = await end(staff.hr.client, [w], {
      endDate: addDays(today, 40),
      noticeDays: 20,
      noticeReason: "Contract sets a month",
    });
    expect(ok.error).toBeNull();
    const { data } = await admin
      .from("worker_offboardings")
      .select("preset_notice_days, notice_days, notice_reason, notice_outcome")
      .eq("worker_id", w)
      .single();
    expect(data).toEqual({
      preset_notice_days: 5,
      notice_days: 20,
      notice_reason: "Contract sets a month",
      notice_outcome: "worked",
    });
  });

  it("needs the s.20 confirmation for a redundancy, and only then", async () => {
    const w = await addWorker(owner.orgId);
    expect((await end(owner.client, [w], { category: "redundancy" })).error?.code).toBe("MLOB3");
    expect((await end(owner.client, [w], { redundancy: true })).error?.code).toBe("MLOB3");
    expect((await end(owner.client, [w], { category: "fired" })).error?.code).toBe("MLOB2");
    const ok = await end(owner.client, [w], { category: "redundancy", redundancy: true });
    expect(ok.error).toBeNull();
    const { data } = await admin
      .from("worker_offboardings")
      .select("redundancy_confirmed")
      .eq("worker_id", w)
      .single();
    expect(data!.redundancy_confirmed).toBe(true);
  });

  it("refuses Finance, line managers, another company and one's own record", async () => {
    const w = await addWorker(owner.orgId);
    for (const who of [staff.finance, staff.lineManager]) {
      expect((await end(who.client, [w])).error?.code, who.id).toBe("42501");
    }
    expect((await end(other.client, [w])).error?.code).toBe("42501");
    expect((await end(staff.selfHr.client, [selfWorker, w])).error?.code).toBe("MLOB5");
    const { data } = await admin.from("workers").select("status").eq("id", w).single();
    expect(data!.status).toBe("active");
  });

  it("lets members read but never write the offboarding rows directly", async () => {
    const w = await addWorker(owner.orgId);
    expect((await end(staff.admin.client, [w])).error).toBeNull();
    for (const who of [staff.admin, staff.finance, staff.hr]) {
      const { data } = await who.client
        .from("worker_offboardings")
        .select("worker_id")
        .eq("worker_id", w);
      expect(data, who.id).toEqual([{ worker_id: w }]);
    }
    for (const who of [staff.lineManager, other]) {
      const { data } = await who.client.from("worker_offboardings").select("id").eq("worker_id", w);
      expect(data ?? []).toEqual([]);
    }
    const insert = await staff.hr.client.from("worker_offboardings").insert({
      organisation_id: owner.orgId,
      worker_id: w,
      end_date: today,
      notice_on: today,
      category: "other",
      reason: "Direct write",
      service_months: 0,
      preset_notice_days: 1,
      notice_days: 0,
      notice_reason: "No notice",
      notice_ends_on: today,
      notice_outcome: "not_owed",
      final_pay_due_on: today,
    } as never);
    expect(insert.error?.code).toBe("42501");
  });
});

describe("the notice during probation", () => {
  it("is set by owner and HR from today, read by admins and Finance", async () => {
    const set = await staff.hr.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 5,
      p_effective_from: today,
    });
    expect(set.error).toBeNull();
    for (const who of [staff.admin, staff.finance]) {
      const { data } = await who.client
        .from("offboarding_policies")
        .select("probation_notice_days");
      expect(data).toEqual([{ probation_notice_days: 5 }]);
    }
    for (const who of [staff.lineManager, other]) {
      const { data } = await who.client.from("offboarding_policies").select("id");
      expect(data ?? []).toEqual([]);
    }
    // A new starter's notice now pre-fills the company's 5 days.
    const w = await addWorker(owner.orgId, { start_date: addDays(today, -10) });
    expect((await end(owner.client, [w], { endDate: addDays(today, 10) })).error).toBeNull();
    const { data: row } = await admin
      .from("worker_offboardings")
      .select("preset_notice_days, notice_ends_on")
      .eq("worker_id", w)
      .single();
    expect(row).toEqual({ preset_notice_days: 5, notice_ends_on: noticeEndsOn(today, 5) });
  });

  it("refuses admins, Finance, a past date, days out of range and an edited version", async () => {
    for (const who of [staff.admin, staff.finance, staff.lineManager]) {
      const out = await who.client.rpc("set_offboarding_policy", {
        p_organisation_id: owner.orgId,
        p_probation_notice_days: 2,
        p_effective_from: addDays(today, 30),
      });
      expect(out.error?.code, who.id).toBe("42501");
    }
    const past = await owner.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 2,
      p_effective_from: addDays(today, -1),
    });
    expect(past.error?.code).toBe("MLOB6");
    const range = await owner.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 31,
      p_effective_from: addDays(today, 30),
    });
    expect(range.error?.code).toBe("MLOB6");
    const { data: current } = await admin
      .from("offboarding_policies")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .lte("effective_from", today)
      .single();
    // Members may only close a version (effective_to); its days are never edited, even by the
    // table's owner.
    const edit = await owner.client
      .from("offboarding_policies")
      .update({ probation_notice_days: 9 })
      .eq("id", current!.id);
    expect(edit.error?.code).toBe("42501");
    const db = await pgClient();
    try {
      await expect(
        db.query("update public.offboarding_policies set probation_notice_days = 9 where id = $1", [
          current!.id,
        ]),
      ).rejects.toMatchObject({ code: "MLOB1" });
    } finally {
      await db.end();
    }
  });
});
