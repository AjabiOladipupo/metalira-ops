import { describe, expect, it } from "vitest";

import {
  KPI_AMOUNT_MESSAGE,
  amberProblem,
  describeAmber,
  describeRating,
  describeTarget,
  formatKpiNumber,
  formatKpiValue,
  kpiLabelProblem,
  kpiStatus,
  logTextProblem,
  parseKpiNumber,
  riskScore,
  sortRisks,
} from "@/lib/project-kpis";
import {
  latestReading,
  logRiskSchema,
  recordReadingSchema,
  saveKpiSchema,
  toKpiViews,
  toRiskViews,
  updateRiskSchema,
} from "@/server/projects/kpis";

import { KPI_NUMBER_CASES, KPI_STATUS_CASES } from "./kpi-status-cases";

/** Slice 8.3: the KPI status rule, numbers, risk ordering, the specs' schemas and the parsers. */

const PROJECT = "7b0f1f8e-6a43-4a4e-9e83-2a7a3c0f1d11";
const KPI = "0e7c1d3a-1b2c-4d5e-8f90-a1b2c3d4e5f6";
const RISK = "5a6b7c8d-1e2f-4a3b-9c4d-5e6f7a8b9c0d";

describe("kpiStatus", () => {
  for (const c of KPI_STATUS_CASES) {
    it(c.name, () => {
      expect(
        kpiStatus({ direction: c.direction, targetMilli: c.target, amberMilli: c.amber }, c.value),
      ).toBe(c.status);
    });
  }
});

describe("amberProblem", () => {
  it("wants the amber threshold between red and green", () => {
    expect(amberProblem({ direction: "higher", targetMilli: 95000n, amberMilli: 90000n })).toBe(
      null,
    );
    expect(amberProblem({ direction: "higher", targetMilli: 95000n, amberMilli: 95000n })).toMatch(
      /below the target/,
    );
    expect(amberProblem({ direction: "lower", targetMilli: 2000n, amberMilli: 3000n })).toBe(null);
    expect(amberProblem({ direction: "lower", targetMilli: 2000n, amberMilli: 1000n })).toMatch(
      /above the target/,
    );
    expect(amberProblem({ direction: "lower", targetMilli: 2000n, amberMilli: null })).toBe(null);
  });
});

describe("KPI numbers", () => {
  it("parses up to 12 digits and 3 decimals as whole thousandths, never floats", () => {
    expect(parseKpiNumber("95")).toBe(95000n);
    expect(parseKpiNumber(" 97.5 ")).toBe(97500n);
    expect(parseKpiNumber("0.001")).toBe(1n);
    expect(parseKpiNumber("-2.25")).toBe(-2250n);
    expect(parseKpiNumber("1,250")).toBe(1250000n);
    expect(parseKpiNumber("９５")).toBe(95000n);
    expect(parseKpiNumber("999999999999.999")).toBe(999999999999999n);
    for (const bad of ["", "abc", "1.2345", "1e3", "1000000000000", "12%", "--1", "."]) {
      expect(parseKpiNumber(bad), bad).toBeNull();
    }
  });

  it("reads the shared cases as the database does (review L1: no decimal comma)", () => {
    for (const c of KPI_NUMBER_CASES) expect(parseKpiNumber(c.text), c.text).toBe(c.milli);
  });

  it("formats with grouping, up to 3 decimals and the unit", () => {
    expect(formatKpiNumber(1250500n)).toBe("1,250.5");
    expect(formatKpiNumber(-2250n)).toBe("-2.25");
    expect(formatKpiNumber(0n)).toBe("0");
    expect(formatKpiValue(97000n, "%")).toBe("97%");
    expect(formatKpiValue(3000n, "days")).toBe("3 days");
    const rule = { direction: "higher" as const, targetMilli: 95000n, amberMilli: 90000n };
    expect(describeTarget(rule, "%")).toBe("Target 95% or more");
    expect(describeAmber(rule, "%")).toBe("Amber from 90%");
    expect(
      describeTarget({ direction: "lower", targetMilli: 2000n, amberMilli: null }, "days"),
    ).toBe("Target 2 days or less");
  });
});

