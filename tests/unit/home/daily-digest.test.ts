/**
 * Slice 11.14 (docs/PHASE_11.md "11.14"): the morning email's content and plan. The email is
 * Home's "Needs you today" list for a person, as counts and links: the same rows, wording and
 * buttons (`buildToday`) for the rows it can count, three extra rows for the emails it replaces,
 * and only the rows the person's role, areas and the company's modules allow.
 */
import { REMINDER_IDS } from "@/lib/reminders";
import { describe, expect, it } from "vitest";

import { accessFromRole, type Access, type AppArea } from "@/lib/access";
import {
  DIGEST_EXTRA_KEYS,
  DIGEST_HOME_KEYS,
  DIGEST_REPLACES,
  buildDigest,
  digestSubject,
  type DigestFacts,
} from "@/lib/daily-digest";
import { buildToday, type TodayFacts } from "@/lib/home/today";
import { ALL_MODULES_ON, type Modules } from "@/lib/modules";
import type { Role } from "@/lib/roles";
import {
  DIGEST_DAY_CEILING,
  DIGEST_MAX_PER_COMPANY,
  digestFacts,
  digestPlan,
  digestRecipients,
  digestRef,
  orderCompanies,
  type DigestMember,
} from "@/server/home/daily-digest";
import { approvalStanding, todayPlan, type ApprovalStanding } from "@/server/home/today";
import { DailyDigestEmail } from "@/server/email/templates/daily-digest";
import { renderEmail } from "@/server/email/render";
import { createElement } from "react";

const CONFIRMED: ApprovalStanding = approvalStanding(["owner"], null);
const NOT_CONFIRMED: ApprovalStanding = approvalStanding(["finance"], null);

const FACTS: TodayFacts = {
  payRuns: 2,
  bankChanges: 1,
  companyBank: 1,
  timesheets: { days: 12, lastPeriodDays: 4, href: "/app/timesheets?period=2026-11-20" },
  leave: 3,
  certificates: 2,
  workerInvites: 5,
  managerInvites: 1,
  overdueTasks: 4,
  // Not in the morning email.
  payrollDue: null,
  overdue: { kobo: 1_500_000n, count: 2, oldest: "31 to 60 days" },
  unbilled: { invoices: 3 },
};

describe("buildDigest", () => {
  it("has Home's own rows for the keys it carries, word for word", () => {
    const today = buildToday(FACTS);
    const digest = buildDigest({ home: FACTS });
    const carried = today.rows.filter((r) =>
      (DIGEST_HOME_KEYS as readonly string[]).includes(r.key),
    );
    expect(digest.rows.map((r) => r.key)).toEqual(carried.map((r) => r.key));
    for (const row of digest.rows) {
      const home = carried.find((r) => r.key === row.key)!;
      expect({ ...row }).toEqual({
        key: home.key,
        figure: home.figure,
        title: home.title,
        sentence: home.sentence,
        action: home.action,
      });
    }
  });

  it("leaves out the rows that need the billing and payroll engines", () => {
    const keys = buildDigest({ home: FACTS }).rows.map((r) => r.key as string);
    expect(keys).not.toContain("overdue");
    expect(keys).not.toContain("unbilled");
    expect(keys).not.toContain("payroll_due");
  });

  it("shows nothing at zero and nothing for a part the person doesn't have", () => {
    const digest = buildDigest({
      home: {
        payRuns: 0,
        leave: 0,
        overdueTasks: undefined,
        timesheets: { days: 0, lastPeriodDays: 0, href: "/app/timesheets" },
      },
      certExpiring: { expiring: 0, expired: 0 },
      lowStock: 0,
      probations: 0,
    });
    expect(digest.rows).toEqual([]);
    expect(digest.total).toBe(0);
  });

  it("adds the three rows the replaced emails carried, after Home's rows", () => {
    const digest = buildDigest({
      home: { leave: 1 },
      certExpiring: { expiring: 3, expired: 1 },
      lowStock: 2,
      probations: 1,
    });
    expect(digest.rows.map((r) => r.key)).toEqual([
      "leave",
      "cert_expiring",
      "low_stock",
      "probations",
    ]);
    const cert = digest.rows.find((r) => r.key === "cert_expiring")!;
    expect(cert.figure).toBe("4");
    expect(cert.sentence).toContain("1 expired, 3 expiring soon");
    expect(digest.rows.find((r) => r.key === "low_stock")!.sentence).toBe(
      "2 items at or below the reorder level.",
    );
    expect(digest.rows.find((r) => r.key === "probations")!.sentence).toContain(
      "1 probation ending within 14 days or past its end date",
    );
  });

  it("points the leave button at My team for a line manager without Leave", () => {
    const digest = buildDigest({ home: { leave: 2 }, leaveHref: "/app/team?tab=leave" });
    expect(digest.rows[0]!.action).toEqual({ label: "Decide leave", href: "/app/team?tab=leave" });
  });

  it("never counts a read that failed as zero", () => {
    const digest = buildDigest({ home: { leave: null }, certExpiring: null, lowStock: null });
    expect(digest.rows).toEqual([]);
    expect(digest.unavailable.map((u) => u.key)).toEqual(["leave", "cert_expiring", "low_stock"]);
  });

  it("carries no name, pay figure or personal number", () => {
    const text = JSON.stringify(
      buildDigest({
        home: FACTS,
        certExpiring: { expiring: 3, expired: 1 },
        lowStock: 2,
        probations: 1,
      }),
    );
    expect(text).not.toMatch(/₦/);
    expect(text).not.toMatch(/\d{10,}/);
  });
});

