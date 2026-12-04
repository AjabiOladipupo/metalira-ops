import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { addDays } from "@/lib/dates";
import { toKobo, type Kobo } from "@/lib/money";
import { dueAfterOffsets } from "@/lib/payroll/remittance-offsets";
import {
  remittanceDeadline,
  remittanceIsOverdue,
  remittanceIsPastPenalty,
  remittanceOutstanding,
  remittanceStatus,
  type RemitDueDays,
  type RemittanceDeadline,
  type RemittanceKind,
  type RemittanceStatus,
} from "@/lib/payroll/statutory";
import type { Database } from "@/types/db";

import { compareByTime, readAllPages } from "@/server/supabase/read-all";

import { loadOfficialCalendar } from "./official-holidays";

/**
 * Reads for statutory remittances (slice 5.6), under RLS as the signed-in member: owner, hr and
 * finance see a company's remittances, payments and receipts; everyone else gets no rows. Kobo is
 * read as text and turned into `bigint`. Status (due, overdue, paid) is worked out on read, and so
 * is the due date (slice 5.9b): from the day salary was actually paid (the run's release), the
 * official holiday calendar and the company's own days, provisionally from the scheduled pay date
 * before release.
 */

type Client = SupabaseClient<Database>;

export interface RemittancePayment {
  id: string;
  paidOn: string;
  paidAmountKobo: Kobo;
  reference: string | null;
  receiptId: string;
  receiptExt: string | null;
  recordedBy: string;
  recordedByName: string;
  recordedAt: string;
}

export interface RemittanceVoid {
  paymentId: string;
  reason: string;
  voidedByName: string;
  voidedAt: string;
}

export interface RemittanceRow {
  id: string;
  runId: string;
  kind: RemittanceKind;
  authorityKey: string | null;
  /** The display name (the state's own name, or the PFA's first spelling). */
  authorityName: string | null;
  /** Every spelling merged under the key; more than one shows a notice. */
  authorityVariants: string[];
  /** When the remittance was made: the approval. */
  createdAt: string;
  /** Still owed: the whole amount unpaid, or a part payment's gap. */
  outstandingKobo: Kobo;
  /** Past due with something still owed. */
  overdue: boolean;
  /** PAYE past its statutory penalty date (after the 21st) with something still owed. */
  pastPenalty: boolean;
  amountKobo: Kobo;
  /**
   * Slice 5.7c: payments on remittances a reversal voided, offset against this one; it owes that
   * much less (status and outstanding are worked out on the amount less these).
   */
  offsetsInKobo: Kobo;
  workerCount: number;
  /** The date to pay by, worked out on read (slice 5.9b): `deadline.dueDate`. */
  dueDate: string;
  /** How the due date was worked out: the paid day, provisional or not, the company's day. */
  deadline: RemittanceDeadline;
  status: RemittanceStatus;
  /** The standing payment, if one is recorded. */
  payment: RemittancePayment | null;
  /** Payments recorded before and voided, newest first. */
  voided: (RemittancePayment & { void: RemittanceVoid })[];
  /**
   * The remittance itself voided because its run was reversed (slice 5.7a): nothing is owed. A
   * payment already recorded stays as evidence for a refund or an offset (slice 5.7c).
   */
  runVoid: { reason: string; voidedAt: string } | null;
}

export interface RemittanceRun {
  id: string;
  /** "regular" or "off_cycle" (slice 5.7b): an off-cycle run has its own remittances. */
  kind: string;
  periodStart: string;
  periodEnd: string;
  payDate: string;
  /**
   * The date the bank file was uploaded, as given at release (money review M4); null before
   * release, or for a release made before the date was asked for.
   */
  uploadedOn: string | null;
  status: string;
  remittances: RemittanceRow[];
}

type RemittanceRecord = {
  id: string;
  run_id: string;
  kind: string;
  authority_key: string | null;
  authority_name: string | null;
  authority_variants: string[] | null;
  created_at: string;
  amount_kobo: string;
  worker_count: number;
};

