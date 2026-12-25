import "server-only";

import { createHash } from "node:crypto";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  DOCUMENT_TYPES,
  MAX_DOCUMENT_BYTES,
  checkUploadedBytes,
  extensionOf,
  sanitiseFileName,
  type DocumentExt,
} from "@/lib/contract-documents";
import { SIGNED_URL_SECONDS } from "@/lib/contract-documents";
import { parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { PERSONAL_NUMBER_MESSAGE, hasPersonalNumber } from "@/lib/personal-number";
import {
  COST_CATEGORY_KINDS,
  COST_EVIDENCE_BUCKET,
  COST_READERS,
  COST_SCHEDULES,
  COST_TAG_KINDS,
  COST_WRITERS,
  MAX_COST_KOBO,
  MAX_COST_MONTHS,
  MAX_SPREAD_MONTHS,
  costLines,
  monthsBetween,
  parseMonthParam,
  type CostCategoryKind,
  type CostEntryForLines,
  type CostLine,
  type CostSchedule,
  type CostTagKind,
  type Month,
} from "@/lib/revenue/costs";
import { MutationError, type MutationSpec } from "@/server/identity/mutate";
import { readAllPages } from "@/server/supabase/read-all";
import { createAdminSupabase } from "@/server/supabase/admin";
import type { Database } from "@/types/db";

/**
 * Slice 7.1: costs (docs/PHASE_7.md "What 7.1 built"; migration 20261210110000_costs.sql).
 *
 * - Every write goes through `mutate()` (roles COST_WRITERS, the Revenue area, Zod) and one
 *   definer function: `log_cost_entry`, `reverse_cost_entry`, `save_cost_category`,
 *   `seed_cost_categories`. The rows are audited by the database's row trigger.
 * - Evidence: start gives a signed upload token for one path in the private `cost-evidence`
 *   bucket ({organisation_id}/{file_id}.{ext}); the browser uploads; logging reads the object back
 *   with the secret key, checks its magic bytes and size, and records the file and the entry in
 *   one call for the person it verified (`record_cost_entry_with_evidence`). A refused upload is
 *   deleted. The link to open it is signed after the row is read under the person's own RLS and
 *   the audit row is written.
 * - `loadCostLines` is the `cost_lines` read: the entries that may count in a range of whole
 *   months (at most 12), read under RLS page by page, then expanded month by month in
 *   src/lib/revenue/costs.ts. Kobo never passes through a JS number above 2^53 (the database
 *   caps an entry at ₦10bn).
 */

type Client = SupabaseClient<Database>;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;
const DATE = /^\d{4}-\d{2}-\d{2}$/;

const plainText = (min: number, max: number, what: string) =>
  z
    .string()
    .trim()
    .min(min, `Say ${what}`)
    .max(max, `Keep it to ${max} characters`)
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const realDate = z
  .string()
  .trim()
  .regex(DATE, "Use a date like 2026-10-01.")
  .refine((v) => {
    const t = Date.parse(`${v}T00:00:00Z`);
    return !Number.isNaN(t) && new Date(t).toISOString().slice(0, 10) === v;
  }, "Use a real date.");

const naira = z
  .string()
  .trim()
  .transform((v, ctx): Kobo => {
    try {
      const k = parseNairaToKobo(v);
      if (k <= 0n || k > MAX_COST_KOBO) throw new RangeError("range");
      return k;
    } catch {
      ctx.addIssue({ code: "custom", message: "Enter an amount above ₦0" });
      return z.NEVER;
    }
  });

const checkbox = z.preprocess(
  (v) => v === true || v === "on" || v === "true" || v === "yes",
  z.boolean(),
);

// ---------------------------------------------------------------------------
// Refusals
// ---------------------------------------------------------------------------

/** Database refusals in plain English. */
export function fromCostDbError(error: { code: string; message: string }): never {
  if (
    /^MLCS[1-9A]$/.test(error.code) ||
    /^MLPJ[1-9A-C]$/.test(error.code) ||
    error.code === "MLEXF" ||
    error.code === "22023" ||
    error.code === "P0002"
  ) {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "MLAR1") throw new MutationError("forbidden", error.message);
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner, a super admin, Finance or an operations manager logs and changes costs.",
    );
  }
  if (error.code === "23505") {
    throw new MutationError("invalid", "That was already saved. Refresh the page.");
  }
  throw new Error(`Cost write failed (${error.code})`);
}

// ---------------------------------------------------------------------------
// Logging a cost
// ---------------------------------------------------------------------------

