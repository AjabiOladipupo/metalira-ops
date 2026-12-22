import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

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
import { canApproveRun, payrollTeam, type PayrollTeam } from "@/lib/setup/readiness";
import { loadRunPayoutMatches } from "@/server/business/collections/payout-matches-data";
import { loadPayrollMembers, loadRunFinishable } from "@/server/setup/readiness";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { openAnomalies } from "./checks";
import { loadHolidaysBefore } from "./next-pay-day";
import { loadActiveBatch, loadFileDownloads } from "./payouts";
import type { PayrollRunRow, RunDetail } from "./run-data";
import { visibleTouchers } from "./runs";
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
  /** Finance's or the owner's own standing on this run: they changed it, or its tax records. */
  viewerTouched: boolean;
  finishable: RunTurnFacts["finishable"];
  holidays: string[];
}

/** Finance's reason, when the run came back and hasn't been worked out again since. */
export function returnedReason(d: Pick<RunDetail, "decisions" | "run">): string | null {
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
  d: RunDetail,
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
  d: RunDetail,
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
  const [members, touchers, finishable, holidays, problems, file, downloads, after, outOfDate] =
    await Promise.all([
      loadPayrollMembers(supabase, organisationId),
      open ? visibleTouchers(supabase, organisationId, run) : new Set<string>(),
      open && kind !== "reversal" ? loadRunFinishable(supabase, organisationId, run.id) : null,
      open ? loadHolidaysBefore(supabase, organisationId, run.payDate) : [],
      live && run.status === "draft"
        ? openAnomalies(supabase, organisationId, run.id)
        : { blocking: 0, warnings: 0 },
      approved ? loadActiveBatch(supabase, organisationId, run.id) : null,
      approved ? loadFileDownloads(supabase, organisationId, run.id) : [],
      released ? afterRelease(supabase, organisationId, run) : { unpaid: 0, payslipsToMake: 0 },
      live && kind !== "reversal" && (run.status === "draft" || run.status === "review")
        ? checkFoundChange(supabase, organisationId, run)
        : false,
    ]);
  const viewer = members.find((m) => m.userId === viewerId);
  const viewerTouchedTax =
    viewer !== undefined &&
    canApproveRun(viewer) &&
    !touchers.has(viewerId) &&
    (run.status === "review" || run.status === "approved") &&
    (await touchedRecords(supabase, organisationId, d, viewerId));
  const team = payrollTeam(members);
  const facts: RunTurnFacts = {
    runId: run.id,
    kind,
    status: run.status,
    discarded: !live,
    calculated: run.calculatedAt !== null,
    needsRecalculation: run.needsRecalculation,
    outOfDate,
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
    finishable,
    teamGap: team.gap,
    touchers,
    viewerTouchedTax,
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
    viewerTouched: touchers.has(viewerId) || viewerTouchedTax,
    finishable,
    holidays,
  };
}

/**
 * The latest approval check made since the run was worked out read different inputs, so approving
 * it is refused (MLPRF) until it is recalculated. Working it out again makes the check old.
 */
