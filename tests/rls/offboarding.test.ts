/**
 * Slice L2.14: offboarding preset A against the real database.
 * - The database's preset rows, notice days and notice end are src/lib/offboarding/presets.ts's,
 *   edges included (exactly 3 months, 2 years and 5 years in the longer band).
 * - end_employment_with_notice: owner, admin and HR end employment with a leaving reason and preset
 *   A's notice; each ending writes one insert-only worker_offboardings row and audit rows. Finance
 *   and line managers are refused; one's own record is refused (MLOB5); a redundancy needs the s.20
 *   confirmation and nothing else takes it (MLOB3); changed notice days need a reason (MLOB4).
 * - Review fixes (5 Dec 2026): only the notice days not worked by the last day are paid in
 *   lieu (money H1), not by default for a resignation or a contract or season ending, and notice
 *   counts from the day it was given (money M1, MLOB8); an undecided probation is refused, also to
 *   an admin (security M1, MLOB7); Finance and admins never read the reasons (security L1).
 * - The offboarding policy: owner and HR set the notice during probation from tomorrow as a dated
 *   version, only through set_offboarding_policy (money L4); admins and Finance read; line
 *   managers and another company read nothing; today, a past date and an edited version are
 *   refused.
 * - worker_offboardings is never edited or removed (MLOB1), and members never write it directly.
 */
import { beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import {
  NOTICE_BANDS,
  noticeEndsOn,
  noticeOutcome,
  noticePrefill,
  unworkedNoticeDays,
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
    noticeOn: string | null;
    inLieu: boolean | null;
    orgId: string;
  }> = {},
) =>
  who.rpc("end_employment_with_notice", {
    p_organisation_id: over.orgId ?? owner.orgId,
    p_worker_ids: workerIds,
    p_end_date: over.endDate ?? addDays(today, 30),
    p_category: over.category ?? "end_of_season",
    p_reason: over.reason ?? "Season over at the site",
    p_notice_days: (over.noticeDays ?? null) as never,
    p_notice_reason: (over.noticeReason ?? null) as never,
    p_redundancy_confirmed: over.redundancy ?? false,
    p_notice_on: (over.noticeOn ?? null) as never,
    p_notice_in_lieu: (over.inLieu ?? null) as never,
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
      // Money review L5: a 29 February start and the 24- and 60-month edges.
      ["2024-02-29", "2024-05-28", 1],
      ["2024-02-29", "2024-05-29", 1],
      ["2024-02-29", "2026-02-27", 1],
      ["2024-02-29", "2026-02-28", 1],
      ["2024-02-29", "2026-03-01", 1],
      ["2024-02-29", "2029-02-27", 1],
      ["2024-02-29", "2029-02-28", 1],
      ["2024-02-29", "2029-03-01", 1],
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
    for (const days of [0, 1, 4, 5, 7, 10, 19, 20, 21, 24, 25, 39, 40, 41, 260]) {
      for (const on of ["2026-12-04", "2026-12-05", "2027-01-31", "2028-02-29"]) {
        const { data } = await owner.client.rpc("offboarding_notice_ends_on", {
          p_notice_on: on,
          p_days: days,
        });
        expect(data, `${on} ${days}`).toBe(noticeEndsOn(on, days));
      }
    }
  });

  // Money re-review N-H1: the days in lieu are the notice days not worked by the last day, in
  // notice days, the same in the database as in the app.
  it("counts the notice days left after the last day as the app does", async () => {
    const ends = await owner.client.rpc("offboarding_notice_ends_on", {
      p_notice_on: "2026-12-05",
      p_days: 261,
    });
    expect(ends.data).toBeNull();
    const cases: [string, string, number, number][] = [
      // Notice given on the last day leaves exactly the notice, whatever the roster's week
      // (the count takes no working week: 5-, 6- and 7-day weeks give the same).
      ["2026-12-04", "2026-12-04", 1, 1], // probation notice on a Friday
      ["2026-12-04", "2026-12-04", 5, 5],
      ["2026-12-05", "2026-12-05", 20, 20], // a Saturday
      ["2026-12-06", "2026-12-06", 20, 20], // a Sunday
      ["2026-12-31", "2026-12-31", 20, 20],
      ["2026-12-31", "2026-12-31", 260, 260],
      // 1 day given on a Friday ends on the Monday: worked by a Monday last day.
      ["2026-12-04", "2026-12-05", 1, 1],
      ["2026-12-04", "2026-12-07", 1, 0],
      // 5 Dec (a Saturday) to 31 Dec with 20 days: 19 weekdays worked (7 Dec to 31 Dec), 1 left.
      ["2026-12-05", "2026-12-31", 20, 1],
      // A holiday inside the window is still a notice day (29, 30, 31 Dec and 1 Jan worked).
      ["2026-12-29", "2027-01-02", 20, 17],
      // A last day on or after the notice end leaves nothing.
      ["2026-12-05", "2027-01-05", 20, 0],
      ["2026-12-05", "2027-02-01", 20, 0],
      ["2026-12-05", "2026-12-05", 0, 0],
    ];
    for (const [on, last, days, want] of cases) {
      const { data, error } = await owner.client.rpc("offboarding_unworked_notice_days", {
        p_notice_on: on,
        p_end: last,
        p_days: days,
      });
      expect(error).toBeNull();
      expect(data, `${on} ${last} ${days}`).toBe(want);
      expect(unworkedNoticeDays(on, last, days)).toBe(want);
    }
  });
});

