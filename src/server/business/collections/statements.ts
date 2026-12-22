import "server-only";

import { randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  MAX_STATEMENT_BYTES,
  STATEMENTS_BUCKET,
  STATEMENT_TYPES,
  statementExtensionOf,
  type StatementExt,
} from "@/lib/billing/statement-files";
import {
  formatFits,
  headerCells,
  statementColumnMapSchema,
  type StatementColumnMap,
} from "@/lib/billing/statement-format";
import {
  MAX_STATEMENT_LINES,
  accountNumberEndings,
  parseStatementRows,
  statementLinesPayload,
  type ParsedStatement,
} from "@/lib/billing/statement-parse";
import { formatNaira } from "@/lib/money";
import { billingOff, canSeeArea, hasAnyPack, toAccess, type Access } from "@/lib/access";
import type { ManagerRole, Role } from "@/lib/roles";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database, Json } from "@/types/db";

import {
  deleteStatementUpload,
  readStatementFile,
  statementPath,
  type StatementFile,
} from "./statement-file";
import { matchStatementCredits } from "./payments";
import { autoMatchPayoutDebits } from "./payout-matches";
import { generic } from "./statement-formats/generic";
import { suggestFormat, templateById, type FormatSuggestion } from "./statement-formats";

/**
 * Bank statement import (slice 6.4; docs/PHASE_6.md 6.4 and decisions 22 to 25). Owner and
 * Finance import; nothing calls a bank or payment API (CLAUDE.md rule 6).
 *
 * 1. `startStatementUploadSpec`: a signed upload token for one path in the private
 *    bank-statements bucket ({organisation_id}/{account_id}/{import_id}.{ext}), after an
 *    RLS-checked read of the account. Changes no row.
 * 2. The browser uploads the file there.
 * 3. `readStatementSpec`: the server reads it back, checks its bytes and returns the top rows and
 *    a mapping (a saved format that still fits, a bank template, or a guess from the titles).
 * 4. `previewStatementSpec`: parses every row with the mapping and asks the database what it
 *    would skip and hold (`preview_statement_import`, as the user).
 * 5. `importStatementSpec`: parses again and records the import with the secret key, naming the
 *    user mutate() verified (`record_statement_import`, one transaction, audited there).
 *
 * Personal data (rule 9): narrations and references name payers and workers. They go to the
 * owner's or Finance's own browser and to the database, never to a log, an error message or
 * audit_log; refusals name rows and column letters only. The file's top rows (title rows with
 * the account number included) go back to the person's own browser for mapping; only the account
 * number's last four digits reach the database. A saved format's header titles are rebuilt here
 * from the file, never taken from the browser, and refused when they hold a 10-digit number.
 */

type Client = SupabaseClient<Database>;

export const STATEMENT_EDITORS = [
  "owner",
  "super_admin",
  "finance",
] as const satisfies readonly ManagerRole[];
/** Admin reads import summaries (counts and totals), never lines. */
export const STATEMENT_SUMMARY_READERS = [
  "owner",
  "super_admin",
  "admin",
  "finance",
] as const satisfies readonly ManagerRole[];

export function canImportStatements(who: Access | Role): boolean {
  return hasAnyPack(who, STATEMENT_EDITORS);
}

const reload = "Reload the page and try again";
const accountId = z.uuid("Choose the account the statement is for");
const fileRef = {
  accountId,
  importId: z.uuid("Upload the statement again"),
  fileExt: z.enum(["csv", "xlsx"], "Upload a CSV or Excel (.xlsx) statement"),
};

export const startStatementUploadSchema = z.object({
  accountId,
  fileName: z
    .string()
    .trim()
    .min(1, "Choose the statement file.")
    .max(255, "Rename the file to something shorter and upload it again.")
    .refine(
      (name) => statementExtensionOf(name) !== null,
      "Upload a CSV or Excel (.xlsx) file. Save PDF or .xls statements as CSV first.",
    ),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_STATEMENT_BYTES, "The file is larger than 10 MB. Export a shorter period."),
});

export const statementFileSchema = z.object(fileRef);

