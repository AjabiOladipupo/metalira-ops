import "server-only";

import { createHash, randomUUID } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  EXPENSE_CATEGORY_IDS,
  EXPENSE_PAGE_SIZE,
  EXPENSE_RECEIPTS_BUCKET,
  EXPENSE_SETTERS,
  MAX_EXPENSE_KOBO,
  MAX_RECEIPT_BYTES,
  type ExpenseClaim,
  type ExpenseGroup,
  type ExpenseState,
  type ExpenseStatus,
  type ExpenseTagOptions,
  type ReviewClaim,
} from "@/lib/expenses";
import { stripImageMetadata } from "@/lib/image-metadata";
import { parseNairaToKobo, toKobo } from "@/lib/money";
import { SELFIE_MIME, sniffSelfie } from "@/lib/punches/image-bytes";
import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Expense claims (slice 3.2; docs/PHASE_12_WAVE_3.md "What 3.2 built").
 *
 * - A claim is one's own: the employee record comes from the session, never from the form.
 * - The receipt's type is read from its first bytes, its camera metadata is taken off, and it is
 *   stored in a private bucket before the database records it with the claim; a refused one is deleted.
 * - Every other change is one database function that checks the role, the two people and the record.
 * - Nothing here reaches Lira, and nothing here pays anybody.
 */
type Client = SupabaseClient<Database>;

/** The database's own sentences, by refusal code. */
export function fromExpenseDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLEX0", "MLEX7", "MLEX8"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (/^MLEX[1-9A-Z]$/.test(code) || code === "22023" || code === "P0002") {
    throw new MutationError("invalid", message);
  }
  if (code === "23505") {
    throw new MutationError("invalid", "This claim has moved on. Refresh the page.");
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;
const optionalId = z.preprocess(blankToUndefined, z.uuid().optional());
const flag = z.preprocess((v) => v === true || v === "on" || v === "true", z.boolean());

const amount = z
  .string("Enter the amount.")
  .trim()
  .min(1, "Enter the amount.")
  .transform((value, ctx) => {
    try {
      const kobo = parseNairaToKobo(value);
      if (kobo > 0n && kobo <= MAX_EXPENSE_KOBO) return kobo;
    } catch {
      // Falls through to the same message.
    }
    ctx.addIssue({ code: "custom", message: "Enter an amount above ₦0 and up to ₦10,000,000." });
    return z.NEVER;
  });

export const submitExpenseSchema = z.object({
  category: z.enum(EXPENSE_CATEGORY_IDS, "Choose what it was for."),
  amount,
  spentOn: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use the date on the receipt."),
  note: z
    .string("Say what it was for.")
    .trim()
    .min(3, "Say what it was for.")
    .max(200, "Keep it to 200 characters."),
  siteId: optionalId,
  replacesId: optionalId,
});

/** A refusal the database answered, as opposed to a lost connection or a server fault. */
const isDatabaseRefusal = (code: string | undefined) =>
  /^(ML[A-Z0-9]{3}|22023|23[0-9]{3}|42501|P0002)$/.test(code ?? "");

/**
 * Sends one claim with its receipt photo for the signed-in person. `actorId` is their login, from
 * the session.
 */
export async function submitExpense(
  ctx: { supabase: Client; organisationId: string; userId: string },
  data: z.output<typeof submitExpenseSchema>,
  photo: Blob | null,
): Promise<{ id: string }> {
  if (!photo || photo.size === 0) {
    throw new MutationError("invalid", "Add a photo of the receipt.");
  }
  if (photo.size > MAX_RECEIPT_BYTES) {
    throw new MutationError("invalid", "The photo is too large. Take it again.");
  }
  const bytes = new Uint8Array(await photo.arrayBuffer());
  const ext = sniffSelfie(bytes);
  const clean = ext ? stripImageMetadata(bytes, ext) : null;
  if (!ext || !clean || sniffSelfie(clean) !== ext) {
    throw new MutationError("invalid", "That file isn't a photo. Take a photo of the receipt.");
  }
  // Asked before anything is stored; the database checks both again.
  const state = await loadExpenseState(ctx.supabase, ctx.organisationId);
  if (state && !state.enabled) {
    throw new MutationError("invalid", "Expense claims are not switched on for your company.");
  }
  if (state && !state.workerId) {
    throw new MutationError("invalid", "Your login has no employee record to claim for.");
  }
  const receiptId = randomUUID();
  const path = `${ctx.organisationId}/${receiptId}.${ext}`;
  const admin = createAdminSupabase({ channel: "web" });
  const upload = await admin.storage.from(EXPENSE_RECEIPTS_BUCKET).upload(path, clean, {
    contentType: SELFIE_MIME[ext],
    upsert: false,
  });
  if (upload.error) throw new Error("Could not store the receipt");
  const { data: saved, error } = await admin.rpc("submit_expense_claim", {
    p_actor: ctx.userId,
    p_organisation_id: ctx.organisationId,
    p_category: data.category,
    p_amount_kobo: data.amount.toString(),
    p_spent_on: data.spentOn,
    p_note: data.note,
    p_receipt_id: receiptId,
    p_mime_type: SELFIE_MIME[ext],
    p_size_bytes: clean.length,
    p_sha256: createHash("sha256").update(clean).digest("hex"),
    p_site_id: data.siteId,
    p_replaces_id: data.replacesId,
  });
  if (error) {
    // The claim and its receipt are recorded together or not at all. The photo is deleted only when
    // the database said no: after a lost answer it may be recorded. The daily sweep takes strays.
    if (isDatabaseRefusal(error.code)) {
      await admin.storage.from(EXPENSE_RECEIPTS_BUCKET).remove([path]);
    }
    fromExpenseDbError(error);
  }
  return { id: z.object({ id: z.uuid() }).parse(saved).id };
}

export const withdrawExpenseSchema = z.object({ claimId: z.uuid() });

export async function withdrawExpense(
  ctx: { supabase: Client; organisationId: string },
  data: z.output<typeof withdrawExpenseSchema>,
): Promise<void> {
  const { error } = await ctx.supabase.rpc("withdraw_expense_claim", {
    p_organisation_id: ctx.organisationId,
    p_claim_id: data.claimId,
  });
  if (error) fromExpenseDbError(error);
}

/** "site:<id>", "client:<id>", "overhead", or nothing (where the claimant said). */
const tag = z.preprocess(
  blankToUndefined,
  z
    .string()
    .regex(/^(overhead|(site|client):[0-9a-f-]{36})$/, "Choose where the cost goes.")
    .optional(),
);

function tagParts(value: string | undefined): { kind?: string; id?: string } {
  if (!value) return {};
  const [kind, id] = value.split(":");
  return { kind, id };
}

export const decideExpenseSchema = z.object({
  claimId: z.uuid(),
  step: z.enum(["manager", "finance"]),
  approve: flag,
  reason: z.preprocess(blankToUndefined, z.string().trim().max(300).optional()),
  tag,
  projectId: optionalId,
  rebillable: flag,
  business: flag,
});

/**
 * One approval or rejection. The roles are any manager's: the database works out whose turn it is
 * (the line manager, then above the limit a second person from Finance).
 */
export const decideExpenseSpec: MutationSpec<typeof decideExpenseSchema, { status: string }> = {
  area: "people",
  module: "people",
  schema: decideExpenseSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const where = tagParts(data.tag);
    const { data: saved, error } = await supabase.rpc("decide_expense_claim", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_step: data.step,
      p_approve: data.approve,
      p_reason: data.approve ? undefined : data.reason,
      p_tag_kind: data.approve ? where.kind : undefined,
      p_tag_id: data.approve ? where.id : undefined,
      p_project_id: data.approve ? data.projectId : undefined,
      p_rebillable: data.approve && data.rebillable,
      p_business: data.approve && data.business,
    });
    if (error) fromExpenseDbError(error);
    return { status: z.object({ status: z.string() }).parse(saved).status };
  },
};

