import "server-only";

import { z } from "zod";

import { formatNaira } from "@/lib/money";
import { MutationError, type MutationContext } from "@/server/identity/mutate";
import { COLUMN_LABELS, type ColumnKey } from "@/server/people/import/columns";
import type { FileProblemCode, ProblemCode, WarningCode } from "@/server/people/import/types";
import {
  planImportCommit,
  type applyImportFixSchema,
  type commitImportSchema,
  type ImportCommitPlan,
} from "@/server/people/imports/batches";

import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Lira's view of a people import (slice L2.5, owner decision 1). The file stays on Metalira's
 * server: the model sees only counts and, per row, the row number, the column and a fixed
 * plain-English sentence for the problem's code. The stored messages are never sent to the model
 * (they can quote an email, a name or an amount); only the person sees them, on the card or the
 * import screen. The commit card's preview comes from the same fresh check commit runs.
 */

type Ctx = Pick<MutationContext, "supabase" | "organisationId">;

/** What each problem code means, with no value from the file. */
export const PROBLEM_TEXT: Record<ProblemCode, string> = {
  row_too_wide: "The row has more values than the header has columns.",
  value_too_long: "A value is too long.",
  not_plain_text: "A value isn't plain text.",
  required_blank: "A required value is blank.",
  phone_invalid: "The phone number isn't a Nigerian mobile number.",
  email_invalid: "The email isn't an email address.",
  category_invalid: "The category isn't one of the choices.",
  employment_type_invalid: "The employment type isn't Permanent, Contract, Casual or Daily.",
  date_invalid: "The date isn't a date.",
  pay_type_invalid: "The pay type isn't Monthly or Daily.",
  pay_type_hourly: "Hourly pay can't be imported.",
  pay_type_missing: "The pay type is blank.",
  pay_amount_conflict: "Monthly and daily amounts are both filled.",
  pay_amount_zero: "A pay amount is zero.",
  pay_basic_missing: "Basic monthly pay is blank.",
  amount_invalid: "An amount isn't a naira amount.",
  amount_too_large: "An amount is more than we accept for one employee.",
  bank_account_invalid: "The bank account number isn't 10 digits.",
  bank_name_unknown: "The bank name isn't one in the bank list.",
  nin_invalid: "The NIN isn't 11 digits.",
  rsa_pin_invalid: "The RSA PIN isn't in the right format.",
  tin_invalid: "The TIN isn't in the right format.",
  next_of_kin_phone_invalid: "The next of kin's phone isn't a Nigerian mobile number.",
  yes_no_invalid: "A yes or no value isn't Y or N.",
  staff_id_invalid: "The staff ID isn't in the right format.",
  staff_id_duplicate_in_file: "The staff ID is also on another row.",
  staff_id_exists: "The staff ID already belongs to someone in the company.",
  staff_id_retired: "The staff ID was used before and can't be given again.",
  line_manager_unknown: "The line manager isn't in the file or the company.",
  line_manager_self: "The employee is set as their own line manager.",
  line_manager_cycle: "Line managers form a loop.",
  line_manager_held: "The line manager's row is held back.",
  department_ambiguous: "The department fits more than one of your departments.",
  department_not_found: "The department and what it sits under don't match your departments.",
  client_not_found: "The client wasn't found.",
  project_not_found: "The project wasn't found.",
  site_not_found: "The site wasn't found.",
  client_missing: "A site or project is filled but the client is blank.",
  client_archived: "The client is archived.",
  site_archived: "The site is archived.",
  part_switched_off:
    "The row names a client, project or site, and your company switched that part off.",
};

export const FILE_PROBLEM_TEXT: Record<
  FileProblemCode | "upload_removed" | "check_unfinished",
  string
> = {
  file_too_large: "The file is larger than 5 MB.",
  file_type_unsupported: "The file isn't a CSV or Excel (.xlsx) file.",
  file_unreadable: "The file can't be read.",
  file_empty: "The file has no employee rows.",
  too_many_rows: "The file has more than 5,000 rows.",
  columns_missing: "Required columns are missing.",
  column_duplicated: "A column appears more than once.",
  csv_unclosed_quote: "A row opens a quote that is never closed.",
  upload_removed: "The upload was removed before it was checked.",
  check_unfinished: "The check didn't finish.",
};

const WARNING_TEXT: Record<WarningCode, string> = {
  duplicate_phone: "The phone number is shared with another employee.",
  needs_pay_details: "Needs pay details before payroll.",
  staff_id_generated: "The staff ID was blank and will be generated.",
  own_field_skipped:
    "An answer to one of the company's own fields can't be kept, so it is left out.",
};

function codeText<T extends string>(table: Record<T, string>, code: unknown): string {
  return typeof code === "string" && Object.hasOwn(table, code)
    ? table[code as T]
    : "Needs checking on the import screen.";
}

function columnLabel(column: unknown): string | null {
  return typeof column === "string" && Object.hasOwn(COLUMN_LABELS, column)
    ? COLUMN_LABELS[column as ColumnKey]
    : null;
}

