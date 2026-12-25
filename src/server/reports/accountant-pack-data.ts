import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { billingOff, canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import type { HandMethod } from "@/lib/billing/hand-payments";
import { todayIn } from "@/lib/dates";
import { vatCollected } from "@/lib/billing/withholding-evidence";
import { toKobo, type Kobo } from "@/lib/money";
import { PAYROLL_READERS } from "@/lib/pay-access";
import { COST_SPLIT_KIND_LABELS, formatBps, type CostSplitKind } from "@/lib/revenue/cost-split";
import { CREDIT_READERS } from "@/server/business/collections/credit-notes";
import { RECEIPT_READERS } from "@/server/business/collections/receipts";
import { loadClientNames, loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import { loadRemittances } from "@/server/payroll/remittance-data";
import { loadCostTagNames } from "@/server/revenue/cost-split-data";
import { loadLabourCost } from "@/server/revenue/labour-cost";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { ACCOUNTANT_PACK_MAKERS, PAYMENT_READERS } from "./access";
import { packCreditNote } from "./accountant-pack-files";
import type {
  AccountantPackInput,
  PackAllocation,
  PackCostSplit,
  PackCreditNote,
  PackAllowance,
  PackInvoice,
  PackPayment,
  PackPayslip,
  PackReceipt,
  PackRemittance,
  PackRun,
} from "./accountant-pack-files";

/**
 * What the accountant pack reads for one calendar year (slice L2.12, decision 41), always with
 * the person's own client under RLS, never the secret key. Each part is read only when the
 * person's role reads it on screen and shows its area (CR.4), and payroll only with Payroll on;
 * otherwise it is left out and the README says so. Nothing here reads a personal number, an
 * account number, a phone, an email, an address or a free-text reason.
 */

type Client = SupabaseClient<Database>;

export class AccountantPackReadError extends Error {
  override name = "AccountantPackReadError";
  constructor(what: string, code: string | undefined) {
    super(`Could not read ${what} (${code ?? "unknown"})`);
  }
}

const ID_CHUNK = 200;
/** Runs per remittance read (money review L1). */
const REMITTANCE_RUN_CHUNK = 20;

function chunks<T>(list: readonly T[], size: number = ID_CHUNK): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += size) out.push(list.slice(i, i + size));
  return out;
}

const k = (v: string | number) => toKobo(v);

/** Every row of a query, keyset by id (the API returns 1,000 at most). */
async function all<T extends { id: string }>(
  what: string,
  page: (
    after: string | null,
    limit: number,
  ) => PromiseLike<{
    data: T[] | null;
    error: { code: string } | null;
  }>,
): Promise<T[]> {
  const { data, error } = await readAllPages(page, (r) => r.id);
  if (error) throw new AccountantPackReadError(what, error.code);
  return data;
}

