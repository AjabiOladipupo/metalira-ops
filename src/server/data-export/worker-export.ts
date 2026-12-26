import "server-only";

import { readAllById } from "@/server/supabase/read-all";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  WORKER_EXPORTERS,
  WORKER_EXPORTS_PER_DAY,
  WORKER_EXPORTS_PER_HOUR,
  formatBytes,
} from "@/lib/data-export";
import { formatDate, lagosToday } from "@/lib/dates";
import { decryptPii, type PiiContext } from "@/server/crypto/pii";
import { logAuditEvent } from "@/server/identity/audit";
import { APP_AREAS, canSeeArea, hasAnyPack } from "@/lib/access";
import { COST_READERS } from "@/lib/revenue/costs";
import { MutationError, accessOf, type MutationSpec } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import {
  ExportLimitError,
  beginRefusal,
  hiddenAreaLines,
  offPartNames,
  type StorageObject,
} from "./company-export";
import { csvPieces } from "./csv";
import { loadOwnFields } from "@/server/people/own-fields";

import { buildReadme, type ReadmeFile } from "./readme";
import {
  loadCatalog,
  loadOffTables,
  partsChanged,
  type ExportTable,
  type OffTables,
} from "./tables";
import {
  EXPORT_SECONDS,
  EXPORT_ZIP_BYTES_CAP,
  readObject,
  uniquePath,
  writeTableEntry,
} from "./write";
import { safeZipPath, ZipStreamWriter, type ZipSink } from "./zip-stream";

/**
 * A person's data request export (slice 9.2, NDPA): everything the company holds about one
 * worker, for HR (or an owner or super admin) to hand to them. Never Lira; audited; limited.
 *
 * - Every table with a column pointing at the worker, read as the person building it under their
 *   own row-level security; their own employee row; the exact place of each punch (their own
 *   data, through a definer keyed on this export); the audit rows about them; their files.
 * - Personal numbers are decrypted here, and only here, because the file goes to the person
 *   they belong to (owner's brief, 11 Dec 2026). Never logged; the export row records who built
 *   it and when.
 * - Left out: rows about other people that only mention this worker as their line manager or
 *   crew supervisor, and incident reports that name this worker (FU.1: the person a report names
 *   never reads it), counted in the README for HR to decide with an adviser.
 * - Not one's own record unless an owner (MLDX3): HR and super admins ask another person.
 */

export const workerExportInput = z.object({ workerId: z.uuid("Choose an employee") });

export const WORKER_LIMIT_MESSAGE = `You can export at most ${WORKER_EXPORTS_PER_HOUR} people's data an hour, and the company ${WORKER_EXPORTS_PER_DAY} a day. Try again later.`;

/** Rows that only mention the worker as someone else's manager or supervisor, or name them in a report. */
export const OTHER_PEOPLES_COLUMNS: ReadonlySet<string> = new Set([
  "workers.line_manager_worker_id",
  "onboarding_invites.line_manager_worker_id",
  "crew_punch_batches.supervisor_worker_id",
  "incidents.about_worker_id",
]);

const OFFER_COLUMNS = [
  "letter",
  "first_name",
  "last_name",
  "email",
  "job_title",
  "start_date",
  "sent_at",
  "accepted_at",
  "typed_name",
  "text",
] as const;
const offersSchema = z.object({
  elsewhere: z.number(),
  offers: z.array(
    z.object(
      Object.fromEntries(OFFER_COLUMNS.map((c) => [c, z.string().nullable()])) as Record<
        (typeof OFFER_COLUMNS)[number],
        z.ZodNullable<z.ZodString>
      >,
    ),
  ),
});
const lettersBackSchema = z.array(
  z.object({ sent_at: z.string(), taken_back_at: z.string(), taken_back_by: z.string() }),
);

export interface WorkerExportPlan {
  exportId: string;
  workerId: string;
  /** "Bisi Ade (EMP-7)". */
  person: string;
  staffId: string;
  companyName: string;
  answersRequest: boolean;
  withheld: string[];
  phoneAlerts?: string | null;
  /** Slice 2.2a: letters taken back as sent to the wrong person: that there was one, and no more. */
  lettersBack?: z.output<typeof lettersBackSchema>;
  /** Slice 2.2b: the job offer they accepted before they joined, once they signed it in the app. */
  offers?: z.output<typeof offersSchema>["offers"];
  /** Offers to the address on their record that nobody has shown to be theirs. */
  offersElsewhere?: number;
  files: (StorageObject & { source: string })[];
  /** Review fix M1: what the builder's role left out, for the README. */
  leftOut: string[];
  /** Slice 12.0: the person's rows in parts that are switched off, and their project tasks. */
  off?: OffTables;
}

