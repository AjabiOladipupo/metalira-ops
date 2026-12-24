import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { formatDateTime } from "@/lib/dates";
import { toKobo } from "@/lib/money";
import type { LeftOutReason } from "@/lib/payroll/payout";
import { bankFileDay } from "@/lib/payroll/bank-cutoff";
import {
  runProgress,
  runTurn,
  type RunProgress,
  type RunTurn,
  type RunTurnFacts,
} from "@/lib/payroll/run-turn";
import { paidBySupplement, stillOutstanding } from "@/lib/payroll/supplement";
import { payrollTeam, type PayrollTeam } from "@/lib/setup/readiness";
import { loadRunPayoutMatches } from "@/server/business/collections/payout-matches-data";
import { loadPayrollMembers, loadRunFinishable } from "@/server/setup/readiness";
import { readAllById, readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { openAnomalies } from "./checks";
import { loadHolidaysBefore } from "./next-pay-day";
import { loadActiveBatch, loadFileDownloads } from "./payouts";
import type { AdjustmentRow, AnomalyRow, DecisionRow, PayrollRunRow, RunDetail } from "./run-data";
import { loadBarred } from "./run-deciders";
import { loadSupplements } from "./supplements";

/**
 * Slice 13.2: the facts behind whose turn a run is and what is finished on it, read as the
 * signed-in person under their own RLS. It only explains, so when a read fails the page shows no
 * turn and no ticks rather than a wrong one, and every action is still decided by the database.
 */

type Client = SupabaseClient<Database>;

export interface RunTurnResult {
  turn: RunTurn;
  progress: RunProgress;
  team: PayrollTeam;
  /** The database refuses the viewer this run's next decision: they changed it or its records. */
  viewerBarred: boolean;
  /** It needs recalculating, or its last check found a change. */
  outOfDate: boolean;
  finishable: RunTurnFacts["finishable"];
  holidays: string[];
}

/** The parts of a run this reads: the Pay staff page gives them without the payslips (slice 13.9). */
export interface RunTurnDetail {
  run: PayrollRunRow;
  decisions: Pick<DecisionRow, "decision" | "reason" | "createdAt">[];
  anomalies: Pick<AnomalyRow, "code" | "acknowledgedAt" | "acknowledgedBy">[];
  adjustments: Pick<AdjustmentRow, "createdBy">[];
  reversals: Pick<RunDetail["reversals"][number], "id" | "status">[];
}

/** Finance's reason, when the run came back and hasn't been worked out again since. */
export function returnedReason(d: Pick<RunTurnDetail, "decisions" | "run">): string | null {
  const last = d.decisions[0];
  if (!last || last.decision !== "returned") return null;
  const calculated = d.run.calculatedAt;
  return calculated && Date.parse(calculated) > Date.parse(last.createdAt)
    ? null
    : (last.reason ?? "No reason was given");
}

export async function loadRunTurn(
  supabase: Client,
  organisationId: string,
  d: RunTurnDetail,
  viewerId: string,
  today: string,
): Promise<RunTurnResult | null> {
  try {
    return await read(supabase, organisationId, d, viewerId, today);
  } catch (e) {
    console.error(`payroll.run_turn_failed: ${e instanceof Error ? e.name : "unknown"}`);
    return null;
  }
}

async function read(
  supabase: Client,
  organisationId: string,
  d: RunTurnDetail,
  viewerId: string,
  today: string,
): Promise<RunTurnResult> {
  const { run } = d;
  const kind =
    run.kind === "reversal" || run.kind === "off_cycle" ? run.kind : ("regular" as const);
  const live = run.discardedAt === null;
  const open = live && ["draft", "review", "approved"].includes(run.status);
  const approved = kind !== "reversal" && run.status === "approved";
  const released = run.status === "released";
  const [members, finishable, holidays, problems, file, downloads, after, changeFoundAt] =
    await Promise.all([
      loadPayrollMembers(supabase, organisationId),
      open && kind !== "reversal" ? loadRunFinishable(supabase, organisationId, run.id) : null,
      open ? loadHolidaysBefore(supabase, organisationId, run.payDate) : [],
      live && run.status === "draft"
        ? openAnomalies(supabase, organisationId, run.id)
        : { blocking: 0, warnings: 0 },
      approved ? loadActiveBatch(supabase, organisationId, run.id) : null,
      approved ? loadFileDownloads(supabase, organisationId, run.id) : [],
      released
        ? afterRelease(supabase, organisationId, run)
        : { unpaid: 0, payslipsToMake: 0, supplement: null },
      live && kind !== "reversal" && (run.status === "draft" || run.status === "review")
        ? checkFoundChange(supabase, organisationId, run)
        : null,
    ]);
  // Asked only while someone is still to approve, make, release or confirm something.
  const barred =
    open || after.unpaid > 0 || after.supplement
      ? await loadBarred(supabase, organisationId, run.id)
      : new Set<string>();
  const outOfDate = changeFoundAt !== null;
  const team = payrollTeam(members);
  const facts: RunTurnFacts = {
    runId: run.id,
    kind,
    status: run.status,
    discarded: !live,
    calculated: run.calculatedAt !== null,
    needsRecalculation: run.needsRecalculation,
    outOfDate,
    checkedAt: changeFoundAt ? formatDateTime(changeFoundAt) : null,
    returned: run.status === "draft" ? returnedReason(d) : null,
    mustFix: problems.blocking,
    toCheck: problems.warnings,
    openDays: d.anomalies.filter(
      (a) => a.code === "open_timesheet_days" && a.acknowledgedAt === null,
    ).length,
    reversalWaitingId: d.reversals.find((r) => r.status === "review")?.id ?? null,
    file: file
      ? { madeBy: file.madeBy, downloaded: downloads.some((x) => x.batchId === file.id) }
      : null,
    ...after,
    calculatedAt: run.calculatedAt ? formatDateTime(run.calculatedAt) : null,
    finishable,
    teamGap: team.gap,
    workedOn: workedOn(d),
    barred,
    members,
    viewerId,
    payDate: run.payDate,
    fileDay: bankFileDay(run.payDate, holidays),
    today,
  };
  return {
    turn: runTurn(facts),
    progress: runProgress(facts),
    team,
    viewerBarred: barred.has(viewerId),
    outOfDate: outOfDate || run.needsRecalculation,
    finishable,
    holidays,
  };
}

/** The people whose work is on the run itself: who carries on with a draft. Never who may decide. */
function workedOn(d: Pick<RunTurnDetail, "run" | "adjustments" | "anomalies">): Set<string> {
  return new Set(
    [
      d.run.preparedBy,
      d.run.calculatedBy,
      d.run.submittedBy,
      ...d.adjustments.map((a) => a.createdBy),
      ...d.anomalies.map((a) => a.acknowledgedBy),
    ].filter((id): id is string => id !== null),
  );
}

/**
 * The latest approval check made since the run was worked out read different inputs, so approving
 * it was refused (MLPRF); when that was, else null. Working it out again makes the check old.
 */
async function checkFoundChange(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<string | null> {
  if (!run.calculatedAt) return null;
  const { data, error } = await supabase
    .from("payroll_approval_checks")
    .select("matches, created_at")
    .eq("organisation_id", organisationId)
    .eq("run_id", run.id)
    .gt("created_at", run.calculatedAt)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data && !data.matches ? data.created_at : null;
}

/**
 * The people a released run's bank file left out and nobody has paid since, with the run's
 * supplementary files (read only when somebody was left out). Also the note on the Pay staff
 * dashboard (slice 13.9).
 */
export async function loadStillUnpaid(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<{
  workerIds: string[];
  supplements: Awaited<ReturnType<typeof loadSupplements>> | null;
}> {
  const leftOut = await readAllById(() =>
    supabase
      .from("payout_items")
      .select("id, payslip_id, left_out_reason, payout_batches!inner(status)")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .eq("status", "left_out")
      .eq("payout_batches.status", "active"),
  );
  if (leftOut.error) throw new Error(`Could not read who was left out (${leftOut.error.code})`);
  const items = leftOut.data.map((i) => ({
    id: i.id,
    payslipId: i.payslip_id,
    leftOutReason: i.left_out_reason as LeftOutReason | null,
  }));
  if (items.length === 0) return { workerIds: [], supplements: null };

  const [supplements, matches] = await Promise.all([
    loadSupplements(supabase, organisationId, runId),
    loadRunPayoutMatches(supabase, organisationId, runId),
  ]);
  const net = new Map<string, bigint>();
  const workerOf = new Map<string, string>();
  for (let i = 0; i < items.length; i += 200) {
    const { data, error } = await supabase
      .from("payslips")
      .select("id, worker_id, net_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("run_id", runId)
      .in(
        "id",
        items.slice(i, i + 200).map((x) => x.payslipId),
      );
    if (error) throw new Error(`Could not read payslips (${error.code})`);
    for (const p of (data ?? []) as unknown as {
      id: string;
      worker_id: string;
      net_kobo: string;
    }[]) {
      net.set(p.id, toKobo(p.net_kobo));
      workerOf.set(p.id, p.worker_id);
    }
  }
  const paidOutside = new Set(
    matches.filter((g) => g.basis === "outside_file").flatMap((g) => g.itemIds),
  );
  return {
    workerIds: stillOutstanding(items, net, paidBySupplement(supplements), paidOutside).map(
      (x) => workerOf.get(x.payslipId) ?? x.payslipId,
    ),
    supplements,
  };
}

/** A released run: people its bank file left out and still not paid, and payslips with no PDF. */
async function afterRelease(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<Pick<RunTurnFacts, "unpaid" | "payslipsToMake" | "supplement">> {
  const [{ workerIds, supplements }, documents] = await Promise.all([
    loadStillUnpaid(supabase, organisationId, run.id),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("payslip_documents")
          .select("id, payslip_id")
          .eq("organisation_id", organisationId)
          .eq("run_id", run.id);
        if (after !== null) q = q.gt("id", after);
        return q.order("id", { ascending: true }).limit(limit);
      },
      (r) => r.id,
    ),
  ]);
  if (documents.error) throw new Error(`Could not read the PDFs (${documents.error.code})`);
  const made = new Set(documents.data.map((x) => x.payslip_id)).size;
  const payslipsToMake = Math.max(0, run.totals.workerCount - made);
  return {
    unpaid: workerIds.length,
    payslipsToMake,
    supplement: supplements?.active
      ? {
          madeBy: supplements.active.madeBy,
          downloaded: supplements.downloads.some((x) => x.supplementId === supplements.active?.id),
        }
      : null,
  };
}
