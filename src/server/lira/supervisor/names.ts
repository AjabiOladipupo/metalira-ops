/**
 * Lira for supervisors (slice L2.21, docs/LIRA.md "What L2.21 built"): the capabilities a
 * worker-supervisor's Lira may use, by name. A plain module with no imports, so the registry, its
 * test and the supervisor's tool builder all read the same sets without an import cycle.
 *
 * A capability is a supervisor tool only when it is in one of these sets, of audience `worker`
 * and `agent: true` (./tools.ts `isSupervisorTool`, `isSupervisorCardCapability`). The manager
 * app's Lira never offers any of them (`isLiraTool` and `isCardCapability` take audience
 * `manager` only), and tests/unit/lira/supervisor-access.test.ts proves the two never overlap.
 */

/** The supervisor's reads: their crew today, the team's counts, days and leave. */
export const LIRA_SUPERVISOR_READS: ReadonlySet<string> = new Set([
  "crew.today",
  "crew_team.summary",
  "crew_team.days",
  "crew_team.leave",
]);

/** The supervisor's cards (slice L2.21 S.2). */
export const LIRA_SUPERVISOR_CARDS: ReadonlySet<string> = new Set<string>([
  "crew.lira_clock_in",
  "crew_team.approve_days",
  "crew_team.reject_day",
  "crew_team.decide_leave",
]);

/**
 * The only capabilities named `decide…` or approving a person's day that Lira may ever offer:
 * a supervisor's step-1 decisions on their own crew (slice L2.21 S.2). Never a manager card, never
 * a second approver.
 */
export const LIRA_DECISION_CARDS: ReadonlySet<string> = new Set<string>([
  "crew_team.approve_days",
  "crew_team.decide_leave",
  "crew_team.reject_day",
]);

/** Every worker-audience capability the agent may use: the registry test pins this set. */
export const LIRA_SUPERVISOR_CAPABILITIES: ReadonlySet<string> = new Set([
  ...LIRA_SUPERVISOR_READS,
  ...LIRA_SUPERVISOR_CARDS,
]);

/** Reads hidden when the company has Shifts off. */
export const SUPERVISOR_SHIFTS_READS: ReadonlySet<string> = new Set(["crew.today", "crew_team.days"]);

/** Reads hidden when the company has People off. */
export const SUPERVISOR_PEOPLE_READS: ReadonlySet<string> = new Set(["crew_team.leave"]);