describe("digestSubject", () => {
  it("leads with the company and a count", () => {
    expect(digestSubject(1, "Acme Ltd")).toBe("Today at Acme Ltd: 1 thing needs you");
    expect(digestSubject(3, "Acme Ltd")).toBe("Today at Acme Ltd: 3 things need you");
    expect(digestSubject(2, null)).toBe("Today: 2 things need you");
  });
});

describe("digestFacts", () => {
  it("maps the database counts for the keys asked for and leaves the rest undefined", () => {
    const keys = new Set(["leave", "timesheets", "tasks", "cert_expiring", "low_stock"] as const);
    const facts = digestFacts(
      keys,
      {
        leave: 3,
        timesheets_last: 2,
        timesheets_this: 5,
        tasks: 1,
        cert_expiring: 4,
        cert_expired: 1,
        low_stock: 6,
      },
      "2026-11-20",
      "/app/leave",
    );
    expect(facts.home.leave).toBe(3);
    expect(facts.home.timesheets).toEqual({
      days: 7,
      lastPeriodDays: 2,
      href: "/app/timesheets?period=2026-11-20",
    });
    expect(facts.home.overdueTasks).toBe(1);
    expect(facts.certExpiring).toEqual({ expiring: 4, expired: 1 });
    expect(facts.lowStock).toBe(6);
    expect(facts.home.payRuns).toBeUndefined();
    expect(facts.probations).toBeUndefined();
  });

  it("opens the current period when no day is left over from the last one", () => {
    const facts = digestFacts(
      new Set(["timesheets"] as const),
      { timesheets_last: 0, timesheets_this: 3 },
      "2026-11-20",
      "/app/leave",
    );
    expect(facts.home.timesheets?.href).toBe("/app/timesheets");
  });

  it("reads a count the database didn't give as a failed read, not zero", () => {
    const facts = digestFacts(
      new Set(["leave", "timesheets"] as const),
      {},
      "2026-11-20",
      "/app/leave",
    );
    expect(facts.home.leave).toBeNull();
    expect(facts.home.timesheets).toBeNull();
  });
});

function access(role: Role, areas?: readonly AppArea[], packs?: readonly Role[]): Access {
  if (role === "custom") {
    return accessFromRole("custom", {
      role: { id: "role-1", name: "Site lead" },
      packs: packs ?? ["line_manager"],
      areas,
    });
  }
  return accessFromRole(role);
}

