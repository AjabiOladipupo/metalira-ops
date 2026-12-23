import { addDays, firstOfNextMonth } from "@/lib/dates";
import type { HandMethod } from "@/lib/billing/hand-payments";
import type { Kobo } from "@/lib/money";
import type { RoundCounts } from "@/lib/patrols/rounds";

/**
 * The monthly service report for one client (Lira decision 31, slice L2.12): pure assembly of
 * what the server read under the person's own RLS into the figures the PDF prints. Pure, so
 * tests/unit/reports checks every count and total.
 *
 * - Coverage: person-shifts the client's contracts require at each site in the month, how many
 *   were rostered (a post-day counts up to its requirement, as the roster's own totals do) and how
 *   many stayed open.
 * - Attendance: rostered shifts up to the day before the report is made (or the month's end),
 *   and how many were worked (a timesheet day with worked time that isn't rejected). The rate is
 *   worked ÷ rostered, to one decimal, rounded half up in whole numbers.
 * - Staff: who worked at each site, first and last name in full (owner's answer 6, 3 Dec 2026),
 *   with the shifts they worked. No staff ID, no personal numbers, no contact details, no place.
 * - Patrol rounds (L2.11's scorer), invoices issued in the month and payments received in the
 *   month, each only when the person's role reads them; a section left out says why.
 * - Incidents shared with the client wait for L2.17.
 */

export const MONTH_PATTERN = /^\d{4}-(0[1-9]|1[0-2])$/;

const MONTH_NAMES = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
] as const;

/** "2026-11" → first and last day. */
export function monthBounds(month: string): { from: string; to: string } {
  if (!MONTH_PATTERN.test(month)) throw new RangeError(`Not a month: ${month}`);
  const from = `${month}-01`;
  return { from, to: addDays(firstOfNextMonth(from), -1) };
}

/** "November 2026". */
export function monthLabel(month: string): string {
  const [y, m] = month.split("-");
  return `${MONTH_NAMES[Number(m) - 1] ?? m} ${y}`;
}

/** The month before the one `today` is in ("2026-12-04" → "2026-11"). */
export function previousMonth(today: string): string {
  return addDays(`${today.slice(0, 7)}-01`, -1).slice(0, 7);
}

/**
 * `num ÷ den` as a percentage with one decimal ("96.5%"), rounded half up in whole numbers; null
 * when there is nothing to divide by.
 */
export function percentText(num: number, den: number): string | null {
  if (den <= 0) return null;
  const tenths = Math.floor((num * 2000 + den) / (2 * den));
  return `${Math.floor(tenths / 10)}.${tenths % 10}%`;
}

export interface ReportSite {
  id: string;
  name: string;
}

export interface RequiredPostDay {
  siteId: string;
  postId: string;
  date: string;
  requiredCount: number;
}

export interface AssignedPostDay {
  siteId: string;
  postId: string;
  date: string;
  workerId: string;
}

export interface ReportDay {
  siteId: string;
  workerId: string;
  date: string;
  /** On a rostered shift (a timesheet day with a shift assignment). */
  rostered: boolean;
  /** Worked: worked time recorded and the day not rejected. */
  worked: boolean;
}

export interface ReportWorker {
  firstName: string;
  lastName: string;
}

export interface ReportPatrolSite {
  siteId: string;
  /** The rule in words ("Every 2 hours, 22:00 to 06:00"). */
  rule: string;
  nights: number;
  counts: RoundCounts;
}

export interface ReportInvoice {
  number: string;
  issueDate: string;
  periodFrom: string;
  periodTo: string;
  totalKobo: Kobo;
  /**
   * What the client settled: cash and applied credit, WHT recorded and VAT withheld
   * (`invoice_balances` paid_kobo + wht_recorded_kobo + vat_withheld_kobo).
   */
  paidKobo: Kobo;
  /** Credit notes against it, as a positive amount (`invoice_balances.credited_kobo`). */
  creditedKobo: Kobo;
  /**
   * What credit notes gave back beyond what was still owed (WHT and VAT withheld kept, and
   * client credit): `invoice_balances.released_kobo`, positive.
   */
  releasedKobo: Kobo;
  /** total − paid − credited + released, as `invoice_balances.outstanding_kobo` works it out. */
  outstandingKobo: Kobo;
}

/** The `invoice_balances` figures one report row is made from (`InvoiceBalance`'s fields). */
export interface ReportInvoiceBalance {
  number: string;
  issueDate: string;
  totalKobo: Kobo;
  paidKobo: Kobo;
  whtRecordedKobo: Kobo;
  vatWithheldKobo: Kobo;
  creditedKobo: Kobo;
  releasedKobo: Kobo;
  outstandingKobo: Kobo;
}

