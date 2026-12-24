import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  PAYOUT_BASES,
  proposePayoutMatches,
  type PayoutBasis,
  type PayoutCandidate,
  type PayoutProposal,
} from "@/lib/billing/payout-matching";
import { toKobo, type Kobo } from "@/lib/money";
import { byCreatedAt, readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * Reads for payroll payout debits (slice 6.9), always with the signed-in user's own client under
 * RLS: the Money out screen (owner and Finance: debit lines with their narrations, the open
 * candidates from `payout_match_candidates`, and the matches), the Pay step's "matched to the
 * statement" notes (owner, hr and finance read payout_item_matches, which hold no narration), and
 * a counts-only summary. Amounts stay `bigint` kobo until the page formats them.
 */

type Client = SupabaseClient<Database>;

const isBasis = (v: string): v is PayoutBasis => (PAYOUT_BASES as readonly string[]).includes(v);

type CandidateRecord =
  Database["public"]["Functions"]["payout_match_candidates"]["Returns"][number];

/** Every open candidate (owner or Finance; anyone else is refused by the function). */
export async function loadPayoutCandidates(
  supabase: Client,
  organisationId: string,
): Promise<PayoutCandidate[]> {
  // One document, so nobody paid is missing: a list of rows stops at 1,000 (slice PS.1).
  const { data, error } = await supabase.rpc("payout_match_candidates_document", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read the bank files to match (${error.code})`);
  return ((data ?? []) as unknown as CandidateRecord[]).flatMap((c) =>
    isBasis(c.basis)
      ? [
          {
            basis: c.basis,
            targetId: c.target_id,
            fileId: c.file_id,
            runId: c.run_id,
            amountKobo: toKobo(c.amount_kobo),
            madeOn: c.made_on,
            periodEnd: c.period_end,
            offCycle: c.off_cycle,
            staffId: c.staff_id ?? null,
            workerName: c.worker_name ?? null,
            itemCount: c.item_count,
          },
        ]
      : [],
  );
}

export interface DebitLine {
  id: string;
  importId: string;
  position: number;
  valueDate: string;
  narration: string;
  amountKobo: Kobo;
  bankReference: string | null;
  status: "new" | "matched" | "suspected_duplicate" | "ignored";
}

type DebitRow = {
  id: string;
  import_id: string;
  position: number;
  value_date: string;
  narration: string;
  amount_kobo: string;
  bank_reference: string | null;
  status: DebitLine["status"];
};

const DEBIT_COLUMNS =
  "id, import_id, position, value_date, narration, amount_kobo::text, bank_reference, status";

const debitOf = (r: DebitRow): DebitLine => ({
  id: r.id,
  importId: r.import_id,
  position: r.position,
  valueDate: r.value_date,
  narration: r.narration,
  amountKobo: toKobo(r.amount_kobo),
  bankReference: r.bank_reference,
  status: r.status,
});

/** One standing match decision (a group of rows), as the screens show it. */
export interface PayoutMatchGroup {
  groupId: string;
  basis: PayoutBasis;
  statementLineId: string | null;
  valueDate: string;
  runId: string;
  batchId: string | null;
  supplementId: string | null;
  itemIds: string[];
  items: number;
  totalKobo: Kobo;
  confirmation: "auto" | "person";
  actorId: string | null;
  reason: string;
  createdAt: string;
}

type MatchRow = {
  id: string;
  group_id: string;
  entry: "match" | "reversal";
  basis: string;
  statement_line_id: string | null;
  value_date: string;
  run_id: string;
  batch_id: string | null;
  supplement_id: string | null;
  payout_item_id: string | null;
  payout_supplement_item_id: string | null;
  amount_kobo: string;
  confirmation: "auto" | "person";
  actor_id: string | null;
  reason: string;
  created_at: string;
};

const MATCH_COLUMNS =
  "id, group_id, entry, basis, statement_line_id, value_date, run_id, batch_id, supplement_id, payout_item_id, payout_supplement_item_id, amount_kobo::text, confirmation, actor_id, reason, created_at";

/** Standing groups from match rows (a group with a reversal row is not standing). */
export function standingGroups(rows: readonly MatchRow[]): PayoutMatchGroup[] {
  const reversed = new Set(rows.filter((r) => r.entry === "reversal").map((r) => r.group_id));
  const groups = new Map<string, PayoutMatchGroup>();
  for (const r of rows) {
    if (r.entry !== "match" || reversed.has(r.group_id) || !isBasis(r.basis)) continue;
    const itemId = r.payout_item_id ?? r.payout_supplement_item_id;
    const g = groups.get(r.group_id);
    if (g) {
      if (itemId) g.itemIds.push(itemId);
      g.items += 1;
      g.totalKobo += toKobo(r.amount_kobo);
      continue;
    }
    groups.set(r.group_id, {
      groupId: r.group_id,
      basis: r.basis,
      statementLineId: r.statement_line_id,
      valueDate: r.value_date,
      runId: r.run_id,
      batchId: r.batch_id,
      supplementId: r.supplement_id,
      itemIds: itemId ? [itemId] : [],
      items: 1,
      totalKobo: toKobo(r.amount_kobo),
      confirmation: r.confirmation,
      actorId: r.actor_id,
      reason: r.reason,
      createdAt: r.created_at,
    });
  }
  return [...groups.values()];
}

async function matchRows(
  supabase: Client,
  organisationId: string,
  filter: { runId?: string; lineIds?: string[]; groupId?: string },
): Promise<MatchRow[]> {
  const { data, error } = await readAllById(() => {
    let query = supabase
      .from("payout_item_matches")
      .select(MATCH_COLUMNS)
      .eq("organisation_id", organisationId);
    if (filter.runId) query = query.eq("run_id", filter.runId);
    if (filter.groupId) query = query.eq("group_id", filter.groupId);
    if (filter.lineIds) query = query.in("statement_line_id", filter.lineIds);
    return query;
  });
  if (error) throw new Error(`Could not read the payout matches (${error.code})`);
  return byCreatedAt(data) as unknown as MatchRow[];
}

/** The standing match groups of one run (the Pay step). */
export async function loadRunPayoutMatches(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<PayoutMatchGroup[]> {
  return standingGroups(await matchRows(supabase, organisationId, { runId }));
}

/** One group, standing or not (the reverse preview). */
export async function loadPayoutMatchGroup(
  supabase: Client,
  organisationId: string,
  groupId: string,
): Promise<{ group: PayoutMatchGroup | null; reversed: boolean }> {
  const rows = await matchRows(supabase, organisationId, { groupId });
  return {
    group: standingGroups(rows)[0] ?? null,
    reversed: rows.some((r) => r.entry === "reversal"),
  };
}

export async function loadDebitLine(
  supabase: Client,
  organisationId: string,
  lineId: string,
): Promise<DebitLine | null> {
  const { data, error } = await supabase
    .from("bank_statement_lines")
    .select(DEBIT_COLUMNS)
    .eq("organisation_id", organisationId)
    .eq("id", lineId)
    .eq("direction", "debit")
    .eq("kind", "transaction")
    .maybeSingle();
  if (error) throw new Error(`Could not read the statement line (${error.code})`);
  return data ? debitOf(data as unknown as DebitRow) : null;
}

export interface MoneyOut {
  suggested: { line: DebitLine; proposal: Extract<PayoutProposal, { level: "suggested" }> }[];
  /** Debits nothing open equals: bank charges, suppliers (Phase 7's costs). */
  unmatched: DebitLine[];
  matched: { line: DebitLine; group: PayoutMatchGroup | null }[];
  /** File names for matched groups: "October 2026" by run id. */
  runs: Map<string, { periodEnd: string; kind: string }>;
  /** Workers' names by payout item or supplementary item id, for matched groups of one worker. */
  itemNames: Map<string, string>;
  people: Map<string, string>;
  candidates: PayoutCandidate[];
}

const LIMIT = 300;

/** The Money out tabs (owner and Finance). */
export async function loadMoneyOut(supabase: Client, organisationId: string): Promise<MoneyOut> {
  const [waiting, done, candidates] = await Promise.all([
    supabase
      .from("bank_statement_lines")
      .select(DEBIT_COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("direction", "debit")
      // Slice 6.4c: a bank charge is never matched to a bank file.
      .eq("kind", "transaction")
      .eq("status", "new")
      .order("value_date", { ascending: false })
      .order("position")
      .limit(LIMIT),
    supabase
      .from("bank_statement_lines")
      .select(DEBIT_COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("direction", "debit")
      .eq("status", "matched")
      .order("value_date", { ascending: false })
      .limit(LIMIT),
    loadPayoutCandidates(supabase, organisationId),
  ]);
  if (waiting.error) throw new Error(`Could not read the debits (${waiting.error.code})`);
  if (done.error) throw new Error(`Could not read the matched debits (${done.error.code})`);
  const open = ((waiting.data ?? []) as unknown as DebitRow[]).map(debitOf);
  const matchedLines = ((done.data ?? []) as unknown as DebitRow[]).map(debitOf);

  // Scored per import, as the server's automatic step demotes two debits of one import that
  // would pay the same file.
  const proposals = new Map<string, PayoutProposal>();
  const byImport = new Map<string, DebitLine[]>();
  for (const l of open) byImport.set(l.importId, [...(byImport.get(l.importId) ?? []), l]);
  for (const lines of byImport.values()) {
    for (const [id, p] of proposePayoutMatches(lines, candidates)) proposals.set(id, p);
  }
  const suggested: MoneyOut["suggested"] = [];
  const unmatched: DebitLine[] = [];
  for (const line of open) {
    const p = proposals.get(line.id);
    if (!p || p.level === "none") unmatched.push(line);
    else if (p.level === "suggested") suggested.push({ line, proposal: p });
    // An exact proposal still waiting (a statement imported before its file was released, or
    // the automatic step didn't run) is offered to a person like any suggestion.
    else
      suggested.push({
        line,
        proposal: { level: "suggested", candidates: [p.target], reason: p.reason },
      });
  }

  const groups =
    matchedLines.length > 0
      ? standingGroups(
          await matchRows(supabase, organisationId, { lineIds: matchedLines.map((l) => l.id) }),
        )
      : [];
  const groupOf = new Map(groups.map((g) => [g.statementLineId, g] as const));

  const runIds = [...new Set([...groups.map((g) => g.runId), ...candidates.map((c) => c.runId)])];
  const runs = new Map<string, { periodEnd: string; kind: string }>();
  if (runIds.length > 0) {
    const { data } = await supabase
      .from("payroll_runs")
      .select("id, period_end, kind")
      .eq("organisation_id", organisationId)
      .in("id", runIds);
    for (const r of data ?? []) runs.set(r.id, { periodEnd: r.period_end, kind: r.kind });
  }

  const singleItems = groups.filter((g) => g.items === 1).flatMap((g) => g.itemIds);
  const itemNames = new Map<string, string>();
  if (singleItems.length > 0) {
    const [items, supplementItems] = await Promise.all([
      supabase
        .from("payout_items")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .in("id", singleItems),
      supabase
        .from("payout_supplement_items")
        .select("id, worker_id")
        .eq("organisation_id", organisationId)
        .in("id", singleItems),
    ]);
    const workerOf = new Map<string, string>();
    for (const i of [...(items.data ?? []), ...(supplementItems.data ?? [])]) {
      workerOf.set(i.id, i.worker_id);
    }
    const workerIds = [...new Set(workerOf.values())];
    if (workerIds.length > 0) {
      const { data: workers } = await supabase
        .from("workers")
        .select("id, first_name, last_name")
        .eq("organisation_id", organisationId)
        .in("id", workerIds);
      const nameOf = new Map(
        (workers ?? []).map((w) => [w.id, `${w.first_name} ${w.last_name}`.trim()] as const),
      );
      for (const [itemId, workerId] of workerOf) {
        const name = nameOf.get(workerId);
        if (name) itemNames.set(itemId, name);
      }
    }
  }

  const actorIds = [...new Set(groups.flatMap((g) => (g.actorId ? [g.actorId] : [])))];
  const people = new Map<string, string>();
  if (actorIds.length > 0) {
    const { data } = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", actorIds);
    for (const p of data ?? []) if (p.full_name) people.set(p.user_id, p.full_name);
  }

  return {
    suggested,
    unmatched,
    matched: matchedLines.map((line) => ({ line, group: groupOf.get(line.id) ?? null })),
    runs,
    itemNames,
    people,
    candidates,
  };
}

/**
 * Counts only (Lira groundwork; docs/PHASE_6.md decision 29): debits matched (by the server and
 * by a person), debits not matched yet, and payslips recorded as paid outside the file. No
 * narration, no name, no amount by line.
 */
export async function loadPayoutMatchSummary(
  supabase: Client,
  organisationId: string,
): Promise<{
  debitsMatched: number;
  debitsWaiting: number;
  autoMatches: number;
  personMatches: number;
  paidOutsideFile: number;
}> {
  const head = { count: "exact" as const, head: true };
  const [matched, waiting, rows] = await Promise.all([
    supabase
      .from("bank_statement_lines")
      .select("id", head)
      .eq("organisation_id", organisationId)
      .eq("direction", "debit")
      .eq("status", "matched"),
    supabase
      .from("bank_statement_lines")
      .select("id", head)
      .eq("organisation_id", organisationId)
      .eq("direction", "debit")
      .eq("kind", "transaction")
      .eq("status", "new"),
    matchRows(supabase, organisationId, {}),
  ]);
  for (const r of [matched, waiting]) {
    if (r.error) throw new Error(`Could not count the debits (${r.error.code})`);
  }
  const groups = standingGroups(rows);
  return {
    debitsMatched: matched.count ?? 0,
    debitsWaiting: waiting.count ?? 0,
    autoMatches: groups.filter((g) => g.confirmation === "auto").length,
    personMatches: groups.filter((g) => g.confirmation === "person" && g.basis !== "outside_file")
      .length,
    paidOutsideFile: groups.filter((g) => g.basis === "outside_file").length,
  };
}