const formatChoice = {
  columnMap: statementColumnMapSchema,
  templateId: z
    .string()
    .regex(/^[a-z0-9][a-z0-9_-]{0,39}$/, reload)
    .nullable()
    .optional()
    .transform((v) => v ?? null)
    .refine((v) => v === null || templateById(v) !== null, reload),
};

export const previewStatementSchema = z.object({ ...fileRef, ...formatChoice });

export const importStatementSchema = z.object({
  ...fileRef,
  ...formatChoice,
  formatName: z
    .string()
    .trim()
    .max(80, "Name the format in up to 80 characters")
    .refine((v) => !/[\u0000-\u001f\u007f-\u009f<>]/.test(v), "Use letters, numbers and spaces")
    .refine((v) => !/[0-9]{10}/.test(v), "Leave account numbers out of the format's name")
    .optional()
    .transform((v) => (v ? v : null)),
});

const reason = z
  .string("Say why")
  .trim()
  .min(1, "Say why")
  .max(500, "Say why in up to 500 characters")
  .refine((v) => !/[\u0000-\u001f\u007f-\u009f<>]/.test(v), "Use letters, numbers and spaces")
  .refine((v) => !/[0-9]{10}/.test(v), "Leave account numbers out of the reason");

export const resolveDuplicateSchema = z.object({
  lineId: z.uuid(reload),
  decision: z.enum(["keep", "ignore"], "Choose keep or ignore"),
  reason,
});

export const ignoreLineSchema = z.object({ lineId: z.uuid(reload), reason });

/** Database refusals in plain English (the messages carry no narration or number). */
export function fromStatementDbError(error: Pick<PostgrestError, "code" | "message">): never {
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Your role can't import bank statements. The owner or Finance does.",
    );
  }
  if (error.code === "P0002") throw new MutationError("invalid", `${error.message} ${reload}.`);
  if (/^MLBS[1-9]$/.test(error.code) || error.code === "22023") {
    throw new MutationError("invalid", error.message, { code: error.code });
  }
  throw new Error(`Database refused the change (${error.code})`);
}

// ---------------------------------------------------------------------------
// Reads used by the writes
// ---------------------------------------------------------------------------

export interface StatementAccount {
  id: string;
  bankName: string;
  last4: string;
  status: "active" | "retired";
}

async function readAccount(
  supabase: Client,
  organisationId: string,
  id: string,
): Promise<StatementAccount> {
  const { data, error } = await supabase
    .from("organisation_bank_accounts")
    .select("id, bank_name, bank_account_last4, status")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .in("status", ["active", "retired"])
    .maybeSingle();
  if (error) throw new Error(`Could not read the account (${error.code})`);
  if (!data) {
    throw new MutationError(
      "invalid",
      "Choose one of the company's bank accounts in use or retired.",
      { accountId: "Choose the account the statement is for" },
    );
  }
  return {
    id: data.id,
    bankName: data.bank_name,
    last4: data.bank_account_last4,
    status: data.status as "active" | "retired",
  };
}

async function readUpload(
  organisationId: string,
  data: { accountId: string; importId: string; fileExt: StatementExt },
): Promise<{ path: string; file: StatementFile }> {
  const path = statementPath(organisationId, data.accountId, data.importId, data.fileExt);
  const read = await readStatementFile(path, data.fileExt);
  if (!read.ok) {
    if (!read.missing) await deleteStatementUpload(path);
    throw new MutationError("invalid", read.message, { file: read.message });
  }
  return { path, file: read.file };
}

/**
 * Refuses a file whose title rows show an account number of another account (decision 25).
 * Returns the last four digits to record, or null when the file shows none.
 */
function fileAccountLast4(
  file: StatementFile,
  statement: ParsedStatement,
  account: StatementAccount,
): string | null {
  // The rows above the first transaction read, whichever row was named as the header.
  const endings = accountNumberEndings(file.rows, statement.lines[0]?.row ?? 1);
  if (endings.length === 0) return null;
  if (endings.includes(account.last4)) return account.last4;
  const shown = endings[0]!;
  throw new MutationError(
    "invalid",
    `This statement is for another account (ending ${shown}). Choose the account ending ${account.last4} or the right file.`,
    { accountId: "Choose the account the statement is for" },
  );
}

