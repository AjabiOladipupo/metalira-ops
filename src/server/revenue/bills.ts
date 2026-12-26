import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  SIGNED_URL_SECONDS,
  checkUploadedBytes,
  extensionOf,
  sanitiseFileName,
} from "@/lib/contract-documents";
import { parseNairaToKobo, toKobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import { refusalText } from "@/lib/refusals";
import type { Role } from "@/lib/roles";
import { BILL_CATEGORIES, BILL_INVOICE_BUCKET } from "@/lib/suppliers/bills";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { contractorSchema } from "@/server/payroll/contractors";
import { createAdminSupabase } from "@/server/supabase/admin";
import { readAllPages, readAllById } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

/**
 * Slice 6.3a: suppliers and their bills (docs/PHASE_12_WAVE_6.md "What 6.3a built"; migration
 * 20270119110000_supplier_bills.sql). A supplier is a payee on the contractor list (3.10), whose
 * bank accounts keep their own specs and second approver. The database works out the tax and holds
 * who may do what; nothing here approves or pays.
 */
type Client = SupabaseClient<Database>;

export const BILL_ROLES: readonly Role[] = ["owner", "super_admin", "finance", "ops_manager"];

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLBI0"].includes(code)) throw new MutationError("forbidden", message);
  if (/^MLBI[1-9A-Z]$/.test(code) || ["22023", "P0002", "MLSU1"].includes(code)) {
    throw new MutationError("invalid", message);
  }
  if (code === "23505") throw new MutationError("invalid", "That was already saved. Reload.");
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const reload = "Reload the page and try again.";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const id = z.uuid(reload);
const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const day = (message: string) =>
  z
    .string()
    .regex(DATE, message)
    .refine((v) => !Number.isNaN(Date.parse(`${v}T00:00:00Z`)), message);

const toNaira = (min: bigint) =>
  z
    .string()
    .trim()
    .transform((value, ctx) => {
      try {
        const kobo = BigInt(parseNairaToKobo(value));
        if (kobo >= min) return kobo;
      } catch {
        // Reported below.
      }
      ctx.addIssue({
        code: "custom",
        message: "Enter an amount in naira, for example 250,000.50.",
      });
      return z.NEVER;
    });

const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max, `Keep it to ${max} characters.`)
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

// ---------------------------------------------------------------------------
// Suppliers
// ---------------------------------------------------------------------------

/** Adds a payee. Owners, HR and Finance edit one with the contractor's own form. */
export const addSupplierSpec: MutationSpec<typeof contractorSchema, { id: string }> = {
  area: "costs",
  schema: contractorSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const supplierId = randomUUID();
    const { error } = await supabase.rpc("add_supplier", {
      p_organisation_id: organisationId,
      p_new_id: supplierId,
      p_name: data.name,
      p_kind: data.kind,
      p_resident: data.resident,
      p_residence_state: data.state ?? undefined,
      p_tin: data.tin || undefined,
    });
    if (error) fromDbError(error);
    return { id: supplierId };
  },
};

// ---------------------------------------------------------------------------
// The invoice file
// ---------------------------------------------------------------------------