export const cancelExpenseSchema = z.object({
  claimId: z.uuid(),
  reason: z.string("Say why.").trim().min(3, "Say why.").max(300),
});

export const cancelExpenseSpec: MutationSpec<typeof cancelExpenseSchema, null> = {
  area: "people",
  module: "people",
  schema: cancelExpenseSchema,
  roles: ["owner", "super_admin", "finance"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("cancel_expense_claim", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_reason: data.reason,
    });
    if (error) fromExpenseDbError(error);
    return null;
  },
};

export const paidOutsideExpenseSchema = z.object({
  claimId: z.uuid(),
  reason: z.string("Say how it was paid.").trim().min(3, "Say how it was paid.").max(300),
});

export const paidOutsideExpenseSpec: MutationSpec<typeof paidOutsideExpenseSchema, null> = {
  area: "people",
  module: "people",
  schema: paidOutsideExpenseSchema,
  roles: ["owner", "super_admin", "finance"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("mark_expense_paid_outside", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_reason: data.reason,
    });
    if (error) fromExpenseDbError(error);
    return null;
  },
};

export const undoPaidOutsideExpenseSchema = z.object({
  claimId: z.uuid(),
  reason: z.string("Say why.").trim().min(3, "Say why.").max(300),
});

export const undoPaidOutsideExpenseSpec: MutationSpec<typeof undoPaidOutsideExpenseSchema, null> = {
  area: "people",
  module: "people",
  schema: undoPaidOutsideExpenseSchema,
  roles: ["owner", "super_admin", "finance"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("unmark_expense_paid_outside", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_reason: data.reason,
    });
    if (error) fromExpenseDbError(error);
    return null;
  },
};