describe("text", () => {
  it("refuses personal numbers, web addresses and markup; KPI labels refuse amounts too", () => {
    expect(logTextProblem("Lift access not confirmed")).toBeNull();
    expect(logTextProblem("Call 08031234567")).toMatch(/personal numbers/);
    expect(logTextProblem("See www.example.com")).toBe("Leave out web addresses");
    expect(logTextProblem("<b>x</b>")).toBe("Remove the special characters");
    expect(kpiLabelProblem("₦")).toBe(KPI_AMOUNT_MESSAGE);
    expect(kpiLabelProblem("Spend in naira")).toBe(KPI_AMOUNT_MESSAGE);
    expect(kpiLabelProblem("%")).toBeNull();
    expect(kpiLabelProblem("First-pass inspection")).toBeNull();
    // Risk text may mention money.
    expect(logTextProblem("Cost overrun of ₦2m")).toBeNull();
  });
});

describe("risks", () => {
  it("scores likelihood × impact for a risk and severity × 3 for an issue", () => {
    expect(riskScore({ kind: "risk", likelihood: "high", impact: "medium", severity: null })).toBe(
      6,
    );
    expect(riskScore({ kind: "issue", likelihood: null, impact: null, severity: "high" })).toBe(9);
    expect(
      describeRating({ kind: "risk", likelihood: "high", impact: "low", severity: null }),
    ).toBe("Likelihood high, impact low");
    expect(describeRating({ kind: "issue", likelihood: null, impact: null, severity: "low" })).toBe(
      "Severity low",
    );
  });

  it("sorts open first, then being handled, then closed; serious and newest first within each", () => {
    const base = { likelihood: null, impact: null, severity: null } as const;
    const rows = [
      {
        id: "a",
        kind: "risk",
        ...base,
        likelihood: "low",
        impact: "low",
        status: "open",
        createdAt: "2026-12-02",
      },
      {
        id: "b",
        kind: "issue",
        ...base,
        severity: "high",
        status: "closed",
        createdAt: "2026-12-03",
      },
      {
        id: "c",
        kind: "risk",
        ...base,
        likelihood: "high",
        impact: "high",
        status: "open",
        createdAt: "2026-12-01",
      },
      {
        id: "d",
        kind: "issue",
        ...base,
        severity: "low",
        status: "in_progress",
        createdAt: "2026-12-04",
      },
      {
        id: "e",
        kind: "risk",
        ...base,
        likelihood: "low",
        impact: "low",
        status: "open",
        createdAt: "2026-12-05",
      },
    ] as const;
    expect(sortRisks(rows).map((r) => r.id)).toEqual(["c", "e", "a", "d", "b"]);
  });
});