/**
 * One report row from an invoice's balance (money re-review M1). invoice_balances works out
 * outstanding = total − paid − WHT − VAT withheld − credited + released, so Paid here is
 * paid + WHT recorded + VAT withheld and the row reads Total − Paid − Credited + Returned as
 * credit = Outstanding.
 */
export function reportInvoiceFromBalance(
  b: ReportInvoiceBalance,
  period: { from: string; to: string } | undefined,
): ReportInvoice {
  return {
    number: b.number,
    issueDate: b.issueDate,
    periodFrom: period?.from ?? "",
    periodTo: period?.to ?? "",
    totalKobo: b.totalKobo,
    paidKobo: b.paidKobo + b.whtRecordedKobo + b.vatWithheldKobo,
    creditedKobo: b.creditedKobo,
    releasedKobo: b.releasedKobo,
    outstandingKobo: b.outstandingKobo,
  };
}

export interface ReportPayment {
  valueDate: string;
  amountKobo: Kobo;
  /** Slice 13.8: recorded by hand, not on a bank statement yet. */
  byHand?: HandMethod;
}

export interface ServiceReportInput {
  companyName: string;
  clientName: string;
  month: string;
  /** The last day attendance counts (the day before the report is made, or the month's end). */
  through: string;
  madeOn: string;
  sites: readonly ReportSite[];
  required: readonly RequiredPostDay[] | null;
  assigned: readonly AssignedPostDay[] | null;
  days: readonly ReportDay[] | null;
  workers: ReadonlyMap<string, ReportWorker>;
  patrols: readonly ReportPatrolSite[] | null;
  invoices: readonly ReportInvoice[] | null;
  payments: readonly ReportPayment[] | null;
  /** Sections left out and why, in plain words, printed at the end. */
  notes: readonly string[];
}

export interface CoverageRow {
  site: string;
  required: number;
  covered: number;
  open: number;
}

export interface AttendanceRow {
  site: string;
  rostered: number;
  worked: number;
  rate: string | null;
}

export interface StaffRow {
  name: string;
  shifts: number;
}

export interface PatrolRow {
  site: string;
  rule: string;
  nights: number;
  done: number;
  part: number;
  missed: number;
  rate: string | null;
}

export interface ServiceReport {
  companyName: string;
  clientName: string;
  month: string;
  monthLabel: string;
  from: string;
  to: string;
  through: string;
  madeOn: string;
  coverage: { rows: CoverageRow[]; totals: Omit<CoverageRow, "site"> } | null;
  attendance: { rows: AttendanceRow[]; totals: Omit<AttendanceRow, "site"> } | null;
  staff: { site: string; people: StaffRow[] }[] | null;
  patrols: { rows: PatrolRow[]; totals: Omit<PatrolRow, "site" | "rule" | "nights"> } | null;
  invoices: {
    rows: ReportInvoice[];
    totalKobo: Kobo;
    paidKobo: Kobo;
    creditedKobo: Kobo;
    releasedKobo: Kobo;
    outstandingKobo: Kobo;
  } | null;
  /** `totalKobo` is what the bank shows; `byHandKobo` what was recorded and it doesn't show yet (13.8). */
  payments: { rows: ReportPayment[]; totalKobo: Kobo; byHandKobo: Kobo } | null;
  notes: string[];
}

function byName<T extends { site: string }>(a: T, b: T): number {
  return a.site.localeCompare(b.site, "en");
}

export function coverageRows(
  sites: readonly ReportSite[],
  required: readonly RequiredPostDay[],
  assigned: readonly AssignedPostDay[],
): CoverageRow[] {
  const siteIds = new Set(sites.map((s) => s.id));
  const assignedCount = new Map<string, number>();
  for (const a of assigned) {
    if (!siteIds.has(a.siteId)) continue;
    const key = `${a.postId}|${a.date}`;
    assignedCount.set(key, (assignedCount.get(key) ?? 0) + 1);
  }
  // Several requirement rows of a post on a day (two shifts) add up before covering.
  const requiredCount = new Map<string, { siteId: string; count: number }>();
  for (const r of required) {
    if (!siteIds.has(r.siteId)) continue;
    const key = `${r.postId}|${r.date}`;
    const cur = requiredCount.get(key) ?? { siteId: r.siteId, count: 0 };
    cur.count += r.requiredCount;
    requiredCount.set(key, cur);
  }
  const perSite = new Map<string, { required: number; covered: number }>();
  for (const [key, { siteId, count }] of requiredCount) {
    const covered = Math.min(assignedCount.get(key) ?? 0, count);
    const cur = perSite.get(siteId) ?? { required: 0, covered: 0 };
    cur.required += count;
    cur.covered += covered;
    perSite.set(siteId, cur);
  }
  return sites
    .filter((s) => perSite.has(s.id))
    .map((s) => {
      const c = perSite.get(s.id)!;
      return {
        site: s.name,
        required: c.required,
        covered: c.covered,
        open: c.required - c.covered,
      };
    })
    .sort(byName);
}