export const costExpenseSchema = z.object({
  claimId: z.uuid(),
  tag: z
    .string("Choose where the cost goes.")
    .regex(/^(overhead|(site|client):[0-9a-f-]{36})$/, "Choose where the cost goes."),
  projectId: optionalId,
  rebillable: flag,
});

export const costExpenseSpec: MutationSpec<typeof costExpenseSchema, null> = {
  area: ["people", "costs"],
  schema: costExpenseSchema,
  roles: ["owner", "super_admin", "finance", "ops_manager"],
  run: async ({ supabase, organisationId, data }) => {
    const where = tagParts(data.tag);
    const { error } = await supabase.rpc("set_expense_claim_costing", {
      p_organisation_id: organisationId,
      p_claim_id: data.claimId,
      p_tag_kind: where.kind!,
      p_tag_id: where.id,
      p_project_id: data.projectId,
      p_rebillable: data.rebillable,
    });
    if (error) fromExpenseDbError(error);
    return null;
  },
};

export const expenseSettingsSchema = z.object({
  enabled: flag,
  limit: z
    .string("Enter the amount.")
    .trim()
    .transform((value, ctx) => {
      try {
        const kobo = parseNairaToKobo(value);
        if (kobo >= 0n && kobo <= 100_000_000_000n) return kobo;
      } catch {
        // Falls through to the same message.
      }
      ctx.addIssue({ code: "custom", message: "Enter an amount from ₦0 to ₦1,000,000,000." });
      return z.NEVER;
    }),
});

export const expenseSettingsSpec: MutationSpec<typeof expenseSettingsSchema, null> = {
  area: "settings",
  schema: expenseSettingsSchema,
  roles: EXPENSE_SETTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_expense_settings", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
      // Within a safe integer: the schema caps it at 100,000,000,000 kobo.
      p_finance_limit_kobo: Number(data.limit),
    });
    if (error) fromExpenseDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Reading
// ---------------------------------------------------------------------------

const claimRow = z.object({
  id: z.string(),
  worker_id: z.string(),
  category: z.string(),
  amount_kobo: z.string(),
  spent_on: z.string(),
  note: z.string(),
  site_id: z.string().nullable(),
  site_name: z.string().nullable(),
  needs_finance: z.boolean(),
  extra_waiting: z.string().nullish(),
  barred: z.boolean().nullish(),
  stand_in: z.string().nullish(),
  sent_at: z.string(),
  status: z.string(),
  reason: z.string().nullable(),
  pay: z.object({ state: z.enum(["in_run", "paid"]), pay_date: z.string() }).nullable(),
});

const reviewRow = claimRow.extend({
  worker_name: z.string(),
  staff_id: z.string(),
  own: z.boolean(),
  can: z.enum(["manager", "finance"]).nullable(),
  look_alikes: z.number(),
  payroll_warning: z.enum(["ended", "left_off"]).nullable(),
  cost: z
    .object({
      tag_kind: z.string(),
      site_id: z.string().nullable(),
      client_id: z.string().nullable(),
      project_id: z.string().nullable(),
      rebillable: z.boolean(),
      billed: z.boolean(),
    })
    .nullable(),
});

function toClaim(row: z.output<typeof claimRow>): ExpenseClaim {
  return {
    id: row.id,
    workerId: row.worker_id,
    category: row.category,
    amountKobo: row.amount_kobo,
    spentOn: row.spent_on,
    note: row.note,
    siteName: row.site_name,
    needsFinance: row.needs_finance,
    extraWaiting: row.extra_waiting ?? null,
    barred: row.barred ?? false,
    standIn: row.stand_in ?? null,
    sentAt: row.sent_at,
    status: row.status as ExpenseStatus,
    reason: row.reason,
    pay: row.pay ? { state: row.pay.state, payDate: row.pay.pay_date } : null,
  };
}

/** The switch, the limit and the viewer's own record. Null when it can't be read: show nothing. */
export async function loadExpenseState(
  supabase: Client,
  organisationId: string,
): Promise<ExpenseState | null> {
  const { data, error } = await supabase.rpc("expense_state", {
    p_organisation_id: organisationId,
  });
  if (error) return null;
  const row = z
    .object({
      enabled: z.boolean(),
      finance_limit_kobo: z.number(),
      worker_id: z.string().nullable(),
      own_claims: z.boolean(),
      today: z.string(),
    })
    .safeParse(data);
  if (!row.success) return null;
  return {
    enabled: row.data.enabled,
    financeLimitKobo: toKobo(row.data.finance_limit_kobo),
    workerId: row.data.worker_id,
    hasOwnClaims: row.data.own_claims,
    today: row.data.today,
  };
}