/** A person's copy carries at most this many stored files (review fix L6). */
export const WORKER_FILE_COUNT_CAP = 5000;

/** Columns never in a person's copy (review fix L9): the client's summary of an incident. */
const LEFT_OUT_COLUMNS: ReadonlySet<string> = new Set(["incidents.client_summary"]);

export const workerExportSpec: MutationSpec<typeof workerExportInput, WorkerExportPlan> = {
  schema: workerExportInput,
  roles: WORKER_EXPORTERS,
  area: "people",
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const access = accessOf(ctx);
    const begun = await supabase.rpc("begin_data_export", {
      p_organisation_id: organisationId,
      p_kind: "worker",
      p_worker_id: data.workerId,
    });
    if (begun.error || !begun.data) {
      const refusal = beginRefusal(begun.error?.code, begun.error?.message);
      throw refusal instanceof ExportLimitError
        ? new ExportLimitError(WORKER_LIMIT_MESSAGE)
        : refusal;
    }
    const exportId = begun.data;
    const [worker, org, request, withheld, files, off, alerts, lettersBack, offers] =
      await Promise.all([
        supabase
          .from("workers")
          .select("first_name, last_name, staff_id")
          .eq("organisation_id", organisationId)
          .eq("id", data.workerId)
          .maybeSingle(),
        supabase.from("organisations").select("name").eq("id", organisationId).maybeSingle(),
        supabase
          .from("data_exports")
          .select("request_id")
          .eq("organisation_id", organisationId)
          .eq("id", exportId)
          .maybeSingle(),
        supabase.rpc("data_export_worker_withheld", { p_export_id: exportId }),
        supabase.rpc("data_export_worker_files", { p_export_id: exportId }),
        loadOffTables(supabase, exportId, "worker"),
        supabase.rpc("data_export_worker_alerts", { p_export_id: exportId }),
        supabase.rpc("data_export_worker_letters_back", { p_export_id: exportId }),
        supabase.rpc("data_export_worker_offers", { p_export_id: exportId }),
      ]);
    if (worker.error || !worker.data) {
      throw new MutationError("invalid", "That employee wasn't found.", { workerId: "not found" });
    }
    if (withheld.error) throw new Error(`Could not read withheld reports (${withheld.error.code})`);
    if (offers.error) throw new Error(`Could not read their job offer (${offers.error.code})`);
    if (lettersBack.error) {
      throw new Error(`Could not read letters taken back (${lettersBack.error.code})`);
    }
    if (files.error) throw new Error(`Could not list the person's files (${files.error.code})`);
    const w = worker.data;
    return {
      exportId,
      workerId: data.workerId,
      person: `${`${w.first_name} ${w.last_name}`.trim()} (${w.staff_id})`,
      staffId: w.staff_id,
      companyName: org.data?.name ?? "the company",
      answersRequest: Boolean(request.data?.request_id),
      withheld: (withheld.data ?? []) as unknown as string[],
      phoneAlerts: phoneAlertsLine(alerts.data),
      lettersBack: lettersBackSchema.parse(lettersBack.data),
      offers: offersSchema.parse(offers.data).offers,
      offersElsewhere: offersSchema.parse(offers.data).elsewhere,
      files: (files.data ?? []).map((f) => ({
        bucket: f.bucket,
        name: f.name,
        sizeBytes: Number(f.size_bytes ?? 0),
        source: f.source,
      })),
      off,
      leftOut: [
        ...hiddenAreaLines(access, APP_AREAS),
        ...(canSeeArea(access, "timesheets") || canSeeArea(access, "attendance")
          ? []
          : ["Clock-in places and selfies: your role shows neither Timesheets nor Attendance."]),
        ...(hasAnyPack(access, COST_READERS)
          ? []
          : [
              "Costs logged against them, if any: your role doesn't read costs. An owner's copy has them.",
            ]),
      ],
    };
  },
  // The person is named by id only: never a name or a number in the audit row.
  event: ({ result }) => ({
    action: "data_export.worker_started",
    entity: "workers",
    entityId: result.workerId,
    after: {
      export_id: result.exportId,
      answers_request: result.answersRequest,
      files: result.files.length,
      withheld_incidents: result.withheld.length,
    },
  }),
};