export const startCostEvidenceSchema = z.object({
  fileName: z.string().trim().min(1, "Choose the file.").max(255, "Rename the file."),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export interface StartedCostEvidence {
  fileId: string;
  path: string;
  token: string;
  fileExt: DocumentExt;
  contentType: string;
}

export const logCostSchema = z
  .object({
    categoryId: z.uuid("Choose the category."),
    amount: naira,
    entryDate: realDate,
    schedule: z.enum(COST_SCHEDULES, "Choose one-off, every month or spread."),
    endMonth: z.preprocess(
      blankToNull,
      z
        .string()
        .nullable()
        .default(null)
        .transform((v, ctx): Month | null => {
          if (v === null) return null;
          const month = parseMonthParam(v);
          if (!month) {
            ctx.addIssue({ code: "custom", message: "Use a month like 2027-03." });
            return z.NEVER;
          }
          return month;
        }),
    ),
    spreadMonths: z.preprocess(
      blankToNull,
      z.coerce
        .number()
        .int("Use whole months.")
        .min(1, "Spread over 1 to 60 months.")
        .max(MAX_SPREAD_MONTHS, "Spread over 1 to 60 months.")
        .nullable()
        .default(null),
    ),
    tagKind: z.enum(COST_TAG_KINDS, "Choose what the cost is for."),
    tagId: z.preprocess(blankToNull, z.uuid("Choose which one.").nullable().default(null)),
    rebillable: checkbox.default(false),
    description: plainText(3, 200, "what the cost was"),
    fileId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
    fileExt: z.preprocess(blankToNull, z.enum(["pdf", "png", "jpg"]).nullable().default(null)),
    fileName: z.preprocess(blankToNull, z.string().trim().max(255).nullable().default(null)),
    /** Slice 8.0: the project the cost is for, if any. */
    projectId: z.preprocess(blankToNull, z.uuid("Choose the project.").nullable().default(null)),
  })
  .superRefine((v, ctx) => {
    if (v.schedule === "spread" && v.spreadMonths === null) {
      ctx.addIssue({
        code: "custom",
        path: ["spreadMonths"],
        message: "Say over how many months.",
      });
    }
    if (v.schedule === "recurring_monthly" && v.endMonth !== null) {
      if (v.endMonth < `${v.entryDate.slice(0, 7)}-01`) {
        ctx.addIssue({
          code: "custom",
          path: ["endMonth"],
          message: "The end month must be on or after the first month.",
        });
      }
    }
    if (v.tagKind !== "overhead" && v.tagId === null) {
      ctx.addIssue({ code: "custom", path: ["tagId"], message: "Choose which one." });
    }
    if (v.tagKind === "overhead" && v.rebillable) {
      ctx.addIssue({
        code: "custom",
        path: ["rebillable"],
        message: "An overhead cost can't be rebilled.",
      });
    }
  });

export type LogCostInput = z.output<typeof logCostSchema>;

interface Ctx {
  supabase: Client;
  organisationId: string;
  userId: string;
}

/**
 * Step 1: where the browser uploads the evidence. The start is recorded as the person first
 * (`start_cost_evidence_upload`: role, area, 20 a person a day, MLCS9; security review M1), and
 * the upload link is signed for that path only.
 */
export async function startCostEvidence(
  ctx: Ctx,
  data: z.output<typeof startCostEvidenceSchema>,
): Promise<StartedCostEvidence> {
  const fileExt = extensionOf(data.fileName);
  if (!fileExt) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
  const { data: started, error: startError } = await ctx.supabase.rpc(
    "start_cost_evidence_upload",
    { p_organisation_id: ctx.organisationId, p_file_ext: fileExt },
  );
  if (startError) fromCostDbError(startError);
  const { id: fileId, path } = (started ?? {}) as { id?: string; path?: string };
  if (!fileId || !path) throw new Error("Could not start the cost file upload");
  const admin = createAdminSupabase();
  const { data: signed, error } = await admin.storage
    .from(COST_EVIDENCE_BUCKET)
    .createSignedUploadUrl(path);
  if (error || !signed) throw new Error("Could not prepare the cost file upload");
  return { fileId, path, token: signed.token, fileExt, contentType: DOCUMENT_TYPES[fileExt].mime };
}

/** Deletes a refused upload, never one a cost_evidence_files row names. */
async function deleteRefusedFile(path: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data: recorded, error: readError } = await admin
      .from("cost_evidence_files")
      .select("id")
      .eq("storage_path", path)
      .maybeSingle();
    if (readError) throw readError;
    if (recorded) return;
    const { error } = await admin.storage.from(COST_EVIDENCE_BUCKET).remove([path]);
    if (error) throw error;
  } catch (cause) {
    console.error("costs.cleanup_failed:", cause instanceof Error ? cause.name : "unknown error");
  }
}

