import { EmptyState } from "@/components/empty-state";
import { KpiTile } from "@/components/kpi-tile";
import { Status } from "@/components/status";
import { formatDate } from "@/lib/dates";
import { formatNaira, koboToMajorString, type Kobo } from "@/lib/money";
import {
  BUDGET_CATEGORY_LABELS,
  MAX_BUDGET_LINES,
  budgetVersusActual,
  type BudgetRow,
} from "@/lib/project-budget";
import { formatMinutes } from "@/lib/projects";
import { monthLabel } from "@/lib/revenue/costs";
import type {
  BudgetLineView,
  BudgetWaitingView,
  ProjectBudgetView,
} from "@/server/projects/budget";

import { Section, plural } from "../../people/_components/display";
import {
  BudgetLineForm,
  DecideBudgetLineForm,
  RemoveBudgetLineForm,
  type Option,
} from "./budget-forms";

/**
 * A project's Budget section (slice 8.4, docs/PHASE_8.md "What 8.4 built"): the lines in force
 * by category with the actual tagged to the project and the variance, the budget by phase, the
 * totals, and earlier versions. Runners add, change (a new version, with a reason) and remove
 * lines; Finance reads. A part the reader doesn't see on screen (costs, stores, pay) is "Not
 * shown", never ₦0. Amounts are kobo, formatted here at the edge.
 *
 * Slice 8.8 (owner, 11 Dec 2026): a version counts only once someone other than the person who
 * entered it approves it; until then it is listed under "Waiting for approval" and the line's
 * last approved version stays in force. Labour shows to the operations manager and the Projects
 * pack only as a total of 3 or more people, none above half of it.
 */

const NOT_SHOWN = "Not shown";

function money(kobo: Kobo | null): string {
  return kobo === null ? NOT_SHOWN : formatNaira(kobo);
}

/** "₦X left" or "₦X over" for a variance (budget less actual). */
function varianceText(kobo: Kobo | null): string {
  if (kobo === null) return NOT_SHOWN;
  if (kobo < 0n) return `${formatNaira(-kobo)} over`;
  return `${formatNaira(kobo)} left`;
}

function rowLabel(row: BudgetRow<BudgetLineView>, names: ReadonlyMap<string, string>): string {
  if (row.category !== "cost") return BUDGET_CATEGORY_LABELS[row.category];
  return row.lines[0]?.costCategoryName ?? names.get(row.costCategoryId ?? "") ?? "Cost category";
}

/** Why labour naira isn't shown, when the role sees labour only as a total (slice 8.8). */
const LABOUR_TOTAL_ONLY =
  "Your role sees project labour only as a total of 3 or more people with pay, none more than half of it, so one person's pay can't be worked out.";

/** Re-review L-3: every pay run with labour on the project was left out. */
const LABOUR_RUNS_LEFT_OUT =
  "Each pay run with labour on this project paid fewer than 3 people, or one person more than half of it, so it's left out and one person's pay can't be worked out.";

/** Re-review H-2: the total view's figure is an estimate at the company's average rate. */
const LABOUR_ESTIMATED = "estimated at the company's average labour rate";

const LABOUR_THIS_MONTH =
  "Your role sees project labour only as this month's total, so an earlier month's isn't shown.";

function waitingText(w: BudgetWaitingView): string {
  if (w.youApprove) return "Check it, then approve or reject it.";
  if (w.enteredByYou && !w.someoneElseApproves) {
    return "A second person needs to approve this. Nobody else in the company approves budget lines yet: add an owner, a Finance user, an operations manager or someone with Projects in Settings, Team.";
  }
  if (w.enteredByYou) return "Waiting for someone else to approve it. You can't approve your own.";
  return "Waiting for an owner, a super admin, Finance, an operations manager or someone with Projects to approve it.";
}

function Figure({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <div className="flex min-w-0 flex-col">
      <dt className="text-xs text-fg-muted">{label}</dt>
      <dd className={strong ? "m-0 font-semibold tabular-nums" : "m-0 tabular-nums"}>{value}</dd>
    </div>
  );
}