/**
 * The column map as saved: its header titles rebuilt from the file's own header row (never the
 * browser's), refused when one holds a 10-digit number (security review L1).
 */
function savedMap(file: StatementFile, map: StatementColumnMap): StatementColumnMap {
  const headers = headerCells(file.rows, map.headerRow);
  if (headers.some((h) => /[0-9]{10}/.test(h))) {
    throw new MutationError(
      "invalid",
      `Row ${map.headerRow} holds an account number, so it isn't the row of column titles. Choose the right header row.`,
      { headerRow: "Choose the row with the column titles" },
    );
  }
  return { ...map, headers };
}

/**
 * The map a file is read with: a bank template's own map when the import names a template that
 * recognises the file (money review M1: a stale or edited map from the browser could otherwise
 * skip 6.4c's charge split under the template's name), else the person's.
 */
function mapFor(
  file: StatementFile,
  map: StatementColumnMap,
  templateId: string | null,
): StatementColumnMap {
  const template = templateId ? templateById(templateId) : null;
  if (!template?.detect(file.rows)) return map;
  return template.columnMap(file.rows) ?? map;
}

function parse(file: StatementFile, map: StatementColumnMap): ParsedStatement {
  const outcome = parseStatementRows(file.rows, map, file.numeric);
  if (!outcome.ok) throw new MutationError("invalid", outcome.message);
  if (outcome.statement.lines.length === 0) {
    throw new MutationError(
      "invalid",
      outcome.statement.refusedCount > 0
        ? `No row could be read: ${outcome.statement.refused[0]?.message ?? "check the mapping."}`
        : "The file has no statement lines below the column titles. Check the header row.",
    );
  }
  return outcome.statement;
}

/** The lines as the database functions take them: amounts as digit strings, never numbers. */
function linesJson(statement: ParsedStatement): Json {
  return statementLinesPayload(statement) as unknown as Json;
}

/**
 * A saved format made with a bank template starts from the template's own map for this file, so
 * a template that has learnt a column since (6.4c: Moniepoint's charge) is used at once.
 */
function templateStart(format: SavedFormat, rows: readonly (readonly string[])[]) {
  const template = format.templateId ? templateById(format.templateId) : null;
  const map = template?.detect(rows) ? template.columnMap(rows) : null;
  return map ?? format.columnMap;
}

const money = (kobo: bigint) => formatNaira(kobo);

// ---------------------------------------------------------------------------
// Step 1: the upload token
// ---------------------------------------------------------------------------

export interface StartedStatementUpload {
  importId: string;
  path: string;
  token: string;
  fileExt: StatementExt;
  contentType: string;
}

export const startStatementUploadSpec: MutationSpec<
  typeof startStatementUploadSchema,
  StartedStatementUpload
> = {
  area: "statements",
  schema: startStatementUploadSchema,
  roles: STATEMENT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const account = await readAccount(supabase, organisationId, data.accountId);
    const fileExt = statementExtensionOf(data.fileName) as StatementExt;
    const importId = randomUUID();
    const path = statementPath(organisationId, account.id, importId, fileExt);
    const { data: signed, error } = await createAdminSupabase()
      .storage.from(STATEMENTS_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !signed) throw new Error("Could not prepare the statement upload");
    return {
      importId,
      path,
      token: signed.token,
      fileExt,
      contentType: STATEMENT_TYPES[fileExt].mime,
    };
  },
};

// ---------------------------------------------------------------------------
// Step 3: the file's top rows and a mapping to start from
// ---------------------------------------------------------------------------

export interface SavedFormat {
  id: string;
  name: string;
  kind: "generic" | "template";
  templateId: string | null;
  columnMap: StatementColumnMap;
  fits: boolean;
  createdAt: string;
}

export interface StatementFileView {
  /** The first rows, each cell cut to 80 characters, for the mapping preview. */
  rows: string[][];
  rowCount: number;
  columnCount: number;
  suggestion: FormatSuggestion;
  savedFormats: SavedFormat[];
  /** What the form starts with: a saved format that fits, else the suggestion. */
  start: {
    columnMap: StatementColumnMap | null;
    templateId: string | null;
    savedFormatId: string | null;
  };
}