async function checkFoundChange(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<boolean> {
  if (!run.calculatedAt) return false;
  const { data, error } = await supabase
    .from("payroll_approval_checks")
    .select("matches")
    .eq("organisation_id", organisationId)
    .eq("run_id", run.id)
    .gt("created_at", run.calculatedAt)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw error;
  return data !== null && !data.matches;
}

/** A released run: people its bank file left out and still not paid, and payslips with no PDF. */
async function afterRelease(
  supabase: Client,
  organisationId: string,
  run: PayrollRunRow,
): Promise<{ unpaid: number; payslipsToMake: number }> {
  const [leftOut, documents] = await Promise.all([
    supabase
      .from("payout_items")
      .select("id, payslip_id, left_out_reason, payout_batches!inner(status)")
      .eq("organisation_id", organisationId)
      .eq("run_id", run.id)
      .eq("status", "left_out")
      .eq("payout_batches.status", "active")
      .limit(1000),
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
  if (leftOut.error) throw new Error(`Could not read who was left out (${leftOut.error.code})`);
  if (documents.error) throw new Error(`Could not read the PDFs (${documents.error.code})`);
  const made = new Set(documents.data.map((x) => x.payslip_id)).size;
  const payslipsToMake = Math.max(0, run.totals.workerCount - made);
  const items = leftOut.data.map((i) => ({
    id: i.id,
    payslipId: i.payslip_id,
    leftOutReason: i.left_out_reason as LeftOutReason | null,
  }));
  if (items.length === 0) return { unpaid: 0, payslipsToMake };

  const [supplements, matches] = await Promise.all([
    loadSupplements(supabase, organisationId, run.id),
    loadRunPayoutMatches(supabase, organisationId, run.id),
  ]);
  const net = new Map<string, bigint>();
  for (let i = 0; i < items.length; i += 200) {
    const { data, error } = await supabase
      .from("payslips")
      .select("id, net_kobo::text")
      .eq("organisation_id", organisationId)
      .eq("run_id", run.id)
      .in(
        "id",
        items.slice(i, i + 200).map((x) => x.payslipId),
      );
    if (error) throw new Error(`Could not read payslips (${error.code})`);
    for (const p of (data ?? []) as unknown as { id: string; net_kobo: string }[]) {
      net.set(p.id, toKobo(p.net_kobo));
    }
  }
  const paidOutside = new Set(
    matches.filter((g) => g.basis === "outside_file").flatMap((g) => g.itemIds),
  );
  return {
    unpaid: stillOutstanding(items, net, paidBySupplement(supplements), paidOutside).length,
    payslipsToMake,
  };
}

/**
 * Whether the signed-in person changed something else that counts as changing this run
 * (`private.payroll_run_touchers`: its workers' tax records of the pay date's year, or an earlier
 * recalculation), from the rows they may read. Without it an owner who checked a rent proof would
 * be told it is their turn, then be refused.
 */
async function touchedRecords(
  supabase: Client,
  organisationId: string,
  d: RunDetail,
  userId: string,
): Promise<boolean> {
  const { run } = d;
  const year = Number(run.payDate.slice(0, 4));
  const onRun = new Set([
    ...d.payslips.map((p) => p.workerId),
    ...d.adjustments.map((a) => a.workerId),
  ]);
  const mine = <T extends { id: string; worker_id: string }>(
    query: (
      after: string | null,
      limit: number,
    ) => PromiseLike<{
      data: T[] | null;
      error: { code: string } | null;
    }>,
  ) => readAllPages<T>(query, (r) => r.id);
  const [balances, declared, proofs, verified, numbers, rent, audited] = await Promise.all([
    mine((after, limit) => {
      let q = supabase
        .from("payroll_opening_balances")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .eq("tax_year", year)
        .eq("created_by", userId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }),
    mine((after, limit) => {
      let q = supabase
        .from("payroll_relief_declarations")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .eq("tax_year", year)
        .eq("created_by", userId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }),
    mine((after, limit) => {
      let q = supabase
        .from("payroll_relief_proofs")
        .select("id, worker_id, payroll_relief_declarations!inner(tax_year)")
        .eq("organisation_id", organisationId)
        .eq("payroll_relief_declarations.tax_year", year)
        .eq("checked_by", userId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }),
    mine((after, limit) => {
      let q = supabase
        .from("payroll_relief_verifications")
        .select("id, worker_id, payroll_relief_declarations!inner(tax_year)")
        .eq("organisation_id", organisationId)
        .eq("payroll_relief_declarations.tax_year", year)
        .eq("created_by", userId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }),
    mine((after, limit) => {
      let q = supabase
        .from("payroll_nhf_numbers")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .eq("created_by", userId);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    }),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("workers")
          .select("id")
          .eq("organisation_id", organisationId)
          .eq("rent_declared_by", userId)
          // The database reads the year of the Lagos date.
          .gte("rent_declared_at", `${year}-01-01T00:00:00+01:00`)
          .lt("rent_declared_at", `${year + 1}-01-01T00:00:00+01:00`);
        if (after !== null) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    ),
    supabase
      .from("audit_log")
      .select("id")
      .eq("organisation_id", organisationId)
      .eq("entity", "payroll_runs")
      .eq("entity_id", run.id)
      .eq("actor_id", userId)
      .in("action", [
        "payroll.results_saved",
        "payroll.run_created",
        "payroll.run_submitted",
        "payroll.adjustment_added",
        "payroll.adjustment_removed",
        "payroll.anomalies_acknowledged",
        "payroll.instalment_carried",
      ])
      .limit(1),
  ]);
  for (const r of [balances, declared, proofs, verified, numbers, rent, audited]) {
    if (r.error) throw new Error(`Could not read the run's records (${r.error.code})`);
  }
  if ((audited.data ?? []).length > 0) return true;
  if (rent.data.some((w) => onRun.has(w.id))) return true;
  for (const rows of [balances, declared, proofs, verified]) {
    if (rows.data.some((r) => onRun.has(r.worker_id))) return true;
  }
  return latestNhfByViewer(
    supabase,
    organisationId,
    [...new Set(numbers.data.map((n) => n.worker_id))].filter((id) => onRun.has(id)),
    userId,
  );
}

/** Only whoever saved or removed the NHF number now on file counts. */
async function latestNhfByViewer(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
  userId: string,
): Promise<boolean> {
  for (let i = 0; i < workerIds.length; i += 25) {
    const answers = await Promise.all(
      workerIds
        .slice(i, i + 25)
        .map((workerId) =>
          supabase
            .from("payroll_nhf_numbers")
            .select("created_by")
            .eq("organisation_id", organisationId)
            .eq("worker_id", workerId)
            .order("created_at", { ascending: false })
            .order("id", { ascending: false })
            .limit(1),
        ),
    );
    for (const a of answers) {
      if (a.error) throw new Error(`Could not read the NHF numbers (${a.error.code})`);
      if (a.data?.[0]?.created_by === userId) return true;
    }
  }
  return false;
}
