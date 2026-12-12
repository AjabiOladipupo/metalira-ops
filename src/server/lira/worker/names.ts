/**
 * Worker Lira (slice 9.7, docs/PHASE_9.md "What 9.7 built"): the capabilities a worker's own Lira
 * may use, by name. A plain module with no imports, so the registry, its tests and the worker's tool
 * builder read the same sets without an import cycle.
 *
 * A capability is a worker tool only when it is in one of these sets, of audience `worker` and
 * `agent: true` (./tools.ts `isWorkerTool`, `isWorkerCardCapability`). The manager app's Lira and
 * the supervisor's never offer any of them, and the worker's never offers theirs
 * (tests/unit/lira/worker-tools.test.ts proves the three sets never overlap).
 */

/** The worker's own-record reads. */
export const LIRA_WORKER_READS: ReadonlySet<string> = new Set([
  "me.shifts",
  "me.hours",
  "me.leave_balance",
  "me.payslip_explain",
  "me.pay_estimate",
  "me.inbox_count",
]);

/** The worker's own requests, as cards the worker confirms. */
export const LIRA_WORKER_CARDS: ReadonlySet<string> = new Set([
  "me.request_leave",
  "timesheets.dispute",
]);

/** Every worker-audience capability the worker's Lira may use: the registry test pins this set. */
export const LIRA_WORKER_CAPABILITIES: ReadonlySet<string> = new Set([
  ...LIRA_WORKER_READS,
  ...LIRA_WORKER_CARDS,
]);

/** Reads and cards hidden when the company has Shifts off (as My shifts and My hours). */
export const WORKER_SHIFTS_ONLY: ReadonlySet<string> = new Set([
  "me.shifts",
  "me.hours",
  "timesheets.dispute",
]);