export async function loadMyExpenses(
  supabase: Client,
  organisationId: string,
  page: number,
): Promise<{ total: number; rows: ExpenseClaim[] }> {
  const { data, error } = await supabase.rpc("my_expense_claims", {
    p_organisation_id: organisationId,
    p_limit: EXPENSE_PAGE_SIZE,
    p_offset: (page - 1) * EXPENSE_PAGE_SIZE,
  });
  if (error) throw new Error(`Could not read your claims (${error.code})`);
  const read = z.object({ total: z.number(), rows: z.array(claimRow) }).parse(data);
  return { total: read.total, rows: read.rows.map(toClaim) };
}

export async function loadMyExpenseSites(supabase: Client, organisationId: string) {
  const { data, error } = await supabase.rpc("my_expense_sites", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read your sites (${error.code})`);
  return data ?? [];
}

export async function loadExpenseClaims(
  supabase: Client,
  organisationId: string,
  options: { group: ExpenseGroup; page: number; size?: number },
): Promise<{ total: number; costWriter: boolean; finance: boolean; rows: ReviewClaim[] }> {
  const { data, error } = await supabase.rpc("expense_claims_list", {
    p_organisation_id: organisationId,
    p_group: options.group,
    p_limit: options.size ?? EXPENSE_PAGE_SIZE,
    p_offset: (options.page - 1) * (options.size ?? EXPENSE_PAGE_SIZE),
  });
  if (error) throw new Error(`Could not read the claims (${error.code})`);
  const read = z
    .object({
      total: z.number(),
      cost_writer: z.boolean(),
      finance: z.boolean(),
      rows: z.array(reviewRow),
    })
    .parse(data);
  return {
    total: read.total,
    costWriter: read.cost_writer,
    finance: read.finance,
    rows: read.rows.map((r) => ({
      ...toClaim(r),
      siteId: r.site_id,
      workerName: r.worker_name,
      staffId: r.staff_id,
      own: r.own,
      can: r.can,
      lookAlikes: r.look_alikes,
      payrollWarning: r.payroll_warning,
      cost: r.cost
        ? {
            tagKind: r.cost.tag_kind,
            siteId: r.cost.site_id,
            clientId: r.cost.client_id,
            projectId: r.cost.project_id,
            rebillable: r.cost.rebillable,
            billed: r.cost.billed,
          }
        : null,
    })),
  };
}

const named = z.array(z.object({ id: z.string(), name: z.string() }));

export async function loadExpenseTagOptions(
  supabase: Client,
  organisationId: string,
  claimId: string,
): Promise<ExpenseTagOptions> {
  const { data, error } = await supabase.rpc("expense_tag_options", {
    p_organisation_id: organisationId,
    p_claim_id: claimId,
  });
  if (error) throw new Error(`Could not read the places (${error.code})`);
  return z.object({ sites: named, clients: named, projects: named }).parse(data);
}

/** The signed-in person's approved claims not yet paid, in kobo; ₦0 when it can't be read. */
export async function loadExpensesWaiting(
  supabase: Client,
  organisationId: string,
): Promise<bigint> {
  const { data, error } = await supabase.rpc("my_expenses_waiting", {
    p_organisation_id: organisationId,
  });
  return error || data === null ? 0n : toKobo(data);
}

/** Approved claims a run doesn't pay and no other submitted run holds; 0 when it can't be read. */
export async function loadExpenseClaimsNotOnRun(
  supabase: Client,
  organisationId: string,
  runId: string,
): Promise<number> {
  const { data, error } = await supabase.rpc("expense_claims_not_on_run", {
    p_organisation_id: organisationId,
    p_run_id: runId,
  });
  return error ? 0 : (data ?? 0);
}

/** A 60-second link to a claim's receipt for someone who may read the claim, or null. */
export async function expenseReceiptUrl(
  supabase: Client,
  organisationId: string,
  claimId: string,
): Promise<string | null> {
  if (!z.uuid().safeParse(claimId).success) return null;
  const { data: path, error } = await supabase.rpc("expense_receipt_path", {
    p_organisation_id: organisationId,
    p_claim_id: claimId,
  });
  if (error || !path) return null;
  const signed = await createAdminSupabase()
    .storage.from(EXPENSE_RECEIPTS_BUCKET)
    .createSignedUrl(path, 60);
  return signed.data?.signedUrl ?? null;
}