export function attendanceRows(
  sites: readonly ReportSite[],
  days: readonly ReportDay[],
  through: string,
): AttendanceRow[] {
  const perSite = new Map<string, { rostered: number; worked: number }>();
  for (const d of days) {
    if (!d.rostered || d.date > through) continue;
    const cur = perSite.get(d.siteId) ?? { rostered: 0, worked: 0 };
    cur.rostered += 1;
    if (d.worked) cur.worked += 1;
    perSite.set(d.siteId, cur);
  }
  return sites
    .filter((s) => perSite.has(s.id))
    .map((s) => {
      const c = perSite.get(s.id)!;
      return { site: s.name, ...c, rate: percentText(c.worked, c.rostered) };
    })
    .sort(byName);
}

export function staffBySite(
  sites: readonly ReportSite[],
  days: readonly ReportDay[],
  workers: ReadonlyMap<string, ReportWorker>,
  through: string,
): { site: string; people: StaffRow[] }[] {
  const perSite = new Map<string, Map<string, number>>();
  for (const d of days) {
    if (!d.worked || d.date > through) continue;
    const counts = perSite.get(d.siteId) ?? new Map<string, number>();
    counts.set(d.workerId, (counts.get(d.workerId) ?? 0) + 1);
    perSite.set(d.siteId, counts);
  }
  return sites
    .filter((s) => perSite.has(s.id))
    .map((s) => ({
      site: s.name,
      people: [...perSite.get(s.id)!]
        .map(([id, shifts]) => {
          const w = workers.get(id);
          return { name: w ? `${w.firstName} ${w.lastName}`.trim() : "A former worker", shifts };
        })
        .sort((a, b) => a.name.localeCompare(b.name, "en")),
    }))
    .sort(byName);
}

export function patrolRows(
  sites: readonly ReportSite[],
  patrols: readonly ReportPatrolSite[],
): PatrolRow[] {
  const names = new Map(sites.map((s) => [s.id, s.name]));
  return patrols
    .filter((p) => names.has(p.siteId))
    .map((p) => {
      const judged = p.counts.done + p.counts.part + p.counts.missed;
      return {
        site: names.get(p.siteId)!,
        rule: p.rule,
        nights: p.nights,
        done: p.counts.done,
        part: p.counts.part,
        missed: p.counts.missed,
        rate: percentText(p.counts.done, judged),
      };
    })
    .sort(byName);
}

function sum<T>(rows: readonly T[], pick: (row: T) => number): number {
  return rows.reduce((n, r) => n + pick(r), 0);
}

function sumKobo<T>(rows: readonly T[], pick: (row: T) => Kobo): Kobo {
  return rows.reduce((n, r) => n + pick(r), 0n);
}

export function buildServiceReport(input: ServiceReportInput): ServiceReport {
  const { from, to } = monthBounds(input.month);
  const through = input.through < to ? input.through : to;

  let coverage: ServiceReport["coverage"] = null;
  if (input.required && input.assigned) {
    const rows = coverageRows(input.sites, input.required, input.assigned);
    coverage = {
      rows,
      totals: {
        required: sum(rows, (r) => r.required),
        covered: sum(rows, (r) => r.covered),
        open: sum(rows, (r) => r.open),
      },
    };
  }

  let attendance: ServiceReport["attendance"] = null;
  let staff: ServiceReport["staff"] = null;
  if (input.days) {
    const rows = attendanceRows(input.sites, input.days, through);
    const rostered = sum(rows, (r) => r.rostered);
    const worked = sum(rows, (r) => r.worked);
    attendance = { rows, totals: { rostered, worked, rate: percentText(worked, rostered) } };
    staff = staffBySite(input.sites, input.days, input.workers, through);
  }

  let patrols: ServiceReport["patrols"] = null;
  if (input.patrols) {
    const rows = patrolRows(input.sites, input.patrols);
    const done = sum(rows, (r) => r.done);
    const part = sum(rows, (r) => r.part);
    const missed = sum(rows, (r) => r.missed);
    patrols = {
      rows,
      totals: { done, part, missed, rate: percentText(done, done + part + missed) },
    };
  }

  const invoices = input.invoices
    ? {
        rows: [...input.invoices].sort(
          (a, b) => a.issueDate.localeCompare(b.issueDate) || a.number.localeCompare(b.number),
        ),
        totalKobo: sumKobo(input.invoices, (r) => r.totalKobo),
        paidKobo: sumKobo(input.invoices, (r) => r.paidKobo),
        creditedKobo: sumKobo(input.invoices, (r) => r.creditedKobo),
        releasedKobo: sumKobo(input.invoices, (r) => r.releasedKobo),
        outstandingKobo: sumKobo(input.invoices, (r) => r.outstandingKobo),
      }
    : null;

  const payments = input.payments
    ? {
        rows: [...input.payments].sort((a, b) => a.valueDate.localeCompare(b.valueDate)),
        totalKobo: sumKobo(
          input.payments.filter((r) => !r.byHand),
          (r) => r.amountKobo,
        ),
        byHandKobo: sumKobo(
          input.payments.filter((r) => r.byHand),
          (r) => r.amountKobo,
        ),
      }
    : null;

  return {
    companyName: input.companyName,
    clientName: input.clientName,
    month: input.month,
    monthLabel: monthLabel(input.month),
    from,
    to,
    through,
    madeOn: input.madeOn,
    coverage,
    attendance,
    staff,
    patrols,
    invoices,
    payments,
    notes: [...input.notes],
  };
}

