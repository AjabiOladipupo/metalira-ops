import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import { PAYROLL_READERS } from "@/lib/pay-access";
import { MONTH_PATTERN, monthLabel, previousMonth } from "@/lib/reports/service-report";
import type { Modules } from "@/lib/modules";
import { viewerAccess, type ReadContext } from "@/server/capabilities/types";
import { CREDIT_READERS } from "@/server/business/collections/credit-notes";
import { loadClientRows } from "@/server/business/collections/payments-data";
import { RECEIPT_READERS } from "@/server/business/collections/receipts";
import { organisationToday } from "@/server/business/contracts-data";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import { MutationError } from "@/server/identity/mutate";
import {
  ACCOUNTANT_PACK_MAKERS,
  PAYMENT_READERS,
  SERVICE_REPORT_MAKERS,
} from "@/server/reports/access";
import { signedReportLink } from "@/server/reports/links";
import { PATROL_SCORERS } from "@/server/workforce/patrol-schedules";
import { TIMESHEET_READERS } from "@/server/workforce/timesheets";
import type { Database } from "@/types/db";

import { matchClient } from "./client-match";
import { withViewer } from "./context";

/**
 * Lira's two download reads (slice L2.12, decisions 31 and 41). Each finds what to build, says
 * what the file will hold for the person's role, and returns a short-lived link signed for them
 * and their company (src/server/reports/links.ts). The dispatcher takes `download` out of the
 * result before the model sees it and shows it as a Download button (../tools.ts). Nothing is
 * built here: the file is made when the person clicks, by the download route through `mutate()`,
 * which checks the role and areas again and writes the audit row. Lira never emails either file.
 */

type Client = SupabaseClient<Database>;

const NOT_EMAILED = "Lira never emails it: the person downloads it and sends it themselves.";

export const serviceReportLinkInput = z.object({
  client: z.string().trim().min(1, "Name the client").max(120),
  month: z.string().regex(MONTH_PATTERN, "Use a month like 2026-11").optional(),
});

export const accountantPackLinkInput = z.object({
  year: z
    .string()
    .regex(/^20\d{2}$/, "Use a year like 2026")
    .optional(),
});

export interface DownloadDeps {
  clients?: (supabase: Client, organisationId: string) => Promise<{ id: string; name: string }[]>;
  today?: (supabase: Client, organisationId: string) => Promise<string>;
  now?: () => Date;
}

export interface ReadDownload {
  href: string;
  label: string;
  format: "PDF" | "ZIP";
  expiresAt: string;
}

/** The service report's sections for a role and the company's parts (service-report-data.ts). */
export function serviceReportSections(access: Access, modules: Modules): string[] {
  const sees = (area: Parameters<typeof canSeeArea>[1]) => canSeeArea(access, area);
  const sections: string[] = [];
  // The PDF names staff from the attendance days, so only when it reads them (security L1).
  const attendance =
    modules.shifts && modules.people && hasAnyPack(access, TIMESHEET_READERS) && sees("timesheets");
  if (modules.shifts && sees("roster")) sections.push("Shift coverage");
  if (attendance) sections.push("Attendance");
  if (modules.shifts && hasAnyPack(access, PATROL_SCORERS) && sees("attendance")) {
    sections.push("Patrol rounds");
  }
  if (hasAnyPack(access, INVOICE_READERS) && sees("invoices")) {
    sections.push("Invoices issued this month");
  }
  if (hasAnyPack(access, PAYMENT_READERS) && sees("collections")) {
    sections.push("Payments received this month");
  }
  if (attendance) sections.push("Staff on your sites (full names)");
  return sections;
}

/** The accountant pack's files for a role and the company's parts (accountant-pack-data.ts). */
export function accountantPackSections(access: Access, modules: Modules): string[] {
  const sees = (area: Parameters<typeof canSeeArea>[1]) => canSeeArea(access, area);
  const sales = hasAnyPack(access, INVOICE_READERS) && sees("invoices");
  const credits = hasAnyPack(access, CREDIT_READERS) && sees("collections");
  const moneyIn = hasAnyPack(access, PAYMENT_READERS) && sees("collections");
  const receipts = hasAnyPack(access, RECEIPT_READERS) && sees("collections");
  const payroll = modules.payroll && hasAnyPack(access, PAYROLL_READERS) && sees("payroll");
  const files: string[] = ["README.txt"];
  // The same order and conditions as accountantPackFiles (accountant-pack-files.ts).
  if (sales) {
    files.push("invoices.csv");
    if (credits) files.push("credit-notes.csv");
    files.push("sales-by-month-and-client.csv");
  }
  if (moneyIn) files.push("payments.csv");
  if (receipts) files.push("receipts.csv");
  if (moneyIn) files.push("collections-by-month-and-client.csv");
  if (sales && credits && moneyIn) files.push("vat-by-month.csv");
  if (payroll) {
    files.push(
      "payroll-by-month.csv",
      "payroll-per-worker.csv (names and staff IDs, no personal numbers)",
      "remittances.csv",
    );
  }
  return files;
}

