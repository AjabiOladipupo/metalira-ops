import { z } from "zod";

/**
 * Statement formats (slice 6.4; docs/PHASE_6.md decision 22). Isomorphic and pure.
 *
 * A format says where each value sits in a bank's CSV or Excel export: which row holds the
 * column titles, and which column is the value date (and whether numeric dates are day first),
 * the narration, the money (a credit and a debit column, one signed amount, or an amount with a
 * DR/CR column), the running balance and the bank's reference. The person maps it once per
 * company account and it is saved as that account's format (`statement_formats.column_map`).
 *
 * The same shape serves bank templates later (src/server/business/collections/
 * statement-formats/): a template is code that recognises a bank's export and returns a column
 * map, so adding one needs no schema change.
 *
 * `headers` keeps the header row as read, so a saved format is offered for a new file only when
 * that file's titles still sit in the same columns.
 */

export const MAX_STATEMENT_COLUMNS = 50;
export const MAX_HEADER_ROW = 50;

export const DATE_ORDERS = ["dmy", "mdy"] as const;
export type DateOrder = (typeof DATE_ORDERS)[number];

export const AMOUNT_MODES = ["split", "signed", "drcr"] as const;
export type AmountMode = (typeof AMOUNT_MODES)[number];

const column = z
  .number("Choose a column")
  .int("Choose a column")
  .min(0, "Choose a column")
  .max(MAX_STATEMENT_COLUMNS - 1, "Choose a column");

const amountSchema = z.discriminatedUnion("mode", [
  z.object({ mode: z.literal("split"), creditColumn: column, debitColumn: column }),
  z.object({
    mode: z.literal("signed"),
    amountColumn: column,
    /** Which sign a credit has; positive unless the bank exports from its own side. */
    creditSign: z.enum(["positive", "negative"]).optional(),
  }),
  z.object({ mode: z.literal("drcr"), amountColumn: column, drcrColumn: column }),
]);

export const statementColumnMapSchema = z
  .object({
    version: z.literal(1),
    headerRow: z
      .number("Say which row holds the column titles")
      .int()
      .min(1, "Say which row holds the column titles")
      .max(MAX_HEADER_ROW, `The column titles must be in the first ${MAX_HEADER_ROW} rows`),
    dateColumn: column,
    dateOrder: z.enum(DATE_ORDERS),
    narrationColumn: column,
    amount: amountSchema,
    balanceColumn: column.nullable(),
    /**
     * Slice 6.4b: the balance before each line, for exports that show both a balance before and a
     * balance after on every row (`balanceColumn` is then the balance after). Each row is checked
     * on its own (before − debit + credit = after) instead of against the row above. Left out of
     * maps saved before 6.4b.
     */
    balanceBeforeColumn: column.nullable().optional(),
    /**
     * Slice 6.4c: exports whose settlement amount (the debit or credit column) has the bank's
     * charge folded in, with the transaction amount and the charge in columns of their own
     * (Moniepoint: settlement debit = amount + charge, settlement credit = amount − charge). A
     * row with a charge becomes two lines: the transaction at its own amount and a bank charge
     * debit. Both or neither; split money only. Left out of maps saved before 6.4c.
     */
    transactionAmountColumn: column.nullable().optional(),
    chargeColumn: column.nullable().optional(),
    referenceColumn: column.nullable(),
    headers: z.array(z.string().max(80)).max(MAX_STATEMENT_COLUMNS),
  })
  .superRefine((map, ctx) => {
    if (map.balanceColumn === null && map.balanceBeforeColumn != null) {
      ctx.addIssue({
        code: "custom",
        message: "Choose the balance after column too, or leave the balance before out.",
      });
      return;
    }
    if ((map.chargeColumn == null) !== (map.transactionAmountColumn == null)) {
      ctx.addIssue({
        code: "custom",
        message: "Choose both the transaction amount and the charge column, or neither.",
      });
      return;
    }
    if (map.chargeColumn != null && map.amount.mode !== "split") {
      ctx.addIssue({
        code: "custom",
        message: "A charge column needs separate credit and debit columns.",
      });
      return;
    }
    const used = mappedColumns(map);
    const seen = new Set<number>();
    for (const [, index] of used) {
      if (seen.has(index)) {
        ctx.addIssue({
          code: "custom",
          message: "Each column can be used once. Choose a different column for each value.",
        });
        return;
      }
      seen.add(index);
    }
  });

export type StatementColumnMap = z.output<typeof statementColumnMapSchema>;

/** Every mapped value with its column, in a stable order. */
export function mappedColumns(
  map: Pick<
    StatementColumnMap,
    | "dateColumn"
    | "narrationColumn"
    | "amount"
    | "balanceColumn"
    | "balanceBeforeColumn"
    | "transactionAmountColumn"
    | "chargeColumn"
    | "referenceColumn"
  >,
): [string, number][] {
  const out: [string, number][] = [
    ["Date", map.dateColumn],
    ["Narration", map.narrationColumn],
  ];
  if (map.amount.mode === "split") {
    out.push(["Credit", map.amount.creditColumn], ["Debit", map.amount.debitColumn]);
  } else if (map.amount.mode === "signed") {
    out.push(["Amount", map.amount.amountColumn]);
  } else {
    out.push(["Amount", map.amount.amountColumn], ["DR/CR", map.amount.drcrColumn]);
  }
  if (map.balanceColumn !== null) out.push(["Balance", map.balanceColumn]);
  if (map.balanceBeforeColumn !== null && map.balanceBeforeColumn !== undefined) {
    out.push(["Balance before", map.balanceBeforeColumn]);
  }
  if (map.transactionAmountColumn != null) {
    out.push(["Transaction amount", map.transactionAmountColumn]);
  }
  if (map.chargeColumn != null) out.push(["Charge", map.chargeColumn]);
  if (map.referenceColumn !== null) out.push(["Reference", map.referenceColumn]);
  return out;
}