/** Where each encrypted value was sealed for (src/server/crypto/pii.ts), by table and column. */
export function decryptionContext(
  table: string,
  column: string,
  row: Record<string, unknown>,
  organisationId: string,
): PiiContext | null {
  const own = (): PiiContext | null =>
    typeof row.id === "string" ? { organisationId, table, column, rowId: row.id } : null;
  const onWorker = (workerColumn: string): PiiContext | null =>
    typeof row.worker_id === "string"
      ? { organisationId, table: "workers", column: workerColumn, rowId: row.worker_id }
      : null;
  switch (`${table}.${column}`) {
    case "workers.nin_enc":
    case "workers.bank_account_enc":
    case "workers.rsa_pin_enc":
    case "payroll_nhf_numbers.nhf_number_enc":
    case "worker_certificates.number_enc":
    case "worker_hmo_enrolments.member_number_enc":
      return own();
    // A bank change holds the new (and the previous) account sealed for the worker's own column
    // (slice 1.7); a payslip's PIN snapshot is the worker row's ciphertext (slice 5.7a).
    case "bank_detail_changes.bank_account_enc":
    case "bank_detail_changes.previous_bank_account_enc":
      return onWorker("bank_account_enc");
    case "payslips.rsa_pin_enc":
      return onWorker("rsa_pin_enc");
    default:
      return null;
  }
}

/** The header name for a column: `nin_enc` is written as `nin`, in full. */
export function workerLabel(column: string): string {
  return column.endsWith("_enc") ? column.slice(0, -4) : column;
}

export interface WorkerExportContext {
  supabase: SupabaseClient<Database>;
  admin: SupabaseClient<Database>;
  organisationId: string;
  madeBy: string;
  plan: WorkerExportPlan;
  now?: () => number;
}

const alertsSummary = z.object({
  devices: z.number(),
  first_on: z.string().nullable(),
  last_used: z.string().nullable(),
  show_names: z.boolean(),
});

/**
 * Slice 14.5: their phone alerts in a sentence. The devices' addresses and keys aren't in the copy:
 * whoever holds one can send to that phone.
 */
export function phoneAlertsLine(data: unknown): string | null {
  const read = alertsSummary.safeParse(data);
  if (!read.success) return null;
  const { devices, first_on, last_used, show_names } = read.data;
  if (devices === 0 || !first_on || !last_used) return "Not turned on.";
  const day = (at: string) => formatDate(lagosToday(new Date(at)));
  return [
    `On for ${devices} ${devices === 1 ? "device" : "devices"}, first turned on ${day(first_on)}, last used ${day(last_used)}.`,
    show_names ? "Alerts show who wrote." : "Alerts show no names.",
    "The devices' push addresses are left out: they are keys to the devices.",
  ].join(" ");
}

/** "data-request-EMP-7-2026-12-11.zip". */
export function workerExportFileName(staffId: string, isoDate: string): string {
  const id = staffId.replace(/[^A-Za-z0-9-]+/g, "-").slice(0, 30) || "employee";
  return `data-request-${id}-${isoDate}.zip`;
}

const FILE_FOLDERS: Record<string, string> = {
  certificate: "certificates",
  staff_document: "documents",
  letter: "letters",
  set_off_agreement: "agreements",
  relief_proof: "tax-relief-proofs",
  payslip: "payslips",
  selfie: "clock-in-selfies",
  incident_photo: "incident-photos",
  profile_photo: "profile-picture",
  id_card: "id-card-pictures",
};

/** True when an encrypted value on `row` is the subject's own (review fix L3). */
export function ownedBySubject(
  table: string,
  row: Record<string, unknown>,
  workerId: string,
): boolean {
  if (table === "workers") return row.id === workerId;
  return row.worker_id === workerId;
}