export const PREVIEW_ROWS = 15;

export const readStatementSpec: MutationSpec<typeof statementFileSchema, StatementFileView> = {
  area: "statements",
  schema: statementFileSchema,
  roles: STATEMENT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    await readAccount(supabase, organisationId, data.accountId);
    const { file } = await readUpload(organisationId, data);
    const { data: formats, error } = await supabase
      .from("statement_formats")
      .select("id, name, kind, template_id, column_map, created_at")
      .eq("organisation_id", organisationId)
      .eq("organisation_bank_account_id", data.accountId)
      .order("created_at", { ascending: false })
      .limit(20);
    if (error) throw new Error(`Could not read the saved formats (${error.code})`);
    const savedFormats: SavedFormat[] = (formats ?? []).flatMap((f) => {
      const parsed = statementColumnMapSchema.safeParse(f.column_map);
      if (!parsed.success) return [];
      return [
        {
          id: f.id,
          name: f.name,
          kind: f.kind as "generic" | "template",
          templateId: f.template_id,
          columnMap: parsed.data,
          fits: formatFits(parsed.data, file.rows),
          createdAt: f.created_at,
        },
      ];
    });
    const suggestion = suggestFormat(file.rows);
    const fitting = savedFormats.find((f) => f.fits);
    return {
      rows: file.rows.slice(0, PREVIEW_ROWS).map((row) => row.map((c) => c.slice(0, 80))),
      rowCount: file.rows.length,
      columnCount: Math.max(0, ...file.rows.slice(0, 60).map((r) => r.length)),
      suggestion,
      savedFormats,
      start: fitting
        ? {
            columnMap: templateStart(fitting, file.rows),
            templateId: fitting.templateId,
            savedFormatId: fitting.id,
          }
        : {
            columnMap: suggestion.columnMap,
            templateId: suggestion.templateId,
            savedFormatId: null,
          },
    };
  },
};

// ---------------------------------------------------------------------------
// Step 4: the preview
// ---------------------------------------------------------------------------

export interface PreviewLine {
  row: number;
  valueDate: string;
  narration: string;
  direction: "credit" | "debit";
  amount: string;
  balance: string | null;
  reference: string | null;
  kind: "transaction" | "bank_charge";
}

export interface StatementPreview {
  account: string;
  linesRead: number;
  credits: { count: number; total: string };
  debits: { count: number; total: string };
  /** Slice 6.4c: bank charge lines split from their rows (counted in debits too). */
  charges: { count: number; total: string };
  periodFrom: string | null;
  periodTo: string | null;
  openingBalance: string | null;
  closingBalance: string | null;
  balanceCheck: ParsedStatement["balanceCheck"];
  balanceMode: ParsedStatement["balanceMode"];
  /** Rows whose own balance before and after don't agree with their amount (first 20). */
  balanceFailedRows: number[];
  /** The file's own totals against the lines read (bank templates); never a refusal. */
  warnings: string[];
  refused: ParsedStatement["refused"];
  refusedCount: number;
  nonTransactionRows: number[];
  /** When this exact file was imported before into this account: the import is refused. */
  alreadyImportedAt: string | null;
  skipped: number;
  skippedFirstImportedAt: string | null;
  suspected: number;
  toAdd: number;
  sample: PreviewLine[];
}

const PREVIEW_SAMPLE = 10;

