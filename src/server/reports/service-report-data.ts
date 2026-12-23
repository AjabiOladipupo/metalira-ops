import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { addDays, todayIn } from "@/lib/dates";
import { toKobo } from "@/lib/money";
import {
  monthBounds,
  reportInvoiceFromBalance,
  type AssignedPostDay,
  type ReportDay,
  type ReportInvoice,
  type ReportPatrolSite,
  type ReportPayment,
  type ReportSite,
  type ReportWorker,
  type RequiredPostDay,
  type ServiceReportInput,
} from "@/lib/reports/service-report";
import { loadRequiredShifts } from "@/server/business/activation-data";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import { loadInvoiceBalances } from "@/server/business/collections/payments-data";
import { PATROL_SCORERS } from "@/server/workforce/patrol-schedules";
import { loadSiteRoundTotals } from "@/server/workforce/patrol-rounds-data";
import { TIMESHEET_READERS } from "@/server/workforce/timesheets";
import { readAllPages } from "@/server/supabase/read-all";
import type { HandMethod } from "@/lib/billing/hand-payments";
import type { Database } from "@/types/db";

import { PAYMENT_READERS, SERVICE_REPORT_MAKERS } from "./access";

/**
 * What the client service report reads (slice L2.12, decision 31), always with the person's own
 * client under RLS, never the secret key. Each part is read only when the person's role reads it
 * on screen, their role shows its area (CR.4) and its part of the app is on; otherwise the part
 * is left out and the report says why. Names are first and last name only; nothing here reads a
 * personal number, a phone, an email, a bank detail or a place.
 */

type Client = SupabaseClient<Database>;

export class ServiceReportReadError extends Error {
  override name = "ServiceReportReadError";
  constructor(what: string, code: string | undefined) {
    super(`Could not read ${what} (${code ?? "unknown"})`);
  }
}

export interface ServiceReportLoad {
  input: ServiceReportInput;
  logoPath: string | null;
}

const ID_CHUNK = 200;

function chunks<T>(list: readonly T[]): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < list.length; i += ID_CHUNK) out.push(list.slice(i, i + ID_CHUNK));
  return out;
}

async function loadCompany(supabase: Client, organisationId: string) {
  const { data, error } = await supabase
    .from("organisations")
    .select(
      "name, legal_name, trading_name, logo_path, timezone, shifts_enabled, people_enabled, payroll_enabled",
    )
    .eq("id", organisationId)
    .maybeSingle();
  if (error) throw new ServiceReportReadError("the company", error.code);
  return data;
}

async function loadAssigned(
  supabase: Client,
  organisationId: string,
  siteIds: readonly string[],
  from: string,
  to: string,
): Promise<AssignedPostDay[]> {
  const rows: {
    id: string;
    shift_id: string;
    site_id: string;
    shift_date: string;
    worker_id: string;
  }[] = [];
  for (const ids of chunks(siteIds)) {
    const { data, error } = await readAllPages(
      (after, limit) => {
        let q = supabase
          .from("shift_assignments")
          .select("id, shift_id, site_id, shift_date, worker_id")
          .eq("organisation_id", organisationId)
          .eq("status", "assigned")
          .in("site_id", ids)
          .gte("shift_date", from)
          .lte("shift_date", to);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    );
    if (error) throw new ServiceReportReadError("assignments", error.code);
    rows.push(...data);
  }
  const shiftIds = [...new Set(rows.map((r) => r.shift_id))];
  const postOf = new Map<string, string>();
  for (const ids of chunks(shiftIds)) {
    const { data, error } = await supabase
      .from("shifts")
      .select("id, post_id")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new ServiceReportReadError("shifts", error.code);
    for (const s of data ?? []) postOf.set(s.id, s.post_id);
  }
  return rows
    .filter((r) => postOf.has(r.shift_id))
    .map((r) => ({
      siteId: r.site_id,
      postId: postOf.get(r.shift_id)!,
      date: r.shift_date,
      workerId: r.worker_id,
    }));
}

async function loadDays(
  supabase: Client,
  organisationId: string,
  siteIds: readonly string[],
  from: string,
  to: string,
): Promise<ReportDay[]> {
  const out: ReportDay[] = [];
  for (const ids of chunks(siteIds)) {
    const { data, error } = await readAllPages(
      (after, limit) => {
        let q = supabase
          .from("timesheet_lines")
          .select("id, site_id, worker_id, work_date, shift_assignment_id, worked_minutes, status")
          .eq("organisation_id", organisationId)
          .in("site_id", ids)
          .gte("work_date", from)
          .lte("work_date", to);
        if (after) q = q.gt("id", after);
        return q.order("id").limit(limit);
      },
      (r) => r.id,
    );
    if (error) throw new ServiceReportReadError("timesheet days", error.code);
    for (const l of data) {
      if (!l.site_id) continue;
      out.push({
        siteId: l.site_id,
        workerId: l.worker_id,
        date: l.work_date,
        rostered: l.shift_assignment_id !== null,
        worked: l.worked_minutes > 0 && l.status !== "rejected",
      });
    }
  }
  return out;
}

async function loadWorkerNames(
  supabase: Client,
  organisationId: string,
  ids: readonly string[],
): Promise<Map<string, ReportWorker>> {
  const out = new Map<string, ReportWorker>();
  for (const chunk of chunks([...new Set(ids)])) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, first_name, last_name")
      .eq("organisation_id", organisationId)
      .in("id", chunk)
      .limit(ID_CHUNK);
    if (error) throw new ServiceReportReadError("workers", error.code);
    for (const w of data ?? []) out.set(w.id, { firstName: w.first_name, lastName: w.last_name });
  }
  return out;
}

