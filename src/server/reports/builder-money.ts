import "server-only";

import { billingOff } from "@/lib/access";
import { byHandNote } from "@/lib/billing/hand-payments";
import { toKobo } from "@/lib/money";
import { expenseCategoryLabel, EXPENSE_GROUPS, EXPENSE_STATUS_TEXT } from "@/lib/expenses";
import { howCounted, monthOfRun, AMOUNTS } from "@/lib/payroll/dashboard";
import { OFF_CYCLE_REASONS } from "@/lib/payroll/run-format";
import type { ReportValue } from "@/lib/reports/builder";
import { COST_TAG_LABELS, MAX_COST_MONTHS, costLines, monthsBetween } from "@/lib/revenue/costs";
import { loadInvoiceBalances } from "@/server/business/collections/payments-data";
import {
  invoiceStatus,
  listInvoices,
  type InvoiceFilter,
} from "@/server/business/invoicing/invoices-data";
import { MutationError } from "@/server/identity/mutate";
import { slipsEqualRun, slipsOf } from "@/server/payroll/dashboard-data";
import { listAllRuns } from "@/server/payroll/run-data";
import { loadExpenseClaims } from "@/server/people/expenses";
import { loadCostNames } from "@/server/revenue/cost-dashboard";
import { loadCostCategories, loadCostEntries } from "@/server/revenue/costs";
import { readAllPages } from "@/server/supabase/read-all";

import type { ReportViewer } from "./builder-data";

/**
 * The rows of the money reports (slice 4.4b). Each is read with the person's own client through the
 * reader its screen uses, so row-level security and the figures are the screen's own. No sum, tax or
 * pay rule is worked out here: amounts are the stored kobo (`bigint`).
 */

type Row = Record<string, ReportValue>;
type Dates = { from: string; to: string };
/** A person's cells, or null when the filters leave them out. */
type PersonCells = (workerId: string) => Row | null;

/** The most claims one request returns. */
const CLAIMS_PAGE = 100;

export async function claimRows(
  viewer: ReportViewer,
  status: string,
  dates: Dates,
  person: PersonCells,
): Promise<Row[]> {
  const rows: Row[] = [];
  // The claims page's three lists, read in full. A claim that moves between them while they are read
  // is counted once.
  const seen = new Set<string>();
  for (const [group] of EXPENSE_GROUPS) {
    let total: number | null = null;
    for (let page = 1; ; page += 1) {
      const list = await loadExpenseClaims(viewer.supabase, viewer.organisationId, {
        group,
        page,
        size: CLAIMS_PAGE,
      });
      // Pages are counted from the start of the list, so a change between them could skip a claim.
      total ??= list.total;
      if (list.total !== total) {
        throw new MutationError("invalid", "Claims changed while the report was read. Try again.");
      }
      for (const c of list.rows) {
        if (seen.has(c.id) || c.spentOn < dates.from || c.spentOn > dates.to) continue;
        seen.add(c.id);
        if (status && c.status !== status) continue;
        const cells = person(c.workerId);
        if (!cells) continue;
        rows.push({
          ...cells,
          date: c.spentOn,
          month: c.spentOn.slice(0, 7),
          spent_for: expenseCategoryLabel(c.category),
          claim_status: EXPENSE_STATUS_TEXT[c.status],
          pay_date: c.pay?.payDate ?? "",
          amount: toKobo(c.amountKobo),
        });
      }
      if (page * CLAIMS_PAGE >= list.total) break;
    }
  }
  return rows;
}

export async function costRows(viewer: ReportViewer, dates: Dates): Promise<Row[]> {
  const { supabase, organisationId, say } = viewer;
  const from = `${dates.from.slice(0, 7)}-01`;
  const to = `${dates.to.slice(0, 7)}-01`;
  if (monthsBetween(from, to) > MAX_COST_MONTHS) {
    throw new MutationError("invalid", `Choose ${MAX_COST_MONTHS} months or fewer.`);
  }
  const [entries, categories, names] = await Promise.all([
    loadCostEntries(supabase, organisationId, from, to),
    loadCostCategories(supabase, organisationId),
    loadCostNames(supabase, organisationId),
  ]);
  const category = new Map(categories.map((c) => [c.id, c.name]));
  const nameOf = (kind: keyof typeof COST_TAG_LABELS, id: string | null): string => {
    if (kind === "overhead" || id === null) return "";
    const found =
      kind === "site"
        ? names.sites.get(id)?.name
        : kind === "client"
          ? names.clients.get(id)
          : kind === "contract"
            ? names.contracts.get(id)?.name
            : names.workers.get(id)?.name;
    const kept = billingOff(viewer.access) && (kind === "client" || kind === "contract");
    return found ?? (kept ? "Kept from before" : "Not found");
  };
  return costLines(entries, from, to).map((l) => ({
    month: l.month.slice(0, 7),
    cost_category: category.get(l.categoryId) ?? "Not found",
    cost_for: l.tagKind === "site" ? say("{Site}") : COST_TAG_LABELS[l.tagKind],
    cost_name: nameOf(l.tagKind, l.tagId),
    rebillable: l.rebillable ? "Yes" : "No",
    amount: l.amountKobo,
  }));
}