export async function previewStatement(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof previewStatementSchema>,
): Promise<StatementPreview> {
  const account = await readAccount(ctx.supabase, ctx.organisationId, data.accountId);
  const { file } = await readUpload(ctx.organisationId, data);
  const map = mapFor(file, data.columnMap, data.templateId);
  const statement = parse(file, map);
  fileAccountLast4(file, statement, account);
  savedMap(file, map);
  const template = data.templateId ? templateById(data.templateId) : null;
  const warnings =
    template?.checkSummary && template.detect(file.rows)
      ? template.checkSummary(file.rows, file.numeric, statement)
      : [];
  const { data: db, error } = await ctx.supabase.rpc("preview_statement_import", {
    p_organisation_id: ctx.organisationId,
    p_account_id: account.id,
    p_sha256: file.sha256,
    p_lines: linesJson(statement),
  });
  if (error) fromStatementDbError(error);
  const counts = (db ?? {}) as {
    already_imported_at?: string | null;
    skipped?: number;
    skipped_first_imported_at?: string | null;
    suspected?: number;
  };
  const skipped = Number(counts.skipped ?? 0);
  return {
    account: `${account.bankName} ••••${account.last4}`,
    linesRead: statement.lines.length,
    credits: { count: statement.credits.count, total: money(statement.credits.totalKobo) },
    debits: { count: statement.debits.count, total: money(statement.debits.totalKobo) },
    charges: { count: statement.charges.count, total: money(statement.charges.totalKobo) },
    periodFrom: statement.periodFrom,
    periodTo: statement.periodTo,
    openingBalance:
      statement.openingBalanceKobo === null ? null : money(statement.openingBalanceKobo),
    closingBalance:
      statement.closingBalanceKobo === null ? null : money(statement.closingBalanceKobo),
    balanceCheck: statement.balanceCheck,
    balanceMode: statement.balanceMode,
    balanceFailedRows: statement.balanceFailedRows.slice(0, 20),
    warnings: warnings.slice(0, 10),
    refused: statement.refused.slice(0, 50),
    refusedCount: statement.refusedCount,
    nonTransactionRows: statement.nonTransactionRows.slice(0, 50),
    alreadyImportedAt: counts.already_imported_at ?? null,
    skipped,
    skippedFirstImportedAt: counts.skipped_first_imported_at ?? null,
    suspected: Number(counts.suspected ?? 0),
    toAdd: statement.lines.length - skipped,
    sample: statement.lines.slice(0, PREVIEW_SAMPLE).map((line) => ({
      row: line.row,
      valueDate: line.valueDate,
      narration: line.narration,
      direction: line.direction,
      amount: money(line.amountKobo),
      balance: line.balanceKobo === null ? null : money(line.balanceKobo),
      reference: line.bankReference,
      kind: line.kind ?? "transaction",
    })),
  };
}

export const previewStatementSpec: MutationSpec<typeof previewStatementSchema, StatementPreview> = {
  area: "statements",
  schema: previewStatementSchema,
  roles: STATEMENT_EDITORS,
  run: (ctx) => previewStatement(ctx, ctx.data),
};

// ---------------------------------------------------------------------------
// Step 5: the import
// ---------------------------------------------------------------------------

export interface ImportedStatement {
  importId: string;
  linesRead: number;
  inserted: number;
  skipped: number;
  suspected: number;
  balanceCheck: "ok" | "failed" | "none";
  /** Salary debits matched to their bank files by the exact rule (slice 6.9). */
  payoutsMatched: number;
  /** Slice 6.5: credits confirmed as payments by the exact-match rule, and credits in Suggested. */
  paymentsConfirmed: number;
  paymentsSuggested: number;
}

/**
 * Whether an import's salary debits are matched to payroll bank files automatically: only for an
 * importer whose role shows Payroll (matching marks payslips paid, which is Payroll's).
 */
export function shouldAutoMatchPayouts(access: Access): boolean {
  return canSeeArea(access, "payroll");
}

