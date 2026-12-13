/**
 * Slice PR.1 (owner, 13 Dec 2026): the Anomalies step's filters by kind, type and worker name,
 * the counts beside each choice, the URL, and which anomalies "Select all shown" ticks.
 */
import { describe, expect, it } from "vitest";

import {
  ANOMALY_TYPE_LABEL,
  NO_ANOMALY_FILTERS,
  anomalyFilterCounts,
  anomalyFiltersHref,
  anomalyKind,
  anomalyTypeLabel,
  chunkIds,
  filterAnomalies,
  parseAnomalyFilters,
  selectableIds,
  type FilterableAnomaly,
} from "@/lib/payroll/anomaly-filters";
import { ANOMALY_SEVERITY } from "@/lib/payroll/run";

const RUN = "4d7c2c6e-8f0a-4a8e-9a55-2f4e0b9a1c11";

const list: FilterableAnomaly[] = [
  {
    id: "a1",
    code: "no_pay_rate",
    severity: "blocking",
    acknowledged: false,
    workerName: "Musa Ibrahim",
  },
  {
    id: "a2",
    code: "first_pay",
    severity: "warning",
    acknowledged: false,
    workerName: "Musa Ibrahim",
  },
  {
    id: "a3",
    code: "first_pay",
    severity: "warning",
    acknowledged: true,
    workerName: "Grace Edet",
  },
  {
    id: "a4",
    code: "net_change",
    severity: "warning",
    acknowledged: false,
    workerName: "Grace Edet",
  },
  {
    id: "a5",
    code: "previous_not_posted",
    severity: "blocking",
    acknowledged: false,
    workerName: null,
  },
  {
    id: "a6",
    code: "bank_shared_unchecked",
    severity: "warning",
    acknowledged: false,
    workerName: null,
  },
];

describe("parseAnomalyFilters", () => {
  it("reads the query and falls back to all for anything unknown", () => {
    expect(parseAnomalyFilters({})).toEqual(NO_ANOMALY_FILTERS);
    expect(parseAnomalyFilters({ sev: "blocking", type: "first_pay", who: "  Musa  " })).toEqual({
      kind: "blocking",
      type: "first_pay",
      who: "musa",
    });
    expect(parseAnomalyFilters({ sev: "info", type: "DROP TABLE", who: "" })).toEqual(
      NO_ANOMALY_FILTERS,
    );
    expect(parseAnomalyFilters({ sev: ["to_acknowledge", "blocking"] }).kind).toBe(
      "to_acknowledge",
    );
    expect(parseAnomalyFilters({ who: "x".repeat(200) }).who).toHaveLength(80);
    // Full-width letters and repeated spaces compare as typed plainly.
    expect(parseAnomalyFilters({ who: "ＭＵＳＡ   ibrahim" }).who).toBe("musa ibrahim");
  });
});

describe("filterAnomalies", () => {
  it("filters by kind", () => {
    expect(anomalyKind(list[0]!)).toBe("blocking");
    expect(anomalyKind(list[1]!)).toBe("to_acknowledge");
    expect(anomalyKind(list[2]!)).toBe("acknowledged");
    const ids = (kind: (typeof NO_ANOMALY_FILTERS)["kind"]) =>
      filterAnomalies(list, { ...NO_ANOMALY_FILTERS, kind }).map((a) => a.id);
    expect(ids("all")).toEqual(["a1", "a2", "a3", "a4", "a5", "a6"]);
    expect(ids("blocking")).toEqual(["a1", "a5"]);
    expect(ids("to_acknowledge")).toEqual(["a2", "a4", "a6"]);
    expect(ids("acknowledged")).toEqual(["a3"]);
  });

  it("filters by type and by part of a worker's name, without case", () => {
    expect(
      filterAnomalies(list, { ...NO_ANOMALY_FILTERS, type: "first_pay" }).map((a) => a.id),
    ).toEqual(["a2", "a3"]);
    expect(filterAnomalies(list, { ...NO_ANOMALY_FILTERS, who: "edet" }).map((a) => a.id)).toEqual([
      "a3",
      "a4",
    ]);
    // A name filter leaves out run-level anomalies, which name nobody.
    expect(filterAnomalies(list, { ...NO_ANOMALY_FILTERS, who: "a" }).map((a) => a.id)).toEqual([
      "a1",
      "a2",
      "a3",
      "a4",
    ]);
    expect(
      filterAnomalies(list, { kind: "to_acknowledge", type: "first_pay", who: "musa" }).map(
        (a) => a.id,
      ),
    ).toEqual(["a2"]);
    expect(filterAnomalies(list, { ...NO_ANOMALY_FILTERS, who: "nobody" })).toEqual([]);
  });
});

