import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  checkUploadedBytes,
  extensionOf,
  type DocumentExt,
} from "@/lib/contract-documents";
import { stripImageMetadata } from "@/lib/image-metadata";
import { parseNairaToKobo, toKobo } from "@/lib/money";
import {
  PURCHASE_PAGE_SIZE,
  PURCHASE_QUOTES_BUCKET,
  QUOTE_LINK_SECONDS,
  type PurchaseList,
  type PurchaseRequest,
  type PurchaseState,
} from "@/lib/purchases";
import { refusalText } from "@/lib/refusals";
import { MANAGER_ROLES } from "@/lib/roles";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Purchase requests (slice 6.2; docs/PHASE_12_WAVE_6.md "What 6.2 built").
 *
 * - Every change is one database function that decides who may do it and whose turn it is.
 * - A quote goes straight to the private bucket by a signed link for one path; the server then
 *   checks its bytes (a photo's camera data is taken off) before a request may carry it.
 * - Nothing here reaches Lira, and no money moves.
 */
type Client = SupabaseClient<Database>;

/** The database's own sentences, by refusal code. */
export function fromPurchaseDbError(error: PostgrestError): never {
  const { code, message } = error;
  if (["42501", "MLAR1", "MLBY0", "MLBY4"].includes(code)) {
    throw new MutationError("forbidden", message);
  }
  if (/^MLBY[1-9]$/.test(code)) throw new MutationError("invalid", message);
  if (code === "23514") {
    throw new MutationError(
      "invalid",
      "Check what you typed. Leave out web links, account and ID numbers.",
    );
  }
  if (code === "23505") {
    throw new MutationError("invalid", "This request has moved on. Refresh the page.");
  }
  const plain = refusalText(code);
  if (plain) throw new MutationError("invalid", plain, {}, { cause: error });
  throw new Error(`Database refused the change (${code})`);
}

const blankToUndefined = (v: unknown) =>
  v === null || (typeof v === "string" && v.trim() === "") ? undefined : v;

const amount = z
  .string("Enter about how much.")
  .trim()
  .transform((value, ctx) => {
    try {
      const kobo = parseNairaToKobo(value);
      if (kobo > 0n && kobo <= 100_000_000_000n) return kobo;
    } catch {
      // Falls through to the same message.
    }
    ctx.addIssue({ code: "custom", message: "Enter an amount above ₦0 and up to ₦1,000,000,000." });
    return z.NEVER;
  });

export const savePurchaseSchema = z.object({
  requestId: z.preprocess(blankToUndefined, z.uuid().optional()),
  version: z.preprocess(blankToUndefined, z.coerce.number().int().positive().optional()),
  title: z
    .string("Say what you want to buy.")
    .trim()
    .min(3, "Say what you want to buy.")
    .max(120, "Keep it to 120 characters."),
  reason: z.string("Say why.").trim().min(3, "Say why.").max(500, "Keep it to 500 characters."),
  amount,
  neededBy: z.iso.date("Choose the date you need it by."),
  quoteId: z.preprocess(blankToUndefined, z.uuid().optional()),
});

export const startQuoteSchema = z.object({
  fileName: z.string().trim().min(1, "Choose a file.").max(255),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export const startQuoteSpec: MutationSpec<
  typeof startQuoteSchema,
  { quoteId: string; path: string; token: string; contentType: string }
> = {
  area: "costs",
  schema: startQuoteSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const ext = extensionOf(data.fileName);
    if (!ext) throw new MutationError("invalid", "Attach a PDF, PNG or JPEG file.");
    const { data: started, error } = await supabase.rpc("start_purchase_quote", {
      p_organisation_id: organisationId,
      p_file_ext: ext,
    });
    if (error) fromPurchaseDbError(error);
    const { id, path } = z.object({ id: z.uuid(), path: z.string() }).parse(started);
    const signed = await createAdminSupabase()
      .storage.from(PURCHASE_QUOTES_BUCKET)
      .createSignedUploadUrl(path);
    if (signed.error || !signed.data) throw new Error("Could not prepare the quote upload");
    return { quoteId: id, path, token: signed.data.token, contentType: DOCUMENT_TYPES[ext].mime };
  },
};

/** Checks an uploaded quote's bytes and records that they passed. A refused file is deleted. */
async function confirmQuote(
  supabase: Client,
  organisationId: string,
  userId: string,
  quoteId: string,
): Promise<void> {
  const { data: row, error } = await supabase
    .from("purchase_quotes")
    .select("storage_path, file_ext, uploaded_by, confirmed_at")
    .eq("organisation_id", organisationId)
    .eq("id", quoteId)
    .maybeSingle();
  if (error) fromPurchaseDbError(error);
  if (!row || row.uploaded_by !== userId) {
    throw new MutationError("invalid", "Choose the quote again.");
  }
  if (row.confirmed_at) return;
  const admin = createAdminSupabase({ channel: "web" });
  const bucket = admin.storage.from(PURCHASE_QUOTES_BUCKET);
  const download = await bucket.download(row.storage_path);
  if (download.error || !download.data) {
    throw new MutationError("invalid", "The quote didn't arrive. Choose it again.");
  }
  let bytes: Uint8Array = new Uint8Array(await download.data.arrayBuffer());
  const ext = row.file_ext as DocumentExt;
  const check = checkUploadedBytes(bytes, ext);
  let message = check.ok ? null : check.message;
  if (!message && ext === "jpg") {
    const clean = stripImageMetadata(bytes, "jpg");
    if (!clean) message = "That photo can't be read. Take it again.";
    else if (clean.length !== bytes.length) {
      bytes = clean;
      const stored = await bucket.upload(row.storage_path, clean, {
        contentType: DOCUMENT_TYPES.jpg.mime,
        upsert: true,
      });
      if (stored.error) throw new Error("Could not store the quote");
    }
  }
  if (message) {
    await bucket.remove([row.storage_path]);
    throw new MutationError("invalid", message);
  }
  const confirmed = await admin.rpc("confirm_purchase_quote", {
    p_actor: userId,
    p_organisation_id: organisationId,
    p_quote_id: quoteId,
    p_size_bytes: bytes.length,
    p_sha256: createHash("sha256").update(bytes).digest("hex"),
  });
  if (confirmed.error) fromPurchaseDbError(confirmed.error);
}

export const savePurchaseSpec: MutationSpec<
  typeof savePurchaseSchema,
  { status: string; noSecondApprover: boolean }
> = {
  area: "costs",
  schema: savePurchaseSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, userId, data }) => {
    if (data.quoteId) await confirmQuote(supabase, organisationId, userId, data.quoteId);
    const { data: saved, error } = await supabase.rpc("save_purchase_request", {
      p_organisation_id: organisationId,
      p_title: data.title,
      p_reason: data.reason,
      // Whole kobo as text: no number ever holds kobo.
      p_amount_kobo: data.amount.toString() as never,
      p_needed_by: data.neededBy,
      p_request_id: data.requestId,
      p_quote_id: data.quoteId,
      p_version: data.version,
    });
    if (error) fromPurchaseDbError(error);
    const out = z.object({ status: z.string(), no_second_approver: z.boolean() }).parse(saved);
    return { status: out.status, noSecondApprover: out.no_second_approver };
  },
};

