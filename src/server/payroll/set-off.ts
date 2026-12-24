import "server-only";

import { createHash, randomUUID } from "node:crypto";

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
import { formatDate } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, toKobo, type Kobo } from "@/lib/money";
import { hasPersonalNumber, PERSONAL_NUMBER_MESSAGE } from "@/lib/personal-number";
import {
  SET_OFF_KINDS,
  SET_OFF_KIND_LABELS,
  agreementFits,
  seriesLeft,
  seriesSetOffLabel,
  type SeriesLeft,
  type SeriesRow,
  type SetOffKind,
} from "@/lib/payroll/set-off";
import type { RunAdjustment } from "@/lib/payroll/run";
import type { CapabilityPreview } from "@/server/capabilities/types";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import { createAdminSupabase } from "@/server/supabase/admin";
import { byCreatedAt, idParts, readAllById, readParts } from "@/server/supabase/read-all";
import type { Database } from "@/types/db";

import { calculateRun } from "./run";
import {
  PAYROLL_PREPARERS,
  draftRun,
  fromPayrollRunDbError,
  recalculateAndSave,
  targetOf,
} from "./runs";
import { TAX_RECORD_WRITERS } from "./tax-records";

/**
 * Set-off on a leaver's final pay (slice LW.1; the employment lawyer's answer 5 of 4 Dec 2026):
 * the written agreements (`worker_set_off_agreements`, with an optional scan in the private
 * `set-off-agreements` bucket), recorded and voided by the owner or HR, and the set-off itself on
 * a final-pay draft, added by a payroll preparer through `add_final_set_off`. Logs carry error
 * codes only, never a name, an amount or a file. Module: payroll.
 */

type Client = SupabaseClient<Database>;
type Ctx = Pick<MutationContext, "supabase" | "organisationId" | "userId">;

export const SET_OFF_BUCKET = "set-off-agreements";
export const SET_OFF_ATTESTERS = TAX_RECORD_WRITERS;
const SIGNED_URL_SECONDS = 60;
/** Scans a person may record in 24 hours (record_set_off_agreement's MLSXF). */
export const MAX_SET_OFF_SCANS_A_DAY = 20;

const NO_CONTROL = /^[^\p{Cc}<>]*$/u;

const freeText = (max: number, what: string) =>
  z
    .string()
    .trim()
    .min(1, `Say ${what}`)
    .max(max, `Keep it to ${max} characters`)
    .regex(NO_CONTROL, "Remove the special characters")
    .refine((v) => !/(:\/\/|www\.)/i.test(v), "Leave out web addresses")
    .refine((v) => !hasPersonalNumber(v), PERSONAL_NUMBER_MESSAGE);