/** Step 2: log the cost as the person; with evidence, check its bytes and record both at once. */
export async function logCost(ctx: Ctx, data: LogCostInput): Promise<{ id: string }> {
  const entry = {
    p_organisation_id: ctx.organisationId,
    p_category_id: data.categoryId,
    // Whole kobo as text: no number ever holds kobo.
    p_amount_kobo: data.amount.toString(),
    p_entry_date: data.entryDate,
    p_schedule: data.schedule,
    p_tag_kind: data.tagKind,
    p_description: data.description,
    p_end_month: (data.schedule === "recurring_monthly" ? data.endMonth : null) ?? undefined,
    p_spread_months: (data.schedule === "spread" ? data.spreadMonths : null) ?? undefined,
    p_tag_id: (data.tagKind === "overhead" ? null : data.tagId) ?? undefined,
    p_rebillable: data.rebillable,
    p_project_id: data.projectId ?? undefined,
  };
  if (data.fileId) {
    if (!data.fileExt) throw new MutationError("invalid", "Choose the file again.");
    const admin = createAdminSupabase();
    // Only an upload this person started in this company (security review L1): never read, record
    // or delete someone else's pending upload. The database checks it again on record.
    const { data: upload, error: uploadError } = await admin
      .from("cost_evidence_uploads")
      .select("storage_path, file_ext")
      .eq("id", data.fileId)
      .eq("organisation_id", ctx.organisationId)
      .eq("uploaded_by", ctx.userId)
      .maybeSingle();
    if (uploadError) throw new Error(`Could not read the cost upload (${uploadError.code})`);
    if (!upload || upload.file_ext !== data.fileExt) {
      throw new MutationError("invalid", "Choose the file again.");
    }
    const path = upload.storage_path;
    const download = await admin.storage.from(COST_EVIDENCE_BUCKET).download(path);
    if (download.error || !download.data) {
      throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    const check = checkUploadedBytes(bytes, data.fileExt);
    if (!check.ok) {
      await deleteRefusedFile(path);
      throw new MutationError("invalid", check.message);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { data: saved, error } = await admin.rpc("record_cost_entry_with_evidence", {
      ...entry,
      p_actor: ctx.userId,
      p_file_id: data.fileId,
      p_file_ext: data.fileExt,
      p_file_name: sanitiseFileName(data.fileName ?? "receipt", data.fileExt),
      p_size_bytes: bytes.length,
      p_sha256: sha256,
    });
    if (error) {
      // Nothing was recorded (one transaction): the upload goes at once.
      await deleteRefusedFile(path);
      fromCostDbError(error);
    }
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  }
  const { data: saved, error } = await ctx.supabase.rpc("log_cost_entry", entry);
  if (error) fromCostDbError(error);
  return { id: String((saved as { id?: string } | null)?.id ?? "") };
}

export const startCostEvidenceSpec: MutationSpec<
  typeof startCostEvidenceSchema,
  StartedCostEvidence
> = {
  area: "costs",
  schema: startCostEvidenceSchema,
  roles: COST_WRITERS,
  run: ({ supabase, organisationId, userId, data }) =>
    startCostEvidence({ supabase, organisationId, userId }, data),
};

export const logCostSpec: MutationSpec<typeof logCostSchema, { id: string }> = {
  area: "costs",
  schema: logCostSchema,
  roles: COST_WRITERS,
  run: ({ supabase, organisationId, userId, data }) =>
    logCost({ supabase, organisationId, userId }, data),
};

// ---------------------------------------------------------------------------
// Reversing a cost
// ---------------------------------------------------------------------------

export const reverseCostSchema = z.object({
  entryId: z.uuid(),
  reason: plainText(3, 500, "why it is reversed"),
});

export const reverseCostSpec: MutationSpec<typeof reverseCostSchema, { id: string }> = {
  area: "costs",
  schema: reverseCostSchema,
  roles: COST_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    const { data: saved, error } = await supabase.rpc("reverse_cost_entry", {
      p_organisation_id: organisationId,
      p_entry_id: data.entryId,
      p_reason: data.reason,
    });
    if (error) fromCostDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

// ---------------------------------------------------------------------------
// Categories
// ---------------------------------------------------------------------------

export const saveCostCategorySchema = z.object({
  categoryId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
  name: z.preprocess(blankToNull, plainText(2, 80, "the category's name").nullable().default(null)),
  kind: z.preprocess(blankToNull, z.enum(COST_CATEGORY_KINDS).nullable().default(null)),
  archived: z.preprocess(
    blankToNull,
    z
      .enum(["yes", "no"])
      .nullable()
      .default(null)
      .transform((v) => (v === null ? null : v === "yes")),
  ),
});

export const saveCostCategorySpec: MutationSpec<typeof saveCostCategorySchema, { id: string }> = {
  area: "costs",
  schema: saveCostCategorySchema,
  roles: COST_WRITERS,
  run: async ({ supabase, organisationId, data }) => {
    if (data.categoryId === null && (data.name === null || data.kind === null)) {
      throw new MutationError("invalid", "Name the category and choose direct or overhead.");
    }
    const { data: saved, error } = await supabase.rpc("save_cost_category", {
      p_organisation_id: organisationId,
      p_category_id: data.categoryId ?? undefined,
      p_name: data.name ?? undefined,
      p_kind: data.kind ?? undefined,
      p_archived: data.archived ?? undefined,
    });
    if (error) fromCostDbError(error);
    return { id: String((saved as { id?: string } | null)?.id ?? "") };
  },
};

export const seedCostCategoriesSchema = z.object({});

export const seedCostCategoriesSpec: MutationSpec<
  typeof seedCostCategoriesSchema,
  { added: number }
> = {
  area: "costs",
  schema: seedCostCategoriesSchema,
  roles: COST_WRITERS,
  run: async ({ supabase, organisationId }) => {
    const { data, error } = await supabase.rpc("seed_cost_categories", {
      p_organisation_id: organisationId,
    });
    if (error) fromCostDbError(error);
    return { added: data ?? 0 };
  },
};

// ---------------------------------------------------------------------------
// Opening evidence
// ---------------------------------------------------------------------------

/** The evidence of an entry the person may read now (under their own RLS), or null. */
export async function costEvidenceFile(
  supabase: Client,
  organisationId: string,
  entryId: string,
): Promise<{ path: string; fileName: string } | null> {
  const { data, error } = await supabase
    .from("cost_entries")
    .select("cost_evidence_files ( storage_path, file_name )")
    .eq("organisation_id", organisationId)
    .eq("id", entryId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the cost (${error.code})`);
  const file = (
    data as unknown as {
      cost_evidence_files: { storage_path: string; file_name: string } | null;
    } | null
  )?.cost_evidence_files;
  if (!file) return null;
  if (!file.storage_path.startsWith(`${organisationId}/`)) return null;
  return { path: file.storage_path, fileName: file.file_name };
}

/** A 60-second link to evidence `costEvidenceFile` returned, signed with the secret key. */
export async function signCostEvidence(file: {
  path: string;
  fileName: string;
}): Promise<string | null> {
  const signed = await createAdminSupabase()
    .storage.from(COST_EVIDENCE_BUCKET)
    .createSignedUrl(file.path, SIGNED_URL_SECONDS, { download: file.fileName });
  if (signed.error || !signed.data) return null;
  return signed.data.signedUrl;
}

export const costEntryIdSchema = z.object({ entryId: z.uuid() });

export const costEvidenceLinkSpec: MutationSpec<
  typeof costEntryIdSchema,
  { path: string; fileName: string }
> = {
  area: "costs",
  schema: costEntryIdSchema,
  roles: COST_READERS,
  run: async ({ supabase, organisationId, data }) => {
    const file = await costEvidenceFile(supabase, organisationId, data.entryId);
    if (!file) throw new MutationError("invalid", "There's no file for this cost.");
    return file;
  },
  event: ({ data }) => ({
    action: "cost.evidence_opened",
    entity: "cost_entries",
    entityId: data.entryId,
  }),
};

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface CostCategoryView {
  id: string;
  name: string;
  kind: CostCategoryKind;
  status: "active" | "archived";
  sector: string | null;
}

export async function loadCostCategories(
  supabase: Client,
  organisationId: string,
): Promise<CostCategoryView[]> {
  const { data, error } = await supabase
    .from("cost_categories")
    .select("id, name, kind, status, sector")
    .eq("organisation_id", organisationId)
    .order("name");
  if (error) throw new Error(`Could not read cost categories (${error.code})`);
  return (data ?? []).map((r) => ({
    id: r.id,
    name: r.name,
    kind: r.kind as CostCategoryKind,
    status: r.status === "archived" ? "archived" : "active",
    sector: r.sector,
  }));
}

export interface CostEntryView extends CostEntryForLines {
  entryDate: string;
  description: string;
  reason: string | null;
  hasEvidence: boolean;
  createdAt: string;
  /** Slice 8.0: the project the cost is also counted on, if any. */
  projectId: string | null;
}

const ENTRY_COLUMNS =
  "id, category_id, amount_kobo, entry_date, schedule, start_month, end_month, spread_months, tag_kind, site_id, contract_id, client_id, worker_id, rebillable, description, evidence_file_id, reverses_id, reason, created_at, project_id";

type EntryRow = Pick<
  Database["public"]["Tables"]["cost_entries"]["Row"],
  | "id"
  | "category_id"
  | "amount_kobo"
  | "entry_date"
  | "schedule"
  | "start_month"
  | "end_month"
  | "spread_months"
  | "tag_kind"
  | "site_id"
  | "contract_id"
  | "client_id"
  | "worker_id"
  | "rebillable"
  | "description"
  | "evidence_file_id"
  | "reverses_id"
  | "reason"
  | "created_at"
  | "project_id"
>;

function toView(r: EntryRow): CostEntryView {
  const tagKind = r.tag_kind as CostTagKind;
  return {
    id: r.id,
    categoryId: r.category_id,
    amountKobo: toKobo(r.amount_kobo),
    schedule: r.schedule as CostSchedule,
    startMonth: r.start_month,
    endMonth: r.end_month,
    spreadMonths: r.spread_months,
    tagKind,
    tagId:
      tagKind === "site"
        ? r.site_id
        : tagKind === "contract"
          ? r.contract_id
          : tagKind === "client"
            ? r.client_id
            : tagKind === "worker"
              ? r.worker_id
              : null,
    rebillable: r.rebillable,
    reversesId: r.reverses_id,
    entryDate: r.entry_date,
    description: r.description,
    reason: r.reason,
    hasEvidence: r.evidence_file_id !== null,
    createdAt: r.created_at,
    projectId: r.project_id,
  };
}

export const costLinesInput = z
  .object({
    from: z.string().regex(/^\d{4}-\d{2}$/, "Use a month like 2026-10."),
    to: z.string().regex(/^\d{4}-\d{2}$/, "Use a month like 2026-10."),
  })
  .strict()
  .transform((v, ctx) => {
    const from = parseMonthParam(v.from);
    const to = parseMonthParam(v.to);
    if (!from || !to) {
      ctx.addIssue({ code: "custom", message: "Use a month like 2026-10." });
      return z.NEVER;
    }
    const n = monthsBetween(from, to);
    if (n < 1 || n > MAX_COST_MONTHS) {
      ctx.addIssue({ code: "custom", message: "Choose 1 to 12 months, the start first." });
      return z.NEVER;
    }
    return { from, to };
  });

/**
 * The entries (and their reversals) that may count in `from`..`to`: everything starting by the
 * last month, except one-off costs before the first. Read page by page under RLS.
 */
export async function loadCostEntries(
  supabase: Client,
  organisationId: string,
  from: Month,
  to: Month,
): Promise<CostEntryView[]> {
  const { data, error } = await readAllPages<EntryRow>(
    async (after, limit) => {
      let q = supabase
        .from("cost_entries")
        .select(ENTRY_COLUMNS)
        .eq("organisation_id", organisationId)
        .lte("start_month", to)
        .or(`schedule.neq.one_off,start_month.gte.${from}`)
        .order("id")
        .limit(limit);
      if (after) q = q.gt("id", after);
      return q;
    },
    (row) => row.id,
  );
  if (error) throw new Error(`Could not read costs (${error.code})`);
  return data.map(toView);
}

/** The `cost_lines` read: what each entry costs in each month of the range. */
export async function loadCostLines(
  supabase: Client,
  organisationId: string,
  input: z.output<typeof costLinesInput>,
): Promise<{ entries: CostEntryView[]; lines: CostLine[] }> {
  const entries = await loadCostEntries(supabase, organisationId, input.from, input.to);
  return { entries, lines: costLines(entries, input.from, input.to) };
}

/** For the registry's read: kobo as digit strings. */
export function costLinesForRead(result: { lines: CostLine[] }) {
  return {
    lines: result.lines.map((l) => ({
      entryId: l.entryId,
      originalId: l.originalId,
      month: l.month,
      categoryId: l.categoryId,
      tagKind: l.tagKind,
      tagId: l.tagId,
      rebillable: l.rebillable,
      amountKobo: l.amountKobo.toString(),
    })),
  };
}