export const importStatementSpec: MutationSpec<typeof importStatementSchema, ImportedStatement> = {
  area: "statements",
  schema: importStatementSchema,
  roles: STATEMENT_EDITORS,
  run: async ({ supabase, organisationId, userId, role, access, data }) => {
    const account = await readAccount(supabase, organisationId, data.accountId);
    const { path, file } = await readUpload(organisationId, data);
    const map = mapFor(file, data.columnMap, data.templateId);
    const statement = parse(file, map);
    if (statement.lines.length > MAX_STATEMENT_LINES) {
      throw new MutationError("invalid", "A statement has at most 20,000 lines.");
    }
    const last4 = fileAccountLast4(file, statement, account);
    const columnMap = savedMap(file, map);
    const template = data.templateId ? templateById(data.templateId) : null;
    const { data: result, error } = await createAdminSupabase().rpc("record_statement_import", {
      p_organisation_id: organisationId,
      p_account_id: account.id,
      p_import_id: data.importId,
      p_actor: userId,
      p_file_ext: data.fileExt,
      p_size_bytes: file.bytes,
      p_sha256: file.sha256,
      p_format: {
        name: data.formatName ?? template?.label ?? generic.defaultName,
        kind: template ? "template" : "generic",
        template_id: template?.id ?? null,
        column_map: columnMap as unknown as Json,
      },
      p_summary: {
        file_account_last4: last4,
        opening_balance_kobo: statement.openingBalanceKobo?.toString() ?? null,
        closing_balance_kobo: statement.closingBalanceKobo?.toString() ?? null,
        refused_count: statement.refusedCount,
        refused_rows: statement.refused.map((r) => ({
          row: r.row,
          column: r.column,
          message: r.message.slice(0, 300),
        })),
        non_transaction_count: statement.nonTransactionRows.length,
        // Slice 6.4c: the server's own check (per row, refused rows included), so the stored
        // flag agrees with the preview; the database can only make it worse.
        balance_check: statement.balanceCheck,
        balance_failed_rows: statement.balanceFailedRows,
      },
      p_lines: linesJson(statement),
    });
    if (error) {
      // A refused import is never retried with this upload: a new one starts over.
      if (/^MLBS[1-9]$/.test(error.code)) await deleteStatementUpload(path);
      fromStatementDbError(error);
    }
    const r = result as {
      import_id: string;
      lines_read: number;
      inserted: number;
      skipped: number;
      suspected: number;
      balance_check: "ok" | "failed" | "none";
    };
    // Slice 6.9: exact salary debits are matched to their bank files with nobody touching them.
    // CR.4 (security re-review L4): not when the importer's role hides Payroll; the debits wait
    // for someone who sees it.
    const payouts = shouldAutoMatchPayouts(access ?? toAccess(role))
      ? await autoMatchPayoutDebits(organisationId, r.import_id)
      : { checked: 0, matched: 0 };
    // Slice 6.5: credits are scored against open invoices; an exact match (amount and invoice
    // number) is confirmed as a payment with nobody touching it; the rest wait in Suggested.
    // Slice 12.0: with Clients and billing off there is no invoice to match; money in stays a line.
    const credits = billingOff(access ?? toAccess(role))
      ? { confirmed: 0, suggested: 0 }
      : await matchStatementCredits(supabase, organisationId, r.import_id);
    return {
      importId: r.import_id,
      payoutsMatched: payouts.matched,
      paymentsConfirmed: credits.confirmed,
      paymentsSuggested: credits.suggested,
      linesRead: r.lines_read,
      inserted: r.inserted,
      skipped: r.skipped,
      suspected: r.suspected,
      balanceCheck: r.balance_check,
    };
  },
};

// ---------------------------------------------------------------------------
// Line status: suspected duplicates and ignoring a line
// ---------------------------------------------------------------------------

export const resolveDuplicateSpec: MutationSpec<typeof resolveDuplicateSchema, { lineId: string }> =
  {
    area: "statements",
    schema: resolveDuplicateSchema,
    roles: STATEMENT_EDITORS,
    run: async ({ supabase, organisationId, data }) => {
      const { error } = await supabase.rpc("resolve_suspected_duplicate", {
        p_organisation_id: organisationId,
        p_line_id: data.lineId,
        p_decision: data.decision,
        p_reason: data.reason,
      });
      if (error) fromStatementDbError(error);
      return { lineId: data.lineId };
    },
  };

export const ignoreLineSpec: MutationSpec<typeof ignoreLineSchema, { lineId: string }> = {
  area: "statements",
  schema: ignoreLineSchema,
  roles: STATEMENT_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("ignore_statement_line", {
      p_organisation_id: organisationId,
      p_line_id: data.lineId,
      p_reason: data.reason,
    });
    if (error) fromStatementDbError(error);
    return { lineId: data.lineId };
  },
};