type PaymentRecord = {
  id: string;
  remittance_id: string;
  entry: string;
  paid_on: string | null;
  paid_amount_kobo: string | null;
  reference: string | null;
  receipt_id: string | null;
  voids_payment_id: string | null;
  reason: string | null;
  recorded_by: string;
  created_at: string;
};

async function profileNames(
  supabase: Client,
  ids: readonly string[],
): Promise<Map<string, string>> {
  const unique = [...new Set(ids)];
  const names = new Map<string, string>();
  if (unique.length === 0) return names;
  const { data } = await supabase
    .from("profiles")
    .select("user_id, full_name")
    .in("user_id", unique);
  for (const p of data ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  return names;
}

type VoidRecord = { id: string; remittance_id: string; reason: string; created_at: string };

/**
 * The remittances of `runIds`, their voids and their payments (newest first), every row: each
 * read pages through the API's 1,000-row cap by id (money re-review L-c), and an error throws.
 */
export async function readRemittanceRows(
  supabase: Client,
  organisationId: string,
  runIds: readonly string[],
): Promise<{ remRows: RemittanceRecord[]; remVoids: VoidRecord[]; payments: PaymentRecord[] }> {
  const rems = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("statutory_remittances")
        .select(
          "id, run_id, kind, authority_key, authority_name, authority_variants, amount_kobo::text, worker_count, created_at",
        )
        .eq("organisation_id", organisationId)
        .in("run_id", [...runIds]);
      if (after) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
    (r) => r.id,
  );
  if (rems.error) throw new Error(`Could not read remittances (${rems.error.code})`);
  const remRows = rems.data as unknown as RemittanceRecord[];
  const remIds = remRows.map((r) => r.id);
  if (remIds.length === 0) return { remRows, remVoids: [], payments: [] };

  const [voids, pays] = await Promise.all([
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("statutory_remittance_voids")
          .select("id, remittance_id, reason, created_at")
          .eq("organisation_id", organisationId)
          .in("remittance_id", remIds);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    ),
    readAllPages(
      (after, limit) => {
        let q = supabase
          .from("statutory_payments")
          .select(
            "id, remittance_id, entry, paid_on, paid_amount_kobo::text, reference, receipt_id, voids_payment_id, reason, recorded_by, created_at",
          )
          .eq("organisation_id", organisationId)
          .in("remittance_id", remIds);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    ),
  ]);
  if (voids.error) throw new Error(`Could not read remittance voids (${voids.error.code})`);
  if (pays.error) throw new Error(`Could not read remittance payments (${pays.error.code})`);
  // Newest first, as the screen lists them (the standing payment is the newest not voided).
  const payments = (pays.data as unknown as PaymentRecord[]).sort(
    (a, b) => -compareByTime({ at: a.created_at, key: a.id }, { at: b.created_at, key: b.id }),
  );
  return { remRows, remVoids: voids.data as VoidRecord[], payments };
}

const KIND_ORDER: readonly string[] = ["paye", "pension", "nhf", "nsitf", "itf"];

/**
 * The company's posted runs with their remittances, newest period first (12 runs at most, or the
 * one run asked for). A run the caller can't read gives nothing.
 */