export async function writeWorkerExport(
  ctx: WorkerExportContext,
  sink: ZipSink,
): Promise<{ files: number; rows: number; attachments: number; incomplete: boolean }> {
  const now = ctx.now ?? Date.now;
  const started = now();
  const madeAt = new Date(started);
  const zip = new ZipStreamWriter(sink, madeAt);
  const { plan, organisationId } = ctx;
  const files: ReadmeFile[] = [];
  const taken = new Set<string>();
  const checked: string[] = [];
  let incomplete: string | null = null;
  const shouldStop = (): boolean => {
    if (!incomplete && now() - started > EXPORT_SECONDS * 1000) {
      incomplete = `The export reached its ${EXPORT_SECONDS / 60}-minute limit; the files marked "Not reached" below were left out. Make the export again.`;
    } else if (!incomplete && zip.bytesWritten > EXPORT_ZIP_BYTES_CAP) {
      // Review fix L6: the same size cap as the company export.
      incomplete = `The export reached its size limit; the files marked "Not reached" below were left out.`;
    }
    return incomplete !== null;
  };
  const withheld = new Set(plan.withheld);
  // Re-review L-D: a value, table or file that couldn't be read makes the copy incomplete.
  let unreadable = false;

  const cellFor =
    (table: string) =>
    (row: Record<string, unknown>, column: string): unknown => {
      const value = row[column];
      if (!column.endsWith("_enc") || value === null || value === undefined) return value;
      // Review fix L3: decrypted only when the row is the subject's own.
      if (!ownedBySubject(table, row, plan.workerId)) return "Encrypted";
      const context = decryptionContext(table, column, row, organisationId);
      if (!context || typeof value !== "string") return "Encrypted";
      try {
        return decryptPii(value, context);
      } catch {
        unreadable = true;
        return "Couldn't be read";
      }
    };

  // Slice 2.5: the company's own fields by name, as the builder may read them (HR-only ones too).
  const ownFields = new Map<string, string>();
  try {
    for (const f of await loadOwnFields(ctx.supabase, organisationId, { archived: true })) {
      ownFields.set(f.id, f.visibility === "hr" ? `${f.name} (HR only)` : f.name);
    }
  } catch {
    unreadable = true;
  }
  const ownField = (row: Record<string, unknown>, column: string): unknown =>
    column === "field_id" ? (ownFields.get(String(row[column])) ?? row[column]) : row[column];

  // Wave 2 sign-off: a document's type by name. With the secret key, because the company may have Documents
  // off, and then no session reads the types; the names only label rows that are in the copy already.
  const documentTypes = new Map<string, string>();
  const types = await ctx.admin
    .from("document_types")
    .select("id, name")
    .eq("organisation_id", organisationId);
  if (types.error) unreadable = true;
  for (const t of types.data ?? []) documentTypes.set(t.id, t.name);
  // Slice 3.6: the named allowance on their pay, by name.
  const payItems = new Map<string, string>();
  const items = await ctx.admin
    .from("pay_items")
    .select("id, name")
    .eq("organisation_id", organisationId);
  if (items.error) unreadable = true;
  for (const i of items.data ?? []) payItems.set(i.id, i.name);
  // Slice 3.7: their pay grade, by name.
  const grades = await ctx.admin
    .from("pay_grades")
    .select("id, name")
    .eq("organisation_id", organisationId);
  if (grades.error) unreadable = true;
  for (const g of grades.data ?? []) payItems.set(g.id, g.name);
  // Slice 5.2: the course they were given, by name.
  const courses = await ctx.admin
    .from("training_courses")
    .select("id, name")
    .eq("organisation_id", organisationId);
  if (courses.error) unreadable = true;
  for (const c of courses.data ?? []) payItems.set(c.id, c.name);
  // Slice 5.1a: the goal a progress record is on, by its words.
  const goals = await readAllById(() =>
    ctx.admin.from("goals").select("id, title").eq("organisation_id", organisationId),
  );
  if (goals.error) unreadable = true;
  for (const g of goals.data) payItems.set(g.id, g.title);
  // Slice 5.1b: the round a review is in, by name; and the reviews whose manager's part the person was
  // shown. A manager's draft, or one cancelled before it was shared, isn't in their copy.
  const rounds = await readAllById(() =>
    ctx.admin.from("review_rounds").select("id, name").eq("organisation_id", organisationId),
  );
  if (rounds.error) unreadable = true;
  for (const r of rounds.data) payItems.set(r.id, r.name);
  const shown = await readAllById(() =>
    ctx.admin
      .from("reviews")
      .select("id, shared_at")
      .eq("organisation_id", organisationId)
      .eq("worker_id", plan.workerId),
  );
  if (shown.error) unreadable = true;
  const sharedReviews = new Set(shown.data.filter((r) => r.shared_at).map((r) => r.id));
  const withDocumentType =
    (cell: (row: Record<string, unknown>, column: string) => unknown) =>
    (row: Record<string, unknown>, column: string): unknown =>
      column === "document_type_id"
        ? (documentTypes.get(String(row[column])) ?? row[column])
        : column === "pay_item_id" ||
            column === "grade_id" ||
            column === "course_id" ||
            column === "goal_id" ||
            column === "round_id"
          ? (payItems.get(String(row[column])) ?? row[column])
          : cell(row, column);

  // Slice 3.8: a health plan by name, not its id.
  const healthPlans = new Map<string, string>();
  const plans = await ctx.admin
    .from("hmo_plans")
    .select("id, provider_name, plan_name")
    .eq("organisation_id", organisationId);
  if (plans.error) unreadable = true;
  for (const p of plans.data ?? []) healthPlans.set(p.id, `${p.provider_name} · ${p.plan_name}`);
  const withHealthPlan =
    (cell: (row: Record<string, unknown>, column: string) => unknown) =>
    (row: Record<string, unknown>, column: string): unknown =>
      column === "plan_id"
        ? (healthPlans.get(String(row[column])) ?? row[column])
        : cell(row, column);

  // Slice 2.4: why a mistake was undone may name whoever it was meant for. The line stays, without it.
  const undoWithoutReason = (row: Record<string, unknown>, column: string): unknown =>
    column === "reason" && row.kind === "corrected" ? "Kept by the company" : row[column];

  const catalog = await loadCatalog(ctx.supabase);
  const workers = catalog.find((t) => t.name === "workers");
  const entries: { table: ExportTable; column: string }[] = [];
  if (workers) entries.push({ table: workers, column: "id" });
  for (const table of catalog) {
    for (const column of [...table.workerColumns].sort()) {
      if (OTHER_PEOPLES_COLUMNS.has(`${table.name}.${column}`)) continue;
      entries.push({ table, column });
    }
  }

  for (const { table: full, column } of entries) {
    const table = {
      ...full,
      columns: full.columns.filter((c) => !LEFT_OUT_COLUMNS.has(`${full.name}.${c.name}`)),
    };
    const name =
      column === "worker_id" || column === "id"
        ? table.name
        : `${table.name}-${column.replace(/_/g, "-")}`;
    const path = uniquePath(taken, `data/${name}.csv`);
    const about =
      column === "id" ? "Their employee record" : `${table.name.replace(/_/g, " ")} by ${column}`;
    if (shouldStop()) {
      files.push({ path, about, rows: null, first: null, last: null, note: "Not reached" });
      continue;
    }
    const file = await writeTableEntry({
      zip,
      supabase: ctx.supabase,
      path,
      about,
      table,
      filters: [
        { column: "organisation_id", value: organisationId },
        { column, value: plan.workerId },
      ],
      labels: table.columns.map((c) =>
        table.name === "person_field_values" && c.name === "field_id"
          ? "field"
          : c.name === "document_type_id"
            ? "document_type"
            : c.name === "pay_item_id"
              ? "allowance"
              : c.name === "grade_id"
                ? "pay_grade"
                : c.name === "course_id"
                  ? "course"
                  : c.name === "goal_id"
                    ? "goal"
                    : c.name === "round_id"
                      ? "review_round"
                      : workerLabel(c.name),
      ),
      cell:
        table.name === "person_field_values"
          ? ownField
          : table.name === "equipment_movements"
            ? undoWithoutReason
            : table.name === "worker_hmo_enrolments"
              ? withHealthPlan(cellFor(table.name))
              : withDocumentType(cellFor(table.name)),
      keep:
        table.name === "incidents"
          ? (row) => typeof row.id === "string" && !withheld.has(row.id)
          : table.name === "worker_documents"
            ? // Slice 2.1: put on them by mistake and taken off again. It is somebody else's.
              (row) => row.status !== "withdrawn"
            : table.name === "review_words"
              ? (row) => row.kind !== "manager" || sharedReviews.has(String(row.review_id))
              : undefined,
      shouldStop,
      off: plan.off,
    });
    if (file.rows === 0 && !file.note) checked.push(name);
    else files.push(file);
  }

  files.push(await writeLocations(ctx, zip, taken, shouldStop));
  if (plan.lettersBack && plan.lettersBack.length > 0) {
    files.push(await writeLettersBack(plan.lettersBack, zip, taken));
  }
  if (plan.offers && plan.offers.length > 0) {
    const path = uniquePath(taken, "data/job-offers.csv");
    const rows = plan.offers;
    await zip.addEntry(
      path,
      csvPieces(
        [...OFFER_COLUMNS],
        (async function* () {
          yield rows;
        })(),
      ),
      { compress: true },
    );
    files.push({
      path,
      about: "The job offer they accepted from an emailed link before they joined",
      rows: rows.length,
      first: rows[0]!.sent_at,
      last: rows.at(-1)!.sent_at,
    });
  }
  files.push(await writeAudit(ctx, zip, taken, shouldStop));

  let attachments = 0;
  let attachmentBytes = 0;
  for (const [index, object] of plan.files.entries()) {
    const folder = FILE_FOLDERS[object.source] ?? "other";
    const base = object.name.split("/").pop() ?? "file";
    const path = uniquePath(taken, `files/${folder}/${safeZipPath(base)}`);
    if (shouldStop() || index >= WORKER_FILE_COUNT_CAP) {
      incomplete ??= `The export reached its limit of ${WORKER_FILE_COUNT_CAP} files; the files marked "Not reached" below were left out.`;
      files.push({
        path,
        about: "A stored file",
        rows: null,
        first: null,
        last: null,
        note: "Not reached",
      });
      continue;
    }
    const bytes = await readObject(ctx.admin, object.bucket, object.name, organisationId);
    if (!bytes) {
      files.push({
        path,
        about: "A stored file",
        rows: null,
        first: null,
        last: null,
        note: "Couldn't be read",
      });
      continue;
    }
    await zip.addEntry(path, [bytes], { compress: false });
    attachments += 1;
    attachmentBytes += bytes.length;
  }

  if (checked.length > 0) {
    files.push({
      path: "(none)",
      about: `Checked and nothing held: ${checked.join(", ")}`,
      rows: null,
      first: null,
      last: null,
    });
  }
  if (
    incomplete === null &&
    (unreadable || files.some((f) => f.note && /^(Couldn't be read|Cut short)/.test(f.note)))
  ) {
    incomplete =
      "Some records or files couldn't be read (marked below). Make the copy again; their request stays open until a complete copy is made.";
  }
  if (incomplete === null && (await partsChanged(ctx.supabase, plan.off))) {
    incomplete =
      "A part of the app was switched off while this copy was being made, so some of their records may be missing. Make the copy again; their request stays open until a complete copy is made.";
  }
  const readme = buildReadme({
    kind: "worker",
    companyName: plan.companyName,
    madeAt: madeAt.toISOString(),
    madeBy: ctx.madeBy,
    person: plan.person,
    withheldIncidents: plan.withheld.length,
    phoneAlerts: plan.phoneAlerts,
    lettersBack: plan.lettersBack?.length ?? 0,
    offersElsewhere: plan.offersElsewhere ?? 0,
    answersRequest: plan.answersRequest,
    files,
    attachments:
      attachments > 0 ? { count: attachments, size: formatBytes(attachmentBytes) } : null,
    incomplete,
    leftOut: plan.leftOut,
    switchedOff: plan.off ? offPartNames(plan.off) : [],
  });
  await zip.addEntry(uniquePath(taken, "README.txt"), [readme], { compress: true });
  await zip.finish();

  // Review fix L7: the person's request is answered only by a finished, complete copy.
  if (incomplete === null && plan.answersRequest) {
    // The rpc returns its error rather than throwing; either way the request stays open for the
    // next copy and the copy is still theirs.
    try {
      const finished = await ctx.supabase.rpc("finish_data_export", { p_export_id: plan.exportId });
      if (finished.error) {
        console.error("data_export.finish_failed:", finished.error.code ?? "unknown");
      }
    } catch (error) {
      console.error("data_export.finish_failed:", error instanceof Error ? error.name : "unknown");
    }
  }

  const rows = files.reduce((sum, f) => sum + (f.rows ?? 0), 0);
  try {
    await logAuditEvent(ctx.supabase, {
      organisationId,
      action: "data_export.worker_finished",
      entity: "workers",
      entityId: plan.workerId,
      after: { export_id: plan.exportId, rows, files: attachments, complete: incomplete === null },
    });
  } catch {
    // The start was audited; a failed finishing row never breaks the download.
  }
  return { files: files.length, rows, attachments, incomplete: incomplete !== null };
}

async function writeLocations(
  ctx: WorkerExportContext,
  zip: ZipStreamWriter,
  taken: Set<string>,
  shouldStop: () => boolean,
): Promise<ReadmeFile> {
  const path = uniquePath(taken, "data/punch-locations.csv");
  const about = "Where each clock-in and clock-out was made (latitude, longitude)";
  if (shouldStop())
    return { path, about, rows: null, first: null, last: null, note: "Not reached" };
  const { data, error } = await ctx.supabase.rpc("data_export_worker_locations", {
    p_export_id: ctx.plan.exportId,
  });
  if (error)
    return {
      path,
      about,
      rows: null,
      first: null,
      last: null,
      note: `Couldn't be read (${error.code})`,
    };
  const rows = (data ?? []) as unknown as Record<string, unknown>[];
  async function* one() {
    yield rows;
  }
  await zip.addEntry(path, csvPieces(["punch_id", "latitude", "longitude"], one()), {
    compress: true,
  });
  return { path, about, rows: rows.length, first: null, last: null };
}

/** Slice 2.2a: one line a letter, without its name, reason, text or PDF. */
async function writeLettersBack(
  letters: NonNullable<WorkerExportPlan["lettersBack"]>,
  zip: ZipStreamWriter,
  taken: Set<string>,
): Promise<ReadmeFile> {
  const path = uniquePath(taken, "data/letters-taken-back.csv");
  async function* one() {
    yield letters.map(
      (l) => ({ ...l, why: "sent to the wrong person" }) as Record<string, unknown>,
    );
  }
  await zip.addEntry(path, csvPieces(["sent_at", "taken_back_at", "taken_back_by", "why"], one()), {
    compress: true,
  });
  return {
    path,
    about: "Letters sent to them and taken back as sent to the wrong person",
    rows: letters.length,
    first: letters[0]!.sent_at,
    last: letters.at(-1)!.sent_at,
  };
}

interface AuditRow {
  id: string;
  at: string;
  before: unknown;
  after: unknown;
  [key: string]: unknown;
}

/** Keys an audit row never needs to carry (ciphertext the trigger may have kept). */
function stripSealed(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  return Object.fromEntries(
    Object.entries(value as Record<string, unknown>).filter(([key]) => !key.endsWith("_enc")),
  );
}

async function writeAudit(
  ctx: WorkerExportContext,
  zip: ZipStreamWriter,
  taken: Set<string>,
  shouldStop: () => boolean,
): Promise<ReadmeFile> {
  const path = uniquePath(taken, "data/audit-log.csv");
  const about = "Changes to their records: when, what, by whom (a user id), before and after";
  if (shouldStop())
    return { path, about, rows: null, first: null, last: null, note: "Not reached" };
  let count = 0;
  let first: string | null = null;
  let last: string | null = null;
  let note: string | undefined;
  const supabase = ctx.supabase;
  const exportId = ctx.plan.exportId;
  async function* pages(): AsyncGenerator<Record<string, unknown>[]> {
    let after: { at: string; id: string } | null = null;
    for (;;) {
      if (shouldStop()) {
        note = "Cut short by the export's time limit";
        return;
      }
      const page: { data: AuditRow[] | null; error: { code: string } | null } = await supabase.rpc(
        "data_export_worker_audit",
        {
          p_export_id: exportId,
          p_after_at: after?.at ?? undefined,
          p_after_id: after?.id ?? undefined,
          p_limit: 1000,
        },
      );
      if (page.error) {
        note = `Cut short: a read failed (${page.error.code})`;
        return;
      }
      const rows: AuditRow[] = (page.data ?? []).map((r) => ({
        ...r,
        before: stripSealed(r.before),
        after: stripSealed(r.after),
      }));
      if (rows.length === 0) return;
      count += rows.length;
      first ??= rows[0]!.at;
      last = rows[rows.length - 1]!.at;
      yield rows as unknown as Record<string, unknown>[];
      if (rows.length < 1000) return;
      const tail: AuditRow = rows[rows.length - 1]!;
      after = { at: tail.at, id: tail.id };
    }
  }
  await zip.addEntry(
    path,
    csvPieces(
      [
        "at",
        "action",
        "entity",
        "entity_id",
        "actor_id",
        "channel",
        "reason",
        "before",
        "after",
        "id",
      ],
      pages(),
    ),
    { compress: true },
  );
  return { path, about, rows: count, first, last, ...(note ? { note } : {}) };
}