/** Database refusals in plain English. */
export function fromSetOffDbError(error: { code: string; message: string }): never {
  if (/^MLSX[1-9F]$/.test(error.code) || error.code === "MLYA5") {
    throw new MutationError("invalid", error.message);
  }
  if (error.code === "42501") {
    throw new MutationError(
      "forbidden",
      "Only an owner or HR records set-off agreements; HR or the owner adds a set-off.",
    );
  }
  fromPayrollRunDbError(error);
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

export interface SetOffAgreementView {
  id: string;
  workerId: string;
  kind: SetOffKind;
  signedOn: string;
  description: string;
  /** A loan's or advance's recurring deduction series (money review M2). */
  seriesId: string | null;
  /** Company property: the agreed value (money review H2). */
  amountKobo: Kobo | null;
  hasScan: boolean;
  createdAt: string;
  voided: { reason: string; at: string } | null;
}

/** The agreements of these workers, newest first (payroll readers, under RLS). */
export async function loadSetOffAgreements(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<SetOffAgreementView[]> {
  if (workerIds.length === 0) return [];
  const data = await readParts(idParts(workerIds), async (people) => {
    const read = await readAllById(() =>
      supabase
        .from("worker_set_off_agreements")
        .select(
          "id, worker_id, kind, signed_on, description, file_id, created_at, series_id, amount_kobo::text",
        )
        .eq("organisation_id", organisationId)
        .in("worker_id", people),
    );
    if (read.error) throw new Error(`Could not read the set-off agreements (${read.error.code})`);
    return read.data;
  });
  const voids = new Map<string, { reason: string; at: string }>();
  for (const ids of idParts(data.map((a) => a.id))) {
    const { data: rows, error: voidError } = await supabase
      .from("worker_set_off_agreement_voids")
      .select("agreement_id, reason, created_at")
      .eq("organisation_id", organisationId)
      .in("agreement_id", ids);
    if (voidError) throw new Error(`Could not read the voided agreements (${voidError.code})`);
    for (const v of rows ?? []) voids.set(v.agreement_id, { reason: v.reason, at: v.created_at });
  }
  return byCreatedAt(data)
    .reverse()
    .flatMap((a) =>
      SET_OFF_KINDS.includes(a.kind as SetOffKind)
        ? [
            {
              id: a.id,
              workerId: a.worker_id,
              kind: a.kind as SetOffKind,
              signedOn: a.signed_on,
              description: a.description,
              seriesId: a.series_id,
              amountKobo: a.amount_kobo === null ? null : toKobo(a.amount_kobo),
              hasScan: a.file_id !== null,
              createdAt: a.created_at,
              voided: voids.get(a.id) ?? null,
            },
          ]
        : [],
    );
}

/** The loans and advances left to set off, per worker (their recurring deduction series). */
export async function loadSeriesLeft(
  supabase: Client,
  organisationId: string,
  workerIds: readonly string[],
): Promise<Map<string, SeriesLeft[]>> {
  const out = new Map<string, SeriesLeft[]>();
  if (workerIds.length === 0) return out;
  // LW.1 review (money L5): paged, so a worker with many instalments never loses rows.
  const data: unknown[] = await readParts(idParts(workerIds), async (people) => {
    const read = await readAllById(() =>
      supabase
        .from("payroll_adjustments")
        .select(
          "id, worker_id, series_id, kind, label, amount_kobo::text, instalment_number, instalment_count, created_at, set_off_series_id, set_off_instalments, payroll_runs!payroll_adjustments_run_fkey ( status, kind, discarded_at )",
        )
        .eq("organisation_id", organisationId)
        .in("worker_id", people)
        .eq("kind", "deduction")
        .or("instalment_count.gt.1,set_off_series_id.not.is.null"),
    );
    if (read.error) throw new Error(`Could not read the recurring deductions (${read.error.code})`);
    return read.data;
  });
  const byWorker = new Map<string, SeriesRow[]>();
  for (const r of data as unknown as {
    id: string;
    worker_id: string;
    series_id: string;
    kind: string;
    label: string;
    amount_kobo: string;
    instalment_number: number;
    instalment_count: number;
    created_at: string;
    set_off_series_id: string | null;
    set_off_instalments: number | null;
    payroll_runs: { status: string; kind: string; discarded_at: string | null } | null;
  }[]) {
    const run = r.payroll_runs;
    const list = byWorker.get(r.worker_id) ?? [];
    list.push({
      id: r.id,
      seriesId: r.series_id,
      kind: r.kind === "earning" ? "earning" : "deduction",
      label: r.label,
      amountKobo: toKobo(r.amount_kobo),
      instalmentNumber: r.instalment_number,
      instalmentCount: r.instalment_count,
      createdAt: r.created_at,
      setOffSeriesId: r.set_off_series_id,
      setOffInstalments: r.set_off_instalments,
      standing:
        run !== null &&
        run.status !== "reversed" &&
        run.kind !== "reversal" &&
        run.discarded_at === null,
    });
    byWorker.set(r.worker_id, list);
  }
  for (const [workerId, rows] of byWorker) out.set(workerId, seriesLeft(rows));
  return out;
}

/**
 * The scan of an agreement the person may read now (under their own RLS), or null. The caller
 * signs its link with `signSetOffScan` only after `mutate()` wrote the audit row (security L1:
 * no storage policy lets anyone signed in read the bucket).
 */
export async function setOffScanFile(
  supabase: Client,
  organisationId: string,
  agreementId: string,
): Promise<{ path: string; fileName: string } | null> {
  const { data, error } = await supabase
    .from("worker_set_off_agreements")
    .select("set_off_agreement_files ( storage_path, file_name )")
    .eq("organisation_id", organisationId)
    .eq("id", agreementId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the agreement (${error.code})`);
  const file = (
    data as unknown as {
      set_off_agreement_files: { storage_path: string; file_name: string } | null;
    } | null
  )?.set_off_agreement_files;
  if (!file) return null;
  // The path is the company's own (the row's shape check), read as the person.
  if (!file.storage_path.startsWith(`${organisationId}/`)) return null;
  return { path: file.storage_path, fileName: file.file_name };
}

/** A 60-second link to a scan `setOffScanFile` returned, signed with the secret key. */
export async function signSetOffScan(file: {
  path: string;
  fileName: string;
}): Promise<string | null> {
  const signed = await createAdminSupabase()
    .storage.from(SET_OFF_BUCKET)
    .createSignedUrl(file.path, SIGNED_URL_SECONDS, { download: file.fileName });
  if (signed.error || !signed.data) return null;
  return signed.data.signedUrl;
}

// ---------------------------------------------------------------------------
// Recording an agreement: start the upload, then add
// ---------------------------------------------------------------------------

export const startSetOffUploadSchema = z.object({
  workerId: z.uuid(),
  fileName: z.string().trim().min(1, "Choose the file.").max(255, "Rename the file."),
  size: z.coerce
    .number()
    .int()
    .min(1, "The file is empty. Choose another.")
    .max(MAX_DOCUMENT_BYTES, "The file is larger than 10 MB. Upload a smaller copy."),
});

export interface StartedSetOffUpload {
  fileId: string;
  path: string;
  token: string;
  fileExt: DocumentExt;
  contentType: string;
}

const blankToNull = (v: unknown) => (typeof v === "string" && v.trim() === "" ? null : v);

const nairaAmount = z.preprocess(
  blankToNull,
  z
    .string()
    .nullable()
    .default(null)
    .transform((v, ctx): Kobo | null => {
      if (v === null) return null;
      try {
        const k = parseNairaToKobo(v);
        if (k <= 0n || k > 100_000_000_000n) throw new RangeError("range");
        return k;
      } catch {
        ctx.addIssue({ code: "custom", message: "Enter an amount above ₦0" });
        return z.NEVER;
      }
    }),
);

export const addSetOffAgreementSchema = z
  .object({
    workerId: z.uuid(),
    kind: z.enum(SET_OFF_KINDS, "Choose a loan, an advance or company property"),
    signedOn: z.iso.date("Enter the date the worker signed it"),
    description: freeText(200, "what it covers"),
    /** A loan or advance: the recurring deduction it covers (money review M2). */
    seriesId: z.preprocess(blankToNull, z.uuid().nullable().default(null)),
    /** Company property: the agreed value in naira (money review H2). */
    amount: nairaAmount,
    /** Signed after the series' first instalment: why. */
    lateReason: z.preprocess(blankToNull, freeText(500, "why").nullable().default(null)),
    fileId: z.uuid().nullable().default(null),
    fileExt: z.enum(["pdf", "png", "jpg"]).nullable().default(null),
    fileName: z.string().trim().max(255).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.kind === "property" && v.amount === null) {
      ctx.addIssue({ code: "custom", message: "Enter the agreed value", path: ["amount"] });
    }
    if (v.kind !== "property" && v.seriesId === null) {
      ctx.addIssue({
        code: "custom",
        message: "Choose the loan or advance it covers",
        path: ["seriesId"],
      });
    }
  });

/** The worker as the person reads them (RLS), or a refusal. */
async function readableWorker(ctx: Ctx, workerId: string): Promise<void> {
  const { data, error } = await ctx.supabase
    .from("workers")
    .select("id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", workerId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the person (${error.code})`);
  if (!data) throw new MutationError("invalid", "That person wasn't found.");
}

/** Step 1: where the browser uploads the scan. Changes no row. */
export async function startSetOffUpload(
  ctx: Ctx,
  data: z.output<typeof startSetOffUploadSchema>,
): Promise<StartedSetOffUpload> {
  const fileExt = extensionOf(data.fileName);
  if (!fileExt) throw new MutationError("invalid", "Upload a PDF, PNG or JPEG file.");
  await readableWorker(ctx, data.workerId);
  const admin = createAdminSupabase();
  const since = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  const { count, error: countError } = await admin
    .from("set_off_agreement_files")
    .select("id", { count: "exact", head: true })
    .eq("uploaded_by", ctx.userId)
    .gt("created_at", since);
  if (countError) throw new Error(`Could not count agreement scans (${countError.code})`);
  if ((count ?? 0) >= MAX_SET_OFF_SCANS_A_DAY) {
    throw new MutationError(
      "invalid",
      `That's ${MAX_SET_OFF_SCANS_A_DAY} agreement scans today. Try again tomorrow.`,
    );
  }
  const fileId = randomUUID();
  const path = `${ctx.organisationId}/${data.workerId}/${fileId}.${fileExt}`;
  const { data: signed, error } = await admin.storage
    .from(SET_OFF_BUCKET)
    .createSignedUploadUrl(path);
  if (error || !signed) throw new Error("Could not prepare the agreement upload");
  return { fileId, path, token: signed.token, fileExt, contentType: DOCUMENT_TYPES[fileExt].mime };
}

/** Deletes a refused upload, never one a set_off_agreement_files row names. Swept daily too. */
async function deleteRefusedScan(path: string): Promise<void> {
  try {
    const admin = createAdminSupabase();
    const { data: recorded, error: readError } = await admin
      .from("set_off_agreement_files")
      .select("id")
      .eq("storage_path", path)
      .maybeSingle();
    if (readError) throw readError;
    if (recorded) return;
    const { error } = await admin.storage.from(SET_OFF_BUCKET).remove([path]);
    if (error) throw error;
  } catch (cause) {
    console.error("set_off.cleanup_failed:", cause instanceof Error ? cause.name : "unknown error");
  }
}

/**
 * Step 2: record the agreement, as the person; with a scan, the server checks its bytes, then one
 * definer call (the secret key, for the person) runs every agreement check before recording the
 * scan and the agreement together (security L2), so a refusal leaves no scan row and the upload
 * is deleted.
 */
export async function addSetOffAgreement(
  ctx: Ctx,
  data: z.output<typeof addSetOffAgreementSchema>,
): Promise<{ id: string }> {
  await readableWorker(ctx, data.workerId);
  const agreement = {
    p_organisation_id: ctx.organisationId,
    p_worker_id: data.workerId,
    p_kind: data.kind,
    p_signed_on: data.signedOn,
    p_description: data.description,
    // Whole kobo as text: no number ever holds kobo. No defaults in the scan call's SQL.
    p_amount_kobo: (data.kind === "property" ? data.amount!.toString() : null) as unknown as string,
    p_series_id: (data.kind === "property" ? null : data.seriesId) as unknown as string,
    p_late_reason: (data.kind === "property" ? null : data.lateReason) as unknown as string,
  };
  if (data.fileId) {
    if (!data.fileExt) throw new MutationError("invalid", "Choose the file again.");
    const path = `${ctx.organisationId}/${data.workerId}/${data.fileId}.${data.fileExt}`;
    const admin = createAdminSupabase();
    const download = await admin.storage.from(SET_OFF_BUCKET).download(path);
    if (download.error || !download.data) {
      throw new MutationError("invalid", "The file didn't arrive. Choose it again.");
    }
    const bytes = new Uint8Array(await download.data.arrayBuffer());
    const check = checkUploadedBytes(bytes, data.fileExt);
    if (!check.ok) {
      await deleteRefusedScan(path);
      throw new MutationError("invalid", check.message);
    }
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const { data: id, error } = await admin.rpc("record_set_off_agreement", {
      ...agreement,
      p_actor: ctx.userId,
      p_file_id: data.fileId,
      p_file_ext: data.fileExt,
      p_file_name: sanitiseFileName(data.fileName ?? "agreement", data.fileExt),
      p_size_bytes: bytes.length,
      p_sha256: sha256,
    });
    if (error) {
      // Nothing was recorded (one transaction): the upload goes at once.
      await deleteRefusedScan(path);
      fromSetOffDbError(error);
    }
    return { id: id! };
  }
  const { data: id, error } = await ctx.supabase.rpc("add_set_off_agreement", agreement);
  if (error) fromSetOffDbError(error);
  return { id: id! };
}

export const startSetOffUploadSpec: MutationSpec<
  typeof startSetOffUploadSchema,
  StartedSetOffUpload
> = {
  area: "payroll",
  module: "payroll",
  schema: startSetOffUploadSchema,
  roles: SET_OFF_ATTESTERS,
  run: ({ supabase, organisationId, userId, data }) =>
    startSetOffUpload({ supabase, organisationId, userId }, data),
};

export const addSetOffAgreementSpec: MutationSpec<typeof addSetOffAgreementSchema, { id: string }> =
  {
    area: "payroll",
    module: "payroll",
    schema: addSetOffAgreementSchema,
    roles: SET_OFF_ATTESTERS,
    run: ({ supabase, organisationId, userId, data }) =>
      addSetOffAgreement({ supabase, organisationId, userId }, data),
  };

export const voidSetOffAgreementSchema = z.object({
  agreementId: z.uuid(),
  reason: freeText(500, "why it is voided"),
});

export const voidSetOffAgreementSpec: MutationSpec<typeof voidSetOffAgreementSchema, null> = {
  area: "payroll",
  module: "payroll",
  schema: voidSetOffAgreementSchema,
  roles: SET_OFF_ATTESTERS,
  run: async ({ supabase, organisationId, data }) => {
    const { error } = await supabase.rpc("void_set_off_agreement", {
      p_organisation_id: organisationId,
      p_agreement_id: data.agreementId,
      p_reason: data.reason,
    });
    if (error) fromSetOffDbError(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// A set-off on a final-pay draft
// ---------------------------------------------------------------------------

const optionalUuid = z.preprocess(
  (v) => (typeof v === "string" && v.trim() === "" ? null : v),
  z.uuid().nullable().default(null),
);

export const finalSetOffSchema = z
  .object({
    runId: z.uuid(),
    workerId: z.uuid("Choose the worker"),
    agreementId: z.uuid("Choose the signed agreement"),
    /** A loan's or advance's recurring deduction; none for company property. */
    seriesId: optionalUuid,
    /** Company property only: the amount in naira. */
    amount: nairaAmount,
    /**
     * A loan or advance: what the form showed would come off, whole kobo (money review L2), so
     * the database's check that it is still what is left is real.
     */
    shownAmountKobo: z.preprocess(
      blankToNull,
      z
        .string()
        .regex(/^[0-9]{1,12}$/, "Reload the page and try again")
        .nullable()
        .default(null),
    ),
    /** Company property only: what it is. */
    label: z.preprocess(
      (v) => (typeof v === "string" && v.trim() === "" ? null : v),
      freeText(70, "what the property is").nullable().default(null),
    ),
    reason: freeText(500, "why"),
  })
  .superRefine((v, ctx) => {
    if (v.seriesId !== null && v.shownAmountKobo === null) {
      ctx.addIssue({
        code: "custom",
        message: "Reload the page and try again",
        path: ["seriesId"],
      });
    }
    if (v.seriesId === null && (v.amount === null || v.label === null)) {
      if (v.amount === null) {
        ctx.addIssue({ code: "custom", message: "Enter the amount", path: ["amount"] });
      }
      if (v.label === null) {
        ctx.addIssue({ code: "custom", message: "Name the property", path: ["label"] });
      }
    }
  });

interface PlannedSetOff {
  amountKobo: Kobo;
  label: string;
  agreementKind: SetOffKind;
  series: SeriesLeft | null;
}

async function planSetOff(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof finalSetOffSchema>,
): Promise<PlannedSetOff> {
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  if (run.kind !== "off_cycle" || run.offCycleReason !== "final_pay") {
    throw new MutationError("invalid", "A set-off goes only on a final-pay run.");
  }
  const agreement = (
    await loadSetOffAgreements(ctx.supabase, ctx.organisationId, [data.workerId])
  ).find((a) => a.id === data.agreementId);
  if (!agreement || agreement.voided) {
    throw new MutationError("invalid", "That agreement isn't this worker's, or it was voided.");
  }
  if (!agreementFits(agreement.kind, data.seriesId !== null)) {
    throw new MutationError(
      "invalid",
      data.seriesId !== null
        ? "A loan or advance needs a loan or advance agreement."
        : "Company property needs a company property agreement.",
    );
  }
  if (data.seriesId !== null && agreement.seriesId !== data.seriesId) {
    throw new MutationError("invalid", "That agreement covers another loan or advance.");
  }
  if (data.seriesId !== null) {
    const series = (
      (await loadSeriesLeft(ctx.supabase, ctx.organisationId, [data.workerId])).get(
        data.workerId,
      ) ?? []
    ).find((s) => s.seriesId === data.seriesId);
    if (!series) {
      throw new MutationError("invalid", "Nothing is left of that loan or advance to set off.");
    }
    return {
      amountKobo: series.amountKobo,
      label: seriesSetOffLabel(series.label, series.left),
      agreementKind: agreement.kind,
      series,
    };
  }
  return {
    amountKobo: data.amount!,
    label: `Set-off: ${data.label!}`,
    agreementKind: agreement.kind,
    series: null,
  };
}

const money = (k: Kobo) => formatNaira(k, { whole: k % 100n === 0n });

/** The preview: what comes off, and the worker's net before and after. */
export async function previewFinalSetOff(
  ctx: Pick<MutationContext, "supabase" | "organisationId">,
  data: z.output<typeof finalSetOffSchema>,
): Promise<CapabilityPreview> {
  const plan = await planSetOff(ctx, data);
  const run = await draftRun(ctx.supabase, ctx.organisationId, data.runId);
  const line: RunAdjustment = {
    id: "00000000-0000-4000-8000-000000000001",
    workerId: data.workerId,
    kind: "deduction",
    label: plan.label,
    amountKobo: plan.amountKobo,
    pensionable: false,
    taxable: false,
    instalmentNumber: 1,
    instalmentCount: 1,
  };
  const options = { workerIds: [data.workerId], itfApplies: run.itfApplies };
  const [before, after] = await Promise.all([
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), options),
    calculateRun(ctx.supabase, ctx.organisationId, targetOf(run), {
      ...options,
      extraAdjustments: [line],
    }),
  ]);
  const net = (calc: typeof before) =>
    calc.workers.find((w) => w.workerId === data.workerId)?.payslip.netKobo ?? null;
  const b = net(before);
  const a = net(after);
  const changes: CapabilityPreview["changes"] = [
    { label: "Comes off", after: money(plan.amountKobo) },
    { label: "Agreement", after: SET_OFF_KIND_LABELS[plan.agreementKind] },
  ];
  if (plan.series) {
    changes.push({
      label: "Instalments left",
      after: `${plan.series.left} of ${plan.series.instalmentCount} × ${money(plan.series.instalmentKobo)}`,
    });
  }
  return {
    summary: `Sets off ${money(plan.amountKobo)} against the worker's final pay ("${plan.label}"), under their signed agreement: net pay ${b === null ? "can't be worked out yet" : money(b)} becomes ${a === null ? "something that can't be worked out" : money(a)}. A set-off under a signed agreement is outside the one-third cap on a final payslip; net pay never goes below ₦0, and what doesn't fit is shown as left over. The run is recalculated.`,
    changes,
  };
}

export const finalSetOffSpec: MutationSpec<typeof finalSetOffSchema, { runId: string }> = {
  area: "payroll",
  module: "payroll",
  schema: finalSetOffSchema,
  roles: PAYROLL_PREPARERS,
  run: async (ctx) => {
    const d = ctx.data;
    const plan = await planSetOff(ctx, d);
    const { error } = await ctx.supabase.rpc("add_final_set_off", {
      p_organisation_id: ctx.organisationId,
      p_run_id: d.runId,
      p_worker_id: d.workerId,
      p_agreement_id: d.agreementId,
      // No defaults in SQL: null for a property set-off's series and a loan's label.
      p_series_id: d.seriesId as unknown as string,
      // Whole kobo as text: no number ever holds kobo. A loan's is what the form showed, so the
      // database refuses it if what is left changed since (MLSX4, money review L2).
      p_amount_kobo: d.seriesId !== null ? d.shownAmountKobo! : plan.amountKobo.toString(),
      p_label: (d.seriesId ? null : d.label) as unknown as string,
      p_reason: d.reason,
    });
    if (error) fromSetOffDbError(error);
    const fresh = await draftRun(ctx.supabase, ctx.organisationId, d.runId);
    await recalculateAndSave(ctx, fresh);
    return { runId: d.runId };
  },
};

/** "Signed on 3 Mar 2026 · Loan · Salary advance of March" for lists. */
export function agreementLine(a: SetOffAgreementView): string {
  const value = a.amountKobo !== null ? ` · agreed value ${money(a.amountKobo)}` : "";
  return `${SET_OFF_KIND_LABELS[a.kind]} · signed ${formatDate(a.signedOn)}${value} · ${a.description}`;
}
