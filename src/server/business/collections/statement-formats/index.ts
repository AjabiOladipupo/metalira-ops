import "server-only";

import { suggestColumnMap, type StatementColumnMap } from "@/lib/billing/statement-format";
import type { ParsedStatement } from "@/lib/billing/statement-parse";

import { generic } from "./generic";
import { moniepointBusiness } from "./moniepoint-business";

/**
 * Statement format templates (slice 6.4; docs/PHASE_6.md decision 22 and open question 14).
 *
 * A template recognises one bank's export and returns the column map for it, so the person
 * doesn't map columns by hand. Slice 6.4b added the first bank, Moniepoint's business account
 * export. Adding a bank is code only, no schema change:
 *
 * 1. Add `./<bank>.ts` exporting a `StatementTemplate` (id like `gtbank-csv`, `detect` from the
 *    title rows and header cells, `columnMap` built with fixed column titles).
 * 2. List it in `TEMPLATES` below, before `generic`.
 * 3. Add `fixtures/statements/<bank>-sample.csv` (fake data in the bank's real layout) and its
 *    expected file, and a test that the template reads every line exactly.
 *
 * An import made with a template is saved as a `statement_formats` row of kind `template` with the
 * template's id, exactly like a generic mapping of kind `generic`.
 */

export interface StatementTemplate {
  /** Stable id stored on `statement_formats.template_id` (`^[a-z0-9][a-z0-9_-]{0,39}$`). */
  id: string;
  /** Shown in the format picker: "GTBank statement (CSV)". */
  label: string;
  /** True when the file looks like this bank's export. */
  detect: (rows: readonly (readonly string[])[]) => boolean;
  /** The column map for a file `detect` accepted, or null when its layout has moved. */
  columnMap: (rows: readonly (readonly string[])[]) => StatementColumnMap | null;
  /**
   * The file's own totals (an account summary in the title rows) against the lines read, as
   * warnings shown with the preview; a mismatch never refuses the file. Amounts only: a warning
   * never holds a name, a narration or an account number.
   */
  checkSummary?: (
    rows: readonly (readonly string[])[],
    numeric: readonly (readonly boolean[])[] | undefined,
    statement: ParsedStatement,
  ) => string[];
}

/** Bank templates, most specific first. */
export const TEMPLATES: readonly StatementTemplate[] = [moniepointBusiness];

export interface FormatSuggestion {
  kind: "generic" | "template";
  templateId: string | null;
  label: string;
  columnMap: StatementColumnMap | null;
}

/** The first template that recognises the file, else the generic guess from its titles. */
export function suggestFormat(rows: readonly (readonly string[])[]): FormatSuggestion {
  for (const template of TEMPLATES) {
    if (!template.detect(rows)) continue;
    const columnMap = template.columnMap(rows);
    if (columnMap) {
      return { kind: "template", templateId: template.id, label: template.label, columnMap };
    }
  }
  return {
    kind: "generic",
    templateId: null,
    label: generic.label,
    columnMap: suggestColumnMap(rows),
  };
}

export function templateById(id: string): StatementTemplate | null {
  return TEMPLATES.find((t) => t.id === id) ?? null;
}