describe("ending employment with notice", () => {
  it("lets HR end people with preset A's notice, one insert-only row each, audited", async () => {
    const a = await addWorker(owner.orgId);
    const b = await addWorker(owner.orgId, { start_date: addDays(today, -20) });
    // A last day 1 day on: the week's notice of 13 months' service always leaves working days.
    const endDate = addDays(today, 1);
    const { data, error } = await end(staff.hr.client, [a, b], { endDate, category: "dismissed" });
    expect(error).toBeNull();
    expect(data).toMatchObject({ ended: 2, end_date: endDate, notice_on: today });

    const { data: rows } = await admin
      .from("worker_offboardings")
      .select(
        "worker_id, category, notice_on, service_months, preset_notice_days, notice_days, notice_ends_on, unworked_notice_days, notice_outcome, final_pay_due_on, redundancy_confirmed",
      )
      .in("worker_id", [a, b]);
    expect(rows).toHaveLength(2);
    for (const r of rows!) {
      const start = r.worker_id === a ? addDays(today, -400) : addDays(today, -20);
      const want = noticePrefill(start, today, 1);
      const ends = noticeEndsOn(today, want.days);
      const unworked = unworkedNoticeDays(today, endDate, want.days);
      expect(r).toMatchObject({
        category: "dismissed",
        notice_on: today,
        service_months: want.months,
        preset_notice_days: want.days,
        notice_days: want.days,
        notice_ends_on: ends,
        unworked_notice_days: unworked,
        notice_outcome: noticeOutcome(want.days, unworked, true),
        final_pay_due_on: endDate,
        redundancy_confirmed: false,
      });
    }
    // 13 months of service: 1 week, not worked by a last day 1 day on, so paid in lieu.
    const forA = rows!.find((r) => r.worker_id === a)!;
    expect(forA.notice_outcome).toBe("in_lieu");
    expect(forA.unworked_notice_days).toBeGreaterThan(0);
    expect(forA.unworked_notice_days).toBeLessThanOrEqual(5);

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
    // A notice reason with nothing changed is refused.
    const loose = await end(staff.hr.client, [w], { noticeReason: "Nothing changed" });
    expect(loose.error?.code).toBe("MLOB4");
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

  // Money review H1 and M1: only the notice days not worked are paid in lieu, and not by default
  // when the employee resigned; notice counts from the day it was given.
  it("pays in lieu only the notice days not worked by the last day, from the notice day", async () => {
    const w = await addWorker(owner.orgId);
    const noticeOn = addDays(today, -10);
    const ok = await end(staff.hr.client, [w], {
      endDate: today,
      category: "dismissed",
      noticeOn,
      noticeDays: 20,
      noticeReason: "Contract sets a month",
    });
    expect(ok.error).toBeNull();
    const ends = noticeEndsOn(noticeOn, 20);
    const unworked = unworkedNoticeDays(noticeOn, today, 20);
    const { data } = await admin
      .from("worker_offboardings")
      .select("notice_on, notice_ends_on, unworked_notice_days, notice_outcome")
      .eq("worker_id", w)
      .single();
    expect(data).toEqual({
      notice_on: noticeOn,
      notice_ends_on: ends,
      unworked_notice_days: unworked,
      notice_outcome: "in_lieu",
    });
    expect(unworked).toBeLessThan(20);
  });

  it("doesn't pay a resignation's notice in lieu unless HR says why", async () => {
    const a = await addWorker(owner.orgId);
    const resigned = { endDate: addDays(today, 1), category: "resigned", reason: "Moving away" };
    expect((await end(staff.hr.client, [a], { ...resigned, inLieu: true })).error?.code).toBe(
      "MLOB4",
    );
    expect((await end(staff.hr.client, [a], resigned)).error).toBeNull();
    const b = await addWorker(owner.orgId);
    expect(
      (
        await end(staff.hr.client, [b], {
          ...resigned,
          inLieu: true,
          noticeReason: "Released early at our request",
        })
      ).error,
    ).toBeNull();
    const { data } = await admin
      .from("worker_offboardings")
      .select("worker_id, notice_outcome, notice_reason, unworked_notice_days")
      .in("worker_id", [a, b]);
    const of = (id: string) => data!.find((r) => r.worker_id === id)!;
    expect(of(a)).toMatchObject({ notice_outcome: "not_owed", notice_reason: null });
    expect(of(a).unworked_notice_days).toBeGreaterThan(0);
    expect(of(b)).toMatchObject({
      notice_outcome: "in_lieu",
      notice_reason: "Released early at our request",
    });
  });

  it("gives notice on the last day once it has passed, and refuses a notice day out of range", async () => {
    const w = await addWorker(owner.orgId);
    for (const noticeOn of [addDays(today, 1), addDays(today, -401)]) {
      const out = await end(staff.hr.client, [w], { endDate: addDays(today, 5), noticeOn });
      expect(out.error?.code, noticeOn).toBe("MLOB8");
    }
    const after = await end(staff.hr.client, [w], {
      endDate: addDays(today, -3),
      noticeOn: addDays(today, -2),
    });
    expect(after.error?.code).toBe("MLOB8");
    const past = addDays(today, -3);
    const ok = await end(staff.hr.client, [w], { endDate: past });
    expect(ok.error).toBeNull();
    expect(ok.data).toMatchObject({ notice_on: past });
  });

  // Security review M1: an undecided probation ends on the employee's page, even for an admin.
  it("refuses anyone on a probation with no decision yet (MLOB7)", async () => {
    const probOwner = await createTenantUser("ob-prob-owner", "Lagoon Cleaning");
    const probAdmin = await createTestUser("ob-prob-admin");
    const { error: memberError } = await insertMembership(admin, {
      organisation_id: probOwner.orgId,
      user_id: probAdmin.id,
      role: "admin",
    } as never);
    expect(memberError).toBeNull();
    const set = await probOwner.client.rpc("set_probation_policy", {
      p_organisation_id: probOwner.orgId,
      p_preset: "three_months",
      p_effective_from: today,
    });
    expect(set.error).toBeNull();
    const w = await addWorker(probOwner.orgId, { start_date: addDays(today, -10) });
    const out = await end(probAdmin.client, [w], { orgId: probOwner.orgId, category: "dismissed" });
    expect(out.error?.code).toBe("MLOB7");
    const { data } = await admin.from("workers").select("status, end_date").eq("id", w).single();
    expect(data).toEqual({ status: "active", end_date: null });
    // Confirmed, the probation is settled and the ending goes through.
    const confirm = await probOwner.client.rpc("confirm_probation", {
      p_organisation_id: probOwner.orgId,
      p_worker_id: w,
      p_note: "",
    });
    expect(confirm.error).toBeNull();
    expect(
      (await end(probAdmin.client, [w], { orgId: probOwner.orgId, category: "dismissed" })).error,
    ).toBeNull();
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
    // Security review L1: why someone left is never read from the table, even by HR; owner and
    // HR read it through offboarding_reasons, Finance and admins never.
    for (const who of [staff.admin, staff.finance, staff.hr]) {
      for (const column of ["reason", "notice_reason", "*"]) {
        const { error } = await who.client
          .from("worker_offboardings")
          .select(column)
          .eq("worker_id", w);
        expect(error?.code, `${who.id} ${column}`).toBe("42501");
      }
    }
    for (const who of [owner, staff.hr]) {
      const { data, error } = await who.client.rpc("offboarding_reasons", {
        p_organisation_id: owner.orgId,
        p_worker_id: w,
      });
      expect(error).toBeNull();
      expect(data).toMatchObject([
        { category: "end_of_season", reason: "Season over at the site" },
      ]);
    }
    for (const who of [staff.admin, staff.finance, staff.lineManager]) {
      const { error } = await who.client.rpc("offboarding_reasons", {
        p_organisation_id: owner.orgId,
        p_worker_id: w,
      });
      expect(error?.code, who.id).toBe("42501");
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
      unworked_notice_days: 0,
      notice_outcome: "not_owed",
      final_pay_due_on: today,
    } as never);
    expect(insert.error?.code).toBe("42501");
  });
});

describe("the notice during probation", () => {
  const tomorrow = addDays(today, 1);

  it("is set by owner and HR from tomorrow, read by admins and Finance", async () => {
    const set = await staff.hr.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 5,
      p_effective_from: tomorrow,
    });
    expect(set.error).toBeNull();
    for (const who of [staff.admin, staff.finance]) {
      const { data } = await who.client
        .from("offboarding_policies")
        .select("probation_notice_days, effective_from");
      expect(data).toEqual([{ probation_notice_days: 5, effective_from: tomorrow }]);
    }
    for (const who of [staff.lineManager, other]) {
      const { data } = await who.client.from("offboarding_policies").select("id");
      expect(data ?? []).toEqual([]);
    }
    // Set again from the same day: the version that hasn't started is replaced.
    const again = await owner.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 6,
      p_effective_from: tomorrow,
    });
    expect(again.error).toBeNull();
    const { data: versions } = await admin
      .from("offboarding_policies")
      .select("probation_notice_days")
      .eq("organisation_id", owner.orgId);
    expect(versions).toEqual([{ probation_notice_days: 6 }]);
  });

  it("refuses admins, Finance, today, a past date, days out of range and direct writes", async () => {
    for (const who of [staff.admin, staff.finance, staff.lineManager]) {
      const out = await who.client.rpc("set_offboarding_policy", {
        p_organisation_id: owner.orgId,
        p_probation_notice_days: 2,
        p_effective_from: addDays(today, 30),
      });
      expect(out.error?.code, who.id).toBe("42501");
    }
    for (const from of [today, addDays(today, -1)]) {
      const out = await owner.client.rpc("set_offboarding_policy", {
        p_organisation_id: owner.orgId,
        p_probation_notice_days: 2,
        p_effective_from: from,
      });
      expect(out.error?.code, from).toBe("MLOB6");
    }
    const range = await owner.client.rpc("set_offboarding_policy", {
      p_organisation_id: owner.orgId,
      p_probation_notice_days: 31,
      p_effective_from: addDays(today, 30),
    });
    expect(range.error?.code).toBe("MLOB6");
    // A version that has started (the secret key's fixture, from yesterday).
    const db0 = await pgClient();
    let current = "";
    try {
      await db0.query("delete from public.offboarding_policies where organisation_id = $1", [
        other.orgId,
      ]);
      const made = await db0.query<{ id: string }>(
        "insert into public.offboarding_policies (organisation_id, probation_notice_days, effective_from) values ($1, 3, $2) returning id",
        [other.orgId, addDays(today, -1)],
      );
      current = made.rows[0]!.id;
    } finally {
      await db0.end();
    }
    // Members never write the table directly (money review L4), owner included.
    const insert = await other.client.from("offboarding_policies").insert({
      organisation_id: other.orgId,
      probation_notice_days: 4,
      effective_from: addDays(today, 5),
    } as never);
    expect(insert.error?.code).toBe("42501");
    for (const change of [{ effective_to: addDays(today, 5) }, { probation_notice_days: 9 }]) {
      const out = await other.client
        .from("offboarding_policies")
        .update(change as never)
        .eq("id", current);
      expect(out.error?.code).toBe("42501");
    }
    const del = await other.client.from("offboarding_policies").delete().eq("id", current);
    expect(del.error?.code).toBe("42501");
    // A started version's days are never edited or removed, even by the table's owner.
    const db = await pgClient();
    try {
      await expect(
        db.query("update public.offboarding_policies set probation_notice_days = 9 where id = $1", [
          current,
        ]),
      ).rejects.toMatchObject({ code: "MLOB1" });
      await expect(
        db.query("delete from public.offboarding_policies where id = $1", [current]),
      ).rejects.toMatchObject({ code: "MLOB1" });
    } finally {
      await db.end();
    }
  });
});
