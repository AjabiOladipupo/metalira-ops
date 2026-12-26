import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { whtDueDate } from "@/lib/contractors";
import { formatDate, lagosToday } from "@/lib/dates";
import { koboToMajorString, parseNairaToKobo, toKobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import { refusalText } from "@/lib/refusals";
import type { Role } from "@/lib/roles";
import { csvFile, exportFileName } from "@/server/exports/csv";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { bankFormat } from "@/server/payroll/bank-formats";
import { accountState, bankItems } from "@/server/payroll/contractors";
import { PAYROLL_FILES_BUCKET } from "@/server/payroll/payout-sweep";
import { createAdminSupabase } from "@/server/supabase/admin";
import { readAllById } from "@/server/supabase/read-all";
import type { Database, Json } from "@/types/db";

/**
 * Slice 6.3b: approving and paying supplier bills (docs/PHASE_12_WAVE_6.md "What 6.3b built"). A
 * second person approves each bill and someone who prepared none of them makes the bank file, as for
 * contractor payments (3.10), whose file format and account sealing are used here. The database
 * holds who may do what and works out every share of tax and VAT.
 */
type Client = SupabaseClient<Database>;

/** Approve, make and mark bank files: an owner or confirmed Finance. */
export const BILL_PAYERS: readonly Role[] = ["owner", "finance"];

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLBI0", "MLCR6"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (
    /^MLBI[1-9A-Z]$/.test(code) ||
    ["22023", "P0002", "MLBF9", "MLSU1", "MLPYA", "MLPYB", "MLPYC"].includes(code)
  ) {
    throw new MutationError("invalid", message);
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const reload = "Reload the page and try again.";
const id = z.uuid(reload);
const note = z
  .string()
  .trim()
  .max(500, "Use 500 characters at most.")
  .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE)
  .default("");
const why = (message: string) => note.pipe(z.string().min(1, message));

export const decideBillSchema = z.object({
  billId: id,
  decision: z.enum(["approve", "reject"], reload),
  note,
});

export const decideBillSpec: MutationSpec<typeof decideBillSchema, null> = {
  area: "costs",
  schema: decideBillSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("decide_supplier_bill", {
      p_organisation_id: organisationId,
      p_bill_id: data.billId,
      p_decision: data.decision,
      p_note: data.note,
    });
    if (error) fromDbError(error);
    return null;
  },
};

const amountToPay = z
  .string()
  .trim()
  .transform((value, ctx) => {
    try {
      const kobo = BigInt(parseNairaToKobo(value));
      if (kobo > 0n) return kobo;
    } catch {
      // Reported below.
    }
    ctx.addIssue({ code: "custom", message: "Enter an amount in naira, for example 250,000.50." });
    return z.NEVER;
  });

export const billFileMakeSchema = z.object({
  items: z
    .array(z.object({ billId: id, amount: amountToPay }))
    .min(1, "Tick the bills to put in the file.")
    .max(500),
});

/** A file that can't be removed now is removed by the daily sweep (payroll_files_due). */
async function removeFile(path: string): Promise<void> {
  const { error } = await createAdminSupabase().storage.from(PAYROLL_FILES_BUCKET).remove([path]);
  if (error) console.error("bills.file_remove_failed:", error.name);
}

