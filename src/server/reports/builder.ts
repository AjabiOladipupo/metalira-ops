import "server-only";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  changedFilters,
  parseLayout,
  reportDates,
  reportSource,
  type ReportLayout,
  type ReportTable,
  type ReportValue,
} from "@/lib/reports/builder";
import { refusalText } from "@/lib/refusals";
import { koboToMajorString, toKobo } from "@/lib/money";
import { sayWith, type Say } from "@/lib/words";
import { MutationError, accessOf, type MutationSpec } from "@/server/identity/mutate";
import { getCompany } from "@/server/identity/company-data";
import { companyWords } from "@/server/identity/company-words";
import { csvFile, exportFileName } from "@/server/exports/csv";
import type { Database } from "@/types/db";

import { REPORT_BUILDERS, reportSourcesFor } from "./builder-access";
import { companyToday, loadReport } from "./builder-data";
import { takeReportDownload } from "./limit";
import type { ReportDownload } from "./specs";

/**
 * Built reports (slice 4.4a) as `mutate()` specs: the CSV download (built on click, streamed,
 * never stored or emailed) and saving, changing and deleting a layout. A layout travels as the
 * page's own query string, read by parseLayout on both sides.
 */

const query = z.string().max(4000);

function layoutOf(text: string): ReportLayout {
  const params = new URLSearchParams(text);
  const layout = parseLayout({
    ...Object.fromEntries(params),
    col: params.getAll("col"),
  });
  if (!layout) throw new MutationError("invalid", "Choose what the report is about.");
  return layout;
}

/** A cell of the file: money as naira with two decimals, from kobo. */
function cell(value: ReportValue): string {
  return typeof value === "bigint" ? koboToMajorString(toKobo(value)) : String(value);
}

export function reportCsv(table: ReportTable, say: Say): string {
  return csvFile(
    table.columns.map((c) => say(c.label)),
    table.rows.map((row) => row.map(cell)),
  );
}

export const builtReportInput = z.object({ query });

export const builtReportSpec: MutationSpec<
  typeof builtReportInput,
  ReportDownload & {
    source: string;
    columns: string[];
    rows: number;
    filters: Record<string, string>;
    from: string | null;
    to: string | null;
    year: string | null;
  }
> = {
  schema: builtReportInput,
  roles: REPORT_BUILDERS,
  // Each kind of report checks its own page's role, area and switches below.
  area: null,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const access = accessOf(ctx);
    const layout = layoutOf(data.query);
    const company = await getCompany(organisationId);
    if (
      !company ||
      !reportSourcesFor(access, company.modules).some((s) => s.id === layout.source)
    ) {
      throw new MutationError("forbidden", "Your role can't make this report.");
    }
    // The same limit as the other downloads: 5 builds a minute and 30 an hour per person.
    await takeReportDownload(supabase, organisationId);
    const today = await companyToday(supabase, organisationId);
    const say = sayWith(await companyWords(organisationId));
    const table = await loadReport({ supabase, organisationId, access, today, say }, layout);
    return {
      bytes: new TextEncoder().encode(reportCsv(table, say)),
      fileName: exportFileName(`report-${layout.source}`, today),
      contentType: "text/csv; charset=utf-8",
      source: layout.source,
      columns: layout.columns,
      rows: table.rows.length,
      // What the file covered, for the audit log: a relative period is written out as its dates.
      filters: changedFilters(layout.filters),
      ...(reportSource(layout.source)!.time === "period"
        ? (reportDates(layout.filters, today) ?? { from: null, to: null })
        : { from: null, to: null }),
      year:
        reportSource(layout.source)!.time === "year"
          ? layout.filters.year || today.slice(0, 4)
          : null,
    };
  },
  event: ({ result }) => ({
    action: "report.downloaded",
    entity: "organisations",
    after: {
      report: result.source,
      columns: result.columns,
      rows: result.rows,
      filters: result.filters,
      from: result.from,
      to: result.to,
      year: result.year,
    },
  }),
};

