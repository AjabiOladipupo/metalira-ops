import type { KpiDirection, KpiStatus } from "@/lib/project-kpis";

/**
 * Slice 8.3: the KPI status rule's cases, shared by the unit test (kpiStatus) and the RLS test
 * (the database's private.project_kpi_status), so the two can't drift. Numbers are whole
 * thousandths.
 */
export interface KpiStatusCase {
  name: string;
  direction: KpiDirection;
  target: bigint;
  amber: bigint | null;
  value: bigint;
  status: KpiStatus;
}

export const KPI_STATUS_CASES: readonly KpiStatusCase[] = [
  // Higher is better, target 95, amber from 90.
  {
    name: "higher, above target",
    direction: "higher",
    target: 95000n,
    amber: 90000n,
    value: 97000n,
    status: "green",
  },
  {
    name: "higher, exactly on target",
    direction: "higher",
    target: 95000n,
    amber: 90000n,
    value: 95000n,
    status: "green",
  },
  {
    name: "higher, a thousandth short",
    direction: "higher",
    target: 95000n,
    amber: 90000n,
    value: 94999n,
    status: "amber",
  },
  {
    name: "higher, exactly on amber",
    direction: "higher",
    target: 95000n,
    amber: 90000n,
    value: 90000n,
    status: "amber",
  },
  {
    name: "higher, below amber",
    direction: "higher",
    target: 95000n,
    amber: 90000n,
    value: 89999n,
    status: "red",
  },
  {
    name: "higher, no amber band",
    direction: "higher",
    target: 95000n,
    amber: null,
    value: 94999n,
    status: "red",
  },
  {
    name: "higher, negative numbers",
    direction: "higher",
    target: -5000n,
    amber: -10000n,
    value: -7500n,
    status: "amber",
  },
  // Lower is better, target 2 days, amber up to 3.
  {
    name: "lower, below target",
    direction: "lower",
    target: 2000n,
    amber: 3000n,
    value: 1500n,
    status: "green",
  },
  {
    name: "lower, exactly on target",
    direction: "lower",
    target: 2000n,
    amber: 3000n,
    value: 2000n,
    status: "green",
  },
  {
    name: "lower, a thousandth over",
    direction: "lower",
    target: 2000n,
    amber: 3000n,
    value: 2001n,
    status: "amber",
  },
  {
    name: "lower, exactly on amber",
    direction: "lower",
    target: 2000n,
    amber: 3000n,
    value: 3000n,
    status: "amber",
  },
  {
    name: "lower, over amber",
    direction: "lower",
    target: 2000n,
    amber: 3000n,
    value: 3001n,
    status: "red",
  },
  {
    name: "lower, no amber band",
    direction: "lower",
    target: 2000n,
    amber: null,
    value: 2001n,
    status: "red",
  },
  {
    name: "lower, zero target",
    direction: "lower",
    target: 0n,
    amber: 1000n,
    value: 0n,
    status: "green",
  },
  // Large values stay exact (no floats).
  {
    name: "higher, large exact",
    direction: "higher",
    target: 999999999999999n,
    amber: 999999999999998n,
    value: 999999999999998n,
    status: "amber",
  },
];

/**
 * Typed KPI numbers and the whole thousandths they read as (null: refused), shared by
 * parseKpiNumber and the database's private.project_kpi_milli. A decimal comma is refused, never
 * read as a bigger number (review L1).
 */
export const KPI_NUMBER_CASES: readonly { text: string; milli: bigint | null }[] = [
  { text: "95", milli: 95000n },
  { text: " 97.5 ", milli: 97500n },
  { text: "0.001", milli: 1n },
  { text: "-2.25", milli: -2250n },
  { text: "1,250", milli: 1250000n },
  { text: "1,250.5", milli: 1250500n },
  { text: "999,999,999,999.999", milli: 999999999999999n },
  { text: "999999999999.999", milli: 999999999999999n },
  { text: "97,5", milli: null },
  { text: "1,25", milli: null },
  { text: "12,50,000", milli: null },
  { text: ",250", milli: null },
  { text: "1000,000,000,000", milli: null },
  { text: "1,000,000,000,000", milli: null },
  { text: "1000000000000", milli: null },
  { text: "1.2345", milli: null },
  { text: "abc", milli: null },
  { text: "1e3", milli: null },
  { text: "12%", milli: null },
  { text: "", milli: null },
];