const storedProblems = z
  .array(
    z.object({
      code: z.string().catch(""),
      column: z.string().nullable().catch(null),
      message: z.string().catch(""),
      fix: z.object({ label: z.string() }).nullable().catch(null),
    }),
  )
  .catch([]);

const storedWarnings = z
  .array(
    z.object({
      code: z.string().catch(""),
      column: z.string().nullable().catch(null),
      attention: z.boolean().catch(false),
    }),
  )
  .catch([]);

const storedFileProblems = z.array(z.object({ code: z.string().catch("") })).catch([]);

/** Problems listed for the model per answer; the rest are counted. */
export const REVIEW_PROBLEMS = 40;

export interface ImportReview {
  status: "uploaded" | "validated" | "committed" | "cancelled";
  rows: number;
  ready: number;
  heldBack: number;
  imported: number;
  fileProblems: string[];
  problems: { row: number; column: string | null; problem: string; fixOffered: boolean }[];
  moreProblems: number;
  note: string;
}

const NOT_FOUND = "That import wasn't found. Attach the file again.";

/**
 * A batch's counts and problems for the model: row numbers, columns and the fixed sentence for
 * each problem's code. No name, staff ID, email, phone, amount or personal number.
 */
export async function loadImportReview(ctx: Ctx, batchId: string): Promise<ImportReview> {
  const { data: batch, error } = await ctx.supabase
    .from("import_batches")
    .select("id, status, rows_total, rows_ready, rows_held, rows_imported, file_problems")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", batchId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the import: ${error.message}`);
  if (!batch) throw new MutationError("invalid", NOT_FOUND);
  const { data: rows, error: rowsError } = await ctx.supabase
    .from("import_rows")
    .select("row_number, status, errors, warnings")
    .eq("batch_id", batch.id)
    .eq("organisation_id", ctx.organisationId)
    .neq("status", "imported")
    .or("status.eq.held,attention.eq.true")
    .order("row_number")
    .limit(1000);
  if (rowsError) throw new Error(`Could not read the import rows: ${rowsError.message}`);
  const problems: ImportReview["problems"] = [];
  for (const row of rows ?? []) {
    for (const p of storedProblems.parse(row.errors)) {
      problems.push({
        row: row.row_number,
        column: columnLabel(p.column),
        problem: codeText(PROBLEM_TEXT, p.code),
        fixOffered: p.fix !== null,
      });
    }
    for (const w of storedWarnings.parse(row.warnings)) {
      if (!w.attention) continue;
      problems.push({
        row: row.row_number,
        column: columnLabel(w.column),
        problem: codeText(WARNING_TEXT, w.code),
        fixOffered: false,
      });
    }
  }
  return {
    status: batch.status,
    rows: batch.rows_total,
    ready: batch.rows_ready,
    heldBack: batch.rows_held,
    imported: batch.rows_imported,
    fileProblems: storedFileProblems
      .parse(batch.file_problems)
      .map((p) => codeText(FILE_PROBLEM_TEXT, p.code)),
    problems: problems.slice(0, REVIEW_PROBLEMS),
    moreProblems: Math.max(0, problems.length - REVIEW_PROBLEMS),
    note: "The file itself, names and values stay on the server. The person sees each row's full message on the import screen or a card.",
  };
}

// ---------------------------------------------------------------------------------------------
// Apply one fix
// ---------------------------------------------------------------------------------------------

export interface ImportFixChoice {
  fileName: string;
  rowNumber: number;
  column: string | null;
  /** The stored message: shown to the person on the card, never sent to the model. */
  message: string;
  fixLabel: string;
}

/**
 * The one suggested fix on a held row, from the stored check (the fix itself is taken again
 * from a fresh check when it is applied). With `column`, only that column's problems. A string
 * is a refusal.
 */
export async function chooseImportFix(
  ctx: Ctx,
  batchId: string,
  rowNumber: number,
  column?: string,
): Promise<ImportFixChoice | string> {
  const { data: batch, error } = await ctx.supabase
    .from("import_batches")
    .select("id, file_name, status")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", batchId)
    .maybeSingle();
  if (error) return "That import couldn't be read just now. Try again in a minute.";
  if (!batch) return NOT_FOUND;
  if (batch.status !== "validated" && batch.status !== "committed") {
    return "This import can't be changed any more.";
  }
  const { data: row, error: rowError } = await ctx.supabase
    .from("import_rows")
    .select("row_number, status, errors")
    .eq("batch_id", batch.id)
    .eq("organisation_id", ctx.organisationId)
    .eq("row_number", rowNumber)
    .maybeSingle();
  if (rowError) return "That import couldn't be read just now. Try again in a minute.";
  if (!row || row.status === "imported") return `Row ${rowNumber} has nothing to fix.`;
  const wanted = column?.trim().toLowerCase();
  const fixes = storedProblems.parse(row.errors).filter((p) => {
    if (!p.fix) return false;
    if (!wanted) return true;
    const label = columnLabel(p.column);
    return p.column === wanted || label?.toLowerCase() === wanted;
  });
  if (fixes.length === 0) {
    return `Row ${rowNumber} has no one-click fix${wanted ? " for that column" : ""}. Fix it in the file and attach it again, or on the import screen.`;
  }
  if (fixes.length > 1) {
    return `Row ${rowNumber} has more than one fix. Say which column to fix.`;
  }
  const fix = fixes[0]!;
  return {
    fileName: batch.file_name,
    rowNumber,
    column: columnLabel(fix.column),
    message: fix.message,
    fixLabel: fix.fix!.label,
  };
}

