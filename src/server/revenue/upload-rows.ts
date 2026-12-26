/**
 * Slice 6.3c: what each row of an uploaded supplier list would become. Pure: the preview and the
 * confirm both run it, so what is saved is what was shown. The database checks everything again.
 */
import { bankFromNameExact } from "@/lib/banks";
import { NIGERIAN_STATES } from "@/lib/company";
import { sameName } from "@/lib/contractors";
import { formatDate } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import { hasPersonalNumber } from "@/lib/personal-number";
import {
  BILL_CATEGORIES,
  BILL_CATEGORY_LABELS,
  billRateBps,
  nameWords,
  possibleRepeats,
  sameSupplierName,
  type BillCategory,
  type BillLike,
} from "@/lib/suppliers/bills";
import {
  titleKey,
  type ColumnChoice,
  type PreviewRow,
  type RowChoice,
  type UploadDates,
  type UploadField,
  type UploadFileRow,
} from "@/lib/suppliers/upload";
import { parseImportDate, parseImportNaira } from "@/server/people/import/values";

export interface KnownSupplier {
  id: string;
  name: string;
  resident: boolean;
  hasTin: boolean;
  archived: boolean;
}

export interface FileAccount {
  bankCode: string;
  bankName: string;
  accountName: string;
  number: string;
}

/** How an account in the file compares with the supplier's account on record. */
export type AccountState = "new" | "same" | "waiting" | "changed" | "blocked";

export interface UploadContext {
  /** The file's column titles, to spot what says a bill is already paid. */
  headers: readonly string[];
  today: string;
  suppliers: readonly KnownSupplier[];
  bills: readonly BillLike[];
  requireRequest: boolean;
  requestIds: ReadonlySet<string>;
  /** Owners and Finance with Payroll shown. Anyone else's upload saves no account. */
  canSetAccounts: boolean;
  compareAccount: (supplierId: string, account: FileAccount) => AccountState;
  /** Contractor payments not rejected, cancelled or bounced, as the person may read them. */
  contractorPayments: readonly ContractorPaid[];
}

export interface ContractorPaid {
  supplierId: string;
  /** Before VAT. */
  grossKobo: bigint;
  description: string;
}

export interface PlannedRow {
  view: PreviewRow;
  /** Set unless the row needs fixing. */
  plan: {
    supplierKey: string;
    supplierId: string | null;
    newSupplier: {
      name: string;
      kind: string;
      resident: boolean;
      state: string | null;
      tin: string | null;
    } | null;
    account: FileAccount | null;
    amountKobo: bigint;
    vatKobo: bigint;
    billFor: BillCategory;
    taxKobo: bigint | null;
    taxReason: string | null;
    description: string | null;
    requestId: string | null;
  } | null;
}

const CATEGORY_BY_TITLE = new Map<string, BillCategory>(
  BILL_CATEGORIES.flatMap((c) => [
    [titleKey(c), c],
    [titleKey(BILL_CATEGORY_LABELS[c]), c],
  ]),
);

const BAD_TEXT = /[\p{Cc}<>]/u;
const FORMULA_START = /^[=+@-]/;

function money(raw: string): bigint | null {
  const check = parseImportNaira(raw.replace(/^\s*(₦|NGN)\s*/i, ""));
  return check.ok ? check.value : null;
}

/**
 * An Excel number cell stores a float, so 1234.56 may arrive as 1234.5600000000002: rounded half up
 * to the kobo, once, on the digits. `changed` when that is more than the float's own noise. Typed
 * and CSV text is never rounded.
 */
function numberCellMoney(raw: string): { kobo: bigint | null; changed: boolean } {
  const parts = /^(\d+)\.(\d{3,})$/.exec(raw);
  if (!parts) return { kobo: money(raw), changed: false };
  const [, whole, fraction] = parts as unknown as [string, string, string];
  const rounded =
    BigInt(whole) * 100n + BigInt(fraction.slice(0, 2)) + (fraction[2]! >= "5" ? 1n : 0n);
  const kobo = money(`${rounded / 100n}.${String(rounded % 100n).padStart(2, "0")}`);
  const noise = /^(0{6}|9{6})/.test(fraction.slice(2));
  return { kobo, changed: !noise };
}