export const decidePurchaseSchema = z
  .object({
    requestId: z.uuid(),
    version: z.coerce.number().int().positive(),
    decision: z.enum(["approve", "reject"]),
    // The history keeps a reason on one line.
    why: z.preprocess(
      (v) => blankToUndefined(typeof v === "string" ? v.replace(/\s+/g, " ") : v),
      z.string().trim().max(300, "Keep the reason to 300 characters.").optional(),
    ),
  })
  .superRefine((d, ctx) => {
    if (d.decision === "reject" && (d.why?.length ?? 0) < 3) {
      ctx.addIssue({ code: "custom", path: ["why"], message: "Say why not." });
    }
  });

export const decidePurchaseSpec: MutationSpec<typeof decidePurchaseSchema, { status: string }> = {
  area: "costs",
  schema: decidePurchaseSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("decide_purchase_request", {
      p_organisation_id: organisationId,
      p_request_id: data.requestId,
      p_version: data.version,
      p_approve: data.decision === "approve",
      p_reason: data.decision === "reject" ? data.why : undefined,
    });
    if (error) fromPurchaseDbError(error);
    return { status: z.object({ status: z.string() }).parse(saved).status };
  },
};

export const withdrawPurchaseSchema = z.object({ requestId: z.uuid() });

export const withdrawPurchaseSpec: MutationSpec<typeof withdrawPurchaseSchema, null> = {
  area: "costs",
  schema: withdrawPurchaseSchema,
  roles: MANAGER_ROLES,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("withdraw_purchase_request", {
      p_organisation_id: organisationId,
      p_request_id: data.requestId,
    });
    if (error) fromPurchaseDbError(error);
    return null;
  },
};

export const buyingSwitchSchema = z.object({
  enabled: z.preprocess((v) => v === "on" || v === "true" || v === true, z.boolean()),
});

