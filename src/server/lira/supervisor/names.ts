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
 * A supervisor's step-1 decisions on their own crew (slice L2.21 S.2): supervisor cards only.
 */
export const LIRA_SUPERVISOR_DECISION_CARDS: ReadonlySet<string> = new Set<string>([
  "crew_team.approve_days",
  "crew_team.decide_leave",
  "crew_team.reject_day",
]);

/**
 * A manager's decisions as cards (owner's role-parity decision 2, 3 Dec 2026; docs/LIRA.md "What
 * role parity HR built"): one timesheet day approved or rejected, one leave request decided at
 * step 1 or step 2, one change request resolved. The person who presses Confirm is the one who
 * decides, as on the screen; the database checks them again. Never a second approval of a
 * two-person rule (bank details, staff ID corrections, owners, the company bank account).
 */
export const LIRA_MANAGER_DECISION_CARDS: ReadonlySet<string> = new Set<string>([
  "leave.decide_hr",
  "leave.decide_line_manager",
  "people.resolve_change_request",
  // Slice L2.18 (owner, 3 Dec 2026: "card probation.confirm, owner and HR, one person per card"):
  // one employee confirmed after probation. Ending employment stays on the screen.
  "probation.confirm",
  "timesheets.approve",
  "timesheets.reject",
]);

/**
 * The only capabilities named `decide…` or deciding a person's day, leave or request that Lira may
 * ever offer, by name: the supervisor's and the manager's lists above.
 */
export const LIRA_DECISION_CARDS: ReadonlySet<string> = new Set<string>([
  ...LIRA_SUPERVISOR_DECISION_CARDS,
  ...LIRA_MANAGER_DECISION_CARDS,
]);

/** Every worker-audience capability the agent may use: the registry test pins this set. */
export const LIRA_SUPERVISOR_CAPABILITIES: ReadonlySet<string> = new Set([
  ...LIRA_SUPERVISOR_READS,
  ...LIRA_SUPERVISOR_CARDS,
]);

/** Reads hidden when the company has Shifts off. */
export const SUPERVISOR_SHIFTS_READS: ReadonlySet<string> = new Set([
  "crew.today",
  "crew_team.days",
]);

/** Reads hidden when the company has People off. */
export const SUPERVISOR_PEOPLE_READS: ReadonlySet<string> = new Set(["crew_team.leave"]);