async function loadInvoices(
  supabase: Client,
  organisationId: string,
  clientId: string,
  from: string,
  to: string,
  today: string,
): Promise<ReportInvoice[]> {
  const balances = (
    await loadInvoiceBalances(supabase, organisationId, { today, clientId })
  ).filter((b) => b.issueDate >= from && b.issueDate <= to);
  if (balances.length === 0) return [];
  const periods = new Map<string, { from: string; to: string }>();
  for (const ids of chunks(balances.map((b) => b.invoiceId))) {
    const { data, error } = await supabase
      .from("invoices")
      .select("id, period_from, period_to")
      .eq("organisation_id", organisationId)
      .in("id", ids)
      .limit(ID_CHUNK);
    if (error) throw new ServiceReportReadError("invoices", error.code);
    for (const i of data ?? []) periods.set(i.id, { from: i.period_from, to: i.period_to });
  }
  // Money re-review M1: Paid includes WHT and VAT withheld, and Returned as credit is shown, so
  // Total − Paid − Credited + Returned = Outstanding as invoice_balances has it.
  return balances.map((b) => reportInvoiceFromBalance(b, periods.get(b.invoiceId)));
}

async function loadPayments(
  supabase: Client,
  organisationId: string,
  clientId: string,
  from: string,
  to: string,
): Promise<ReportPayment[]> {
  const { data, error } = await readAllPages(
    (after, limit) => {
      let q = supabase
        .from("payment_facts")
        .select("id, value_date, amount_kobo::text, seen, method")
        .eq("organisation_id", organisationId)
        // An entry made by hand and reversed never came in (slice 13.8).
        .eq("reversed", false)
        .eq("client_id", clientId)
        .gte("value_date", from)
        .lte("value_date", to);
      if (after) q = q.gt("id", after);
      return q.order("id").limit(limit).overrideTypes<
        {
          id: string;
          value_date: string;
          amount_kobo: string;
          seen: boolean;
          method: HandMethod | null;
        }[],
        { merge: false }
      >();
    },
    (r) => r.id,
  );
  if (error) throw new ServiceReportReadError("payments", error.code);
  return data.map((p) => ({
    valueDate: p.value_date,
    amountKobo: toKobo(p.amount_kobo),
    ...(!p.seen && p.method ? { byHand: p.method } : {}),
  }));
}

/**
 * The report's input for one client and month, or null when the client isn't one the person can
 * read in this company (the route answers "not found").
 */