export const billFileMakeSpec: MutationSpec<typeof billFileMakeSchema, null> = {
  area: ["costs", "payroll"],
  schema: billFileMakeSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const amounts = new Map(data.items.map((i) => [i.billId, i.amount]));
    const args = { p_organisation_id: organisationId, p_bill_ids: [...amounts.keys()] };
    // The signed-in person's own read checks who may; only then is the secret key used.
    const checked = await supabase.rpc("supplier_file_plan", { ...args, p_with_ciphertext: false });
    if (checked.error) fromDbError(checked.error);
    if (checked.data.length !== amounts.size) {
      throw new MutationError(
        "invalid",
        "Some bills are no longer approved or are in another file. Reload the page.",
      );
    }
    for (const r of checked.data) {
      if (r.own) {
        throw new MutationError(
          "invalid",
          `You recorded or changed a bill from ${r.supplier_name}, so someone else must make its file.`,
        );
      }
      if (r.problem === "account") {
        throw new MutationError(
          "invalid",
          `No approved account is ready for ${r.supplier_name}. An approved account can be paid 72 hours after approval.`,
        );
      }
      if (amounts.get(r.bill_id)! > BigInt(r.remaining_kobo)) {
        throw new MutationError("invalid", `${r.supplier_name}: that is more than is left to pay.`);
      }
    }
    const admin = createAdminSupabase();
    const sealed = await admin.rpc("supplier_file_plan", { ...args, p_with_ciphertext: true });
    if (sealed.error) throw new Error(`Could not read the accounts (${sealed.error.code})`);

    const month = formatDate(lagosToday()).slice(-8);
    const items = bankItems(
      organisationId,
      sealed.data.map((r) => ({
        ...r,
        contractor_name: r.supplier_name,
        net_kobo: amounts.get(r.bill_id)!.toString(),
      })),
      (r) => `Supplier ${month} ${r.bill_id.slice(0, 8).toUpperCase()}`,
    );
    const format = bankFormat("generic-csv")!;
    const bytes = format.render(items);
    items.length = 0;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const size = bytes.byteLength;
    const batchId = randomUUID();
    const path = `${organisationId}/suppliers/${batchId}.${format.extension}`;
    const stored = await admin.storage
      .from(PAYROLL_FILES_BUCKET)
      .upload(path, bytes, { contentType: format.contentType, upsert: false });
    bytes.fill(0);
    if (stored.error) throw new Error(`Could not store the bank file (${stored.error.name})`);

    const { error } = await supabase.rpc("make_supplier_batch", {
      p_organisation_id: organisationId,
      p_batch_id: batchId,
      p_bank_format: format.id,
      p_file_sha256: sha256,
      p_file_bytes: size,
      p_items: sealed.data.map((r) => ({
        bill_id: r.bill_id,
        net_kobo: amounts.get(r.bill_id)!.toString(),
        bank_change_id: r.bank_change_id,
      })) satisfies Json,
    });
    if (error) {
      await removeFile(path);
      fromDbError(error);
    }
    return null;
  },
};

export const billBatchDownloadSchema = z.object({ batchId: id, reason: note });

export const billBatchDownloadSpec: MutationSpec<typeof billBatchDownloadSchema, { url: string }> =
  {
    area: ["costs", "payroll"],
    schema: billBatchDownloadSchema,
    roles: BILL_PAYERS,
    run: async ({ supabase, organisationId, data }) => {
      const { data: path, error } = await supabase.rpc("supplier_batch_download", {
        p_organisation_id: organisationId,
        p_batch_id: data.batchId,
        ...(data.reason ? { p_reason: data.reason } : {}),
      });
      if (error) fromDbError(error);
      const signed = await createAdminSupabase()
        .storage.from(PAYROLL_FILES_BUCKET)
        .createSignedUrl(path!, 60, { download: `suppliers-${data.batchId.slice(0, 8)}.csv` });
      if (signed.error) throw new Error(`Could not open the bank file (${signed.error.name})`);
      return { url: signed.data.signedUrl };
    },
  };

export const billBatchVoidSchema = z.object({
  batchId: id,
  reason: why("Say why you are voiding the file."),
  notUploaded: z.boolean(),
});

export const billBatchVoidSpec: MutationSpec<typeof billBatchVoidSchema, null> = {
  area: ["costs", "payroll"],
  schema: billBatchVoidSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: path, error } = await supabase.rpc("void_supplier_batch", {
      p_organisation_id: organisationId,
      p_batch_id: data.batchId,
      p_reason: data.reason,
      p_not_uploaded: data.notUploaded,
    });
    if (error) fromDbError(error);
    await removeFile(path!);
    return null;
  },
};

export const billBatchPaidSchema = z.object({ batchId: id, paidOn: z.iso.date("Enter a date.") });