describe("schemas", () => {
  it("adds a KPI with a unit and direction, and checks the amber side", () => {
    const ok = saveKpiSchema.safeParse({
      projectId: PROJECT,
      name: "  First-pass   inspection ",
      unit: "%",
      direction: "higher",
      target: "95",
      amber: "90",
    });
    expect(ok.success && ok.data.name).toBe("First-pass inspection");
    const wrongSide = saveKpiSchema.safeParse({
      projectId: PROJECT,
      name: "Sign-off time",
      unit: "days",
      direction: "lower",
      target: "2",
      amber: "1",
    });
    expect(wrongSide.success).toBe(false);
    const noUnit = saveKpiSchema.safeParse({
      projectId: PROJECT,
      name: "Sign-off time",
      direction: "lower",
      target: "2",
    });
    expect(noUnit.success).toBe(false);
    const money = saveKpiSchema.safeParse({
      projectId: PROJECT,
      name: "Spend",
      unit: "NGN",
      direction: "lower",
      target: "2",
    });
    expect(money.success).toBe(false);
    const badNumber = saveKpiSchema.safeParse({
      projectId: PROJECT,
      name: "Spend",
      unit: "doors",
      direction: "higher",
      target: "about 40",
    });
    expect(badNumber.success).toBe(false);
  });

  it("an edit needs the time the form was opened", () => {
    const edit = { projectId: PROJECT, kpiId: KPI, name: "Doors hung", target: "40" };
    expect(saveKpiSchema.safeParse(edit).success).toBe(false);
    expect(
      saveKpiSchema.safeParse({ ...edit, expectedUpdatedAt: "2026-12-11T10:00:00Z" }).success,
    ).toBe(true);
    expect(saveKpiSchema.safeParse({ ...edit, expectedUpdatedAt: "yesterday" }).success).toBe(
      false,
    );
    // As the read gives it (Postgres timestamptz in JSON).
    expect(
      saveKpiSchema.safeParse({ ...edit, expectedUpdatedAt: "2026-12-11T10:00:00.123456+00:00" })
        .success,
    ).toBe(true);
  });

  it("a correction needs a reason", () => {
    const reading = { projectId: PROJECT, kpiId: KPI, measuredOn: "2026-12-10", value: "97" };
    // Review L2: an impossible date is refused here, not by the database.
    expect(recordReadingSchema.safeParse({ ...reading, measuredOn: "2026-02-30" }).success).toBe(
      false,
    );
    expect(recordReadingSchema.safeParse(reading).success).toBe(true);
    expect(recordReadingSchema.safeParse({ ...reading, correctsId: KPI }).success).toBe(false);
    expect(
      recordReadingSchema.safeParse({ ...reading, correctsId: KPI, note: "Typo in the count" })
        .success,
    ).toBe(true);
  });

  it("a risk takes likelihood and impact, an issue severity; extra ratings are dropped", () => {
    const risk = logRiskSchema.safeParse({
      projectId: PROJECT,
      kind: "risk",
      title: "Lift access not confirmed",
      likelihood: "high",
      impact: "medium",
      severity: "low",
    });
    expect(risk.success && risk.data.severity).toBeNull();
    expect(
      logRiskSchema.safeParse({ projectId: PROJECT, kind: "risk", title: "No ratings" }).success,
    ).toBe(false);
    const issue = logRiskSchema.safeParse({
      projectId: PROJECT,
      kind: "issue",
      title: "Generator failed",
      severity: "high",
      likelihood: "high",
    });
    expect(issue.success && issue.data.likelihood).toBeNull();
  });

  it("an update needs a reason", () => {
    const update = {
      projectId: PROJECT,
      riskId: RISK,
      kind: "issue",
      expectedSeq: "1",
      status: "closed",
      severity: "high",
    };
    expect(updateRiskSchema.safeParse(update).success).toBe(false);
    const ok = updateRiskSchema.safeParse({ ...update, reason: "Generator repaired" });
    expect(ok.success && ok.data.expectedSeq).toBe(1);
  });
});

describe("parsers", () => {
  it("reads the KPI overview as bigints and finds the reading in force", () => {
    const [kpi] = toKpiViews({
      kpis: [
        {
          id: KPI,
          name: "First-pass inspection",
          unit: "%",
          direction: "higher",
          target_milli: "95000",
          amber_milli: null,
          retired_at: null,
          updated_at: "2026-12-11T10:00:00Z",
          readings: 2,
          measurements: [
            {
              id: "m2",
              measured_on: "2026-12-10",
              value_milli: "97000",
              target_milli: "95000",
              amber_milli: null,
              status: "green",
              corrected: true,
            },
            {
              id: "m1",
              measured_on: "2026-12-09",
              value_milli: "90000",
              target_milli: "95000",
              amber_milli: null,
              status: "red",
              corrected: false,
            },
          ],
        },
        { id: "bad", direction: "sideways" },
      ],
    });
    expect(kpi?.targetMilli).toBe(95000n);
    expect(kpi?.readings).toHaveLength(2);
    expect(latestReading(kpi!)?.id).toBe("m1");
  });

  it("reads the risk log and drops risks without a state", () => {
    const risks = toRiskViews({
      risks: [
        {
          id: RISK,
          kind: "issue",
          title: "Generator failed",
          created_at: "2026-12-10T08:00:00Z",
          updates: [{ seq: 2, status: "closed", severity: "high", reason: "Repaired" }],
        },
        { id: "x", kind: "risk", title: "No state", updates: [] },
      ],
    });
    expect(risks).toHaveLength(1);
    expect(risks[0]?.updates[0]?.status).toBe("closed");
    expect(risks[0]?.updates[0]?.likelihood).toBeNull();
  });
});
