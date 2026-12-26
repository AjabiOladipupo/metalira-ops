import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { BILL_CATEGORIES } from "@/lib/suppliers/bills";
import {
  UPLOAD_FIELDS,
  UPLOAD_MAX_BYTES,
  UPLOAD_MAX_ROWS,
  guessColumns,
  type ColumnChoice,
  type PreviewRow,
  type UploadField,
  type UploadFileRow,
} from "@/lib/suppliers/upload";
import { decryptPii, encryptPiiForDb } from "@/server/crypto/pii";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { ACCOUNT_COLUMN } from "@/server/payroll/contractors";
import { readImportFile } from "@/server/people/import/read-file";
import { readAllPages } from "@/server/supabase/read-all";
import type { Database, Json } from "@/types/db";

import { BILL_ROLES, loadBillRequests, loadBills, loadSuppliers } from "./bills";
import {
  planUpload,
  type AccountState,
  type ContractorPaid,
  type FileAccount,
} from "./upload-rows";

/**
 * Slice 6.3c: the uploaded list of suppliers still to be paid. The file is read in memory and kept
 * nowhere; the browser holds its cells until the person confirms. Nothing is written before that,
 * and the write is one database call that goes through the same functions as typed entry
 * (migration 20270119130000_supplier_upload.sql). Never log a row or a cell.
 */
type Client = SupabaseClient<Database>;

/** Who may put an account forward: the contractor rules, without HR, who keeps no bills. */
const ACCOUNT_ROLES = ["owner", "super_admin", "finance"] as const;

// ---------------------------------------------------------------------------
// Reading the file
// ---------------------------------------------------------------------------

export interface ReadSupplierFile {
  uploadId: string;
  headers: string[];
  rows: UploadFileRow[];
  columns: ColumnChoice;
}

export const readSupplierFileSchema = z.object({
  file: z
    .instanceof(File, { message: "Choose the file." })
    .refine((f) => f.size > 0, "The file is empty. Choose another.")
    .refine((f) => f.size <= UPLOAD_MAX_BYTES, "The file is larger than 1.5 MB."),
});

export const readSupplierFileSpec: MutationSpec<typeof readSupplierFileSchema, ReadSupplierFile> = {
  area: "costs",
  schema: readSupplierFileSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    // The database says who may, and that buying is on, before the file is opened.
    const saved = await supabase.rpc("supplier_upload_columns", {
      p_organisation_id: organisationId,
    });
    if (saved.error) fromDbError(saved.error.code, saved.error.message);
    const read = await readImportFile({
      name: data.file.name,
      bytes: new Uint8Array(await data.file.arrayBuffer()),
    });
    if (!read.ok) throw new MutationError("invalid", read.problem.message);
    const filled = read.rows
      .map((cells, i) => ({
        line: i + 1,
        cells: cells.slice(0, 30).map((c) => c.trim().slice(0, 500)),
        numeric: read.numeric?.[i]?.slice(0, 30),
      }))
      .filter((r) => r.cells.some(Boolean));
    // Titles are the first row with several filled cells, so a heading above the table is skipped.
    const at = filled.slice(0, 10).findIndex((r) => r.cells.filter(Boolean).length >= 3);
    const header = filled[at];
    const rows = filled.slice(at + 1);
    if (!header || rows.length === 0) {
      throw new MutationError(
        "invalid",
        "Put the column titles in the first row and a bill on each row under it.",
      );
    }
    if (rows.length > UPLOAD_MAX_ROWS) {
      throw new MutationError(
        "invalid",
        `The file has ${rows.length} rows. Upload ${UPLOAD_MAX_ROWS} at a time.`,
      );
    }
    const headers = header.cells.map((c) => c.slice(0, 80));
    // The browser sends these back to check and save them (next.config.ts allows 2 MB).
    if (Buffer.byteLength(JSON.stringify({ headers, rows })) > UPLOAD_MAX_BYTES) {
      throw new MutationError(
        "invalid",
        "These rows hold too much text to check at once. Upload fewer rows or columns.",
      );
    }
    return {
      uploadId: randomUUID(),
      headers,
      rows,
      columns: guessColumns(
        headers,
        (saved.data ?? null) as Partial<Record<UploadField, string>> | null,
      ),
    };
  },
};

// ---------------------------------------------------------------------------
// Preview and confirm
// ---------------------------------------------------------------------------

const text = z.string().max(500);
const day = z.union([z.literal(""), z.iso.date("Enter a date.")]);

const previewShape = {
  headers: z.array(text).max(30),
  rows: z
    .array(
      z.object({
        line: z.number().int().min(1).max(100_000),
        cells: z.array(text).max(30),
        numeric: z.array(z.boolean()).max(30).optional(),
      }),
    )
    .min(1)
    .max(UPLOAD_MAX_ROWS, `Upload ${UPLOAD_MAX_ROWS} rows at a time.`),
  columns: z.partialRecord(z.enum(UPLOAD_FIELDS), z.number().int().min(0).max(29)),
  dates: z.object({ invoiceDate: day, dueDate: day }),
  choices: z.record(
    z.string().max(10),
    z.object({
      supplier: z.string().max(40).optional(),
      billFor: z.union([z.literal(""), z.enum(BILL_CATEGORIES)]).optional(),
      tax: z.string().max(30).optional(),
      taxReason: z.string().max(500).optional(),
      kind: z.enum(["", "company", "individual"]).optional(),
      resident: z.enum(["", "yes", "no"]).optional(),
      state: z.string().max(40).optional(),
      requestId: z.union([z.literal(""), z.uuid()]).optional(),
    }),
  ),
};