/** "Fix row 12": the problem as the person sees it on the import screen, and the fix. */
export const previewApplyImportFix: PreviewFn<typeof applyImportFixSchema> = async (ctx) => {
  const choice = await chooseImportFix(ctx, ctx.data.batchId, ctx.data.rowNumber);
  if (typeof choice === "string") return { summary: choice, changes: [] };
  if (choice.fixLabel !== ctx.data.fixLabel) {
    return {
      summary: `Row ${ctx.data.rowNumber} has changed since this fix was offered. Check it again.`,
      changes: [],
    };
  }
  const where = choice.column ? ` (${choice.column})` : "";
  return {
    summary: `Applies the suggested fix to row ${choice.rowNumber}${where}, then checks the file again. Nothing is imported yet.`,
    changes: [
      {
        label: `Row ${choice.rowNumber}${choice.column ? ` · ${choice.column}` : ""}`,
        before: choice.message,
        after: choice.fixLabel,
      },
    ],
  };
};

// ---------------------------------------------------------------------------------------------
// Commit
// ---------------------------------------------------------------------------------------------

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

/** New names on a card: in full when they fit on one row, else how many. */
function namesRow(label: string, names: readonly string[]) {
  const joined = names.join(", ");
  return {
    label,
    after: joined.length <= 180 ? joined : `${names.length}, listed on the import screen`,
  };
}

/** Slice 2.5: said before Confirm, as nothing fills in own fields through Lira. */
export const OWN_FIELDS_LEFT_OUT =
  "Your own fields aren't filled in through Lira. Add them on People > Import afterwards.";

/**
 * The import card: counts from the fresh check commit runs, never a stored figure. Bank details
 * from a Lira import always wait for a second approver (decision 1; the database enforces it,
 * migration 20261204120000).
 */
export function describeImportCommit(plan: ImportCommitPlan): CapabilityPreview {
  if (plan.importable === 0) {
    return {
      summary:
        plan.held > 0
          ? `Nothing can be imported yet: ${count(plan.held, "row is", "rows are")} held back. Fix them first.`
          : "Nothing is left to import from this file.",
      changes: [],
    };
  }
  const parts = [`Imports ${count(plan.importable, "employee", "employees")}`];
  if (plan.held > 0) parts.push(`${count(plan.held, "row stays", "rows stay")} held back`);
  const bank =
    plan.withBankDetails > 0
      ? ` Bank details for ${count(plan.withBankDetails, "employee wait", "employees wait")} for a second approver.`
      : "";
  const changes: CapabilityPreview["changes"] = [
    { label: "File", after: plan.fileName },
    { label: "Employees imported", after: String(plan.importable) },
  ];
  if (plan.held > 0) changes.push({ label: "Held back, not imported", after: String(plan.held) });
  if (plan.alreadyImported > 0) {
    changes.push({ label: "Already imported", after: String(plan.alreadyImported) });
  }
  changes.push({ label: "With a first pay rate", after: String(plan.withPayRate) });
  // Totals summed in kobo on the server (planImportCommit), formatted only here.
  if (plan.totalMonthlyBasicKobo > 0n) {
    changes.push({
      label: "Total monthly basic pay",
      after: formatNaira(plan.totalMonthlyBasicKobo),
    });
  }
  if (plan.totalDailyRateKobo > 0n) {
    changes.push({ label: "Total daily rates", after: formatNaira(plan.totalDailyRateKobo) });
  }
  if (plan.needsPayDetails > 0) {
    changes.push({ label: "Need pay details before payroll", after: String(plan.needsPayDetails) });
  }
  if (plan.withBankDetails > 0) {
    changes.push({
      label: "Bank details",
      after: `${plan.withBankDetails} wait for a second approver in Bank-detail approvals`,
    });
  }
  if (plan.withOwnFields > 0) {
    changes.push({ label: "Your own fields", after: OWN_FIELDS_LEFT_OUT });
  }
  const { departments, clients, sites, projects } = plan.newNames;
  if (departments.length > 0) changes.push(namesRow("New departments", departments));
  if (clients.length > 0) changes.push(namesRow("New clients (name only)", clients));
  if (sites.length > 0) changes.push(namesRow("New sites", sites));
  if (projects.length > 0) changes.push(namesRow("New projects", projects));
  return { summary: `${parts.join("; ")}.${bank}`, changes };
}

export const previewCommitImport: PreviewFn<typeof commitImportSchema> = async (ctx) =>
  describeImportCommit(await planImportCommit(ctx.supabase, ctx.organisationId, ctx.data.batchId));