export const startBillFileSchema = z.object({
  fileName: z.string().trim().min(1, "Choose the file.").max(255, "Rename the file."),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export interface StartedBillFile {
  fileId: string;
  path: string;
  token: string;
  contentType: string;
}

export const startBillFileSpec: MutationSpec<typeof startBillFileSchema, StartedBillFile> = {
  area: "costs",
  schema: startBillFileSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const ext = extensionOf(data.fileName);
    if (!ext) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
    const started = await supabase.rpc("start_supplier_bill_file", {
      p_organisation_id: organisationId,
      p_file_ext: ext,
    });
    if (started.error) fromDbError(started.error);
    const { id: fileId, path } = (started.data ?? {}) as { id?: string; path?: string };
    if (!fileId || !path) throw new Error("Could not start the invoice upload");
    const { data: signed, error } = await createAdminSupabase()
      .storage.from(BILL_INVOICE_BUCKET)
      .createSignedUploadUrl(path);
    if (error || !signed) throw new Error("Could not prepare the invoice upload");
    return { fileId, path, token: signed.token, contentType: DOCUMENT_TYPES[ext].mime };
  },
};

/** Reads the person's own upload back, checks its bytes and records them. */
async function sealBillFile(
  organisationId: string,
  userId: string,
  fileId: string,
  fileName: string,
): Promise<void> {
  const admin = createAdminSupabase();
  const { data: file, error: readError } = await admin
    .from("supplier_bill_files")
    .select("storage_path, file_ext, sha256")
    .eq("id", fileId)
    .eq("organisation_id", organisationId)
    .eq("uploaded_by", userId)
    .maybeSingle();
  if (readError) throw new Error(`Could not read the invoice upload (${readError.code})`);
  const ext = extensionOf(`x.${file?.file_ext ?? ""}`);
  if (!file || !ext) throw new MutationError("invalid", "Choose the file again.");
  if (file.sha256) return;
  const download = await admin.storage.from(BILL_INVOICE_BUCKET).download(file.storage_path);
  if (download.error || !download.data) {
    throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
  }
  const bytes = new Uint8Array(await download.data.arrayBuffer());
  const check = checkUploadedBytes(bytes, ext);
  if (!check.ok) {
    // The row stays for the daily sweep; the refused bytes go now.
    await admin.storage.from(BILL_INVOICE_BUCKET).remove([file.storage_path]);
    throw new MutationError("invalid", check.message);
  }
  const { error } = await admin.rpc("seal_supplier_bill_file", {
    p_actor: userId,
    p_file_id: fileId,
    p_file_name: sanitiseFileName(fileName, ext),
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  if (error) fromDbError(error);
}

// ---------------------------------------------------------------------------
// Bills
// ---------------------------------------------------------------------------

export const addBillSchema = z
  .object({
    supplierId: z.uuid("Choose the supplier."),
    invoiceNumber: z
      .string()
      .trim()
      .min(1, "Enter the invoice number.")
      .max(60, "Keep it to 60 characters.")
      .regex(/^(?![=+@])[^\p{Cc}<>]*$/u, "Remove the special characters."),
    invoiceDate: day("Enter the invoice date."),
    dueDate: day("Enter the date it is due."),
    amount: toNaira(1n),
    vat: z.preprocess((v) => (v === "" || v == null ? "0" : v), toNaira(0n)),
    billFor: z.enum(BILL_CATEGORIES, "Choose what the bill is for."),
    tax: z.preprocess(blankToNull, toNaira(0n).nullable().default(null)),
    taxReason: text(500).default(""),
    vatClaimable: z.enum(["yes", "no", ""]).default(""),
    description: text(200).default(""),
    fileId: z.preprocess(blankToNull, z.uuid(reload).nullable().default(null)),
    fileName: z.preprocess(blankToNull, z.string().max(255).nullable().default(null)),
    purchaseRequestId: z.preprocess(blankToNull, z.uuid(reload).nullable().default(null)),
  })
  .refine((v) => v.dueDate >= v.invoiceDate, {
    path: ["dueDate"],
    message: "The due date is on or after the invoice date.",
  })
  .refine((v) => v.vat <= v.amount, {
    path: ["vat"],
    message: "VAT can't be more than the amount before VAT.",
  });

export const addBillSpec: MutationSpec<typeof addBillSchema, { id: string }> = {
  area: "costs",
  schema: addBillSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, userId, data }) => {
    if (data.fileId) {
      await sealBillFile(organisationId, userId, data.fileId, data.fileName ?? "invoice");
    }
    const billId = randomUUID();
    const { error } = await supabase.rpc("add_supplier_bill", {
      p_organisation_id: organisationId,
      p_new_id: billId,
      p_supplier_id: data.supplierId,
      p_invoice_number: data.invoiceNumber,
      p_invoice_date: data.invoiceDate,
      p_due_date: data.dueDate,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: data.amount.toString() as unknown as number,
      p_vat_kobo: data.vat.toString() as unknown as number,
      p_category: data.billFor,
      p_wht_kobo: (data.tax?.toString() as unknown as number) ?? undefined,
      p_tax_reason: data.taxReason || undefined,
      p_vat_claimable: data.vatClaimable === "" ? undefined : data.vatClaimable === "yes",
      p_description: data.description || undefined,
      p_file_id: data.fileId ?? undefined,
      p_purchase_request_id: data.purchaseRequestId ?? undefined,
    });
    if (error) fromDbError(error);
    return { id: billId };
  },
};

export const billVatSchema = z.object({
  billId: id,
  claimable: z.enum(["yes", "no"]).transform((v) => v === "yes"),
});

export const billVatSpec: MutationSpec<typeof billVatSchema, null> = {
  area: "costs",
  schema: billVatSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_supplier_bill_vat", {
      p_organisation_id: organisationId,
      p_bill_id: data.billId,
      p_claimable: data.claimable,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const billsNeedRequestSchema = z.object({
  required: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
});

export const billsNeedRequestSpec: MutationSpec<typeof billsNeedRequestSchema, null> = {
  area: "settings",
  schema: billsNeedRequestSchema,
  roles: ["owner", "super_admin", "admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_bills_need_request", {
      p_organisation_id: organisationId,
      p_on: data.required,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const cancelBillSchema = z.object({
  billId: id,
  reason: text(500).pipe(z.string().min(1, "Say why it is cancelled.")),
});

export const cancelBillSpec: MutationSpec<typeof cancelBillSchema, null> = {
  area: "costs",
  schema: cancelBillSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_supplier_bill", {
      p_organisation_id: organisationId,
      p_bill_id: data.billId,
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const billFileSchema = z.object({ billId: id });

export const billFileLinkSpec: MutationSpec<
  typeof billFileSchema,
  { path: string; fileName: string }
> = {
  area: "costs",
  schema: billFileSchema,
  roles: BILL_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    // Under the person's own access.
    const { data: bill, error } = await supabase
      .from("supplier_bills")
      .select("supplier_bill_files ( storage_path, file_name )")
      .eq("organisation_id", organisationId)
      .eq("id", data.billId)
      .maybeSingle();
    if (error) throw new Error(`Could not read the bill (${error.code})`);
    const file = (
      bill as unknown as {
        supplier_bill_files: { storage_path: string; file_name: string } | null;
      } | null
    )?.supplier_bill_files;
    if (!file || !file.storage_path.startsWith(`${organisationId}/`)) {
      throw new MutationError("invalid", "There's no invoice attached to this bill.");
    }
    return { path: file.storage_path, fileName: file.file_name };
  },
  event: ({ data }) => ({
    action: "supplier_bills.file_opened",
    entity: "supplier_bills",
    entityId: data.billId,
  }),
};

/** A 60-second link to a file `billFileLinkSpec` returned. */
export async function signBillFile(file: {
  path: string;
  fileName: string;
}): Promise<string | null> {
  const signed = await createAdminSupabase()
    .storage.from(BILL_INVOICE_BUCKET)
    .createSignedUrl(file.path, SIGNED_URL_SECONDS, { download: file.fileName });
  return signed.data?.signedUrl ?? null;
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface SupplierView {
  id: string;
  name: string;
  kind: string;
  resident: boolean;
  hasTin: boolean;
  archived: boolean;
  accountState: string;
}

/** The payee list without any account detail, for everyone who keeps bills. */
export async function loadSuppliers(
  supabase: Client,
  organisationId: string,
): Promise<SupplierView[]> {
  const rows: SupplierView[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .rpc("supplier_list", { p_organisation_id: organisationId })
      .range(from, from + 999);
    if (error) throw new Error(`Could not read suppliers (${error.code})`);
    for (const r of data) {
      rows.push({
        id: r.id,
        name: r.name,
        kind: r.kind,
        resident: r.resident,
        hasTin: r.has_tin,
        archived: r.archived,
        accountState: r.account_state,
      });
    }
    if (data.length < 1000) return rows;
  }
}

/** The approved purchase requests a bill may point to. */
export async function loadBillRequests(supabase: Client, organisationId: string) {
  const rows: { id: string; title: string; amountKobo: ReturnType<typeof toKobo> }[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .rpc("bill_purchase_requests", { p_organisation_id: organisationId })
      .range(from, from + 999);
    if (error) throw new Error(`Could not read purchase requests (${error.code})`);
    for (const r of data) {
      rows.push({ id: r.id, title: r.title, amountKobo: toKobo(r.amount_kobo) });
    }
    if (data.length < 1000) return rows;
  }
}

type BillRow = Database["public"]["Tables"]["supplier_bills"]["Row"];

/** What has been paid on each bill: parts the bank didn't send back (slice 6.3b). */
async function loadPaidParts(supabase: Client, organisationId: string) {
  const [parts, bounces] = await Promise.all([
    readAllById(() =>
      supabase
        .from("supplier_bill_payments")
        .select("id, bill_id, net_kobo, wht_kobo, vat_kobo")
        .eq("organisation_id", organisationId)
        .eq("status", "paid"),
    ),
    readAllById(() =>
      supabase
        .from("supplier_bill_bounces")
        .select("id, payment_id")
        .eq("organisation_id", organisationId),
    ),
  ]);
  const error = parts.error ?? bounces.error;
  if (error) throw new Error(`Could not read supplier payments (${error.code})`);
  const bounced = new Set(bounces.data.map((b) => b.payment_id));
  const paid = new Map<string, { paidKobo: bigint; paidTaxKobo: bigint; paidVatKobo: bigint }>();
  for (const p of parts.data) {
    if (bounced.has(p.id)) continue;
    const sum = paid.get(p.bill_id) ?? { paidKobo: 0n, paidTaxKobo: 0n, paidVatKobo: 0n };
    paid.set(p.bill_id, {
      paidKobo: sum.paidKobo + BigInt(p.net_kobo),
      paidTaxKobo: sum.paidTaxKobo + BigInt(p.wht_kobo),
      paidVatKobo: sum.paidVatKobo + BigInt(p.vat_kobo),
    });
  }
  return paid;
}

export async function loadBills(supabase: Client, organisationId: string) {
  const { data, error } = await readAllPages<BillRow>(
    async (after, limit) => {
      let q = supabase
        .from("supplier_bills")
        .select("*")
        .eq("organisation_id", organisationId)
        .order("id")
        .limit(limit);
      if (after) q = q.gt("id", after);
      return q;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read bills (${error.code})`);
  const paid = await loadPaidParts(supabase, organisationId);
  return data
    .map(({ category: billFor, ...r }) => ({
      id: r.id,
      supplierId: r.supplier_id,
      payeeName: r.payee_name,
      payeeTin: r.payee_tin,
      authority: r.authority,
      invoiceNumber: r.invoice_number,
      invoiceDate: r.invoice_date,
      dueDate: r.due_date,
      description: r.description,
      amountKobo: toKobo(r.amount_kobo),
      vatKobo: toKobo(r.vat_kobo),
      totalKobo: toKobo(r.total_kobo ?? 0),
      vatClaimable: r.vat_claimable,
      billFor,
      taxBasis: r.tax_basis,
      whtRateBps: r.wht_rate_bps,
      whtKobo: toKobo(r.wht_kobo),
      taxReason: r.tax_reason,
      netKobo: toKobo(r.net_kobo ?? 0),
      vatToRemitKobo: toKobo(r.vat_to_remit_kobo ?? 0),
      payeeResident: r.payee_resident,
      hasFile: r.file_id !== null,
      purchaseRequestId: r.purchase_request_id,
      status: r.status,
      createdAt: r.created_at,
      cancelReason: r.cancel_reason,
      ...(paid.get(r.id) ?? { paidKobo: 0n, paidTaxKobo: 0n, paidVatKobo: 0n }),
    }))
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || a.id.localeCompare(b.id));
}

export type BillView = Awaited<ReturnType<typeof loadBills>>[number];
