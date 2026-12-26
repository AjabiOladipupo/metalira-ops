import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { bankByCode } from "@/lib/banks";
import { NIGERIAN_STATES } from "@/lib/company";
import {
  CONTRACTOR_SERVICES,
  possibleDuplicate,
  rateText,
  sameName,
  whtDueDate,
  type PaymentLike,
} from "@/lib/contractors";
import { formatDate, lagosToday } from "@/lib/dates";
import { koboToMajorString, parseNairaToKobo, toKobo } from "@/lib/money";
import { refusalText } from "@/lib/refusals";
import type { Role } from "@/lib/roles";
import { decryptPii, encryptPiiForDb } from "@/server/crypto/pii";
import { csvFile, exportFileName } from "@/server/exports/csv";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import { readAllById } from "@/server/supabase/read-all";
import type { Database, Json } from "@/types/db";

import { bankFormat, type BankFileItem } from "./bank-formats";
import { PAYROLL_FILES_BUCKET } from "./payout-sweep";

/**
 * Contractor payments (slice 3.10; docs/PHASE_12_WAVE_3.md "What 3.10 built"): contractors apart from
 * employees, withholding tax from the database's dated rates, and a bank file. A second person
 * approves every account and every payment (CLAUDE.md rule 10); the database enforces it. Account
 * numbers are sealed (rule 9), decrypted only in memory while a file is made, and never logged.
 */
type Client = SupabaseClient<Database>;

export const CONTRACTOR_PREPARERS: readonly Role[] = ["owner", "super_admin", "hr", "finance"];
/** Approve accounts and payments, switch the part on, and make and mark bank files. */
export const CONTRACTOR_APPROVERS: readonly Role[] = ["owner", "super_admin", "finance"];

export const ACCOUNT_COLUMN = { table: "contractor_bank_changes", column: "account_number_enc" };

function fromDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLPY0", "MLCR6"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (/^MLPY[1-9A-Z]$/.test(code) || ["22023", "P0002", "MLBF9", "MLSU1", "MLBKC"].includes(code)) {
    throw new MutationError("invalid", message);
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

async function all<T>(
  read: PromiseLike<{ data: T[]; error: { code: string } | null }>,
): Promise<T[]> {
  const { data, error } = await read;
  if (error) throw new Error(`Could not read contractor payments (${error.code})`);
  return data;
}

const reload = "Reload the page and try again.";
const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;
const id = z.uuid(reload);
const note = z.string().trim().max(500, "Use 500 characters at most.").default("");

const amount = (required: boolean) =>
  z
    .string()
    .trim()
    .transform((value, ctx) => {
      if (value === "" && !required) return 0n;
      try {
        const kobo = parseNairaToKobo(value);
        if (kobo >= 0n && (!required || kobo > 0n)) return BigInt(kobo);
      } catch {
        // Reported below.
      }
      ctx.addIssue({
        code: "custom",
        message: "Enter an amount in naira, for example 250,000.50.",
      });
      return z.NEVER;
    });

// ---------------------------------------------------------------------------
// Changes
// ---------------------------------------------------------------------------

export const contractorsSwitchSchema = z.object({ enabled: z.boolean() });

export const contractorsSwitchSpec: MutationSpec<typeof contractorsSwitchSchema, null> = {
  area: "payroll",
  schema: contractorsSwitchSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_contractors_enabled", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const contractorSchema = z
  .object({
    contractorId: z.preprocess(blankToUndefined, z.uuid(reload).optional()),
    name: z.string().trim().min(1, "Enter a name.").max(100, "Use 100 characters at most."),
    kind: z.enum(["individual", "company"], "Choose the kind of contractor."),
    resident: z.boolean(),
    state: z.preprocess(blankToUndefined, z.enum(NIGERIAN_STATES, "Choose a State.").optional()),
    tin: z
      .string()
      .trim()
      .regex(/^([A-Za-z0-9 -]{8,20})?$/, "A TIN is 8 to 20 letters, digits or dashes.")
      .refine((v) => v === "" || v.replace(/\D/g, "").length >= 8, "A TIN has at least 8 digits."),
    archived: z.boolean(),
  })
  .refine((v) => !(v.kind === "individual" && v.resident) || v.state, {
    path: ["state"],
    message: "Choose the State they live or are based in. Their tax is paid to it.",
  });

export const contractorSpec: MutationSpec<typeof contractorSchema, { id: string }> = {
  area: "payroll",
  schema: contractorSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("save_contractor", {
      p_organisation_id: organisationId,
      p_contractor_id: (data.contractorId ?? null) as unknown as string,
      p_name: data.name,
      p_kind: data.kind,
      p_resident: data.resident,
      p_residence_state: data.state ?? "",
      p_tin: data.tin,
      p_archived: data.archived,
    });
    if (error) fromDbError(error);
    return { id: saved! };
  },
};