async function loadInvoices(
  supabase: Client,
  organisationId: string,
  year: string,
  today: string,
  clients: ReadonlyMap<string, string>,
): Promise<{ rows: PackInvoice[]; numbers: Map<string, string> }> {
  const raw = await all("invoices", (after, limit) => {
    let q = supabase
      .from("invoices")
      .select(
        "id, number, issue_date, due_date, client_id, contract_reference, period_from, period_to, subtotal_kobo::text, vat_rate_bps, vat_kobo::text, total_kobo::text, expected_wht_kobo::text, deposit_paid_on",
      )
      .eq("organisation_id", organisationId)
      .eq("lifecycle", "posted")
      .gte("issue_date", `${year}-01-01`)
      .lte("issue_date", `${year}-12-31`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  const balances = new Map(
    (
      await loadInvoiceBalances(supabase, organisationId, {
        today,
        invoiceIds: raw.map((r) => r.id),
      })
    ).map((b) => [b.invoiceId, b]),
  );
  const numbers = new Map(raw.map((r) => [r.id, r.number ?? ""]));
  const rows = raw.map((r): PackInvoice => {
    const b = balances.get(r.id);
    return {
      number: r.number ?? "",
      issueDate: r.issue_date ?? "",
      dueDate: r.due_date ?? "",
      clientName: clients.get(r.client_id) ?? "",
      contractReference: r.contract_reference ?? "",
      periodFrom: r.period_from,
      periodTo: r.period_to,
      subtotalKobo: k(r.subtotal_kobo),
      vatRateBps: r.vat_rate_bps,
      vatKobo: k(r.vat_kobo),
      totalKobo: k(r.total_kobo),
      expectedWhtKobo: k(r.expected_wht_kobo),
      paidKobo: b?.paidKobo ?? 0n,
      whtRecordedKobo: b?.whtRecordedKobo ?? 0n,
      vatWithheldKobo: b?.vatWithheldKobo ?? 0n,
      creditedKobo: b?.creditedKobo ?? 0n,
      releasedKobo: b?.releasedKobo ?? 0n,
      outstandingKobo: b?.outstandingKobo ?? k(r.total_kobo),
      // FP.5 (money review L1): a deposit received before its invoice, its date of payment.
      ...(r.deposit_paid_on ? { vatPointDate: r.deposit_paid_on } : {}),
    };
  });
  return { rows, numbers };
}

async function loadCreditNotes(
  supabase: Client,
  organisationId: string,
  year: string,
  clients: ReadonlyMap<string, string>,
  knownNumbers: ReadonlyMap<string, string>,
): Promise<PackCreditNote[]> {
  const raw = await all("credit notes", (after, limit) => {
    let q = supabase
      .from("credit_notes")
      .select(
        "id, number, issue_date, invoice_id, client_id, subtotal_kobo::text, vat_kobo::text, total_kobo::text",
      )
      .eq("organisation_id", organisationId)
      .gte("issue_date", `${year}-01-01`)
      .lte("issue_date", `${year}-12-31`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  // A credit note on an invoice from an earlier year: read that invoice's number too.
  const numbers = new Map(knownNumbers);
  const missing = [...new Set(raw.map((r) => r.invoice_id))].filter((id) => !numbers.has(id));
  for (const ids of chunks(missing)) {
    const { data, error } = await supabase
      .from("invoices")
      .select("id, number")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new AccountantPackReadError("invoice numbers", error.code);
    for (const i of data ?? []) numbers.set(i.id, i.number ?? "");
  }
  // The stored sign is kept (credit notes are negative); packCreditNote checks it (H1).
  return raw.map((r) => packCreditNote(r, numbers, clients));
}

async function loadMoneyIn(
  supabase: Client,
  organisationId: string,
  year: string,
  timeZone: string,
  clients: ReadonlyMap<string, string>,
): Promise<{ payments: PackPayment[]; allocations: PackAllocation[] }> {
  const payments = await all("payments", (after, limit) => {
    let q = supabase
      .from("payment_facts")
      .select("id, value_date, client_id, amount_kobo::text, confirmation, seen, method")
      .eq("organisation_id", organisationId)
      // An entry made by hand and reversed never came in (slice 13.8).
      .eq("reversed", false)
      .gte("value_date", `${year}-01-01`)
      .lte("value_date", `${year}-12-31`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit).overrideTypes<
      {
        id: string;
        value_date: string;
        client_id: string;
        amount_kobo: string;
        confirmation: string;
        seen: boolean;
        method: HandMethod | null;
      }[],
      { merge: false }
    >();
  });
  const valueDate = new Map(payments.map((p) => [p.id, p.value_date]));
  const unseen = new Set(payments.filter((p) => !p.seen).map((p) => p.id));
  type AllocationRow = {
    id: string;
    payment_id: string | null;
    client_id: string;
    source: string;
    created_at: string;
    amount_kobo: string;
    wht_kobo: string;
    vat_withheld_kobo: string;
    invoice_id: string;
  };
  const COLUMNS =
    "id, payment_id, client_id, invoice_id, source, created_at, amount_kobo::text, wht_kobo::text, vat_withheld_kobo::text";
  const rows: AllocationRow[] = [];
  for (const ids of chunks(payments.map((p) => p.id))) {
    rows.push(
      ...(await all<AllocationRow>("allocations", (after, limit) => {
        let q = supabase
          .from("payment_allocations")
          .select(COLUMNS)
          .eq("organisation_id", organisationId)
          .in("payment_id", ids);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      })),
    );
  }
  // Client credit applied (no payment of its own): dated by when it was applied, in the
  // company's time zone. The year's bounds are padded a day each side, then cut by the date.
  const credit = await all<AllocationRow>("credit allocations", (after, limit) => {
    let q = supabase
      .from("payment_allocations")
      .select(COLUMNS)
      .eq("organisation_id", organisationId)
      .is("payment_id", null)
      .gte("created_at", `${Number(year) - 1}-12-31T00:00:00Z`)
      .lt("created_at", `${Number(year) + 1}-01-02T00:00:00Z`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  // Each paid invoice's VAT and gross total, for VAT collected (AC.1; money review M3: decided
  // per allocation from what it settled and the VAT withheld on it).
  const invoiceOf = new Map<string, { vat: Kobo; total: Kobo }>();
  for (const ids of chunks([...new Set(rows.map((r) => r.invoice_id))])) {
    const { data, error } = await supabase
      .from("invoices")
      .select("id, vat_kobo::text, total_kobo::text")
      .eq("organisation_id", organisationId)
      .in("id", ids);
    if (error) throw new AccountantPackReadError("invoices paid", error.code);
    for (const i of data ?? []) {
      invoiceOf.set(i.id, {
        vat: k(i.vat_kobo),
        total: k(i.total_kobo),
      });
    }
  }
  const allocations: PackAllocation[] = [];
  for (const r of [...rows, ...credit]) {
    const inv = r.source === "payment" ? invoiceOf.get(r.invoice_id) : undefined;
    const date = r.payment_id
      ? (valueDate.get(r.payment_id) ?? "")
      : todayIn(timeZone, new Date(r.created_at));
    if (!date.startsWith(`${year}-`)) continue;
    allocations.push({
      date,
      clientName: clients.get(r.client_id) ?? "",
      fromPayment: r.source === "payment",
      ...(r.payment_id && unseen.has(r.payment_id) ? { byHand: true } : {}),
      amountKobo: k(r.amount_kobo),
      whtKobo: k(r.wht_kobo),
      vatWithheldKobo: k(r.vat_withheld_kobo),
      vatCollectedKobo: inv
        ? vatCollected({
            cashKobo: k(r.amount_kobo),
            whtKobo: k(r.wht_kobo),
            vatWithheldKobo: k(r.vat_withheld_kobo),
            invoiceVatKobo: inv.vat,
            invoiceTotalKobo: inv.total,
          })
        : 0n,
    });
  }
  return {
    payments: payments.map((p) => ({
      valueDate: p.value_date,
      clientName: clients.get(p.client_id) ?? "",
      amountKobo: k(p.amount_kobo),
      confirmation: p.confirmation === "auto" ? "auto" : "person",
      ...(!p.seen && p.method ? { byHand: p.method } : {}),
    })),
    allocations,
  };
}

async function loadReceipts(
  supabase: Client,
  organisationId: string,
  year: string,
  timeZone: string,
): Promise<PackReceipt[]> {
  const raw = await all("receipts", (after, limit) => {
    let q = supabase
      .from("receipts")
      .select(
        "id, number, issued_at, value_date, client_legal_name, amount_kobo::text, allocated_kobo::text, credit_kept_kobo::text",
      )
      .eq("organisation_id", organisationId)
      .gte("issued_at", `${Number(year) - 1}-12-31T00:00:00Z`)
      .lt("issued_at", `${Number(year) + 1}-01-02T00:00:00Z`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  const inYear = raw
    .map((r) => ({ ...r, issuedOn: todayIn(timeZone, new Date(r.issued_at)) }))
    .filter((r) => r.issuedOn.startsWith(`${year}-`));
  const cancelled = new Set<string>();
  for (const ids of chunks(inYear.map((r) => r.id))) {
    const { data, error } = await supabase
      .from("receipt_cancellations")
      .select("receipt_id")
      .eq("organisation_id", organisationId)
      .in("receipt_id", ids)
      .limit(ID_CHUNK);
    if (error) throw new AccountantPackReadError("receipt cancellations", error.code);
    for (const c of data ?? []) cancelled.add(c.receipt_id);
  }
  return inYear.map((r) => ({
    number: r.number,
    issuedOn: r.issuedOn,
    valueDate: r.value_date,
    clientName: r.client_legal_name,
    amountKobo: k(r.amount_kobo),
    allocatedKobo: k(r.allocated_kobo),
    creditKeptKobo: k(r.credit_kept_kobo),
    cancelled: cancelled.has(r.id),
  }));
}

async function loadPayroll(
  supabase: Client,
  organisationId: string,
  year: string,
  today: string,
): Promise<{
  runs: PackRun[];
  payslips: PackPayslip[];
  allowances: PackAllowance[];
  remittances: PackRemittance[];
}> {
  const runs = await all("payroll runs", (after, limit) => {
    let q = supabase
      .from("payroll_runs")
      .select(
        "id, kind, period_start, period_end, pay_date, worker_count, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, pension_employer_kobo::text, nhf_kobo::text, nsitf_kobo::text, itf_kobo::text, other_deductions_kobo::text, net_kobo::text, employer_cost_kobo::text",
      )
      .eq("organisation_id", organisationId)
      .eq("status", "released")
      .in("kind", ["regular", "off_cycle"])
      .is("discarded_at", null)
      .gte("pay_date", `${year}-01-01`)
      .lte("pay_date", `${year}-12-31`);
    if (after) q = q.gt("id", after);
    return q.order("id").limit(limit);
  });
  const runById = new Map(runs.map((r) => [r.id, r]));
  type SlipRow = {
    id: string;
    run_id: string;
    worker_id: string;
    sign: number;
    gross_kobo: string;
    paye_kobo: string;
    pension_employee_kobo: string;
    pension_employer_kobo: string;
    nhf_kobo: string;
    nsitf_kobo: string;
    itf_kobo: string;
    other_deductions_kobo: string;
    net_kobo: string;
    employer_cost_kobo: string;
  };
  const slips: SlipRow[] = [];
  for (const ids of chunks(runs.map((r) => r.id))) {
    slips.push(
      ...(await all<SlipRow>("payslips", (after, limit) => {
        let q = supabase
          .from("payslips")
          .select(
            "id, run_id, worker_id, sign, gross_kobo::text, paye_kobo::text, pension_employee_kobo::text, pension_employer_kobo::text, nhf_kobo::text, nsitf_kobo::text, itf_kobo::text, other_deductions_kobo::text, net_kobo::text, employer_cost_kobo::text",
          )
          .eq("organisation_id", organisationId)
          .in("run_id", ids);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      })),
    );
  }
  const names = new Map<string, { name: string; staffId: string }>();
  for (const ids of chunks([...new Set(slips.map((s) => s.worker_id))])) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new AccountantPackReadError("workers", error.code);
    for (const w of data ?? []) {
      names.set(w.id, { name: `${w.first_name} ${w.last_name}`.trim(), staffId: w.staff_id });
    }
  }
  const allowances = await loadAllowanceLines(supabase, organisationId, slips, runById, names);
  const kind = (v: string): "regular" | "off_cycle" =>
    v === "off_cycle" ? "off_cycle" : "regular";
  // Money review L1: the remittances of exactly the runs read above (released, paid in the
  // year), never "the latest 1,000 runs". 20 runs a call: each run has a row per authority (a
  // pension row per PFA, PAYE per state), and the reads inside are capped at 1,000 rows.
  const remittanceRuns: Awaited<ReturnType<typeof loadRemittances>> = [];
  for (const ids of chunks(
    runs.map((r) => r.id),
    REMITTANCE_RUN_CHUNK,
  )) {
    remittanceRuns.push(
      ...(await loadRemittances(supabase, organisationId, today, { runIds: ids })),
    );
  }
  const remittances: PackRemittance[] = remittanceRuns
    .filter((run) => run.status === "released" && run.payDate.startsWith(`${year}-`))
    .flatMap((run) =>
      run.remittances.map((r) => ({
        payDate: run.payDate,
        periodStart: run.periodStart,
        periodEnd: run.periodEnd,
        kind: r.kind,
        authorityName: r.authorityName,
        workerCount: r.workerCount,
        amountKobo: r.amountKobo,
        dueDate: r.dueDate,
        status: r.status,
        voided: r.runVoid !== null,
        paidOn: r.payment?.paidOn ?? null,
        paidAmountKobo: r.payment?.paidAmountKobo ?? null,
      })),
    );
  return {
    runs: runs.map((r) => ({
      payDate: r.pay_date,
      periodStart: r.period_start,
      periodEnd: r.period_end,
      kind: kind(r.kind),
      workerCount: r.worker_count,
      totals: {
        grossKobo: k(r.gross_kobo),
        payeKobo: k(r.paye_kobo),
        pensionEmployeeKobo: k(r.pension_employee_kobo),
        pensionEmployerKobo: k(r.pension_employer_kobo),
        nhfKobo: k(r.nhf_kobo),
        nsitfKobo: k(r.nsitf_kobo),
        itfKobo: k(r.itf_kobo),
        otherDeductionsKobo: k(r.other_deductions_kobo),
        netKobo: k(r.net_kobo),
        employerCostKobo: k(r.employer_cost_kobo),
      },
    })),
    payslips: slips.flatMap((s) => {
      const run = runById.get(s.run_id);
      if (!run) return [];
      const sign = BigInt(s.sign === -1 ? -1 : 1);
      const who = names.get(s.worker_id) ?? { name: "A former worker", staffId: "" };
      return [
        {
          payDate: run.pay_date,
          periodStart: run.period_start,
          periodEnd: run.period_end,
          runKind: kind(run.kind),
          workerName: who.name,
          staffId: who.staffId,
          grossKobo: sign * k(s.gross_kobo),
          payeKobo: sign * k(s.paye_kobo),
          pensionEmployeeKobo: sign * k(s.pension_employee_kobo),
          pensionEmployerKobo: sign * k(s.pension_employer_kobo),
          nhfKobo: sign * k(s.nhf_kobo),
          nsitfKobo: sign * k(s.nsitf_kobo),
          itfKobo: sign * k(s.itf_kobo),
          otherDeductionsKobo: sign * k(s.other_deductions_kobo),
          netKobo: sign * k(s.net_kobo),
          employerCostKobo: sign * k(s.employer_cost_kobo),
        },
      ];
    }),
    allowances,
    remittances,
  };
}

/**
 * Slice 3.11: the released cost of split people by month worked, from the labour cost lines. Null
 * (no file) when there is no split, so the pack is as it was.
 */
async function loadCostSplit(
  supabase: Client,
  organisationId: string,
  year: string,
): Promise<PackCostSplit[] | null> {
  const any = await supabase
    .from("worker_cost_splits")
    .select("id")
    .eq("organisation_id", organisationId)
    .limit(1);
  if (any.error) throw new AccountantPackReadError("cost splits", any.error.code);
  if ((any.data ?? []).length === 0) return null;
  const { lines } = await loadLabourCost(
    supabase,
    organisationId,
    { from: `${year}-01-01`, to: `${year}-12-31` },
    { actualOnly: true },
  );
  // One row per person, month and part (a month paid by two runs adds up).
  const parts = new Map<
    string,
    { month: string; workerId: string; tag: string; bps: number; kobo: bigint }
  >();
  for (const l of lines) {
    if (!l.costTag || l.splitBps === undefined) continue;
    const key = `${l.month}|${l.workerId}|${l.costTag}|${l.splitBps}`;
    const row = parts.get(key) ?? {
      month: l.month,
      workerId: l.workerId,
      tag: l.costTag,
      bps: l.splitBps,
      kobo: 0n,
    };
    row.kobo += l.costKobo;
    parts.set(key, row);
  }
  if (parts.size === 0) return null;
  const names = await loadCostTagNames(supabase, organisationId);
  const workers = new Map<string, { name: string; staffId: string }>();
  for (const ids of chunks([...new Set([...parts.values()].map((p) => p.workerId))])) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name, staff_id")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new AccountantPackReadError("workers", error.code);
    for (const w of data ?? []) {
      workers.set(w.id, { name: `${w.first_name} ${w.last_name}`.trim(), staffId: w.staff_id });
    }
  }
  return [...parts.values()].map((p) => {
    const [kind = "", id = ""] = p.tag.split("|");
    const who = workers.get(p.workerId) ?? { name: "A former worker", staffId: "" };
    return {
      month: p.month.slice(0, 7),
      workerName: who.name,
      staffId: who.staffId,
      kind: COST_SPLIT_KIND_LABELS[kind as CostSplitKind] ?? kind,
      name: kind === "overhead" ? "" : (names.get(id) ?? "Not found"),
      percent: formatBps(p.bps),
      amountKobo: p.kobo,
    };
  });
}

/**
 * Slice 3.6: the lines of named allowances on these payslips. A company that has named none reads
 * nothing more.
 */
async function loadAllowanceLines(
  supabase: Client,
  organisationId: string,
  slips: readonly { id: string; run_id: string; worker_id: string; sign: number }[],
  runById: ReadonlyMap<string, { pay_date: string; period_start: string; period_end: string }>,
  names: ReadonlyMap<string, { name: string; staffId: string }>,
): Promise<PackAllowance[]> {
  if (slips.length === 0) return [];
  const { data: items, error } = await supabase
    .from("pay_items")
    .select("name")
    .eq("organisation_id", organisationId);
  if (error) throw new AccountantPackReadError("allowances", error.code);
  if (!items?.length) return [];
  const lines: AllowanceLine[] = [];
  for (const ids of chunks([...new Set(slips.map((s) => s.run_id))], REMITTANCE_RUN_CHUNK)) {
    lines.push(
      ...(await all<AllowanceLine & { id: string }>("payslip lines", (after, limit) => {
        let q = supabase
          .from("payslip_lines")
          .select("id, payslip_id, code, label, amount_kobo::text")
          .eq("organisation_id", organisationId)
          .in("run_id", ids)
          .in("code", ["named_allowance", "leave_deduction", "leave_refund"]);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      })),
    );
  }
  return allowanceRows(
    items.map((i) => i.name),
    slips,
    lines,
    runById,
    names,
  );
}

export interface AllowanceLine {
  payslip_id: string;
  code: string;
  label: string;
  amount_kobo: string;
}

/**
 * What each payslip paid under each named allowance: its earning, less unpaid leave taken off it,
 * plus that leave's refund; a reversal's payslip counts against.
 */
export function allowanceRows(
  itemNames: readonly string[],
  slips: readonly { id: string; run_id: string; worker_id: string; sign: number }[],
  lines: readonly AllowanceLine[],
  runById: ReadonlyMap<string, { pay_date: string; period_start: string; period_end: string }>,
  names: ReadonlyMap<string, { name: string; staffId: string }>,
): PackAllowance[] {
  const byLower = new Map(itemNames.map((n) => [n.toLowerCase(), n]));
  const slipById = new Map(slips.map((s) => [s.id, s]));
  const sums = new Map<string, PackAllowance>();
  for (const line of lines) {
    const slip = slipById.get(line.payslip_id);
    const run = slip && runById.get(slip.run_id);
    if (!slip || !run) continue;
    // An earning is "<name>, <dates>"; unpaid leave taken off it, and its refund, end
    // ", <name in lower case>".
    const name =
      line.code === "named_allowance"
        ? line.label.slice(0, line.label.indexOf(","))
        : byLower.get(line.label.slice(line.label.lastIndexOf(", ") + 2).toLowerCase());
    if (!name) continue;
    const who = names.get(slip.worker_id) ?? { name: "A former worker", staffId: "" };
    const key = `${slip.id}|${name}`;
    const row = sums.get(key) ?? {
      payDate: run.pay_date,
      periodStart: run.period_start,
      periodEnd: run.period_end,
      workerName: who.name,
      staffId: who.staffId,
      allowance: name,
      amountKobo: 0n as PackAllowance["amountKobo"],
    };
    row.amountKobo = (row.amountKobo +
      BigInt(slip.sign === -1 ? -1 : 1) * k(line.amount_kobo)) as PackAllowance["amountKobo"];
    sums.set(key, row);
  }
  return [...sums.values()];
}

/** The pack's input for `year`, or null for a role that doesn't make it. */
export async function loadAccountantPack(
  ctx: { supabase: Client; organisationId: string; access: Access },
  year: string,
  now: Date = new Date(),
): Promise<AccountantPackInput | null> {
  const { supabase, organisationId, access } = ctx;
  if (!hasAnyPack(access, ACCOUNTANT_PACK_MAKERS)) return null;
  const { data: company, error } = await supabase
    .from("organisations")
    .select("name, legal_name, trading_name, timezone, payroll_enabled")
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new AccountantPackReadError("the company", error.code);
  if (!company) return null;
  const today = todayIn(company.timezone, now);
  const leftOut: string[] = [];

  const sales = hasAnyPack(access, INVOICE_READERS) && canSeeArea(access, "invoices");
  const credits = hasAnyPack(access, CREDIT_READERS) && canSeeArea(access, "collections");
  const moneyIn = hasAnyPack(access, PAYMENT_READERS) && canSeeArea(access, "collections");
  const receiptsOn = hasAnyPack(access, RECEIPT_READERS) && canSeeArea(access, "collections");
  const payrollOn =
    company.payroll_enabled && hasAnyPack(access, PAYROLL_READERS) && canSeeArea(access, "payroll");

  // Slice 12.0: one line for the whole part when the company has Clients and billing off.
  const noBilling = billingOff(access);
  if (noBilling) {
    leftOut.push(
      "Invoices, credit notes, payments, receipts and the VAT report: Clients and billing is switched off for the company.",
    );
  }
  if (!sales && !noBilling) {
    leftOut.push("Invoices and the VAT report: your role doesn't show Invoices.");
  }
  // One line per file set left out (security review L3: receipts on their own).
  if (!credits && !noBilling) {
    leftOut.push(
      "Credit notes (credit-notes.csv, and the credit-note and net columns of sales-by-month-and-client.csv) and the VAT report: your role doesn't read credit notes.",
    );
  }
  if (!moneyIn && !noBilling) {
    leftOut.push(
      "Payments (payments.csv, collections-by-month-and-client.csv) and the VAT report: your role doesn't read payments.",
    );
  }
  if (!receiptsOn && !noBilling)
    leftOut.push("Receipts (receipts.csv): your role doesn't read receipts.");
  if (!company.payroll_enabled) leftOut.push("Payroll: Payroll is off for the company.");
  else if (!payrollOn) leftOut.push("Payroll: your role doesn't show Payroll.");

  const clients =
    sales || credits || moneyIn
      ? await loadClientNames(supabase, organisationId)
      : new Map<string, string>();

  const invoices = sales
    ? await loadInvoices(supabase, organisationId, year, today, clients)
    : null;
  const creditNotes = credits
    ? await loadCreditNotes(supabase, organisationId, year, clients, invoices?.numbers ?? new Map())
    : null;
  const money = moneyIn
    ? await loadMoneyIn(supabase, organisationId, year, company.timezone, clients)
    : null;
  const receipts = receiptsOn
    ? await loadReceipts(supabase, organisationId, year, company.timezone)
    : null;
  const payroll = payrollOn ? await loadPayroll(supabase, organisationId, year, today) : null;

  return {
    companyName: company.trading_name || company.legal_name || company.name,
    year,
    madeOn: today,
    invoices: invoices?.rows ?? null,
    creditNotes,
    payments: money?.payments ?? null,
    allocations: money?.allocations ?? null,
    receipts,
    runs: payroll?.runs ?? null,
    payslips: payroll?.payslips ?? null,
    allowances: payroll?.allowances ?? null,
    remittances: payroll?.remittances ?? null,
    costSplit: payroll ? await loadCostSplit(supabase, organisationId, year) : null,
    leftOut,
  };
}