// ---------------------------------------------------------------------------------------------
// The printed words (the PDF draws exactly these; tests check them as text)
// ---------------------------------------------------------------------------------------------

export interface ReportTable {
  heading: string;
  intro: string;
  columns: string[];
  /** Which columns are figures (right-aligned). */
  numeric: boolean[];
  rows: string[][];
  total: string[] | null;
  empty: string;
}

export interface ServiceReportView {
  title: string;
  clientName: string;
  monthLabel: string;
  companyName: string;
  periodLine: string;
  tables: ReportTable[];
  staff: {
    heading: string;
    intro: string;
    sites: { site: string; people: string[] }[];
    empty: string;
  } | null;
  notes: string[];
  fileName: string;
}

function plural(n: number, one: string, many = `${one}s`): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** "coastline-logistics-service-report-2026-11.pdf": letters, digits and dashes only. */
export function serviceReportFileName(clientName: string, month: string): string {
  const slug = clientName
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 40)
    .replace(/-+$/g, "");
  return `${slug || "client"}-service-report-${month}.pdf`;
}

/**
 * The report as words and figures, in print order. `naira` formats kobo (the server passes
 * `formatNaira`: this is the edge); `date` formats a day.
 */
export function serviceReportView(
  report: ServiceReport,
  fmt: { naira: (kobo: Kobo) => string; date: (iso: string) => string },
): ServiceReportView {
  const tables: ReportTable[] = [];
  const counted =
    report.through >= report.to
      ? `${fmt.date(report.from)} to ${fmt.date(report.to)}`
      : report.through >= report.from
        ? `${fmt.date(report.from)} to ${fmt.date(report.through)} (the month so far)`
        : null;

  if (report.coverage) {
    const t = report.coverage.totals;
    tables.push({
      heading: "Shift coverage",
      intro:
        "Shifts your contract requires at each site this month, and how many we put on the rota.",
      columns: ["Site", "Required", "On the rota", "Open"],
      numeric: [false, true, true, true],
      rows: report.coverage.rows.map((r) => [
        r.site,
        String(r.required),
        String(r.covered),
        String(r.open),
      ]),
      total:
        report.coverage.rows.length > 1
          ? ["Total", String(t.required), String(t.covered), String(t.open)]
          : null,
      empty: "No shifts were required at your sites this month.",
    });
  }

  if (report.attendance) {
    const t = report.attendance.totals;
    tables.push({
      heading: "Attendance",
      intro: counted
        ? `Shifts on the rota that were worked, ${counted}.`
        : "Attendance counts from the month's first full day.",
      columns: ["Site", "On the rota", "Worked", "Attendance"],
      numeric: [false, true, true, true],
      rows: report.attendance.rows.map((r) => [
        r.site,
        String(r.rostered),
        String(r.worked),
        r.rate ?? "–",
      ]),
      total:
        report.attendance.rows.length > 1
          ? ["Total", String(t.rostered), String(t.worked), t.rate ?? "–"]
          : null,
      empty: "No shifts on the rota to count yet.",
    });
  }

  if (report.patrols && report.patrols.rows.length > 0) {
    const t = report.patrols.totals;
    tables.push({
      heading: "Patrol rounds",
      intro:
        "Rounds are judged after each round's time and grace. Part done means some checkpoints weren't scanned.",
      columns: ["Site", "Nights", "Done", "Part done", "Missed", "Done rate"],
      numeric: [false, true, true, true, true, true],
      rows: report.patrols.rows.map((r) => [
        `${r.site}\n${r.rule}`,
        String(r.nights),
        String(r.done),
        String(r.part),
        String(r.missed),
        r.rate ?? "–",
      ]),
      total:
        report.patrols.rows.length > 1
          ? ["Total", "", String(t.done), String(t.part), String(t.missed), t.rate ?? "–"]
          : null,
      empty: "",
    });
  }

  if (report.invoices) {
    const inv = report.invoices;
    // Money re-review M1: Total − Paid − Credited + Returned as credit = Outstanding, row by row,
    // as invoice_balances works it out. "Returned as credit" shows only when a credit note gave
    // something back.
    const returned = inv.rows.some((r) => r.releasedKobo !== 0n);
    const money = (
      r: Pick<
        ReportInvoice,
        "totalKobo" | "paidKobo" | "creditedKobo" | "releasedKobo" | "outstandingKobo"
      >,
    ) => [
      fmt.naira(r.totalKobo),
      fmt.naira(r.paidKobo),
      fmt.naira(r.creditedKobo),
      ...(returned ? [fmt.naira(r.releasedKobo)] : []),
      fmt.naira(r.outstandingKobo),
    ];
    const moneyColumns = [
      "Total",
      "Paid",
      "Credited",
      ...(returned ? ["Returned as credit"] : []),
      "Outstanding",
    ];
    tables.push({
      heading: "Invoices issued this month",
      intro: returned
        ? "Paid is what you settled: transfers, credit applied and tax you withheld. Credited is what credit notes took off. Returned as credit is what a credit note gave back beyond what was still owed. Outstanding is what was still owed on the day this report was made: Total − Paid − Credited + Returned as credit."
        : "Paid is what you settled: transfers, credit applied and tax you withheld. Credited is what credit notes took off. Outstanding is what was still owed on the day this report was made: Total − Paid − Credited.",
      columns: ["Invoice", ...moneyColumns],
      numeric: [false, ...moneyColumns.map(() => true)],
      rows: inv.rows.map((r) => [
        [
          r.number,
          `Issued ${fmt.date(r.issueDate)}`,
          ...(r.periodFrom && r.periodTo
            ? [`Work ${fmt.date(r.periodFrom)} to ${fmt.date(r.periodTo)}`]
            : []),
        ].join("\n"),
        ...money(r),
      ]),
      total: inv.rows.length > 0 ? ["Total", ...money(inv)] : null,
      empty: "No invoices were issued to you this month.",
    });
  }

  if (report.payments) {
    tables.push({
      heading: "Payments received this month",
      intro:
        report.payments.byHandKobo > 0n
          ? "Payments our bank shows from you, by the bank's date, and payments we recorded that our bank statement doesn't show yet, by the day we were told you paid. The two are added up apart."
          : "Bank transfers received from you, by the date the bank shows.",
      columns: ["Date received", "Amount"],
      numeric: [false, true],
      rows: report.payments.rows.map((r) => [
        `${fmt.date(r.valueDate)}${
          r.byHand === "cash"
            ? " (cash)"
            : r.byHand
              ? ` (${r.byHand === "cheque" ? "cheque" : "transfer"}, not on our bank statement yet)`
              : ""
        }`,
        fmt.naira(r.amountKobo),
      ]),
      total:
        report.payments.rows.length > 0
          ? [
              report.payments.byHandKobo > 0n
                ? `Total on our bank statement. Recorded, not on it yet: ${fmt.naira(report.payments.byHandKobo)}`
                : "Total",
              fmt.naira(report.payments.totalKobo),
            ]
          : null,
      empty: "No payments were received from you this month.",
    });
  }

  const staff = report.staff
    ? {
        heading: "Staff on your sites",
        intro: "Everyone who worked a shift at your sites this month, with the shifts they worked.",
        sites: report.staff.map((s) => ({
          site: s.site,
          people: s.people.map((p) => `${p.name} · ${plural(p.shifts, "shift")}`),
        })),
        empty: "No shifts were worked at your sites this month.",
      }
    : null;

  return {
    title: "Service report",
    clientName: report.clientName,
    monthLabel: report.monthLabel,
    companyName: report.companyName,
    periodLine: `${fmt.date(report.from)} to ${fmt.date(report.to)}`,
    tables,
    staff,
    notes: report.notes,
    fileName: serviceReportFileName(report.clientName, report.month),
  };
}
