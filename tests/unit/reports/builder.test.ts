import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { ALL_MODULES_ON } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import {
  DEFAULT_REPORT_FILTERS,
  REPORT_SOURCES,
  buildTable,
  layoutParams,
  parseLayout,
  reportDates,
  reportSource,
} from "@/lib/reports/builder";
import { reportSourcesFor } from "@/server/reports/builder-access";

const offered = (role: Parameters<typeof accessFromRole>[0]) =>
  reportSourcesFor(accessFromRole(role), ALL_MODULES_ON).map((s) => s.id);

describe("report columns", () => {
  it("never offer personal or private details", () => {
    const columns = REPORT_SOURCES.flatMap((s) => s.columns);
    for (const c of columns) {
      expect(`${c.id} ${c.label}`).not.toMatch(
        /nin\b|bvn|bank|account|pension|rsa|tin\b|phone|email|address|kin|birth|health|hmo|reason|note|pay|salary|_kobo/i,
      );
    }
    // A new column is a decision: add it here only if it is none of the above.
    expect([...new Set(columns.map((c) => c.id))].sort()).toEqual(
      [
        "branch",
        "category",
        "date",
        "day_status",
        "days",
        "department",
        "early_minutes",
        "employment",
        "end_date",
        "entitled",
        "from",
        "job_title",
        "late_days",
        "late_minutes",
        "leave_status",
        "leave_type",
        "left",
        "line_manager",
        "month",
        "name",
        "no_shows",
        "overtime_minutes",
        "staff_id",
        "start_date",
        "status",
        "taken",
        "to",
        "waiting",
        "worked_minutes",
      ].sort(),
    );
  });
});

describe("who builds which reports", () => {
  it("follows the pages each role already opens", () => {
    for (const role of ["owner", "super_admin", "admin", "hr"] as const) {
      expect(offered(role)).toEqual(["people", "days", "leave", "balances"]);
    }
    // Operations managers read leave dates, never balances (/app/leave/balances).
    expect(offered("ops_manager")).toEqual(["people", "days", "leave"]);
    // Finance opens Timesheets (their own team's days), not People or Leave.
    expect(offered("finance")).toEqual(["days"]);
    for (const role of ["line_manager", "worker"] as const) {
      expect(offered(role)).toEqual([]);
    }
  });

  it("opens the builder to admin and HR without opening the Reports page", () => {
    for (const role of ["admin", "hr"] as const) {
      expect(canAccessHref(role, "/app/reports/build")).toBe(true);
      expect(canAccessHref(role, "/app/reports")).toBe(false);
    }
    expect(canAccessHref("line_manager", "/app/reports/build")).toBe(false);
  });

  it("offers nothing from a part that is switched off", () => {
    expect(reportSourcesFor(accessFromRole("owner"), { ...ALL_MODULES_ON, people: false })).toEqual(
      [],
    );
  });
});

describe("layout in the URL", () => {
  it("reads back what it writes, columns in the source's order", () => {
    const layout = parseLayout({
      source: "days",
      col: ["late_minutes", "branch", "nin", "branch"],
      period: "custom",
      from: "2026-11-01",
      to: "2026-11-30",
      addup: "1",
      site: "not-an-id",
    })!;
    expect(layout.columns).toEqual(["branch", "late_minutes"]);
    expect(layout.filters.site).toBe("");
    const params = layoutParams(layout);
    expect(parseLayout({ ...Object.fromEntries(params), col: params.getAll("col") })).toEqual(
      layout,
    );
    expect(parseLayout({ source: "payslips" })).toBeNull();
  });

  it("works out relative and chosen dates", () => {
    const at = (period: string, from = "", to = "") =>
      reportDates(
        { ...DEFAULT_REPORT_FILTERS, period: period as "custom", from, to },
        "2027-01-15",
      );
    expect(at("last_month")).toEqual({ from: "2026-12-01", to: "2026-12-31" });
    expect(at("this_month")).toEqual({ from: "2027-01-01", to: "2027-01-31" });
    expect(at("last_3_months")).toEqual({ from: "2026-10-01", to: "2026-12-31" });
    expect(at("custom", "2026-02-01", "2026-01-01")).toBeNull();
    expect(at("custom", "2025-01-01", "2026-06-01")).toBeNull();
  });
});

describe("adding rows up", () => {
  const days = reportSource("days")!;

  it("adds late minutes by place and counts the days", () => {
    const table = buildTable(
      days,
      { columns: ["branch", "late_days", "late_minutes"], addUp: true },
      [
        { branch: "Lekki", late_days: 1, late_minutes: 10 },
        { branch: "Ikeja", late_days: 0, late_minutes: 0 },
        { branch: "Lekki", late_days: 1, late_minutes: 25 },
      ],
    );
    expect(table.columns.map((c) => c.id)).toEqual(["branch", "late_days", "late_minutes", "rows"]);
    expect(table.rows).toEqual([
      ["Ikeja", 0, 0, 1],
      ["Lekki", 2, 35, 2],
    ]);
  });

  it("adds money in kobo exactly (ready for slice 4.4b)", () => {
    const source = {
      ...days,
      columns: [
        { id: "department", label: "Department", kind: "text" as const },
        { id: "pay", label: "Pay", kind: "money" as const },
      ],
    };
    const table = buildTable(source, { columns: ["department", "pay"], addUp: true }, [
      { department: "Ops", pay: 9_007_199_254_740_993n },
      { department: "Ops", pay: 7n },
    ]);
    expect(table.rows).toEqual([["Ops", 9_007_199_254_741_000n, 2]]);
  });
});