describe("anomalyFilterCounts", () => {
  it("counts each choice with the other filters as chosen", () => {
    const all = anomalyFilterCounts(list, NO_ANOMALY_FILTERS);
    expect(all.kinds).toEqual({ all: 6, blocking: 2, to_acknowledge: 3, acknowledged: 1 });
    expect(all.shown).toBe(6);
    expect(all.total).toBe(6);
    expect(all.types[0]).toEqual({ code: "first_pay", label: "First pay", count: 2 });
    expect(all.types.map((t) => t.count).reduce((a, b) => a + b, 0)).toBe(6);

    const grace = anomalyFilterCounts(list, { kind: "to_acknowledge", type: null, who: "grace" });
    // Kinds keep the name filter; types keep the kind and name filters.
    expect(grace.kinds).toEqual({ all: 2, blocking: 0, to_acknowledge: 1, acknowledged: 1 });
    expect(grace.types.find((t) => t.code === "net_change")?.count).toBe(1);
    expect(grace.types.find((t) => t.code === "first_pay")?.count).toBe(0);
    // Every type on the run stays listed, even at 0.
    expect(grace.types).toHaveLength(5);
    expect(grace.shown).toBe(1);
  });
});

describe("selectableIds", () => {
  it("ticks only warnings not yet acknowledged, never a blocking one", () => {
    expect(selectableIds(list)).toEqual(["a2", "a4", "a6"]);
    expect(
      selectableIds(filterAnomalies(list, { ...NO_ANOMALY_FILTERS, kind: "blocking" })),
    ).toEqual([]);
  });
});

describe("anomalyFiltersHref and chunkIds", () => {
  it("keeps the filters in the URL, defaults left out", () => {
    expect(anomalyFiltersHref(RUN, NO_ANOMALY_FILTERS)).toBe(`/app/payroll/${RUN}?step=anomalies`);
    expect(anomalyFiltersHref(RUN, { kind: "blocking", type: "no_pay_rate", who: "musa i" })).toBe(
      `/app/payroll/${RUN}?step=anomalies&sev=blocking&type=no_pay_rate&who=musa+i`,
    );
    const back = new URL(
      anomalyFiltersHref(RUN, { kind: "acknowledged", type: "first_pay", who: "grace" }),
      "https://x.test",
    );
    expect(
      parseAnomalyFilters({
        sev: back.searchParams.get("sev") ?? undefined,
        type: back.searchParams.get("type") ?? undefined,
        who: back.searchParams.get("who") ?? undefined,
      }),
    ).toEqual({ kind: "acknowledged", type: "first_pay", who: "grace" });
  });

  it("splits ids into calls of 500", () => {
    const ids = Array.from({ length: 1201 }, (_, i) => `id-${i}`);
    const chunks = chunkIds(ids);
    expect(chunks.map((c) => c.length)).toEqual([500, 500, 201]);
    expect(chunks.flat()).toEqual(ids);
    expect(chunkIds([])).toEqual([]);
  });
});

describe("type labels", () => {
  it("names every anomaly code the engine makes", () => {
    for (const code of Object.keys(ANOMALY_SEVERITY)) {
      expect(ANOMALY_TYPE_LABEL[code as keyof typeof ANOMALY_TYPE_LABEL], code).toBeTruthy();
    }
    expect(anomalyTypeLabel("something_new")).toBe("Something new");
  });
});