/** A column's letter as a spreadsheet shows it (0 → A, 26 → AA). */
export function columnLetter(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

export function normaliseHeader(cell: string): string {
  return cell
    .toLowerCase()
    .replace(/[^a-z0-9/]+/g, " ")
    .trim();
}

/** The header row as stored with a format: trimmed, at most 80 characters a cell. */
export function headerCells(rows: readonly (readonly string[])[], headerRow: number): string[] {
  return (rows[headerRow - 1] ?? [])
    .slice(0, MAX_STATEMENT_COLUMNS)
    .map((cell) => cell.trim().slice(0, 80));
}

/**
 * True when a saved format fits a file: every mapped column's title in the file's header row is
 * the one saved (compared without case or punctuation).
 */
export function formatFits(map: StatementColumnMap, rows: readonly (readonly string[])[]): boolean {
  const header = rows[map.headerRow - 1];
  if (!header) return false;
  return mappedColumns(map).every(([, index]) => {
    const saved = map.headers[index];
    const now = header[index];
    return (
      saved !== undefined &&
      now !== undefined &&
      normaliseHeader(saved) !== "" &&
      normaliseHeader(saved) === normaliseHeader(now)
    );
  });
}

const DATE_TITLES = [/^value ?date$/, /^val ?date$/, /date/];
const NARRATION_TITLES = [
  /narration/,
  /description/,
  /details/,
  /remarks?/,
  /particulars/,
  /^memo$/,
];
const CREDIT_TITLES = [/^credits?( amount)?$/, /^cr$/, /^deposits?$/, /^money in$/, /lodgement/];
const DEBIT_TITLES = [/^debits?( amount)?$/, /^dr$/, /^withdrawals?$/, /^money out$/];
const AMOUNT_TITLES = [/^(transaction )?amount$/];
const DRCR_TITLES = [/^(dr ?\/ ?cr|cr ?\/ ?dr|d ?\/ ?c|c ?\/ ?d|dr cr|cr dr|type)$/];
const BALANCE_TITLES = [/balance/];
const REFERENCE_TITLES = [/reference/, /^ref( no)?$/, /^ref /, /transaction id/, /cheque/];

function findColumn(
  header: readonly string[],
  patterns: readonly RegExp[],
  taken: Set<number>,
): number | null {
  const names = header.map(normaliseHeader);
  for (const pattern of patterns) {
    const index = names.findIndex((name, i) => !taken.has(i) && name !== "" && pattern.test(name));
    if (index !== -1) return index;
  }
  return null;
}

/** Day first (Nigerian banks) unless a numeric date's second part can only be a day. */
export function guessDateOrder(
  rows: readonly (readonly string[])[],
  headerRow: number,
  dateColumn: number,
): DateOrder {
  for (const row of rows.slice(headerRow, headerRow + 200)) {
    const match = /^\s*([0-9]{1,2})[/.-]([0-9]{1,2})[/.-][0-9]{4}/.exec(row[dateColumn] ?? "");
    if (!match) continue;
    if (Number(match[1]) > 12) return "dmy";
    if (Number(match[2]) > 12) return "mdy";
  }
  return "dmy";
}

/**
 * A first guess at the mapping from the column titles: the first of the top 30 rows that has a
 * date, a narration and money columns. Null when none does; the person maps it by hand.
 */
export function suggestColumnMap(rows: readonly (readonly string[])[]): StatementColumnMap | null {
  for (let r = 0; r < Math.min(rows.length, 30); r += 1) {
    const header = (rows[r] ?? []).slice(0, MAX_STATEMENT_COLUMNS);
    const taken = new Set<number>();
    const take = (patterns: readonly RegExp[]) => {
      const index = findColumn(header, patterns, taken);
      if (index !== null) taken.add(index);
      return index;
    };
    const dateColumn = take(DATE_TITLES);
    const narrationColumn = take(NARRATION_TITLES);
    if (dateColumn === null || narrationColumn === null) continue;
    const balanceColumn = take(BALANCE_TITLES);
    const referenceColumn = take(REFERENCE_TITLES);
    const creditColumn = take(CREDIT_TITLES);
    const debitColumn = take(DEBIT_TITLES);
    let amount: StatementColumnMap["amount"] | null = null;
    if (creditColumn !== null && debitColumn !== null) {
      amount = { mode: "split", creditColumn, debitColumn };
    } else {
      const amountColumn = take(AMOUNT_TITLES);
      const drcrColumn = take(DRCR_TITLES);
      if (amountColumn !== null && drcrColumn !== null) {
        amount = { mode: "drcr", amountColumn, drcrColumn };
      } else if (amountColumn !== null) {
        amount = { mode: "signed", amountColumn };
      }
    }
    if (!amount) continue;
    const headerRow = r + 1;
    return {
      version: 1,
      headerRow,
      dateColumn,
      dateOrder: guessDateOrder(rows, headerRow, dateColumn),
      narrationColumn,
      amount,
      balanceColumn,
      referenceColumn,
      headers: headerCells(rows, headerRow),
    };
  }
  return null;
}