/** Columns that say how much of a bill is already paid, or is left. */
const PAID_TITLE = /\bpaid\b/;
const BALANCE_TITLE = /\b(balance|outstanding)\b/;
const NOT_PAID = /^(|-|no|nil|(₦|ngn)?\s*0+(\.0+)?)$/i;

/** The invoice number standing on its own in the text, not inside a longer word or number. */
function mentions(description: string, invoiceNumber: string): boolean {
  const number = invoiceNumber.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\p{L}\\p{N}])${number}(?![\\p{L}\\p{N}])`, "iu").test(description);
}

const addDays = (iso: string, days: number) =>
  new Date(Date.parse(`${iso}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);

export function planUpload(
  rows: readonly UploadFileRow[],
  columns: ColumnChoice,
  dates: UploadDates,
  choices: Record<string, RowChoice>,
  context: UploadContext,
): PlannedRow[] {
  const byName = new Map<string, KnownSupplier[]>();
  const byId = new Map(context.suppliers.map((s) => [s.id, s]));
  for (const s of context.suppliers) {
    const key = nameWords(s.name);
    byName.set(key, [...(byName.get(key) ?? []), s]);
  }
  const billsByName = new Map<string, { name: string; bills: BillLike[] }>();
  for (const b of context.bills) {
    const name = byId.get(b.supplierId)?.name ?? b.supplierId;
    const group = billsByName.get(nameWords(name)) ?? { name, bills: [] };
    group.bills.push(b);
    billsByName.set(nameWords(name), group);
  }
  const inFile: { line: number; name: string; bill: BillLike }[] = [];

  // Money already paid: columns nobody matched to a field.
  const matched = new Set(Object.values(columns));
  const paidColumns: { at: number; title: string; balance: boolean }[] = [];
  context.headers.forEach((title, at) => {
    const key = titleKey(title);
    if (matched.has(at)) return;
    if (BALANCE_TITLE.test(key)) paidColumns.push({ at, title, balance: true });
    else if (PAID_TITLE.test(key)) paidColumns.push({ at, title, balance: false });
  });

  // A new supplier's tax number, written on one of their rows, serves the others.
  const tinOfRow = (row: UploadFileRow) =>
    columns.tin === undefined
      ? ""
      : (row.cells[columns.tin] ?? "").replace(/\s/g, "").toUpperCase();
  const tins = new Map<string, Set<string>>();
  for (const row of rows) {
    const tin = tinOfRow(row);
    if (!tin || columns.supplier === undefined) continue;
    const key = nameWords(row.cells[columns.supplier] ?? "");
    tins.set(key, (tins.get(key) ?? new Set()).add(tin));
  }

  const planned = rows.map((row): PlannedRow => {
    const cell = (field: UploadField) => {
      const at = columns[field];
      return at === undefined ? "" : (row.cells[at] ?? "").trim();
    };
    const choice = choices[String(row.line)] ?? {};
    const problems: string[] = [];
    const notes: string[] = [];

    // ----- The supplier -------------------------------------------------------------------------
    const name = cell("supplier").replace(/\s+/g, " ");
    let existing: KnownSupplier | null = null;
    let isNew = false;
    let options: KnownSupplier[] = [];
    if (!name) problems.push("No supplier name.");
    else if (name.length > 100 || BAD_TEXT.test(name) || FORMULA_START.test(name)) {
      problems.push("The supplier name can't be used. Shorten it or remove the symbols.");
    } else {
      const exact = byName.get(nameWords(name)) ?? [];
      options =
        exact.length > 0
          ? exact
          : context.suppliers.filter((s) => !s.archived && sameName(s.name, name));
      if (exact.length === 1) existing = exact[0]!;
      else if (options.length === 0) isNew = true;
      else if (choice.supplier === "new" && exact.length === 0) isNew = true;
      else {
        existing = options.find((s) => s.id === choice.supplier) ?? null;
        if (!existing) problems.push("Choose which supplier this is.");
      }
      if (existing?.archived) {
        problems.push("This supplier is archived. An owner or Finance can restore them.");
      }
    }

    const filled = tins.get(nameWords(name));
    const tin = tinOfRow(row) || (isNew && filled?.size === 1 ? [...filled][0]! : "");
    const tinOk = /^[A-Z0-9-]{8,20}$/.test(tin) && tin.replace(/\D/g, "").length >= 8;
    let newSupplier: NonNullable<PlannedRow["plan"]>["newSupplier"] = null;
    if (isNew) {
      const kind = choice.kind || "";
      const resident = choice.resident || "";
      const state = (NIGERIAN_STATES as readonly string[]).includes(choice.state ?? "")
        ? choice.state!
        : "";
      if (!kind) problems.push("New supplier: choose company or individual.");
      if (!resident) problems.push("New supplier: say whether they are resident in Nigeria.");
      if (kind === "individual" && resident === "yes" && !state) {
        problems.push("Choose the State they live or are based in. Their tax is paid to it.");
      }
      if (tin && !tinOk) problems.push("The tax number (TIN) can't be read. Correct it.");
      newSupplier = {
        name,
        kind,
        resident: resident === "yes",
        state: state || null,
        tin: tin || null,
      };
    } else if (existing && tin && !existing.hasTin) {
      notes.push(
        "This supplier has no tax number on record, so the tax is doubled. To use the one in the file, add it on their page first.",
      );
    }
    const resident = existing ? existing.resident : (newSupplier?.resident ?? true);
    const hasTin = existing ? existing.hasTin : Boolean(newSupplier?.tin);

    // ----- The invoice ----------------------------------------------------------------------------
    const invoiceNumber = cell("invoiceNumber");
    if (!invoiceNumber) problems.push("No invoice number.");
    else if (
      invoiceNumber.length > 60 ||
      BAD_TEXT.test(invoiceNumber) ||
      /^[=+@]/.test(invoiceNumber)
    ) {
      problems.push("The invoice number can't be used.");
    }

    const readDate = (field: "invoiceDate" | "dueDate", label: string) => {
      const raw = cell(field) || dates[field];
      if (!raw) {
        problems.push(`No ${label}. Give one for rows without it.`);
        return "";
      }
      const parsed = parseImportDate(raw);
      if (!parsed.ok) {
        problems.push(`The ${label} can't be read. Write it as 31/01/2027.`);
        return "";
      }
      return parsed.value;
    };
    const invoiceDate = readDate("invoiceDate", "invoice date");
    const dueDate = readDate("dueDate", "due date");
    if (invoiceDate && (invoiceDate < "2020-01-01" || invoiceDate > addDays(context.today, 31))) {
      problems.push(`Check the invoice date, ${formatDate(invoiceDate)}.`);
    }
    if (invoiceDate && dueDate && (dueDate < invoiceDate || dueDate > addDays(invoiceDate, 1100))) {
      problems.push("The due date is on or after the invoice date, within three years.");
    }

    const moneyAt = (at: number | undefined, label: string) => {
      const raw = at === undefined ? "" : (row.cells[at] ?? "").trim();
      if (!row.numeric?.[at ?? -1]) return money(raw);
      const read = numberCellMoney(raw);
      if (read.changed && read.kobo !== null) {
        notes.push(`${label} ${raw} in the file is read as ${formatNaira(toKobo(read.kobo))}.`);
      }
      return read.kobo;
    };
    const amount = moneyAt(columns.amount, "The amount");
    if (amount === null || amount <= 0n) problems.push("The amount can't be read.");
    const vat = cell("vat") ? moneyAt(columns.vat, "The VAT") : 0n;
    if (vat === null) problems.push("The VAT can't be read.");
    else if (amount !== null && vat > amount) {
      problems.push("VAT can't be more than the amount before VAT.");
    }

    for (const column of paidColumns) {
      const raw = (row.cells[column.at] ?? "").trim();
      if (column.balance) {
        if (!raw || amount === null || vat === null) continue;
        if (moneyAt(column.at, "The balance") !== amount + vat) {
          problems.push(
            `"${column.title}" says ${raw}, not the bill's total of ${formatNaira(toKobo(amount + vat))}. A part-paid bill isn't uploaded: check what is still owed and enter it yourself.`,
          );
        }
      } else if (!NOT_PAID.test(raw)) {
        problems.push(
          `"${column.title}" says ${raw}. A bill already paid, in full or in part, isn't uploaded: check what is still owed and enter it yourself.`,
        );
      }
    }

    const description = cell("description");
    if (description.length > 200 || BAD_TEXT.test(description) || hasPersonalNumber(description)) {
      problems.push("What it is for: up to 200 characters, without account or identity numbers.");
    }

    // ----- Tax: never guessed ---------------------------------------------------------------------
    const work = cell("work");
    const billFor = choice.billFor || CATEGORY_BY_TITLE.get(titleKey(work)) || "";
    let typedTax: bigint | null = null;
    let taxReason: string | null = null;
    let taxKobo: bigint | null = null;
    if (!billFor) problems.push("Choose what the bill is for.");
    else if (amount !== null) {
      const rate = billRateBps(billFor, resident, hasTin);
      if (rate !== null) {
        // Half up to the kobo, as the database does.
        taxKobo = (amount * BigInt(rate) + 5000n) / 10_000n;
      } else {
        const typed = choice.tax?.trim() ? money(choice.tax.trim()) : 0n;
        const reason = choice.taxReason?.trim() ?? "";
        if (typed === null || typed > amount) {
          problems.push("Check the tax to take.");
        } else if (typed > 0n) {
          typedTax = taxKobo = typed;
        } else if (!reason || reason.length > 500 || hasPersonalNumber(reason)) {
          problems.push("Type the tax to take, or say why there is none.");
        } else {
          taxReason = reason;
          taxKobo = 0n;
        }
      }
    }

    const requestId = choice.requestId || null;
    if (requestId && !context.requestIds.has(requestId)) {
      problems.push("That purchase request isn't approved. Choose another.");
    } else if (context.requireRequest && !requestId) {
      problems.push("Choose the approved purchase request. Your company asks for one.");
    }

    // ----- The account: never applied here --------------------------------------------------------
    let account: FileAccount | null = null;
    const digits = cell("accountNumber").replace(/[\s-]/g, "");
    if (digits && !context.canSetAccounts) {
      notes.push("The account in the file isn't saved. An owner or Finance adds it.");
    } else if (digits) {
      const bank = bankFromNameExact(cell("bankName"));
      const accountName = cell("accountName") || name;
      const isNumberCell = row.numeric?.[columns.accountNumber!] ?? false;
      if (!/^\d{10}$/.test(digits)) {
        problems.push(
          isNumberCell && /^\d{1,9}$/.test(digits)
            ? "The account number lost its leading zero. Format that column as text and upload again."
            : "An account number is 10 digits.",
        );
      } else if (!bank) {
        problems.push("The bank name isn't recognised. Write it as on your bank's list.");
      } else if (
        accountName.length > 100 ||
        BAD_TEXT.test(accountName) ||
        FORMULA_START.test(accountName)
      ) {
        problems.push("The account name can't be used.");
      } else {
        account = { bankCode: bank.code, bankName: bank.name, accountName, number: digits };
        const state = existing ? context.compareAccount(existing.id, account) : "new";
        const shown = `${bank.name}, ending ${digits.slice(-4)}`;
        if (state === "new") {
          notes.push(
            `Account ${shown} (${accountName}) goes to a second person to approve. The first payment waits for that and 72 hours more.`,
          );
        } else if (state === "changed") {
          notes.push(
            `Different account from the one on record. ${shown} (${accountName}) is not applied: it goes to a second person to approve. The account on record stays until then.`,
          );
        } else {
          if (state === "blocked") {
            notes.push(
              `Different account (${shown}). Not saved: another account is already waiting for approval.`,
            );
          }
          if (state === "waiting") notes.push("This account is already waiting for approval.");
          account = null;
        }
      }
    }

    const supplierKey = existing?.id ?? `new:${nameWords(name)}`;
    const view: PreviewRow = {
      line: row.line,
      status: problems.length > 0 ? "fix" : "ready",
      problems,
      notes,
      supplierName: existing?.name ?? name,
      isNewSupplier: isNew,
      supplierOptions:
        existing && options.length === 1 && nameWords(existing.name) === nameWords(name)
          ? []
          : options.map((s) => ({ id: s.id, name: s.name })),
      invoiceNumber,
      invoiceDate,
      dueDate,
      amountKobo: amount === null ? "" : String(amount),
      vatKobo: vat === null ? "" : String(vat),
      fileWork: work && !CATEGORY_BY_TITLE.has(titleKey(work)) ? work.slice(0, 80) : "",
      billFor,
      taxKobo: taxKobo === null ? "" : String(taxKobo),
    };
    if (problems.length > 0) return { view, plan: null };

    // ----- Possible repeats, against bills on record and earlier rows ---------------------------
    // The same supplier or a similar name, as on the bills list.
    const supplierName = existing?.name ?? name;
    const alike = (other: string) => sameSupplierName(supplierName, other);
    const bill: BillLike = {
      id: `row-${row.line}`,
      supplierId: "same",
      invoiceNumber,
      invoiceDate,
      totalKobo: amount! + vat!,
      status: "waiting",
    };
    const found = possibleRepeats(
      bill,
      [...billsByName.values()]
        .filter((g) => alike(g.name))
        .flatMap((g) => g.bills.map((b) => ({ ...b, supplierId: "same" }))),
    );
    const inThis = possibleRepeats(
      bill,
      inFile.filter((b) => alike(b.name)).map((b) => b.bill),
    );
    if (found.length > 0) {
      view.status = "repeat";
      view.notes.unshift(
        found[0]!.why === "number"
          ? "A bill with this invoice number is already recorded for this supplier."
          : "A bill with the same total and date is already recorded for this supplier.",
      );
    } else if (inThis.length > 0) {
      view.status = "repeat";
      const other = inFile.find((b) => b.bill.id === inThis[0]!.bill.id)!;
      view.notes.unshift(`Looks like row ${other.line} of this file.`);
    }
    const paidAsContractor = context.contractorPayments.some(
      (p) =>
        p.supplierId === existing?.id &&
        (p.grossKobo === amount || mentions(p.description, invoiceNumber)),
    );
    if (paidAsContractor) {
      view.status = "repeat";
      view.notes.unshift(
        "This supplier has a contractor payment with the same amount before VAT or this invoice number. Check it isn't the same bill.",
      );
    }
    inFile.push({ line: row.line, name: supplierName, bill });

    return {
      view,
      plan: {
        supplierKey,
        supplierId: existing?.id ?? null,
        newSupplier,
        account,
        amountKobo: amount!,
        vatKobo: vat!,
        billFor: billFor as BillCategory,
        taxKobo: typedTax,
        taxReason,
        description: description || null,
        requestId,
      },
    };
  });

  // One supplier, one set of details and one account in a file.
  const groups = new Map<string, PlannedRow[]>();
  for (const p of planned) {
    if (p.plan) groups.set(p.plan.supplierKey, [...(groups.get(p.plan.supplierKey) ?? []), p]);
  }
  for (const group of groups.values()) {
    const differ = (values: (string | null)[]) => new Set(values.filter(Boolean)).size > 1;
    const problem = differ(
      group.map((p) => {
        const s = p.plan!.newSupplier;
        return s && JSON.stringify([s.kind, s.resident, s.state, s.tin]);
      }),
    )
      ? "Rows for this new supplier disagree on company or individual, residence, State or tax number."
      : differ(
            group.map((p) => {
              const a = p.plan!.account;
              return a && `${a.bankCode}:${a.number}`;
            }),
          )
        ? "Rows for this supplier give different accounts. Keep one."
        : null;
    if (!problem) continue;
    for (const p of group) {
      p.view.status = "fix";
      p.view.problems.push(problem);
      p.plan = null;
    }
  }
  return planned;
}