export async function invoiceRows(
  viewer: ReportViewer,
  status: string,
  dates: Dates,
): Promise<Row[]> {
  const { supabase, organisationId, today } = viewer;
  const balances = await loadInvoiceBalances(supabase, organisationId, { today });
  const list = await listInvoices(supabase, organisationId, {
    filter: (status || "posted") as InvoiceFilter,
    today,
    issued: dates,
    balances,
  });
  const byId = new Map(balances.map((b) => [b.invoiceId, b]));
  return list
    .filter((r) => r.lifecycle === "posted")
    .map((r) => {
      const b = byId.get(r.id);
      return {
        number: r.number ?? "",
        client: r.clientName,
        contract: r.contractReference,
        issue_date: r.issueDate ?? "",
        due_date: r.dueDate ?? "",
        month: (r.issueDate ?? "").slice(0, 7),
        invoice_status: invoiceStatus(r, today),
        total: r.totalKobo,
        paid: b?.paidKobo ?? 0n,
        wht: b?.whtRecordedKobo ?? 0n,
        vat_withheld: b?.vatWithheldKobo ?? 0n,
        credited: b?.creditedKobo ?? 0n,
        released: b?.releasedKobo ?? 0n,
        by_hand: (b ? byHandNote(b.byHand) : null) ?? "",
        outstanding: r.outstandingKobo,
      };
    });
}

/** Each worker's expenses repaid on a run's payslips: part of take-home, not of gross pay. */
async function expensesRepaid(viewer: ReportViewer, runId: string): Promise<Map<string, bigint>> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = viewer.supabase
        .from("payslips")
        .select("id, worker_id, expenses_kobo::text")
        .eq("organisation_id", viewer.organisationId)
        .eq("run_id", runId)
        .gt("expenses_kobo", 0);
      if (after !== null) q = q.gt("id", after);
      return q.order("id").limit(limit);
    },
    (r) => r.id,
  );
  if (error) throw new Error(`Could not read payslips (${error.code})`);
  return new Map(data.map((r) => [r.worker_id, toKobo(r.expenses_kobo)]));
}

/** Released payslips only, run by run, each run checked against its own totals as Pay staff does. */
export async function payRows(
  viewer: ReportViewer,
  dates: Dates,
  person: PersonCells,
): Promise<Row[]> {
  const { supabase, organisationId } = viewer;
  const from = `${dates.from.slice(0, 7)}-01`;
  const to = `${dates.to.slice(0, 7)}-01`;
  const runs = (await listAllRuns(supabase, organisationId)).filter((r) => {
    const month = monthOfRun(r);
    return howCounted(r) === "final" && month >= from && month <= to;
  });
  const rows: Row[] = [];
  for (const run of runs) {
    const slips = await slipsOf(supabase, organisationId, run.id);
    if (!slipsEqualRun(run, slips)) {
      throw new MutationError(
        "invalid",
        "A run's payslips don't add up to it, so these figures aren't shown.",
      );
    }
    const repaid = await expensesRepaid(viewer, run.id);
    for (const slip of slips) {
      const cells = person(slip.workerId);
      if (!cells) continue;
      const amounts = Object.fromEntries(
        AMOUNTS.map((a) => [a.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`), slip.amounts[a]]),
      );
      rows.push({
        ...cells,
        ...amounts,
        expenses_repaid: repaid.get(slip.workerId) ?? 0n,
        month: monthOfRun(run).slice(0, 7),
        pay_date: run.payDate,
        run: run.offCycleReason ? OFF_CYCLE_REASONS[run.offCycleReason].label : "Monthly",
      });
    }
  }
  return rows;
}