export async function serviceReportLink(
  readCtx: ReadContext,
  input: z.input<typeof serviceReportLinkInput>,
  deps: DownloadDeps = {},
) {
  const ctx = withViewer(readCtx);
  const access = viewerAccess(ctx.viewer);
  if (!hasAnyPack(access, SERVICE_REPORT_MAKERS) || !canSeeArea(access, "clients")) {
    throw new MutationError("forbidden", "Only an owner or an operations manager makes this.");
  }
  const { client: typed, month: asked } = serviceReportLinkInput.parse(input ?? {});
  const { supabase, organisationId } = ctx;
  const today = await (deps.today ?? organisationToday)(supabase, organisationId);
  const thisMonth = today.slice(0, 7);
  const month = asked ?? previousMonth(today);
  if (month > thisMonth) {
    throw new MutationError(
      "invalid",
      "That month hasn't started yet. Pick this month or earlier.",
    );
  }
  if (month < "2020-01") throw new MutationError("invalid", "Pick a month from 2020 on.");

  const clients = await (deps.clients ?? loadClientRows)(supabase, organisationId);
  const match = matchClient(typed, clients);
  if (match.status === "none") {
    throw new MutationError("invalid", `No client called ${typed} was found.`);
  }
  if (match.status === "several") {
    throw new MutationError(
      "invalid",
      `More than one client matches ${typed}: ${match.names.join(", ")}. Which one?`,
    );
  }

  const link = signedReportLink(
    { kind: "service", clientId: match.id, month },
    { organisationId, userId: ctx.viewer.userId },
    (deps.now ?? (() => new Date()))(),
  );
  const download: ReadDownload = {
    href: link.href,
    label: `Service report, ${match.name}, ${monthLabel(month)}`,
    format: "PDF",
    expiresAt: link.expiresAt,
  };
  return {
    client: match.name,
    month: monthLabel(month),
    sections: serviceReportSections(access, ctx.viewer.modules),
    partMonth: month === thisMonth ? "This month so far: attendance runs to yesterday." : null,
    note: `A Download button is under this answer; it works for 15 minutes, for this person only. ${NOT_EMAILED}`,
    download,
  };
}

export async function accountantPackLink(
  readCtx: ReadContext,
  input: z.input<typeof accountantPackLinkInput>,
  deps: DownloadDeps = {},
) {
  const ctx = withViewer(readCtx);
  const access = viewerAccess(ctx.viewer);
  if (!hasAnyPack(access, ACCOUNTANT_PACK_MAKERS) || !canSeeArea(access, "accountant_pack")) {
    throw new MutationError("forbidden", "Only an owner or Finance makes the accountant pack.");
  }
  const { year: asked } = accountantPackLinkInput.parse(input ?? {});
  const { supabase, organisationId } = ctx;
  const today = await (deps.today ?? organisationToday)(supabase, organisationId);
  const thisYear = today.slice(0, 4);
  const year = asked ?? thisYear;
  if (year > thisYear) {
    throw new MutationError("invalid", "That year hasn't started yet. Pick this year or earlier.");
  }

  const link = signedReportLink(
    { kind: "accountant", year },
    { organisationId, userId: ctx.viewer.userId },
    (deps.now ?? (() => new Date()))(),
  );
  const download: ReadDownload = {
    href: link.href,
    label: `Accountant pack, ${year}`,
    format: "ZIP",
    expiresAt: link.expiresAt,
  };
  return {
    year,
    files: accountantPackSections(access, ctx.viewer.modules),
    partYear: year === thisYear ? "This year so far." : null,
    note: `A Download button is under this answer; it works for 15 minutes, for this person only. ${NOT_EMAILED}`,
    download,
  };
}