export const saveReportInput = z.object({
  reportId: z.uuid().nullable().default(null),
  name: z
    .string("Give the report a name")
    .trim()
    .min(1, "Give the report a name")
    .max(60, "Keep the name to 60 characters"),
  query,
});

function fromDbError(error: PostgrestError): never {
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.");
  }
  if (error.code === "23505") {
    const message = "A report with this name already exists.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code === "23514") {
    const message = "Check the name: no ID, phone or account numbers, and no < or >.";
    throw new MutationError("invalid", message, { name: message });
  }
  if (error.code.startsWith("MLSV") || error.code === "MLAR1") {
    const kind = error.code === "MLAR1" ? "forbidden" : "invalid";
    throw new MutationError(kind, refusalText(error.code) ?? error.message);
  }
  throw new Error(`Database refused the change (${error.code}): ${error.message}`);
}

const NOT_YOURS = "Only the person who saved a report, an owner or a super admin can change it.";

export const saveReportSpec: MutationSpec<typeof saveReportInput, { id: string }> = {
  area: null,
  schema: saveReportInput,
  roles: REPORT_BUILDERS,
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const layout = layoutOf(data.query);
    const company = await getCompany(organisationId);
    const allowed = company ? reportSourcesFor(accessOf(ctx), company.modules) : [];
    if (!allowed.some((s) => s.id === layout.source)) {
      throw new MutationError("forbidden", "Your role can't make this report.");
    }
    if (layout.columns.length === 0)
      throw new MutationError("invalid", "Tick at least one column.");
    const row = {
      name: data.name,
      source: layout.source,
      columns: layout.columns,
      filters: changedFilters(layout.filters),
      add_up: layout.addUp,
    };
    const { data: saved, error } = data.reportId
      ? await supabase
          .from("saved_reports")
          .update(row)
          .eq("organisation_id", organisationId)
          .eq("id", data.reportId)
          .select("id")
      : await supabase
          .from("saved_reports")
          .insert({ ...row, organisation_id: organisationId })
          .select("id");
    if (error) fromDbError(error);
    const id = saved[0]?.id;
    if (!id) throw new MutationError("forbidden", NOT_YOURS);
    return { id };
  },
};

export const deleteReportInput = z.object({ reportId: z.uuid("Choose the report.") });

export const deleteReportSpec: MutationSpec<typeof deleteReportInput, { id: string }> = {
  area: null,
  schema: deleteReportInput,
  roles: REPORT_BUILDERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: removed, error } = await supabase
      .from("saved_reports")
      .delete()
      .eq("organisation_id", organisationId)
      .eq("id", data.reportId)
      .select("id");
    if (error) fromDbError(error);
    if (!removed[0]) throw new MutationError("forbidden", NOT_YOURS);
    return { id: removed[0].id };
  },
};

export interface SavedReport {
  id: string;
  name: string;
  layout: ReportLayout;
  createdBy: string | null;
}

/** The company's saved layouts of the kinds `sources` allows, by name. */
export async function loadSavedReports(
  supabase: SupabaseClient<Database>,
  organisationId: string,
  sources: readonly { id: string }[],
): Promise<SavedReport[]> {
  const { data, error } = await supabase
    .from("saved_reports")
    .select("id, name, source, columns, filters, add_up, created_by")
    .eq("organisation_id", organisationId)
    .order("name")
    .limit(200);
  if (error) throw new Error(`Could not read saved reports (${error.code})`);
  return (data ?? []).flatMap((r) => {
    if (!reportSource(r.source) || !sources.some((s) => s.id === r.source)) return [];
    const layout = parseLayout({
      ...(r.filters as Record<string, string>),
      source: r.source,
      col: r.columns,
      addup: r.add_up ? "1" : undefined,
    });
    return layout ? [{ id: r.id, name: r.name, layout, createdBy: r.created_by }] : [];
  });
}
