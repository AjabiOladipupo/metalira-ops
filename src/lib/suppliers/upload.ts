/**
 * Slice 6.3c: the uploaded list of suppliers still to be paid (docs/PHASE_12_WAVE_6.md "What 6.3c
 * built"). Pure, and safe in the browser: the fields a column can be matched to and what the screen
 * and the server pass each other.
 */
import type { BillCategory } from "./bills";

export const UPLOAD_MAX_ROWS = 500;
/** A server action takes at most 2 MB (next.config.ts). */
export const UPLOAD_MAX_BYTES = 1_500_000;

export const UPLOAD_FIELDS = [
  "supplier",
  "amount",
  "invoiceNumber",
  "dueDate",
  "invoiceDate",
  "vat",
  "bankName",
  "accountNumber",
  "accountName",
  "work",
  "tin",
  "description",
] as const;
export type UploadField = (typeof UPLOAD_FIELDS)[number];

export const REQUIRED_FIELDS: readonly UploadField[] = ["supplier", "amount", "invoiceNumber"];

export const UPLOAD_FIELD_LABELS: Record<UploadField, string> = {
  supplier: "Supplier",
  amount: "Amount before VAT",
  invoiceNumber: "Invoice number",
  dueDate: "Due date",
  invoiceDate: "Invoice date",
  vat: "VAT",
  bankName: "Bank",
  accountNumber: "Account number",
  accountName: "Account name",
  work: "Kind of work (for tax)",
  tin: "Tax number (TIN)",
  description: "What it is for",
};

const SYNONYMS: Record<UploadField, readonly string[]> = {
  supplier: ["supplier", "supplier name", "vendor", "vendor name", "payee", "name"],
  amount: ["amount before vat", "net amount", "amount", "amount naira"],
  invoiceNumber: ["invoice number", "invoice no", "invoice", "inv no", "reference"],
  dueDate: ["due date", "date due", "pay by"],
  invoiceDate: ["invoice date", "date"],
  vat: ["vat", "vat amount"],
  bankName: ["bank", "bank name"],
  accountNumber: ["account number", "account no", "account", "nuban"],
  accountName: ["account name"],
  work: ["kind of work", "tax", "tax type", "category"],
  tin: ["tin", "tax number", "tax identification number"],
  description: ["description", "details", "narration", "what it is for"],
};

export const titleKey = (title: string) =>
  title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Which column (0 based) each field is read from. */
export type ColumnChoice = Partial<Record<UploadField, number>>;

/** The company's remembered titles first, then the usual ones. One column feeds one field. */
export function guessColumns(
  headers: readonly string[],
  remembered: Partial<Record<UploadField, string>> | null,
): ColumnChoice {
  const keys = headers.map(titleKey);
  const chosen: ColumnChoice = {};
  const used = new Set<number>();
  const take = (field: UploadField, wanted: readonly string[]) => {
    if (chosen[field] !== undefined) return;
    for (const title of wanted) {
      const at = keys.findIndex((k, i) => k === titleKey(title) && !used.has(i));
      if (at >= 0) {
        chosen[field] = at;
        used.add(at);
        return;
      }
    }
  };
  for (const field of UPLOAD_FIELDS) {
    const title = remembered?.[field];
    if (title) take(field, [title]);
  }
  const rememberedAmount = chosen.amount !== undefined;
  for (const field of UPLOAD_FIELDS) take(field, SYNONYMS[field]);
  // A wrong amount column pays a wrong figure: where the titles don't settle it, the person does.
  if (!rememberedAmount && chosen.amount !== undefined) {
    const bare = ["amount", "amount naira"];
    const net = keys.includes("net amount") && keys.some((k) => bare.includes(k));
    if (net || (chosen.vat !== undefined && bare.includes(keys[chosen.amount]!))) {
      delete chosen.amount;
    }
  }
  return chosen;
}

/** What the person chose on the preview for one row. */
export interface RowChoice {
  /** An existing supplier's id, or "new", where the name matches or resembles one. */
  supplier?: string;
  billFor?: BillCategory | "";
  /** "Something else" only: the tax to take in naira, or the reason for none. */
  tax?: string;
  taxReason?: string;
  kind?: "company" | "individual" | "";
  resident?: "yes" | "no" | "";
  state?: string;
  requestId?: string;
}

/** For rows the file gives no date. */
export interface UploadDates {
  invoiceDate: string;
  dueDate: string;
}

export interface UploadFileRow {
  /** The row's number in the file. */
  line: number;
  cells: string[];
  /** Excel only: which cells were numbers. */
  numeric?: boolean[];
}

export interface PreviewRow {
  line: number;
  status: "ready" | "fix" | "repeat";
  problems: string[];
  notes: string[];
  supplierName: string;
  isNewSupplier: boolean;
  /** Suppliers to choose between, where the name alone doesn't settle it. */
  supplierOptions: { id: string; name: string }[];
  invoiceNumber: string;
  invoiceDate: string;
  dueDate: string;
  /** Kobo as text; empty when it couldn't be read. */
  amountKobo: string;
  vatKobo: string;
  /** What the file said about the kind of work, when it isn't one of the list. */
  fileWork: string;
  billFor: BillCategory | "";
  taxKobo: string;
}