export const buyingSwitchSpec: MutationSpec<typeof buyingSwitchSchema, null> = {
  area: "settings",
  schema: buyingSwitchSchema,
  roles: ["owner", "super_admin", "admin"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_buying", {
      p_organisation_id: organisationId,
      p_enabled: data.enabled,
    });
    if (error) fromPurchaseDbError(error);
    return null;
  },
};

export const firstApproverSchema = z.object({
  userId: z.uuid("Choose who approves first."),
});

export const firstApproverSpec: MutationSpec<typeof firstApproverSchema, null> = {
  area: "settings",
  schema: firstApproverSchema,
  roles: ["owner"],
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("set_purchase_first_approver", {
      p_organisation_id: organisationId,
      p_user_id: data.userId,
    });
    if (error) fromPurchaseDbError(error);
    return null;
  },
};

const stateSchema = z.object({
  enabled: z.boolean(),
  can_raise: z.boolean(),
  first_approver_id: z.string().nullable(),
  first_approver_name: z.string().nullable(),
  first_approver_ok: z.boolean(),
  can_switch: z.boolean(),
  can_choose: z.boolean(),
  candidates: z.array(
    z.object({ user_id: z.string(), name: z.string(), roles: z.array(z.string()) }),
  ),
});

/** Null when it couldn't be read. */
export async function loadPurchaseState(
  supabase: Client,
  organisationId: string,
): Promise<PurchaseState | null> {
  const { data, error } = await supabase.rpc("purchase_state", {
    p_organisation_id: organisationId,
  });
  if (error) return null;
  const s = stateSchema.parse(data);
  return {
    enabled: s.enabled,
    canRaise: s.can_raise,
    firstApproverId: s.first_approver_id,
    firstApproverName: s.first_approver_name,
    firstApproverOk: s.first_approver_ok,
    canSwitch: s.can_switch,
    canChoose: s.can_choose,
    candidates: s.candidates.map((c) => ({ userId: c.user_id, name: c.name, roles: c.roles })),
  };
}

const step = z.enum(["first", "final"]);
const requestSchema = z.object({
  id: z.string(),
  status: z.enum(["waiting", "approved", "rejected", "withdrawn"]),
  version: z.number(),
  title: z.string(),
  reason: z.string(),
  amount_kobo: z.string(),
  needed_by: z.string(),
  quote_id: z.string().nullable(),
  requested_by_name: z.string(),
  mine: z.boolean(),
  sent_at: z.string(),
  turn: z.enum(["first", "final", "reject_only"]).nullable(),
  waiting_step: step.nullable(),
  history: z.array(
    z.object({
      version: z.number(),
      step,
      decision: z.enum(["approved", "rejected"]),
      reason: z.string().nullable(),
      no_second_approver: z.boolean(),
      name: z.string(),
      at: z.string(),
    }),
  ),
});

export async function loadPurchases(
  supabase: Client,
  organisationId: string,
  options: { list?: PurchaseList; page?: number } = {},
): Promise<PurchaseRequest[]> {
  const { data, error } = await supabase.rpc("purchase_list", {
    p_organisation_id: organisationId,
    p_filter: options.list ?? "all",
    p_limit: PURCHASE_PAGE_SIZE,
    p_offset: ((options.page ?? 1) - 1) * PURCHASE_PAGE_SIZE,
  });
  if (error) throw new Error(`Could not read purchase requests (${error.code})`);
  return z
    .array(requestSchema)
    .parse(data)
    .map((r) => ({
      id: r.id,
      status: r.status,
      version: r.version,
      title: r.title,
      reason: r.reason,
      amountKobo: toKobo(r.amount_kobo),
      neededBy: r.needed_by,
      quoteId: r.quote_id,
      requestedByName: r.requested_by_name,
      mine: r.mine,
      sentAt: r.sent_at,
      turn: r.turn,
      waitingStep: r.waiting_step,
      history: r.history.map((d) => ({
        version: d.version,
        step: d.step,
        decision: d.decision,
        reason: d.reason,
        noSecondApprover: d.no_second_approver,
        name: d.name,
        at: d.at,
      })),
    }));
}

/** A 60-second link to a request's quote, only when the database says this person may read it. */
export async function purchaseQuoteUrl(
  supabase: Client,
  organisationId: string,
  requestId: string,
): Promise<string | null> {
  if (!z.uuid().safeParse(requestId).success) return null;
  const { data: path, error } = await supabase.rpc("purchase_quote_path", {
    p_organisation_id: organisationId,
    p_request_id: requestId,
  });
  if (error || !path) return null;
  const signed = await createAdminSupabase()
    .storage.from(PURCHASE_QUOTES_BUCKET)
    .createSignedUrl(path, QUOTE_LINK_SECONDS, { download: true });
  return signed.data?.signedUrl ?? null;
}