describe("digestPlan", () => {
  const plan = (
    a: Access,
    modules: Modules = ALL_MODULES_ON,
    mode: "simple" | "full" = "full",
    standing = CONFIRMED,
  ) => digestPlan(a, modules, standing, mode).keys;

  it("gives an owner every row the digest carries", () => {
    const keys = digestPlan(
      access("owner"),
      ALL_MODULES_ON,
      CONFIRMED,
      "full",
      new Set(REMINDER_IDS),
    ).keys;
    for (const k of [...DIGEST_HOME_KEYS, ...DIGEST_EXTRA_KEYS]) expect(keys.has(k)).toBe(true);
  });

  it("carries no reminder the company hasn't switched on", () => {
    expect([...plan(access("owner"))].filter((k) => k.startsWith("remind_"))).toEqual([]);
    const some = digestPlan(
      access("hr"),
      ALL_MODULES_ON,
      CONFIRMED,
      "full",
      new Set(["contract_ending", "pay_details_missing", "leave_waiting"]),
    ).keys;
    // HR opens no client screen.
    expect([...some].filter((k) => k.startsWith("remind_")).sort()).toEqual([
      "remind_leave",
      "remind_pay",
    ]);
  });

  it("words a reminder's row, and leaves out one that counts nothing", () => {
    const window = { start: "2026-12-01", end: "2026-12-31", payDate: "2026-12-28" };
    const facts = digestFacts(
      new Set(["remind_rota", "remind_pay", "remind_leave"]),
      { rota_unpublished: 2, pay_no_rate: 3, pay_no_bank: 0, leave_waiting: 0 },
      "2026-11-01",
      "/app/leave",
      window,
    );
    expect(buildDigest(facts).rows.map((r) => [r.key, r.sentence])).toEqual([
      ["remind_rota", "Next week's rota isn't published for 2 places."],
      ["remind_pay", "3 with no pay rate, before pay day 28 Dec 2026."],
    ]);
  });

  it("gives a line manager their leave, days and tasks, not approvals or invites", () => {
    const keys = plan(access("line_manager"));
    expect(keys.has("timesheets")).toBe(true);
    expect(keys.has("leave")).toBe(true);
    expect(keys.has("tasks")).toBe(true);
    for (const k of [
      "pay_runs",
      "bank_changes",
      "company_bank",
      "manager_invites",
      "probations",
    ] as const) {
      expect(keys.has(k)).toBe(false);
    }
  });

  it("gives HR probations and certificate rows and the bank-detail approvals", () => {
    const keys = plan(access("hr"));
    expect(keys.has("probations")).toBe(true);
    expect(keys.has("cert_expiring")).toBe(true);
    expect(keys.has("bank_changes")).toBe(true);
  });

  it("gives an operations manager the low-stock row and an HR no low-stock row", () => {
    expect(plan(access("ops_manager")).has("low_stock")).toBe(true);
    expect(plan(access("hr")).has("low_stock")).toBe(false);
  });

  it("leaves out the payroll approval of Finance a super admin gave until an owner confirms it", () => {
    expect(plan(access("finance"), ALL_MODULES_ON, "full", NOT_CONFIRMED).has("pay_runs")).toBe(
      false,
    );
    expect(
      plan(
        access("finance"),
        ALL_MODULES_ON,
        "full",
        approvalStanding(["finance"], "2026-12-01"),
      ).has("pay_runs"),
    ).toBe(true);
  });

  it("leaves out a part of the app the company switched off", () => {
    expect(plan(access("owner"), { ...ALL_MODULES_ON, people: false }).has("probations")).toBe(
      false,
    );
    expect(plan(access("owner"), { ...ALL_MODULES_ON, people: false }).has("cert_expiring")).toBe(
      false,
    );
    expect(plan(access("owner"), { ...ALL_MODULES_ON, payroll: false }).has("pay_runs")).toBe(
      false,
    );
  });

  it("leaves out the low-stock row in Simple mode, where Stores is hidden, so the old email stays", () => {
    expect(plan(access("ops_manager"), ALL_MODULES_ON, "simple").has("low_stock")).toBe(false);
    expect(plan(access("ops_manager"), ALL_MODULES_ON, "full").has("low_stock")).toBe(true);
  });

  it("leaves out a part a custom role hides", () => {
    const hidden = plan(access("custom", ["timesheets", "leave", "team"] as const));
    expect(hidden.has("timesheets")).toBe(true);
    expect(hidden.has("tasks")).toBe(false);
    expect(hidden.has("cert_expiring")).toBe(false);
  });

  it("keeps the leave row for a line manager who can only decide from My team", () => {
    const keys = digestPlan(
      access("custom", ["team", "timesheets"] as const),
      ALL_MODULES_ON,
      CONFIRMED,
      "full",
    );
    expect(keys.keys.has("leave")).toBe(true);
    expect(keys.leaveHref).toBe("/app/team?tab=leave");
    expect(digestPlan(access("hr"), ALL_MODULES_ON, CONFIRMED, "full").leaveHref).toBe(
      "/app/leave",
    );
  });

  it("matches Home's own plan for every Home row, across roles, modules and standings", () => {
    const kinds: Role[] = [
      "owner",
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ];
    const standings = [CONFIRMED, NOT_CONFIRMED, approvalStanding(["hr"], null)];
    const moduleSets: Modules[] = [
      ALL_MODULES_ON,
      { shifts: false, people: true, payroll: true },
      { shifts: true, people: false, payroll: false },
      { shifts: false, people: false, payroll: false },
    ];
    let checked = 0;
    for (const kind of kinds) {
      for (const modules of moduleSets) {
        for (const standing of standings) {
          const a = access(kind);
          const home = todayPlan(a, modules, standing);
          const digest = digestPlan(a, modules, standing, "full").keys;
          for (const key of DIGEST_HOME_KEYS) {
            // Home's row is always in the digest; the digest adds only leave (My team).
            if (home.has(key)) expect(digest.has(key), `${kind} ${key}`).toBe(true);
            else if (key !== "leave") expect(digest.has(key), `${kind} ${key}`).toBe(false);
            checked += 1;
          }
        }
      }
    }
    expect(checked).toBeGreaterThan(500);
  });

  it("covers every replaced email with a row", () => {
    for (const key of Object.values(DIGEST_REPLACES)) {
      expect([...DIGEST_HOME_KEYS, ...DIGEST_EXTRA_KEYS] as readonly string[]).toContain(key);
    }
    expect(Object.keys(DIGEST_REPLACES).sort()).toEqual(
      [
        "certificate_digest",
        "leave_step1",
        "low_stock_digest",
        "probation_due",
        "task_overdue",
      ].sort(),
    );
  });
});