export async function loadServiceReport(
  ctx: { supabase: Client; organisationId: string; access: Access },
  clientId: string,
  month: string,
  now: Date = new Date(),
): Promise<ServiceReportLoad | null> {
  const { supabase, organisationId, access } = ctx;
  if (!hasAnyPack(access, SERVICE_REPORT_MAKERS)) return null;
  const { from, to } = monthBounds(month);

  const [company, client] = await Promise.all([
    loadCompany(supabase, organisationId),
    supabase
      .from("clients")
      .select("id, name")
      .eq("organisation_id", organisationId)
      .eq("id", clientId)
      .maybeSingle(),
  ]);
  if (client.error) throw new ServiceReportReadError("the client", client.error.code);
  if (!company || !client.data) return null;

  const today = todayIn(company.timezone, now);
  const through = addDays(today, -1);

  const { data: siteRows, error: siteError } = await supabase
    .from("sites")
    .select("id, name, is_placeholder")
    .eq("organisation_id", organisationId)
    .eq("client_id", clientId)
    .eq("kind", "client")
    .order("name")
    .limit(1000);
  if (siteError) throw new ServiceReportReadError("sites", siteError.code);
  // FP.2's hidden "No fixed site" placeholder reads as such on the report.
  const sites: ReportSite[] = (siteRows ?? []).map((s) => ({
    id: s.id,
    name: s.is_placeholder ? "No fixed site" : s.name,
  }));
  const siteIds = sites.map((s) => s.id);
  const notes: string[] = [];

  const sees = (area: Parameters<typeof canSeeArea>[1]) => canSeeArea(access, area);

  // Coverage: the roster against the contracts' requirements (Shifts).
  let required: RequiredPostDay[] | null = null;
  let assigned: AssignedPostDay[] | null = null;
  if (!company.shifts_enabled) {
    notes.push("Shift coverage and attendance are left out: Shifts is off for the company.");
  } else if (!sees("roster")) {
    notes.push("Shift coverage is left out: your role doesn't show the Rota.");
  } else if (siteIds.length > 0) {
    const ids = new Set(siteIds);
    required = (await loadRequiredShifts(supabase, organisationId, from, to))
      .filter((r) => r.contractId !== null && ids.has(r.siteId))
      .map((r) => ({
        siteId: r.siteId,
        postId: r.postId,
        date: r.date,
        requiredCount: r.requiredCount,
      }));
    assigned = await loadAssigned(supabase, organisationId, siteIds, from, to);
  } else {
    required = [];
    assigned = [];
  }

  // Attendance and staff: timesheet days (People), for roles that read every day.
  let days: ReportDay[] | null = null;
  let workers = new Map<string, ReportWorker>();
  if (!company.shifts_enabled) {
    // Said above.
  } else if (!company.people_enabled) {
    notes.push("Attendance is left out: People is off for the company.");
  } else if (!hasAnyPack(access, TIMESHEET_READERS) || !sees("timesheets")) {
    notes.push("Attendance is left out: your role doesn't show Timesheets.");
  } else {
    days = siteIds.length > 0 ? await loadDays(supabase, organisationId, siteIds, from, to) : [];
    workers = await loadWorkerNames(
      supabase,
      organisationId,
      days.filter((d) => d.worked && d.date <= through).map((d) => d.workerId),
    );
  }

  // Patrol rounds (L2.11).
  let patrols: ReportPatrolSite[] | null = null;
  if (company.shifts_enabled && hasAnyPack(access, PATROL_SCORERS) && sees("attendance")) {
    patrols = await loadSiteRoundTotals(supabase, organisationId, siteIds, from, to, now);
  }

  // Invoices issued in the month (Invoices).
  let invoices: ReportInvoice[] | null = null;
  if (hasAnyPack(access, INVOICE_READERS) && sees("invoices")) {
    invoices = await loadInvoices(supabase, organisationId, clientId, from, to, today);
  } else {
    notes.push("Invoices are left out: your role doesn't show Invoices.");
  }

  // Payments received in the month (Collections): owner and Finance read payments.
  let payments: ReportPayment[] | null = null;
  if (hasAnyPack(access, PAYMENT_READERS) && sees("collections")) {
    payments = await loadPayments(supabase, organisationId, clientId, from, to);
  } else {
    notes.push("Payments received are left out: they show when the owner makes the report.");
  }

  notes.push("Incidents shared with the client will be added when the incident log is live.");

  return {
    logoPath: company.logo_path,
    input: {
      companyName: company.trading_name || company.legal_name || company.name,
      clientName: client.data.name,
      month,
      through,
      madeOn: today,
      sites,
      required,
      assigned,
      days,
      workers,
      patrols,
      invoices,
      payments,
      notes,
    },
  };
}