export const contractorAccountSchema = z.object({
  contractorId: id,
  bankCode: z.string().refine((code) => bankByCode(code), "Choose a bank."),
  accountNumber: z
    .string()
    .transform((v) => v.replace(/[\s-]/g, ""))
    .pipe(z.string().regex(/^\d{10}$/, "An account number is 10 digits.")),
  accountName: z.string().trim().min(1, "Enter the account name.").max(100),
  reason: note,
});

export const contractorAccountSpec: MutationSpec<
  typeof contractorAccountSchema,
  { changeId: string }
> = {
  area: "payroll",
  schema: contractorAccountSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const changeId = randomUUID();
    const { error } = await supabase.rpc("request_contractor_bank_change", {
      p_organisation_id: organisationId,
      p_new_id: changeId,
      p_contractor_id: data.contractorId,
      p_bank_code: data.bankCode,
      p_bank_name: bankByCode(data.bankCode)!.name,
      p_account_name: data.accountName,
      p_number_enc: encryptPiiForDb(data.accountNumber, {
        organisationId,
        rowId: changeId,
        ...ACCOUNT_COLUMN,
      }),
      p_number_last4: data.accountNumber.slice(-4),
      p_reason: data.reason,
    });
    if (error) fromDbError(error);
    return { changeId };
  },
};

const decision = z.enum(["approve", "reject", "cancel"], reload);

export const contractorAccountDecisionSchema = z.object({ changeId: id, decision, note });

export const contractorAccountDecisionSpec: MutationSpec<
  typeof contractorAccountDecisionSchema,
  null