function member(userId: string, role: Role, on = true): DigestMember {
  return { userId, access: access(role), standing: CONFIRMED, on };
}

describe("digestRecipients", () => {
  const company = { modules: ALL_MODULES_ON, appMode: "full" as const };

  it("leaves out managers who switched it off", () => {
    const got = digestRecipients([member("a", "owner"), member("b", "hr", false)], company);
    expect(got.map((r) => r.member.userId)).toEqual(["a"]);
  });

  it("takes the first 20 by id, in order", () => {
    const many = Array.from({ length: 30 }, (_, i) =>
      member(`u${String(29 - i).padStart(2, "0")}`, "owner"),
    );
    const got = digestRecipients(many, company);
    expect(got).toHaveLength(DIGEST_MAX_PER_COMPANY);
    expect(got[0]!.member.userId).toBe("u00");
    expect(got[19]!.member.userId).toBe("u19");
  });
});

describe("the digest's own ceiling", () => {
  it("is more than two days of the per-company list, so yesterday's emails can't starve today's", () => {
    expect(DIGEST_DAY_CEILING).toBeGreaterThanOrEqual(2 * DIGEST_MAX_PER_COMPANY);
  });
});

describe("digestSubject", () => {
  it("names the company, and leaves a name so long the subject would be refused out (review L2)", () => {
    expect(digestSubject(2, "Acme Ltd")).toBe("Today at Acme Ltd: 2 things need you");
    expect(digestSubject(1, null)).toBe("Today: 1 thing needs you");
    const long = "A".repeat(300);
    expect(digestSubject(3, long)).toBe("Today: 3 things need you");
    expect(digestSubject(3, "B".repeat(150)).length).toBeLessThanOrEqual(200);
  });
});

