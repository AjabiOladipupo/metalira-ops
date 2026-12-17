import "server-only";

import { z } from "zod";

import { formatDate } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { MONTH_PATTERN, buildServiceReport, serviceReportView } from "@/lib/reports/service-report";
import { MutationError, accessOf, type MutationSpec } from "@/server/identity/mutate";
import { loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { createAdminSupabase } from "@/server/supabase/admin";
import { loadLogoPng } from "@/server/pdf/logo";

import { ACCOUNTANT_PACK_MAKERS, SERVICE_REPORT_MAKERS } from "./access";
import { accountantPackFileName, accountantPackFiles } from "./accountant-pack-files";
import { loadAccountantPack } from "./accountant-pack-data";
import { takeReportDownload } from "./limit";
import { loadServiceReport } from "./service-report-data";
import { renderServiceReportPdf } from "./service-report-pdf";
import { zipFiles } from "./zip";

/**
 * The two downloads of slice L2.12 as `mutate()` specs, run by their route handlers
 * (src/app/app/reports/service/[clientId]/route.ts and src/app/app/reports/accountant/route.ts)
 * after the signed link is checked against the session:
 *
 * - `mutate()` checks the signed-in member's packs against the makers and the spec's area; the
 *   loaders then read each part under the member's own RLS and check that part's area.
 * - The file is built on request and returned to the route, which streams it with `no-store`.
 *   Nothing is stored (no bucket), nothing is emailed, nothing is logged.
 * - Audit: `report.downloaded` with what was made (the report, the client, the month or year,
 *   the files and counts), never a name, an amount or the file.
 */

export interface ReportDownload {
  bytes: Uint8Array;
  fileName: string;
  contentType: "application/pdf" | "application/zip";
}

/** A month from January 2020 to the company's current month. */
function notFuture(value: string, today: string): boolean {
  return value <= today.slice(0, value.length) && value >= "2020";
}

export const serviceReportInput = z.object({
  clientId: z.uuid("Choose a client"),
  month: z.string().regex(MONTH_PATTERN, "Choose a month"),
});

export const serviceReportSpec: MutationSpec<
  typeof serviceReportInput,
  ReportDownload & { clientId: string; month: string }
> = {
  schema: serviceReportInput,
  roles: SERVICE_REPORT_MAKERS,
  // It is about one client: a role that hides Clients can't make it. Each part inside checks its
  // own area (service-report-data.ts).
  area: "clients",
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const access = accessOf(ctx);
    // Security review L2: 5 builds a minute and 30 an hour per person, before anything is read.
    await takeReportDownload(supabase, organisationId);
    const loaded = await loadServiceReport(
      { supabase, organisationId, access },
      data.clientId,
      data.month,
    );
    if (!loaded) {
      throw new MutationError("invalid", "That client wasn't found.", { clientId: "not found" });
    }
    if (!notFuture(data.month, loaded.input.madeOn)) {
      throw new MutationError("invalid", "Choose this month or an earlier one.", {
        month: "future",
      });
    }
    const report = buildServiceReport(loaded.input);
    const view = serviceReportView(report, { naira: formatNaira, date: formatDate });
    const logoPng = await loadLogoPng(supabase, loaded.logoPath);
    // Slice PDF.1: the company's PDF style now (made on request, never stored). Read with the
    // secret key: a custom role that shows Clients but hides Settings still gets the company's look.
    const documentStyle = styleOnly(
      await loadDocumentStyle(createAdminSupabase({ channel: "system" }), organisationId),
    );
    const bytes = await renderServiceReportPdf(view, {
      logoPng,
      madeOn: loaded.input.madeOn,
      documentStyle,
    });
    return {
      bytes,
      fileName: view.fileName,
      contentType: "application/pdf",
      clientId: data.clientId,
      month: data.month,
    };
  },
  event: ({ result }) => ({
    action: "report.downloaded",
    entity: "clients",
    entityId: result.clientId,
    after: { report: "service_report", month: result.month },
  }),
};

export const accountantPackInput = z.object({
  year: z.string().regex(/^20\d{2}$/, "Choose a year"),
});

export const accountantPackSpec: MutationSpec<
  typeof accountantPackInput,
  ReportDownload & { year: string; files: { name: string; rows: number }[] }
> = {
  schema: accountantPackInput,
  roles: ACCOUNTANT_PACK_MAKERS,
  // Sales are the pack's core; Collections and Payroll files are added only when the role shows
  // them (accountant-pack-data.ts).
  area: "invoices",
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const access = accessOf(ctx);
    await takeReportDownload(supabase, organisationId);
    const input = await loadAccountantPack({ supabase, organisationId, access }, data.year);
    if (!input) throw new MutationError("forbidden", "Your role can't make the accountant pack.");
    if (!notFuture(data.year, input.madeOn)) {
      throw new MutationError("invalid", "Choose this year or an earlier one.", { year: "future" });
    }
    const files = accountantPackFiles(input);
    const bytes = zipFiles(
      files.map((f) => ({ name: f.name, content: f.content })),
      input.madeOn,
    );
    return {
      bytes,
      fileName: accountantPackFileName(data.year),
      contentType: "application/zip",
      year: data.year,
      files: files.map((f) => ({ name: f.name, rows: f.rows })),
    };
  },
  event: ({ result }) => ({
    action: "report.downloaded",
    entity: "organisations",
    after: { report: "accountant_pack", year: result.year, files: result.files },
  }),
};