export function ProjectBudgetSection({
  projectId,
  budget,
  canRun,
  cancelled,
  phases,
}: {
  projectId: string;
  /** Null when the reader's role doesn't read budgets. */
  budget: ProjectBudgetView | null;
  canRun: boolean;
  cancelled: boolean;
  /** The plan's phases in order. */
  phases: { id: string; name: string }[];
}) {
  if (budget === null) {
    return (
      <Section id="budget" title="Budget">
        <p className="m-0 text-sm text-fg-muted">The budget isn&apos;t shown to your role.</p>
      </Section>
    );
  }
  const { actual, seen } = budget;
  const costMap = actual.costs
    ? new Map(actual.costs.map((c) => [c.costCategoryId, c.amountKobo]))
    : null;
  const names = new Map<string, string>([
    ...budget.categories.map((c) => [c.id, c.name] as const),
    ...(actual.costs ?? []).map((c) => [c.costCategoryId, c.name] as const),
  ]);
  const result = budgetVersusActual(
    budget.lines,
    { costs: costMap, materialsKobo: actual.materialsKobo, labourKobo: actual.labourKobo },
    phases.map((p) => p.id),
  );
  const phaseName = new Map(phases.map((p) => [p.id, p.name]));
  const editable = canRun && budget.youRun && !cancelled;
  const categoryOptions: Option[] = [
    { value: "labour", label: "Labour" },
    { value: "materials", label: "Materials" },
    ...budget.categories.map((c) => ({ value: `cost:${c.id}`, label: c.name })),
  ];
  const phaseOptions: Option[] = phases.map((p) => ({ value: p.id, label: p.name }));
  const asOf = budget.asOf ? monthLabel(budget.asOf) : "this month";
  const labourTotalOnly =
    budget.labourReason === "few_workers" ||
    budget.labourReason === "dominant" ||
    budget.labourReason === "past_month" ||
    budget.labourReason === "runs_left_out";
  const hidden = [
    seen.costs ? null : "costs",
    seen.materials ? null : "materials",
    seen.labour || labourTotalOnly ? null : "labour",
  ].filter((x): x is string => x !== null);
  const notShown = labourTotalOnly ? [...hidden, "labour"] : hidden;
  // The version each line's next change names: its waiting version when it has one.
  const latestVersion = new Map<string, number>(budget.lines.map((l) => [l.lineId, l.version]));
  for (const w of budget.waiting) latestVersion.set(w.lineId, w.version);
  const inForceOf = new Map(budget.lines.map((l) => [l.lineId, l]));
  const waitingOf = new Map(budget.waiting.map((w) => [w.lineId, w]));
  const over = result.totals.varianceKobo !== null && result.totals.varianceKobo < 0n;

  return (
    <Section
      id="budget"
      title="Budget"
      description={`${plural(budget.lines.length, "line", "lines")}. Actual is what is tagged to this project to the end of ${asOf}.`}
    >
      <div
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-3"
        data-testid="budget-totals"
      >
        <KpiTile label="Budget" value={formatNaira(result.totals.budgetKobo)} variant="filled" />
        <KpiTile
          label="Actual"
          value={money(result.totals.actualKobo)}
          note={notShown.length > 0 ? `Needs ${notShown.join(", ")}` : undefined}
          variant="filled"
        />
        <KpiTile
          label={over ? "Over budget" : "Left"}
          value={
            result.totals.varianceKobo === null
              ? NOT_SHOWN
              : formatNaira(
                  result.totals.varianceKobo < 0n
                    ? -result.totals.varianceKobo
                    : result.totals.varianceKobo,
                )
          }
          variant={over ? "outline" : "filled"}
        />
      </div>
      {hidden.length > 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          Your role doesn&apos;t see {hidden.join(" or ")} on screen, so{" "}
          {hidden.length === 1 ? "that part shows" : "those parts show"} as &ldquo;{NOT_SHOWN}
          &rdquo; and the actual total isn&apos;t added up.
        </p>
      ) : null}
      {labourTotalOnly ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="budget-labour-total-only">
          Labour: {NOT_SHOWN}.{" "}
          {budget.labourReason === "past_month"
            ? LABOUR_THIS_MONTH
            : budget.labourReason === "runs_left_out"
              ? LABOUR_RUNS_LEFT_OUT
              : LABOUR_TOTAL_ONLY}
        </p>
      ) : null}
      {budget.labourBasis === "run_average" ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="budget-labour-estimated">
          Labour {LABOUR_ESTIMATED}: each pay run&apos;s labour cost over all the minutes it paid,
          times this project&apos;s minutes. Never one person&apos;s pay.
        </p>
      ) : null}
      {budget.labourPartial ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="budget-labour-partial">
          Some pay runs are left out of labour so one person&apos;s pay can&apos;t be worked out.
        </p>
      ) : null}

      {budget.waiting.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">
            Waiting for approval ({budget.waiting.length.toLocaleString("en-NG")})
          </h3>
          <p className="m-0 text-sm text-fg-muted">
            These count in the budget only once someone other than the person who entered them
            approves them. Until then the line&apos;s last approved amount stays in force.
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="budget-waiting">
            {budget.waiting.map((w) => {
              const inForce = inForceOf.get(w.lineId);
              return (
                <li
                  key={w.id}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-4 py-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                    <span className="flex min-w-0 flex-col gap-0.5">
                      <span className="break-words">
                        {w.description}
                        {w.removed ? " (removal)" : ""}
                      </span>
                      <span className="text-xs text-fg-muted">
                        {w.category === "cost"
                          ? (w.costCategoryName ?? "Cost category")
                          : BUDGET_CATEGORY_LABELS[w.category]}
                        {" · "}
                        {w.phaseId
                          ? (phaseName.get(w.phaseId) ?? w.phaseName ?? "Phase")
                          : "Whole project"}
                        {` · version ${w.version} · ${w.createdByName}`}
                        {w.reason ? ` · ${w.reason}` : ""}
                      </span>
                      <span className="text-xs text-fg-muted">
                        {inForce
                          ? `In force now: ${formatNaira(inForce.amountKobo)}`
                          : "Not in the budget yet"}
                      </span>
                    </span>
                    <span className="flex flex-col items-end gap-1">
                      <Status tone="pending">Waiting for approval</Status>
                      <span className="tabular-nums">{formatNaira(w.amountKobo)}</span>
                    </span>
                  </div>
                  <p className="m-0 text-sm text-fg-muted">{waitingText(w)}</p>
                  {w.youApprove && !cancelled ? (
                    <DecideBudgetLineForm projectId={projectId} versionId={w.id} />
                  ) : null}
                  {editable && !inForce && !w.removed ? (
                    <details>
                      <summary className="cursor-pointer text-sm font-semibold">
                        Change or remove
                      </summary>
                      <div className="flex flex-col gap-4 pt-3">
                        <BudgetLineForm
                          projectId={projectId}
                          categories={categoryOptions}
                          phases={phaseOptions}
                          line={{
                            lineId: w.lineId,
                            version: w.version,
                            category:
                              w.category === "cost" ? `cost:${w.costCategoryId ?? ""}` : w.category,
                            phaseId: w.phaseId,
                            description: w.description,
                            amount: koboToMajorString(w.amountKobo),
                          }}
                        />
                        <RemoveBudgetLineForm
                          projectId={projectId}
                          lineId={w.lineId}
                          version={w.version}
                        />
                      </div>
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      ) : null}
      <p className="m-0 text-sm text-fg-muted" data-testid="budget-labour-minutes">
        Labour: {formatMinutes(actual.labourMinutes)} of approved work tagged to this project
        {actual.labourMinutesWaiting > 0
          ? `, of which ${formatMinutes(actual.labourMinutesWaiting)} is not in a released pay run yet and counts once it is.`
          : "."}
      </p>

      {result.rows.length === 0 ? (
        <EmptyState
          message={
            budget.waiting.length > 0
              ? "No approved budget yet. Lines count once someone else approves them."
              : "No budget yet. Add the first line below."
          }
        />
      ) : (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">By category</h3>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="budget-rows">
            {result.rows.map((row) => {
              const rowOver = row.varianceKobo !== null && row.varianceKobo < 0n;
              return (
                <li
                  key={row.key}
                  className="flex min-w-0 flex-col gap-2 rounded-lg border border-line px-4 py-3"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <span className="min-w-0 font-medium break-words">{rowLabel(row, names)}</span>
                    {rowOver ? <Status tone="action">Over budget</Status> : null}
                    {row.lines.length === 0 ? <Status tone="pending">Not budgeted</Status> : null}
                  </div>
                  <dl className="m-0 grid grid-cols-3 gap-2 text-sm">
                    <Figure label="Budget" value={formatNaira(row.budgetKobo)} />
                    <Figure label="Actual" value={money(row.actualKobo)} />
                    <Figure label="Variance" value={varianceText(row.varianceKobo)} strong />
                  </dl>
                  {row.lines.length > 0 ? (
                    <ul className="m-0 flex list-none flex-col gap-2 border-t border-line p-0 pt-2">
                      {row.lines.map((line) => (
                        <li key={line.lineId} className="flex min-w-0 flex-col gap-1">
                          <div className="flex flex-wrap items-start justify-between gap-x-4 gap-y-1">
                            <span className="flex min-w-0 flex-col gap-0.5">
                              <span className="break-words">{line.description}</span>
                              <span className="text-xs text-fg-muted">
                                {line.phaseId
                                  ? (phaseName.get(line.phaseId) ?? line.phaseName ?? "Phase")
                                  : "Whole project"}
                                {line.version > 1 ? ` · version ${line.version}` : ""}
                                {line.approvedByName ? ` · approved by ${line.approvedByName}` : ""}
                                {waitingOf.has(line.lineId) ? " · a change waits for approval" : ""}
                              </span>
                            </span>
                            <span className="tabular-nums">{formatNaira(line.amountKobo)}</span>
                          </div>
                          {editable ? (
                            <details>
                              <summary className="cursor-pointer text-sm font-semibold">
                                Change or remove
                              </summary>
                              <div className="flex flex-col gap-4 pt-3">
                                <BudgetLineForm
                                  projectId={projectId}
                                  categories={categoryOptions}
                                  phases={phaseOptions}
                                  line={{
                                    lineId: line.lineId,
                                    version: latestVersion.get(line.lineId) ?? line.version,
                                    category:
                                      line.category === "cost"
                                        ? `cost:${line.costCategoryId ?? ""}`
                                        : line.category,
                                    phaseId: line.phaseId,
                                    description: line.description,
                                    amount: koboToMajorString(line.amountKobo),
                                  }}
                                />
                                <RemoveBudgetLineForm
                                  projectId={projectId}
                                  lineId={line.lineId}
                                  version={latestVersion.get(line.lineId) ?? line.version}
                                />
                              </div>
                            </details>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  ) : null}
                </li>
              );
            })}
          </ul>
        </div>
      )}

      {result.phases.length > 0 ? (
        <div className="flex flex-col gap-2">
          <h3 className="m-0 text-sm font-semibold">By phase</h3>
          <p className="m-0 text-sm text-fg-muted">
            Costs, stock and work are tagged to the project, not to a phase, so phases show their
            budget; the variance is by category above.
          </p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="budget-phases">
            {result.phases.map((p) => (
              <li
                key={p.phaseId ?? "none"}
                className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1 rounded-lg border border-line px-4 py-2"
              >
                <span className="min-w-0 break-words">
                  {p.phaseId ? (phaseName.get(p.phaseId) ?? "Phase") : "Whole project"}
                  <span className="text-sm text-fg-muted">
                    {" "}
                    · {plural(p.lines.length, "line", "lines")}
                  </span>
                </span>
                <span className="font-semibold tabular-nums">{formatNaira(p.budgetKobo)}</span>
              </li>
            ))}
          </ul>
        </div>
      ) : null}

      {editable && budget.lines.length < MAX_BUDGET_LINES ? (
        <details open={budget.lines.length === 0 && budget.waiting.length === 0}>
          <summary className="cursor-pointer text-sm font-semibold">Add a budget line</summary>
          <div className="pt-3">
            <BudgetLineForm
              projectId={projectId}
              categories={categoryOptions}
              phases={phaseOptions}
            />
          </div>
        </details>
      ) : null}

      {budget.history.length > 0 ? (
        <details>
          <summary className="cursor-pointer text-sm font-semibold">
            Earlier versions and removals (
            {Math.max(budget.historyTotal, budget.history.length).toLocaleString("en-NG")})
          </summary>
          {budget.historyTotal > budget.history.length ? (
            <p className="m-0 pt-3 text-xs text-fg-muted" data-testid="budget-history-capped">
              Showing the latest {budget.history.length.toLocaleString("en-NG")}.
            </p>
          ) : null}
          <ul className="m-0 flex list-none flex-col gap-2 p-0 pt-3" data-testid="budget-history">
            {budget.history.map((h) => (
              <li
                key={h.id}
                className="flex flex-wrap items-start justify-between gap-x-6 gap-y-1 rounded-lg border border-line px-4 py-2"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="break-words">
                    {h.description}
                    {h.removed ? " (removed)" : ""}
                  </span>
                  <span className="text-xs text-fg-muted">
                    Version {h.version} · {formatDate(h.createdAt.slice(0, 10))} · {h.createdByName}
                    {h.reason ? ` · ${h.reason}` : ""}
                  </span>
                  <span className="text-xs text-fg-muted">
                    {h.decision === "rejected"
                      ? `Rejected by ${h.decidedByName ?? "a team member"}${h.decisionReason ? `: ${h.decisionReason}` : ""}`
                      : h.decision === "approved"
                        ? h.beforeApprovals
                          ? "Counted before approvals were needed"
                          : `Approved by ${h.decidedByName ?? "a team member"}`
                        : "Replaced before anyone approved it"}
                  </span>
                </span>
                <span className="tabular-nums">{formatNaira(h.amountKobo)}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
    </Section>
  );
}