export const billBatchPaidSpec: MutationSpec<typeof billBatchPaidSchema, null> = {
  area: ["costs", "payroll"],
  schema: billBatchPaidSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("mark_supplier_batch_paid", {
      p_organisation_id: organisationId,
      p_batch_id: data.batchId,
      p_paid_on: data.paidOn,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const billBounceSchema = z.object({ paymentId: id, reason: why("Say what happened.") });

export const billBounceSpec: MutationSpec<typeof billBounceSchema, null> = {
  area: ["costs", "payroll"],
  schema: billBounceSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("record_supplier_bounce", {
      p_organisation_id: organisationId,
      p_payment_id: data.paymentId,
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Reads (as the signed-in person, under RLS)
// ---------------------------------------------------------------------------

/** What stops each waiting or approved bill, by bill id (null: nothing). */
export async function loadBillChecks(supabase: Client, organisationId: string) {
  const checks = new Map<string, string | null>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .rpc("supplier_bill_checks", { p_organisation_id: organisationId })
      .range(from, from + 999);
    if (error) throw new Error(`Could not check the bills (${error.code})`);
    for (const r of data) checks.set(r.bill_id, r.problem);
    if (data.length < 1000) return checks;
  }
}

export async function loadBillPayments(supabase: Client, organisationId: string) {
  const [payments, bounces] = await Promise.all([
    readAllById(() =>
      supabase
        .from("supplier_bill_payments")
        .select(
          "id, bill_id, batch_id, net_kobo, wht_kobo, vat_kobo, status, paid_on, supplier_bills ( payee_name, payee_tin, payee_resident, authority, invoice_number, invoice_date, vat_claimable )",
        )
        .eq("organisation_id", organisationId),
    ),
    readAllById(() =>
      supabase
        .from("supplier_bill_bounces")
        .select("id, payment_id, reason, recorded_at")
        .eq("organisation_id", organisationId),
    ),
  ]);
  const error = payments.error ?? bounces.error;
  if (error) throw new Error(`Could not read supplier payments (${error.code})`);
  const bounced = new Map(bounces.data.map((b) => [b.payment_id, b]));
  return payments.data.map((p) => ({
    ...p,
    bounced: bounced.get(p.id)?.reason ?? null,
    bouncedAt: bounced.get(p.id)?.recorded_at ?? null,
  }));
}

export type BillPaymentView = Awaited<ReturnType<typeof loadBillPayments>>[number];

/** Every bank file still open, however old, and the latest 20 others. */
export async function loadBillBatches(supabase: Client, organisationId: string) {
  const files = () =>
    supabase
      .from("supplier_bill_batches")
      .select("id, status, payment_count, total_net_kobo, made_at, paid_on, first_downloaded_at")
      .eq("organisation_id", organisationId);
  const [open, others] = await Promise.all([
    readAllById(() => files().eq("status", "made")),
    files().neq("status", "made").order("made_at", { ascending: false }).limit(20),
  ]);
  const error = open.error ?? others.error;
  if (error) throw new Error(`Could not read bank files (${error.code})`);
  return [...open.data, ...others.data!].sort((a, b) => b.made_at.localeCompare(a.made_at));
}

/** Who typed in the account each supplier would be paid to, for the approver and file maker to see. */
export async function loadAccountEnterers(supabase: Client, organisationId: string) {
  const { data, error } = await readAllById(() =>
    supabase
      .from("contractor_bank_changes")
      .select("id, contractor_id, status, requested_by, requested_at, applies_after, decided_at")
      .eq("organisation_id", organisationId)
      .in("status", ["pending", "approved"]),
  );
  if (error) throw new Error(`Could not read accounts (${error.code})`);
  const entered = new Map<string, string>();
  for (const [supplierId, rows] of Map.groupBy(data, (a) => a.contractor_id)) {
    const state = accountState(rows);
    const account = state.current ?? state.onHold ?? state.pending;
    if (account) entered.set(supplierId, account.requested_by);
  }
  const names = new Map<string, string>();
  const ids = [...new Set(entered.values())];
  for (let from = 0; from < ids.length; from += 100) {
    const profiles = await supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids.slice(from, from + 100));
    if (profiles.error) throw new Error(`Could not read names (${profiles.error.code})`);
    for (const p of profiles.data) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  return new Map(
    [...entered].map(([supplierId, userId]) => [
      supplierId,
      { userId, name: names.get(userId) ?? "someone no longer named here" },
    ]),
  );
}

/**
 * Contractor payments that may be for the same work as this bill: any to the same payee, and those
 * that name the invoice number. Empty for someone who can't read contractor payments.
 */
export async function loadContractorTwins(
  supabase: Client,
  organisationId: string,
  supplierId: string,
) {
  const { data, error } = await supabase
    .from("contractor_payments")
    .select("id, description, pay_on, gross_kobo, status")
    .eq("organisation_id", organisationId)
    .eq("contractor_id", supplierId)
    .in("status", ["waiting", "approved", "in_file", "paid"])
    .order("pay_on", { ascending: false })
    .limit(10);
  if (error) throw new Error(`Could not read contractor payments (${error.code})`);
  return data;
}

// ---------------------------------------------------------------------------
// The month's tax to send and VAT paid
// ---------------------------------------------------------------------------

/**
 * Parts listed for the month that the bank didn't pay, said after the month had ended: the list may
 * already have been sent.
 */
export function lateBounces(rows: readonly BillPaymentView[], month: string) {
  return rows.filter(
    (p) =>
      p.status === "paid" &&
      p.paid_on?.startsWith(`${month}-`) &&
      p.bouncedAt !== null &&
      lagosToday(new Date(p.bouncedAt)).slice(0, 7) > month,
  );
}

export const LATE_BOUNCE_NOTE =
  "Listed before, not paid by the bank. If you already sent it, take it off the next payment.";

/** Parts paid in the month that the bank didn't send back. */
export function paidInMonth(rows: readonly BillPaymentView[], month: string) {
  return rows
    .filter((p) => p.status === "paid" && !p.bounced && p.paid_on?.startsWith(`${month}-`))
    .sort(
      (a, b) =>
        a.supplier_bills.authority.localeCompare(b.supplier_bills.authority) ||
        a.supplier_bills.payee_name.localeCompare(b.supplier_bills.payee_name),
    );
}

export async function loadPaidMonth(supabase: Client, organisationId: string, month: string) {
  return paidInMonth(await loadBillPayments(supabase, organisationId), month);
}

/**
 * What the company sends to a tax authority itself for the month: the tax withheld, by authority,
 * and a non-resident supplier's VAT (self-account), both by the 21st of the next month.
 */
export function taxToSend(rows: readonly BillPaymentView[]) {
  return rows.flatMap((p) => {
    const bill = p.supplier_bills;
    const out: { tax: string; authority: string; kobo: bigint; row: BillPaymentView }[] = [];
    if (p.wht_kobo > 0) {
      out.push({
        tax: "Withholding tax",
        authority: bill.authority,
        kobo: toKobo(p.wht_kobo),
        row: p,
      });
    }
    if (!bill.payee_resident && p.vat_kobo > 0) {
      out.push({
        tax: "VAT (self-account)",
        authority: "Nigeria Revenue Service",
        kobo: toKobo(p.vat_kobo),
        row: p,
      });
    }
    return out;
  });
}

export const billMonthSchema = z.object({
  month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Choose a month."),
});

type Csv = { csv: string; fileName: string; rows: number };

const money = (kobo: bigint | number) => koboToMajorString(toKobo(kobo));

export const billTaxListSpec: MutationSpec<typeof billMonthSchema, Csv> = {
  area: "costs",
  schema: billMonthSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const all = await loadBillPayments(supabase, organisationId);
    const line = (
      { tax, authority, kobo, row }: ReturnType<typeof taxToSend>[number],
      note: string,
    ) => [
      tax,
      authority,
      whtDueDate(data.month),
      row.supplier_bills.payee_name,
      row.supplier_bills.payee_tin ?? "",
      row.supplier_bills.invoice_number,
      row.paid_on ?? "",
      money(kobo),
      note,
    ];
    const rows = [
      ...taxToSend(paidInMonth(all, data.month)).map((l) => line(l, "")),
      ...taxToSend(lateBounces(all, data.month)).map((l) => line(l, LATE_BOUNCE_NOTE)),
    ];
    const csv = csvFile(
      [
        "Tax",
        "Tax authority",
        "Due",
        "Supplier",
        "TIN",
        "Invoice number",
        "Paid on",
        "Amount",
        "Note",
      ],
      rows,
    );
    return {
      csv,
      fileName: exportFileName(`supplier-tax-${data.month}`, lagosToday()),
      rows: rows.length,
    };
  },
  event: ({ result }) => ({
    action: "supplier_bills.tax_list_downloaded",
    entity: "supplier_bill_payments",
    after: { count: result.rows },
  }),
};

export const billVatListSpec: MutationSpec<typeof billMonthSchema, Csv> = {
  area: "costs",
  schema: billMonthSchema,
  roles: BILL_PAYERS,
  run: async ({ supabase, organisationId, data }) => {
    const all = await loadBillPayments(supabase, organisationId);
    const line = (p: BillPaymentView, note: string) => [
      p.paid_on ?? "",
      p.supplier_bills.payee_name,
      p.supplier_bills.payee_tin ?? "",
      p.supplier_bills.invoice_number,
      p.supplier_bills.invoice_date,
      money(p.vat_kobo),
      p.supplier_bills.payee_resident ? "Supplier" : "Tax authority (self-account)",
      p.supplier_bills.vat_claimable ? "Yes" : "No",
      note,
    ];
    const rows = [
      ...paidInMonth(all, data.month)
        .filter((p) => p.vat_kobo > 0)
        .map((p) => line(p, "")),
      ...lateBounces(all, data.month)
        .filter((p) => p.vat_kobo > 0)
        .map((p) => line(p, LATE_BOUNCE_NOTE)),
    ];
    const csv = csvFile(
      [
        "Paid on",
        "Supplier",
        "TIN",
        "Invoice number",
        "Invoice date",
        "VAT",
        "Paid to",
        "Can be claimed",
        "Note",
      ],
      rows,
    );
    return {
      csv,
      fileName: exportFileName(`supplier-vat-${data.month}`, lagosToday()),
      rows: rows.length,
    };
  },
  event: ({ result }) => ({
    action: "supplier_bills.vat_list_downloaded",
    entity: "supplier_bill_payments",
    after: { count: result.rows },
  }),
};
