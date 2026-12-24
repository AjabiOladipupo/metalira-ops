import "server-only";

import { z } from "zod";

import { historyTime } from "@/lib/change-history/describe";
import {
  HISTORY_CSV_LINES,
  HISTORY_READERS,
  type HistoryFilters,
} from "@/lib/change-history/filters";
import { sayWith } from "@/lib/words";
import { csvFile, exportFileName } from "@/server/exports/csv";
import { companyWords } from "@/server/identity/company-words";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";

import { loadHistoryLines } from "./load";
import { companyZone } from "./zone";

/**
 * Slice 2.6b: the filtered change history as a CSV: at most 5,000 lines, 5 times an hour a person. The
 * database counts and logs the download first (`begin_change_history_download`), so a file can't be made
 * without its line in the history. The same words as the page, never the stored values themselves.
 */

export const HISTORY_CSV_COLUMNS = [
  "When",
  "Who",
  "How",
  "What they did",
  "About",
  "Details",
  "Reason",
] as const;

export interface HistoryFile {
  fileName: string;
  csv: string;
  count: number;
}

const filtersInput = z.object({
  filters: z.custom<HistoryFilters>((v) => typeof v === "object" && v !== null),
});

export const downloadChangeHistorySpec: MutationSpec<typeof filtersInput, HistoryFile> = {
  schema: filtersInput,
  roles: HISTORY_READERS,
  area: "settings",
  run: async ({ supabase, organisationId, data: { filters } }) => {
    const { error } = await supabase.rpc("begin_change_history_download", {
      p_organisation_id: organisationId,
      p_filters: {
        from: filters.from,
        to: filters.to,
        ...(filters.person ? { worker_id: filters.person } : {}),
        ...(filters.by ? { by: filters.by } : {}),
        ...(filters.kind ? { kind: filters.kind } : {}),
        ...(filters.all ? { background: true } : {}),
      },
    });
    if (error) throw error;
    const [words, zone] = await Promise.all([
      companyWords(organisationId),
      companyZone(supabase, organisationId),
    ]);
    const say = sayWith(words);
    const { lines, more } = await loadHistoryLines(supabase, organisationId, filters, {
      say,
      zone,
    });
    if (lines.length === 0) throw new MutationError("invalid", "Nothing to download.");
    const rows = lines.map((l) => [
      historyTime(l.at, zone),
      l.who,
      l.via ?? "",
      l.did,
      l.about.map((a) => `${a.label}: ${a.name}`).join("; "),
      l.details.map((d) => `${d.label}: ${d.text}`).join("; "),
      l.reason ?? "",
    ]);
    if (more) {
      const last = `Only the newest ${HISTORY_CSV_LINES.toLocaleString("en-NG")} lines are here. Choose fewer days for the rest.`;
      rows.push([last, "", "", "", "", "", ""]);
    }
    return {
      fileName: exportFileName("change-history", `${filters.from}-to-${filters.to}`),
      csv: csvFile(HISTORY_CSV_COLUMNS, rows),
      count: lines.length,
    };
  },
};