> = {
  area: "payroll",
  schema: contractorAccountDecisionSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("decide_contractor_bank_change", {
      p_organisation_id: organisationId,
      p_change_id: data.changeId,
      p_decision: data.decision,
      p_note: data.note,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const contractorPaymentSchema = z.object({
  contractorId: z.uuid("Choose a contractor."),
  description: z.string().trim().min(1, "Say what the payment is for.").max(200),
  service: z.enum(CONTRACTOR_SERVICES, "Choose the kind of work."),
  payOn: z.iso.date("Enter a date."),
  gross: amount(true),
  vat: amount(false),
});

export const contractorPaymentSpec: MutationSpec<typeof contractorPaymentSchema, null> = {
  area: "payroll",
  schema: contractorPaymentSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("add_contractor_payment", {
      p_organisation_id: organisationId,
      p_new_id: randomUUID(),
      p_contractor_id: data.contractorId,
      p_description: data.description,
      p_service: data.service,
      p_pay_on: data.payOn,
      p_gross_kobo: data.gross.toString() as unknown as number,
      p_vat_kobo: data.vat.toString() as unknown as number,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const contractorPaymentDecisionSchema = z.object({ paymentId: id, decision, note });

export const contractorPaymentDecisionSpec: MutationSpec<
  typeof contractorPaymentDecisionSchema,
  null
> = {
  area: "payroll",
  schema: contractorPaymentDecisionSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("decide_contractor_payment", {
      p_organisation_id: organisationId,
      p_payment_id: data.paymentId,
      p_decision: data.decision,
      p_note: data.note,
    });
    if (error) fromDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// The bank file
// ---------------------------------------------------------------------------

/** A file that can't be removed now is removed by the daily sweep (payroll_files_due). */
async function removeFile(path: string): Promise<void> {
  const { error } = await createAdminSupabase().storage.from(PAYROLL_FILES_BUCKET).remove([path]);
  if (error) console.error("contractors.file_remove_failed:", error.name);
}

/** A plan row with its sealed number, as `contractor_file_plan` and `supplier_file_plan` give it. */
export interface SealedPayeeRow {
  account_number_enc: string;
  account_last4: string;
  bank_change_id: string;
  account_name: string;
  bank_code: string;
  bank_name: string;
}

/**
 * The bank file's lines: each account number decrypted in memory (rule 9) and checked against its
 * last four digits. Also used by supplier bill files (slice 6.3b).
 */
export function bankItems<T extends SealedPayeeRow & { net_kobo: string | number }>(
  organisationId: string,
  rows: readonly (T & { contractor_name: string })[],
  narration: (row: T) => string,
): BankFileItem[] {
  return rows.map((r) => {
    let number: string;
    try {
      number = decryptPii(r.account_number_enc, {
        organisationId,
        rowId: r.bank_change_id,
        ...ACCOUNT_COLUMN,
      });
    } catch {
      throw new MutationError(
        "invalid",
        `The account on file for ${r.contractor_name} can't be read. Enter it again.`,
      );
    }
    if (!/^\d{10}$/.test(number) || number.slice(-4) !== r.account_last4) {
      throw new MutationError(
        "invalid",
        `The account on file for ${r.contractor_name} doesn't match its last 4 digits. Enter it again.`,
      );
    }
    return {
      beneficiaryName: r.account_name,
      accountNumber: number,
      bankCode: r.bank_code,
      bankName: r.bank_name,
      amountKobo: toKobo(r.net_kobo),
      narration: narration(r),
    };
  });
}

export const contractorFileSchema = z.object({
  paymentIds: z.array(id).min(1, "Tick the payments to put in the file.").max(500),
});

export const contractorFileSpec: MutationSpec<typeof contractorFileSchema, null> = {
  area: "payroll",
  schema: contractorFileSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const args = { p_organisation_id: organisationId, p_payment_ids: data.paymentIds };
    // The signed-in person's own read checks who may; only then is the secret key used.
    const checked = await supabase.rpc("contractor_file_plan", {
      ...args,
      p_with_ciphertext: false,
    });
    if (checked.error) fromDbError(checked.error);
    if (checked.data.length !== new Set(data.paymentIds).size) {
      throw new MutationError("invalid", "Some payments are no longer approved. Reload the page.");
    }
    const noAccount = checked.data.filter((r) => !r.bank_change_id);
    if (noAccount.length > 0) {
      const names = [...new Set(noAccount.map((r) => r.contractor_name))].join(", ");
      throw new MutationError(
        "invalid",
        `No approved account is ready for ${names}. An approved account can be paid 72 hours after approval.`,
      );
    }
    const admin = createAdminSupabase();
    const sealed = await admin.rpc("contractor_file_plan", { ...args, p_with_ciphertext: true });
    if (sealed.error) throw new Error(`Could not read the accounts (${sealed.error.code})`);

    const month = formatDate(lagosToday()).slice(-8);
    const items = bankItems(
      organisationId,
      sealed.data,
      (r) => `Contractor ${month} ${r.payment_id.slice(0, 8).toUpperCase()}`,
    );
    const format = bankFormat("generic-csv")!;
    const bytes = format.render(items);
    items.length = 0;
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const size = bytes.byteLength;
    const batchId = randomUUID();
    // Not the payroll file's path shape, so the payroll sweep never matches it.
    const path = `${organisationId}/contractors/${batchId}.${format.extension}`;
    const stored = await admin.storage
      .from(PAYROLL_FILES_BUCKET)
      .upload(path, bytes, { contentType: format.contentType, upsert: false });
    bytes.fill(0);
    if (stored.error) throw new Error(`Could not store the bank file (${stored.error.name})`);

    const { error } = await supabase.rpc("make_contractor_batch", {
      p_organisation_id: organisationId,
      p_batch_id: batchId,
      p_bank_format: format.id,
      p_file_sha256: sha256,
      p_file_bytes: size,
      p_items: sealed.data.map((r) => ({
        payment_id: r.payment_id,
        net_kobo: r.net_kobo,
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

export const contractorBatchSchema = z.object({ batchId: id });

export const contractorDownloadSchema = z.object({ batchId: id, reason: note });

export const contractorDownloadSpec: MutationSpec<
  typeof contractorDownloadSchema,
  { url: string }
> = {
  area: "payroll",
  schema: contractorDownloadSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: path, error } = await supabase.rpc("contractor_batch_download", {
      p_organisation_id: organisationId,
      p_batch_id: data.batchId,
      ...(data.reason ? { p_reason: data.reason } : {}),
    });
    if (error) fromDbError(error);
    const signed = await createAdminSupabase()
      .storage.from(PAYROLL_FILES_BUCKET)
      .createSignedUrl(path!, 60, { download: `contractors-${data.batchId.slice(0, 8)}.csv` });
    if (signed.error) throw new Error(`Could not open the bank file (${signed.error.name})`);
    return { url: signed.data.signedUrl };
  },
};

export const contractorVoidSchema = z.object({
  batchId: id,
  reason: z.string().trim().min(1, "Say why you are voiding the file.").max(500),
  notUploaded: z.boolean(),
});

export const contractorVoidSpec: MutationSpec<typeof contractorVoidSchema, null> = {
  area: "payroll",
  schema: contractorVoidSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: path, error } = await supabase.rpc("void_contractor_batch", {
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

export const contractorPaidSchema = z.object({ batchId: id, paidOn: z.iso.date("Enter a date.") });

export const contractorPaidSpec: MutationSpec<typeof contractorPaidSchema, null> = {
  area: "payroll",
  schema: contractorPaidSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("mark_contractor_batch_paid", {
      p_organisation_id: organisationId,
      p_batch_id: data.batchId,
      p_paid_on: data.paidOn,
    });
    if (error) fromDbError(error);
    return null;
  },
};

export const contractorBounceSchema = z.object({
  paymentId: id,
  reason: z.string().trim().min(1, "Say what happened.").max(500),
});

export const contractorBounceSpec: MutationSpec<typeof contractorBounceSchema, null> = {
  area: "payroll",
  schema: contractorBounceSchema,
  roles: CONTRACTOR_APPROVERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("record_contractor_bounce", {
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

export async function loadContractorsEnabled(supabase: Client, organisationId: string) {
  const { data, error } = await supabase
    .from("organisations")
    .select("contractors_enabled")
    .eq("id", organisationId)
    .single();
  if (error) throw new Error(`Could not read the company (${error.code})`);
  return data.contractors_enabled;
}

const PAYMENT_COLUMNS =
  "id, contractor_id, description, service, pay_on, paid_on, gross_kobo, vat_kobo, wht_rate_bps, wht_kobo, net_kobo, payee_name, payee_tin, authority, status, created_by, created_at, batch_id, decision_note";
const ACCOUNT_COLUMNS =
  "id, contractor_id, bank_name, account_name, account_number_last4, status, requested_by, requested_at, applies_after, decided_at";

export async function loadContractorData(supabase: Client, organisationId: string) {
  const [contractors, accounts, open, batches, recent, bounces] = await Promise.all([
    all(
      readAllById(() =>
        supabase
          .from("contractors")
          .select("id, name, kind, resident, residence_state, tin, archived_at")
          .eq("organisation_id", organisationId),
      ),
    ),
    all(
      readAllById(() =>
        supabase
          .from("contractor_bank_changes")
          .select(ACCOUNT_COLUMNS)
          .eq("organisation_id", organisationId)
          .in("status", ["pending", "approved"]),
      ),
    ),
    all(
      readAllById(() =>
        supabase
          .from("contractor_payments")
          .select(PAYMENT_COLUMNS)
          .eq("organisation_id", organisationId)
          .in("status", ["waiting", "approved", "in_file"]),
      ),
    ),
    supabase
      .from("contractor_batches")
      .select("id, status, payment_count, total_net_kobo, made_at, paid_on, first_downloaded_at")
      .eq("organisation_id", organisationId)
      .order("made_at", { ascending: false })
      .limit(20),
    supabase
      .from("contractor_payments")
      .select(PAYMENT_COLUMNS)
      .eq("organisation_id", organisationId)
      .in("status", ["paid", "rejected", "cancelled"])
      .order("created_at", { ascending: false })
      .limit(50),
    loadBounces(supabase, organisationId),
  ]);
  if (batches.error) throw new Error(`Could not read bank files (${batches.error.code})`);
  if (recent.error) throw new Error(`Could not read payments (${recent.error.code})`);
  return {
    contractors: [...contractors].sort((a, b) => a.name.localeCompare(b.name)),
    accounts,
    open: [...open].sort((a, b) => a.pay_on.localeCompare(b.pay_on)),
    batches: batches.data,
    recent: recent.data,
    bounces,
  };
}

/** Payments the bank didn't pay, by payment id, with the reason. */
async function loadBounces(supabase: Client, organisationId: string) {
  const rows = await all(
    readAllById(() =>
      supabase
        .from("contractor_payment_bounces")
        .select("id, payment_id, reason")
        .eq("organisation_id", organisationId),
    ),
  );
  return new Map(rows.map((r) => [r.payment_id, r.reason]));
}

/**
 * What an approver is warned about on each waiting payment: a payment that may already have been
 * entered, and a contractor whose name matches the approver's own.
 */
export async function loadApprovalWarnings(
  supabase: Client,
  organisationId: string,
  userId: string,
  waiting: readonly (PaymentLike & { payee_name: string })[],
): Promise<Map<string, string[]>> {
  if (waiting.length === 0) return new Map();
  const ids = [...new Set(waiting.map((p) => p.contractor_id))];
  const [earlier, bounces, profile, member] = await Promise.all([
    all(
      readAllById(() =>
        supabase
          .from("contractor_payments")
          .select("id, contractor_id, gross_kobo, pay_on, description")
          .eq("organisation_id", organisationId)
          .in("contractor_id", ids)
          .in("status", ["waiting", "approved", "in_file", "paid"]),
      ),
    ),
    loadBounces(supabase, organisationId),
    supabase.from("profiles").select("full_name").eq("user_id", userId).maybeSingle(),
    supabase
      .from("memberships")
      .select("worker_id")
      .eq("organisation_id", organisationId)
      .eq("user_id", userId)
      .maybeSingle(),
  ]);
  const mine = [profile.data?.full_name ?? ""];
  if (member.data?.worker_id) {
    const worker = await supabase
      .from("workers")
      .select("first_name, last_name")
      .eq("organisation_id", organisationId)
      .eq("id", member.data.worker_id)
      .maybeSingle();
    if (worker.data) mine.push(`${worker.data.first_name} ${worker.data.last_name}`);
  }
  const live = earlier.filter((p) => !bounces.has(p.id));
  return new Map(
    waiting.map((p) => {
      const found: string[] = [];
      const twin = possibleDuplicate(p, live);
      if (twin) {
        found.push(
          `Check this isn't a repeat: the same amount is already entered for ${formatDate(twin.pay_on)}.`,
        );
      }
      if (mine.some((name) => sameName(name, p.payee_name))) {
        found.push("This contractor's name matches yours. Someone else should approve it.");
      }
      return [p.id, found];
    }),
  );
}

/** The account a file would pay now, and the newest one waiting or on hold. */
export function accountState<
  T extends { status: string; applies_after: string | null; decided_at: string | null },
>(accounts: readonly T[], now: number = Date.now()) {
  const approved = accounts
    .filter((a) => a.status === "approved")
    .sort((a, b) => (b.decided_at ?? "").localeCompare(a.decided_at ?? ""));
  return {
    current: approved.find((a) => Date.parse(a.applies_after ?? "") <= now) ?? null,
    onHold: approved.find((a) => Date.parse(a.applies_after ?? "") > now) ?? null,
    pending: accounts.find((a) => a.status === "pending") ?? null,
  };
}

// ---------------------------------------------------------------------------
// Withholding tax: the month's list and the certificate
// ---------------------------------------------------------------------------

export async function loadWhtMonth(supabase: Client, organisationId: string, month: string) {
  const end = new Date(`${month}-01T00:00:00Z`);
  end.setUTCMonth(end.getUTCMonth() + 1);
  const rows = await all(
    readAllById(() =>
      supabase
        .from("contractor_payments")
        .select(PAYMENT_COLUMNS)
        .eq("organisation_id", organisationId)
        .eq("status", "paid")
        // Goods from a non-resident carry no tax, so there is nothing to send.
        .gt("wht_kobo", 0)
        .gte("paid_on", `${month}-01`)
        .lt("paid_on", end.toISOString().slice(0, 10)),
    ),
  );
  const bounced = await loadBounces(supabase, organisationId);
  return rows
    .filter((r) => !bounced.has(r.id))
    .sort(
      (a, b) => a.authority.localeCompare(b.authority) || a.payee_name.localeCompare(b.payee_name),
    );
}

export const whtScheduleSchema = z.object({
  month: z.string().regex(/^20\d{2}-(0[1-9]|1[0-2])$/, "Choose a month."),
});

export const whtScheduleSpec: MutationSpec<
  typeof whtScheduleSchema,
  { csv: string; fileName: string; rows: number }
> = {
  area: "payroll",
  schema: whtScheduleSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    if (!(await loadContractorsEnabled(supabase, organisationId))) {
      throw new MutationError("invalid", "Contractor payments are switched off.");
    }
    const rows = await loadWhtMonth(supabase, organisationId, data.month);
    const money = (kobo: number) => koboToMajorString(toKobo(kobo));
    const csv = csvFile(
      [
        "Tax authority",
        "Due",
        "Contractor",
        "TIN",
        "Paid on",
        "Amount before VAT",
        "Rate",
        "Withholding tax",
      ],
      rows.map((r) => [
        r.authority,
        whtDueDate(data.month),
        r.payee_name,
        r.payee_tin ?? "",
        r.paid_on ?? "",
        money(r.gross_kobo),
        rateText(r.wht_rate_bps),
        money(r.wht_kobo),
      ]),
    );
    return {
      csv,
      fileName: exportFileName(`withholding-tax-${data.month}`, lagosToday()),
      rows: rows.length,
    };
  },
  event: ({ result }) => ({
    action: "contractors.wht_schedule_downloaded",
    entity: "contractor_payments",
    after: { count: result.rows },
  }),
};

export const certificateSchema = z.object({ paymentId: id });

export const certificateSpec: MutationSpec<
  typeof certificateSchema,
  { paymentId: string; bytes: Uint8Array }
> = {
  area: "payroll",
  schema: certificateSchema,
  roles: CONTRACTOR_PREPARERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: payment, error } = await supabase
      .from("contractor_payments")
      .select(PAYMENT_COLUMNS)
      .eq("organisation_id", organisationId)
      .eq("id", data.paymentId)
      .eq("status", "paid")
      .maybeSingle();
    if (error) throw new Error(`Could not read the payment (${error.code})`);
    if (!payment)
      throw new MutationError("invalid", "A certificate is made once a payment is paid.");
    if ((await loadBounces(supabase, organisationId)).has(payment.id)) {
      throw new MutationError("invalid", "The bank didn't pay this, so there is no certificate.");
    }
    if (payment.wht_kobo === 0) {
      throw new MutationError("invalid", "No tax was withheld, so there is no certificate.");
    }
    const { renderWhtCertificate } = await import("./contractor-certificate-pdf");
    const bytes = await renderWhtCertificate(supabase, organisationId, payment);
    return { paymentId: payment.id, bytes };
  },
  event: ({ result }) => ({
    action: "contractors.certificate_downloaded",
    entity: "contractor_payments",
    entityId: result.paymentId,
  }),
};