export const previewSupplierFileSchema = z.object(previewShape);

interface AccountRow {
  id: string;
  contractor_id: string;
  status: string;
  bank_code: string;
  account_number_enc: unknown;
  account_number_last4: string;
  decided_at: string | null;
}

/** Compares under the person's own access. The number is opened in memory only, to compare. */
async function accountComparer(
  supabase: Client,
  organisationId: string,
): Promise<(supplierId: string, account: FileAccount) => AccountState> {
  const { data, error } = await readAllPages<AccountRow>(
    async (after, limit) => {
      let q = supabase
        .from("contractor_bank_changes")
        .select(
          "id, contractor_id, status, bank_code, account_number_enc, account_number_last4, decided_at",
        )
        .eq("organisation_id", organisationId)
        .in("status", ["pending", "approved"])
        .order("id")
        .limit(limit);
      if (after) q = q.gt("id", after);
      return q;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read the accounts (${error.code})`);
  const pending = new Map<string, AccountRow>();
  const approved = new Map<string, AccountRow>();
  for (const row of data) {
    if (row.status === "pending") pending.set(row.contractor_id, row);
    else if ((approved.get(row.contractor_id)?.decided_at ?? "") < (row.decided_at ?? "")) {
      approved.set(row.contractor_id, row);
    }
  }
  const same = (row: AccountRow, account: FileAccount) => {
    if (row.bank_code !== account.bankCode) return false;
    if (row.account_number_last4 !== account.number.slice(-4)) return false;
    try {
      return (
        decryptPii(row.account_number_enc as string, {
          organisationId,
          rowId: row.id,
          ...ACCOUNT_COLUMN,
        }) === account.number
      );
    } catch {
      return false;
    }
  };
  return (supplierId, account) => {
    const now = approved.get(supplierId);
    if (now && same(now, account)) return "same";
    const waiting = pending.get(supplierId);
    if (waiting) return same(waiting, account) ? "waiting" : "blocked";
    return now ? "changed" : "new";
  };
}

/**
 * Contractor payments the person may read: the database gives an operations manager, or a role that
 * hides Payroll, none.
 */
async function contractorPaid(supabase: Client, organisationId: string): Promise<ContractorPaid[]> {
  const read = (table: "contractor_payments" | "contractor_payment_bounces", columns: string) =>
    readAllPages<Record<string, string>>(
      async (after, limit) => {
        let q = supabase
          .from(table)
          .select(columns)
          .eq("organisation_id", organisationId)
          .order("id")
          .limit(limit);
        if (after) q = q.gt("id", after);
        const { data, error } = await q;
        return { data: data as unknown as Record<string, string>[] | null, error };
      },
      (row) => row.id!,
    );
  const [payments, bounces] = await Promise.all([
    read("contractor_payments", "id, contractor_id, gross_kobo, description, status"),
    read("contractor_payment_bounces", "id, payment_id"),
  ]);
  const failed = payments.error ?? bounces.error;
  if (failed) throw new Error(`Could not read contractor payments (${failed.code})`);
  const bounced = new Set(bounces.data.map((b) => b.payment_id));
  return payments.data
    .filter((p) => !["rejected", "cancelled"].includes(p.status!) && !bounced.has(p.id!))
    .map((p) => ({
      supplierId: p.contractor_id!,
      grossKobo: BigInt(p.gross_kobo!),
      description: p.description!,
    }));
}

async function plan(
  context: MutationContext,
  data: z.output<typeof previewSupplierFileSchema>,
  /** Bills this same upload saved, which aren't repeats of themselves on a second press. */
  own: ReadonlySet<string> = new Set(),
) {
  const { supabase, organisationId, role, access } = context;
  const canSetAccounts =
    hasAnyPack(access ?? role, ACCOUNT_ROLES) && (!access || canSeeArea(access, "payroll"));
  const [suppliers, bills, requests, company, compareAccount, contractorPayments] =
    await Promise.all([
      loadSuppliers(supabase, organisationId),
      loadBills(supabase, organisationId),
      loadBillRequests(supabase, organisationId),
      supabase.from("organisations").select("bills_need_request").eq("id", organisationId).single(),
      canSetAccounts
        ? accountComparer(supabase, organisationId)
        : Promise.resolve((): AccountState => "new"),
      contractorPaid(supabase, organisationId),
    ]);
  if (company.error) throw new Error(`Could not read the company (${company.error.code})`);
  return planUpload(data.rows, data.columns, data.dates, data.choices, {
    headers: data.headers,
    today: lagosToday(),
    suppliers,
    bills: bills.filter((b) => !own.has(b.id)),
    requireRequest: company.data.bills_need_request,
    requestIds: new Set(requests.map((r) => r.id)),
    canSetAccounts,
    compareAccount,
    contractorPayments,
  });
}

export const previewSupplierFileSpec: MutationSpec<typeof previewSupplierFileSchema, PreviewRow[]> =
  {
    area: "costs",
    schema: previewSupplierFileSchema,
    roles: BILL_ROLES,
    run: async (args) => {
      // Refused for Lira, other roles and a company with buying off, before anything is read.
      const may = await args.supabase.rpc("supplier_upload_columns", {
        p_organisation_id: args.organisationId,
      });
      if (may.error) fromDbError(may.error.code, may.error.message);
      return (await plan(args, args.data)).map((p) => p.view);
    },
  };

export const confirmSupplierFileSchema = z.object({
  ...previewShape,
  uploadId: z.uuid("Choose the file again."),
  include: z.array(z.number().int()).min(1, "Tick at least one row.").max(UPLOAD_MAX_ROWS),
  /** The ticked rows the person was shown as possible repeats. */
  repeats: z.array(z.number().int()).max(UPLOAD_MAX_ROWS),
});

/** The same id for the same row of the same upload, so a second press saves nothing twice. */
function rowId(uploadId: string, line: number): string {
  const h = createHash("sha256").update(`${uploadId}:${line}`).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export interface UploadSaved {
  bills: number;
  suppliers: number;
  accounts: number;
}

function fromDbError(code: string, message: string): never {
  if (["42501", "MLAR1", "MLBI0"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (code === "23505") throw new MutationError("invalid", "That was already saved. Reload.");
  if (/^ML[A-Z0-9]{3}$/.test(code) || ["22023", "P0002"].includes(code)) {
    throw new MutationError("invalid", message);
  }
  throw new Error(`Database refused the change (${code})`);
}

export const confirmSupplierFileSpec: MutationSpec<typeof confirmSupplierFileSchema, UploadSaved> =
  {
    area: "costs",
    schema: confirmSupplierFileSchema,
    roles: BILL_ROLES,
    run: async (args) => {
      const { supabase, organisationId, data } = args;
      const own = new Set(data.rows.map((r) => rowId(data.uploadId, r.line)));
      const planned = new Map((await plan(args, data, own)).map((p) => [p.view.line, p]));
      const chosen = [...new Set(data.include)].sort((a, b) => a - b).map((l) => planned.get(l));
      const shown = new Set(data.repeats);
      if (chosen.some((p) => !p?.plan || (p.view.status === "repeat" && !shown.has(p.view.line)))) {
        throw new MutationError("invalid", "Some rows changed. Check the rows again.");
      }
      const newIds = new Map<string, string>();
      const accountSent = new Set<string>();
      const payload = chosen.map((p) => {
        const { view, plan: row } = p!;
        let supplierId = row!.supplierId;
        if (!supplierId) {
          supplierId = newIds.get(row!.supplierKey) ?? rowId(data.uploadId, -view.line);
          newIds.set(row!.supplierKey, supplierId);
        }
        let account: Record<string, string> | undefined;
        if (row!.account && !accountSent.has(row!.supplierKey)) {
          accountSent.add(row!.supplierKey);
          const changeId = randomUUID();
          account = {
            changeId,
            bankCode: row!.account.bankCode,
            bankName: row!.account.bankName,
            accountName: row!.account.accountName,
            numberEnc: encryptPiiForDb(row!.account.number, {
              organisationId,
              rowId: changeId,
              ...ACCOUNT_COLUMN,
            }),
            last4: row!.account.number.slice(-4),
          };
        }
        return {
          row: view.line,
          billId: rowId(data.uploadId, view.line),
          supplierId,
          newSupplier: row!.newSupplier ?? undefined,
          account,
          invoiceNumber: view.invoiceNumber,
          invoiceDate: view.invoiceDate,
          dueDate: view.dueDate,
          // Kobo as text: no number ever holds kobo.
          amountKobo: String(row!.amountKobo),
          vatKobo: String(row!.vatKobo),
          category: row!.billFor,
          taxKobo: row!.taxKobo === null ? undefined : String(row!.taxKobo),
          taxReason: row!.taxReason ?? undefined,
          description: row!.description ?? undefined,
          requestId: row!.requestId ?? undefined,
        };
      });
      const titles = Object.fromEntries(
        Object.entries(data.columns).map(([field, at]) => [
          field,
          data.headers[at as number] ?? "",
        ]),
      );
      const { data: saved, error } = await supabase.rpc("add_supplier_upload", {
        p_organisation_id: organisationId,
        p_columns: titles,
        p_rows: payload as unknown as Json,
      });
      if (error) fromDbError(error.code, error.message);
      return saved as unknown as UploadSaved;
    },
    event: ({ result, data }) => ({
      action: "supplier_bills.list_uploaded",
      entity: "supplier_bills",
      entityId: data.uploadId,
      after: { ...result },
    }),
  };