export async function loadRemittances(
  supabase: Client,
  organisationId: string,
  today: string,
  options: { runId?: string; allRuns?: boolean; runIds?: readonly string[] } = {},
): Promise<RemittanceRun[]> {
  if (options.runIds && options.runIds.length === 0) return [];
  let runQuery = supabase
    .from("payroll_runs")
    .select("id, kind, period_start, period_end, pay_date, status")
    .eq("organisation_id", organisationId)
    // Reversed runs too (slice 5.7a): their remittances show as voided.
    .in("status", ["approved", "released", "reversed"])
    .neq("kind", "reversal")
    .order("period_start", { ascending: false })
    .limit(options.runIds ? options.runIds.length : options.allRuns ? 1000 : 12);
  if (options.runId) runQuery = runQuery.eq("id", options.runId);
  // The accountant pack (L2.12, money review L1): exactly the runs it already read, in chunks.
  if (options.runIds) runQuery = runQuery.in("id", [...options.runIds]);
  const { data: runs, error: runError } = await runQuery;
  if (runError) throw new Error(`Could not read payroll runs (${runError.code})`);
  if (!runs || runs.length === 0) return [];
  const runIds = runs.map((r) => r.id);
  // The calendar from a week before the earliest pay date to the end of the year after the
  // latest (ITF's 1 April and an upload date after the pay date fall inside), and today's year.
  const payDates = runs.map((r) => r.pay_date).sort();
  const lastYear = Math.max(
    Number(payDates[payDates.length - 1]!.slice(0, 4)),
    Number(today.slice(0, 4)),
  );
  const [calendar, dueDays, releases] = await Promise.all([
    loadOfficialCalendar(supabase, {
      from: addDays(payDates[0]!, -7),
      to: `${lastYear + 1}-12-31`,
    }),
    loadRemitDueDays(supabase, organisationId),
    supabase
      .from("payroll_run_decisions")
      .select("run_id, uploaded_on, created_at")
      .eq("organisation_id", organisationId)
      .eq("decision", "released")
      .in("run_id", runIds)
      .order("created_at", { ascending: false }),
  ]);
  if (releases.error) throw new Error(`Could not read releases (${releases.error.code})`);
  const uploadedOn = new Map<string, string | null>();
  for (const d of releases.data ?? []) {
    if (!uploadedOn.has(d.run_id)) uploadedOn.set(d.run_id, d.uploaded_on);
  }
  const payDateOf = new Map(runs.map((r) => [r.id, r.pay_date]));

  // Money re-review L-c: the API answers at most 1,000 rows a request, so the remittances, their
  // voids and their payments are read page by page (keyset on id, never a silent cut-off).
  const { remRows, remVoids, payments } = await readRemittanceRows(
    supabase,
    organisationId,
    runIds,
  );
  const remIds = remRows.map((r) => r.id);
  const runVoids = new Map<string, { reason: string; voidedAt: string }>();
  for (const v of remVoids) {
    runVoids.set(v.remittance_id, { reason: v.reason, voidedAt: v.created_at });
  }

  const payRows: PaymentRecord[] = [...payments];
  const receiptExt = new Map<string, string>();
  if (remIds.length > 0) {
    const receiptIds = payRows.flatMap((p) => (p.receipt_id ? [p.receipt_id] : []));
    if (receiptIds.length > 0) {
      const { data: receipts, error: receiptError } = await supabase
        .from("statutory_receipts")
        .select("id, file_ext")
        .eq("organisation_id", organisationId)
        .in("id", receiptIds);
      if (receiptError) throw new Error(`Could not read receipts (${receiptError.code})`);
      for (const r of receipts ?? []) receiptExt.set(r.id, r.file_ext);
    }
  }
  const offsetsIn = new Map<string, Kobo>();
  if (remIds.length > 0) {
    // Offsets change what is owed: paged too (money re-review L-c).
    const { data: offsets, error: offsetError } = await readAllPages(
      (after, limit) => {
        let q = supabase
          .from("statutory_payment_resolutions")
          .select("id, target_remittance_id, amount_kobo::text")
          .eq("organisation_id", organisationId)
          .eq("kind", "offset")
          .in("target_remittance_id", remIds);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    );
    if (offsetError) throw new Error(`Could not read offsets (${offsetError.code})`);
    for (const o of offsets as unknown as {
      target_remittance_id: string;
      amount_kobo: string;
    }[]) {
      offsetsIn.set(
        o.target_remittance_id,
        (offsetsIn.get(o.target_remittance_id) ?? 0n) + toKobo(o.amount_kobo),
      );
    }
  }
  const names = await profileNames(
    supabase,
    payRows.map((p) => p.recorded_by),
  );
  const nameOf = (id: string) => names.get(id) ?? "A manager";
  const voids = new Map(
    payRows
      .filter((p) => p.entry === "void" && p.voids_payment_id)
      .map((v) => [v.voids_payment_id!, v]),
  );
  const toPayment = (p: PaymentRecord): RemittancePayment => ({
    id: p.id,
    paidOn: p.paid_on ?? "",
    paidAmountKobo: toKobo(p.paid_amount_kobo ?? "0"),
    reference: p.reference,
    receiptId: p.receipt_id ?? "",
    receiptExt: p.receipt_id ? (receiptExt.get(p.receipt_id) ?? null) : null,
    recordedBy: p.recorded_by,
    recordedByName: nameOf(p.recorded_by),
    recordedAt: p.created_at,
  });

  const byRun = new Map<string, RemittanceRow[]>();
  for (const r of remRows) {
    const payments = payRows.filter((p) => p.remittance_id === r.id && p.entry === "payment");
    const standing = payments.find((p) => !voids.has(p.id)) ?? null;
    const payDate = payDateOf.get(r.run_id);
    // Money review L3: never guess a date (no fallback to the approval's UTC day).
    if (payDate === undefined) throw new Error("A remittance's run wasn't read");
    const kind = r.kind as RemittanceKind;
    const deadline = remittanceDeadline({
      kind,
      authorityKey: r.authority_key,
      payDate,
      uploadedOn: uploadedOn.get(r.run_id) ?? null,
      dueDays,
      calendar,
    });
    const row: RemittanceRow = {
      id: r.id,
      runId: r.run_id,
      kind,
      authorityKey: r.authority_key,
      authorityName: r.authority_name,
      authorityVariants: r.authority_variants ?? [],
      createdAt: r.created_at,
      outstandingKobo: 0n,
      overdue: false,
      pastPenalty: false,
      amountKobo: toKobo(r.amount_kobo),
      offsetsInKobo: offsetsIn.get(r.id) ?? 0n,
      workerCount: r.worker_count,
      dueDate: deadline.dueDate,
      deadline,
      status: "due",
      payment: standing ? toPayment(standing) : null,
      voided: payments
        .filter((p) => voids.has(p.id))
        .map((p) => {
          const v = voids.get(p.id)!;
          return {
            ...toPayment(p),
            void: {
              paymentId: p.id,
              reason: v.reason ?? "",
              voidedByName: nameOf(v.recorded_by),
              voidedAt: v.created_at,
            },
          };
        }),
      runVoid: null,
    };
    const owed = {
      dueDate: row.dueDate,
      amountKobo: dueAfterOffsets(row.amountKobo, row.offsetsInKobo),
      paidKobo: row.payment?.paidAmountKobo ?? null,
    };
    row.runVoid = runVoids.get(r.id) ?? null;
    row.status = row.runVoid
      ? "voided"
      : // A remittance offsets wholly settled shows as paid (money review L1).
        owed.amountKobo === 0n && row.offsetsInKobo > 0n && row.payment === null
        ? "paid"
        : remittanceStatus(owed, today);
    row.outstandingKobo = row.runVoid ? 0n : remittanceOutstanding(owed);
    row.overdue = row.runVoid ? false : remittanceIsOverdue(owed, today);
    row.pastPenalty = row.runVoid
      ? false
      : remittanceIsPastPenalty({ ...owed, penaltyAfter: deadline.penaltyAfter }, today);
    byRun.set(r.run_id, [...(byRun.get(r.run_id) ?? []), row]);
  }
  return runs.map((run) => ({
    id: run.id,
    kind: run.kind,
    periodStart: run.period_start,
    periodEnd: run.period_end,
    payDate: run.pay_date,
    uploadedOn: uploadedOn.get(run.id) ?? null,
    status: run.status,
    remittances: (byRun.get(run.id) ?? []).sort((a, b) => {
      const k = KIND_ORDER.indexOf(a.kind) - KIND_ORDER.indexOf(b.kind);
      if (k !== 0) return k;
      return (a.authorityName ?? "").localeCompare(b.authorityName ?? "");
    }),
  }));
}

/** One remittance with its run, read as the caller (null when it isn't theirs to read). */
export async function loadRemittance(
  supabase: Client,
  organisationId: string,
  remittanceId: string,
  today: string,
): Promise<{ run: RemittanceRun; remittance: RemittanceRow } | null> {
  const { data, error } = await supabase
    .from("statutory_remittances")
    .select("run_id")
    .eq("organisation_id", organisationId)
    .eq("id", remittanceId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the remittance (${error.code})`);
  if (!data) return null;
  const [run] = await loadRemittances(supabase, organisationId, today, { runId: data.run_id });
  const remittance = run?.remittances.find((r) => r.id === remittanceId);
  return run && remittance ? { run, remittance } : null;
}

/** The company's own remittance due days (open question 13). */
export async function loadRemitDueDays(
  supabase: Client,
  organisationId: string,
): Promise<RemitDueDays> {
  const { data, error } = await supabase
    .from("organisations")
    .select("paye_remit_day, nhf_remit_day, nsitf_remit_day, itf_remit_day")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new Error(`Could not read payroll settings (${error.code})`);
  return {
    paye: data?.paye_remit_day ?? null,
    nhf: data?.nhf_remit_day ?? null,
    nsitf: data?.nsitf_remit_day ?? null,
    itf: data?.itf_remit_day ?? null,
  };
}

export interface RemittanceSummary {
  remittances: number;
  paid: number;
  partPaid: number;
  overpaid: number;
  due: number;
  /** Past due with something still owed (unpaid or part paid). */
  overdue: number;
  /** PAYE past its statutory penalty date (after the 21st) with something still owed. */
  pastPenalty: number;
  /** Pension due dates counted from the scheduled pay date: no upload date given yet. */
  provisional: number;
  /** Voided because their run was reversed (slice 5.7a); left out of every other count. */
  voided: number;
  /** Still owed, part payments' gaps included, in kobo as a string. */
  outstandingKobo: string;
  nextDueDate: string | null;
}

/**
 * Counts and totals only (no names, no references): the capability registry's read. Every
 * posted run counts, not only the 12 the screen lists (money review L6).
 */
export async function loadRemittanceSummary(
  supabase: Client,
  organisationId: string,
  today: string,
): Promise<RemittanceSummary> {
  const runs = await loadRemittances(supabase, organisationId, today, { allRuns: true });
  return summariseRemittances(runs.flatMap((r) => r.remittances));
}

/**
 * Counts and totals of remittances (pure). Voided ones (a reversed run's, slice 5.7a) are counted
 * apart and left out of every other count and the amount still to pay (money review M2).
 */
export function summariseRemittances(
  rows: readonly (Pick<RemittanceRow, "status" | "overdue" | "outstandingKobo" | "dueDate"> & {
    pastPenalty?: boolean;
    deadline?: Pick<RemittanceDeadline, "provisional">;
  })[],
): RemittanceSummary {
  const all = rows.filter((r) => r.status !== "voided");
  const owing = all.filter((r) => r.outstandingKobo > 0n);
  const dues = owing.map((r) => r.dueDate).sort();
  return {
    remittances: all.length,
    paid: all.filter((r) => r.status === "paid").length,
    partPaid: all.filter((r) => r.status === "part_paid").length,
    overpaid: all.filter((r) => r.status === "overpaid").length,
    due: all.filter((r) => r.status === "due").length,
    overdue: all.filter((r) => r.overdue).length,
    pastPenalty: all.filter((r) => r.pastPenalty).length,
    provisional: owing.filter((r) => r.deadline?.provisional).length,
    voided: rows.length - all.length,
    outstandingKobo: owing.reduce((n, r) => n + r.outstandingKobo, 0n).toString(),
    nextDueDate: dues[0] ?? null,
  };
}