describe("digestRef and orderCompanies", () => {
  it("is one stable reference for a company, a day and a person", () => {
    const ref = digestRef("org-1", "2026-12-22", "user-1");
    expect(ref).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(digestRef("org-1", "2026-12-22", "user-1")).toBe(ref);
    expect(digestRef("org-1", "2026-12-23", "user-1")).not.toBe(ref);
    expect(digestRef("org-1", "2026-12-22", "user-2")).not.toBe(ref);
    expect(digestRef("org-2", "2026-12-22", "user-1")).not.toBe(ref);
  });

  it("orders companies by day, so the same company doesn't always wait", () => {
    const ids = ["a", "b", "c", "d", "e", "f", "g", "h"];
    const day1 = orderCompanies(ids, "2026-12-22");
    expect(orderCompanies(ids, "2026-12-22")).toEqual(day1);
    expect([...day1].sort()).toEqual(ids);
    expect(orderCompanies(ids, "2026-12-23")).not.toEqual(day1);
  });
});

describe("the email", () => {
  it("shows each row with its number first, a button, and how to stop it", async () => {
    const digest: DigestFacts = { home: { leave: 2, payRuns: 1 }, lowStock: 3 };
    const list = buildDigest(digest);
    const { html, text } = await renderEmail(
      createElement(DailyDigestEmail, {
        organisationName: "Acme Ltd",
        rows: list.rows.map((r) => ({
          figure: r.figure,
          title: r.title,
          sentence: r.sentence,
          href: `https://ops.example.test${r.action.href}`,
          label: r.action.label,
        })),
        homeUrl: "https://ops.example.test/app",
        settingsUrl: "https://ops.example.test/app/settings/account?company=org-1#morning-email",
        appUrl: "https://ops.example.test",
      }),
    );
    expect(text).toContain("Today at Acme Ltd");
    expect(text).toContain("1 Payroll to approve");
    expect(text).toContain("2 Leave");
    expect(html).toContain("https://ops.example.test/app/leave");
    expect(html).toContain("https://ops.example.test/app/stores");
    expect(text).toContain("Stop this email for Acme Ltd");
    expect(text).toContain("https://ops.example.test/app/settings/account?company=org-1");
    expect(text).not.toMatch(/₦/);
  });

  it("has no word about clients or invoices while Clients and billing is off (slice 12.0)", async () => {
    const every: DigestFacts = {
      home: {
        payRuns: 1,
        bankChanges: 1,
        companyBank: 1,
        timesheets: { days: 4, lastPeriodDays: 0, href: "/app/timesheets" },
        leave: 2,
        certificates: 1,
        workerInvites: 3,
        managerInvites: 1,
        overdueTasks: 1,
      },
      certExpiring: { expiring: 1, expired: 1 },
      lowStock: 3,
      probations: 1,
    };
    const props = (billing: boolean) => ({
      organisationName: "Suya Kitchens",
      rows: buildDigest(every).rows.map((r) => ({
        figure: r.figure,
        title: r.title,
        sentence: r.sentence,
        href: `https://ops.example.test${r.action.href}`,
        label: r.action.label,
      })),
      homeUrl: "https://ops.example.test/app",
      settingsUrl: "https://ops.example.test/app/settings/account",
      appUrl: "https://ops.example.test",
      billing,
    });
    const words = /\b(clients?|invoices?|bill|billing|unbilled|money in|revenue|contracts?)\b/i;
    const off = await renderEmail(createElement(DailyDigestEmail, props(false)));
    expect(off.text).not.toMatch(words);
    const on = await renderEmail(createElement(DailyDigestEmail, props(true)));
    expect(on.text).toMatch(words);
  });
});
