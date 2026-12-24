import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import {
  COMPANY_EXPORTERS,
  COMPANY_EXPORTS_PER_DAY,
  COMPANY_EXPORTS_PER_HOUR,
  EXPORT_FILE_BYTES_CAP,
  EXPORT_FILE_COUNT_CAP,
  formatBytes,
} from "@/lib/data-export";
import { logAuditEvent } from "@/server/identity/audit";
import {
  APP_AREAS,
  AREA_LABELS,
  hasAnyPack,
  isAppArea,
  roleShowsArea,
  type Access,
  type AppArea,
} from "@/lib/access";
import { MutationError, accessOf, type MutationSpec } from "@/server/identity/mutate";
import { isStaffPart, staffPartName } from "@/lib/staff-parts";
import type { Database } from "@/types/db";

import { csvPieces } from "./csv";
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
 * The company's full data export (slice 9.2): owner and super admin, never Lira. A ZIP of one
 * CSV per table (grouped by the part of the app it belongs to), the team members' names, the
 * company's documents and photos from Storage, and a README.txt, built on click and streamed.
 *
 * - Every table is read as the person, under their own row-level security (rule 2): an export
 *   never holds a row their role can't read. The tables of a part the company or Metalira support
 *   switched off read empty that way, so they come through `data_export_rows` (slice 12.0). Storage files are read on the server with the secret
 *   key, but only the objects `data_export_storage_objects` lists for this export (the database
 *   checks the export was begun by this person in the last 20 minutes, in their company).
 * - Personal numbers stay encrypted (rule 9): an `_enc` column says "Encrypted" where a value is
 *   held (Claude default under the owner's delegation, 11 Dec 2026). The full values are on
 *   screen, and in a person's own data request export.
 * - Left out: payroll bank files (account numbers, rule 6), uploaded people files, bank
 *   statements and clock-in selfies (see private.data_export_buckets).
 * - Nothing is stored, emailed or logged; the error path logs error names only.
 */

export const LEFT_OUT_BUCKETS = [
  "Payroll bank files (they hold account numbers in full)",
  "Uploaded people import files (they can hold personal numbers in full)",
  "Bank statements (you have them from your bank; they can hold workers' account numbers)",
  "Clock-in selfies (each person's own data request export carries theirs)",
  "Profile pictures (each person's own data request export carries theirs)",
  // Slice 9.5 (Claude default under the owner's delegation, 12 Dec 2026): identity and CAC
  // documents stay on their page, where each opening is audited.
  "Bank account verification documents (identity and CAC documents; open them on Settings > Bank account verification)",
] as const;

/** The database refused this export for its limits: the route answers 429. */
export class ExportLimitError extends MutationError {
  constructor(message: string) {
    super("forbidden", message);
  }
}

export const COMPANY_LIMIT_MESSAGE = `The company's data can be exported at most ${COMPANY_EXPORTS_PER_HOUR} times an hour and ${COMPANY_EXPORTS_PER_DAY} times a day. Try again later.`;

export const companyExportInput = z.object({ withFiles: z.boolean() });

export interface StorageObject {
  bucket: string;
  name: string;
  sizeBytes: number;
}

/** The parts of `off`, in the words the README and the Data and export page use. */
export function offPartNames(off: OffTables): string[] {
  const names = new Set<string>();
  for (const part of off.parts.values()) {
    if (part === "billing") names.add("Clients and billing");
    else if (isStaffPart(part)) names.add(staffPartName(part));
    else if (isAppArea(part)) names.add(AREA_LABELS[part]);
  }
  return [...names].sort((a, b) => a.localeCompare(b));
}

/**
 * What a role hiding parts of the app leaves out of an export (review fix M1), in words for the
 * README: the tables of those parts read empty under row-level security, and their files are not
 * listed. One line per hidden part. A part the company or Metalira support switched off isn't one of
 * them: an export carries it (slice 12.0, `loadOffTables`).
 *
 * Payroll is in two parts: pay rates, and letters that state pay, are read under People too, so a role
 * that shows People has them in the export (wave 2 sign-off).
 */
export function hiddenAreaLines(access: Access, areas: readonly AppArea[]): string[] {
  return areas
    .filter((area) => !roleShowsArea(access, area))
    .map((area) =>
      area === "payroll" && roleShowsArea(access, "people")
        ? `${AREA_LABELS.payroll}: your role doesn't show it, so payslips, pay runs, tax reliefs, deduction agreements and Payroll's other records and files aren't in this export. Pay rates, and letters that state pay, are in it: your role reads those under ${AREA_LABELS.people}.`
        : `${AREA_LABELS[area]}: your role doesn't show it, so its records and files aren't in this export.`,
    );
}

export interface CompanyExportPlan {
  /** Review fix M1: what the role left out, for the README. */
  leftOut: string[];
  /** Slice 12.0: the switched-off parts, read through the export's own definer. */
  off?: OffTables;
  exportId: string;
  withFiles: boolean;
  companyName: string;
  since: string;
  objects: StorageObject[];
  fileBytes: number;
}

/** Folder names: the CR.4 areas, in words a person recognises. */
const AREA_FOLDERS: Record<string, string> = {
  attendance: "attendance",
  clients: "clients",
  collections: "collections",
  costs: "costs",
  invoices: "invoices",
  leave: "leave",
  payroll: "payroll",
  people: "people",
  projects: "projects",
  revenue: "revenue",
  roster: "roster",
  settings: "settings",
  stores: "stores",
  timesheets: "timesheets",
  company: "company",
};

export function tableFolder(area: string): string {
  return AREA_FOLDERS[area] ?? "company";
}

/** Maps a refusal from `begin_data_export` to what the person reads. */
export function beginRefusal(code: string | undefined, message: string | undefined): MutationError {
  if (code === "MLDX4") return new ExportLimitError(COMPANY_LIMIT_MESSAGE);
  if (code === "MLDX5")
    return new ExportLimitError(message ?? "Too many exports. Try again later.");
  if (code === "MLDX2") return new MutationError("invalid", "That employee wasn't found.");
  if (
    code === "42501" ||
    code === "MLAR1" ||
    code === "MLDX0" ||
    code === "MLDX1" ||
    code === "MLDX3"
  ) {
    return new MutationError("forbidden", message ?? "Your role can't make this export.");
  }
  return new MutationError("failed", "The export couldn't start.");
}

async function storageSummary(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<{ files: number; sizeBytes: number }> {
  const { data, error } = await supabase.rpc("data_export_storage_summary", {
    p_organisation_id: organisationId,
  });
  if (error) {
    if (error.code === "42501") {
      throw new MutationError("forbidden", "Your role can't export the company's data.");
    }
    throw new Error(`Could not read the files' size (${error.code})`);
  }
  const row = data?.[0];
  return { files: Number(row?.files ?? 0), sizeBytes: Number(row?.size_bytes ?? 0) };
}

/** The files' count and size for the Data and export page (owner and super admin). */
export async function loadStorageSummary(
  supabase: SupabaseClient<Database>,
  organisationId: string,
): Promise<{ files: number; sizeBytes: number; fits: boolean } | null> {
  try {
    const s = await storageSummary(supabase, organisationId);
    return { ...s, fits: s.files <= EXPORT_FILE_COUNT_CAP && s.sizeBytes <= EXPORT_FILE_BYTES_CAP };
  } catch {
    return null;
  }
}

export const companyExportSpec: MutationSpec<typeof companyExportInput, CompanyExportPlan> = {
  schema: companyExportInput,
  roles: COMPANY_EXPORTERS,
  area: "settings",
  run: async (ctx) => {
    const { supabase, organisationId, data } = ctx;
    const access = accessOf(ctx);
    if (data.withFiles) {
      const summary = await storageSummary(supabase, organisationId);
      if (summary.files > EXPORT_FILE_COUNT_CAP || summary.sizeBytes > EXPORT_FILE_BYTES_CAP) {
        throw new MutationError(
          "invalid",
          `The company's files come to ${summary.files} files and ${formatBytes(summary.sizeBytes)}, more than one export carries (${EXPORT_FILE_COUNT_CAP} files, ${formatBytes(EXPORT_FILE_BYTES_CAP)}). Download the data without files, then the files in parts.`,
        );
      }
    }
    const begun = await supabase.rpc("begin_data_export", {
      p_organisation_id: organisationId,
      p_kind: "company",
      p_with_files: data.withFiles,
    });
    if (begun.error || !begun.data) throw beginRefusal(begun.error?.code, begun.error?.message);
    const exportId = begun.data;
    const off = await loadOffTables(supabase, exportId, "company");

    const { data: org, error: orgError } = await supabase
      .from("organisations")
      .select("name, created_at")
      .eq("id", organisationId)
      .maybeSingle();
    if (orgError || !org)
      throw new Error(`Could not read the company (${orgError?.code ?? "none"})`);

    const objects = data.withFiles ? await loadExportObjects(supabase, exportId) : [];
    return {
      leftOut: [
        ...hiddenAreaLines(access, APP_AREAS),
        ...(hasAnyPack(access, ["owner"])
          ? []
          : [
              "Incident reports that name you, and their photos: the app never shows a report to the person it names.",
              "Your own staff documents and letters, and files taken off a person's record as a mistake: an owner's export has them.",
            ]),
      ],
      off,
      exportId,
      withFiles: data.withFiles,
      companyName: org.name,
      since: org.created_at,
      objects,
      fileBytes: objects.reduce((sum, o) => sum + o.sizeBytes, 0),
    };
  },
  event: ({ result }) => ({
    action: "data_export.company_started",
    entity: "data_exports",
    entityId: result.exportId,
    after: {
      with_files: result.withFiles,
      files: result.objects.length,
      file_bytes: result.fileBytes,
    },
  }),
};

/** Every file this export may carry, a page at a time. */
export async function loadExportObjects(
  supabase: SupabaseClient<Database>,
  exportId: string,
): Promise<StorageObject[]> {
  const objects: StorageObject[] = [];
  let after: { bucket: string; name: string } | null = null;
  for (;;) {
    const page: StorageObject[] = await listPage(supabase, exportId, after);
    objects.push(...page);
    if (page.length < 1000 || objects.length > EXPORT_FILE_COUNT_CAP) return objects;
    const last = page[page.length - 1]!;
    after = { bucket: last.bucket, name: last.name };
  }
}

async function listPage(
  supabase: SupabaseClient<Database>,
  exportId: string,
  after: { bucket: string; name: string } | null,
): Promise<StorageObject[]> {
  const { data, error } = await supabase.rpc("data_export_storage_objects", {
    p_export_id: exportId,
    p_after_bucket: after?.bucket ?? undefined,
    p_after_name: after?.name ?? undefined,
    p_limit: 1000,
  });
  if (error) throw new Error(`Could not list the company's files (${error.code})`);
  return (data ?? []).map((o) => ({
    bucket: o.bucket,
    name: o.name,
    sizeBytes: Number(o.size_bytes ?? 0),
  }));
}

export interface CompanyExportContext {
  supabase: SupabaseClient<Database>;
  admin: SupabaseClient<Database>;
  organisationId: string;
  madeBy: string;
  plan: CompanyExportPlan;
  now?: () => number;
}

/** "acme-security-data-export-2026-12-11.zip". */
export function companyExportFileName(companyName: string, isoDate: string): string {
  const slug =
    companyName
      .normalize("NFKD")
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 40) || "company";
  return `${slug}-data-export-${isoDate}.zip`;
}

/** Writes the whole ZIP through `sink`. Returns what it wrote, for the audit row. */
export async function writeCompanyExport(
  ctx: CompanyExportContext,
  sink: ZipSink,
): Promise<{ files: number; rows: number; attachments: number; incomplete: boolean }> {
  const now = ctx.now ?? Date.now;
  const started = now();
  const madeAt = new Date(started);
  const zip = new ZipStreamWriter(sink, madeAt);
  const files: ReadmeFile[] = [];
  let incomplete: string | null = null;
  const shouldStop = (): boolean => {
    if (incomplete) return true;
    if (now() - started > EXPORT_SECONDS * 1000) {
      incomplete = `The export reached its ${EXPORT_SECONDS / 60}-minute limit; the files marked "Not reached" below were left out. Export again without files, or ask Metalira support.`;
    } else if (zip.bytesWritten > EXPORT_ZIP_BYTES_CAP) {
      incomplete = `The export reached its size limit; the files marked "Not reached" below were left out.`;
    }
    return incomplete !== null;
  };
  const taken = new Set<string>();
  const encrypted = (row: Record<string, unknown>, column: string): unknown =>
    column.endsWith("_enc")
      ? row[column] === null || row[column] === undefined
        ? ""
        : "Encrypted"
      : row[column];

  const catalog = (await loadCatalog(ctx.supabase)).sort(
    (a, b) =>
      tableFolder(a.area).localeCompare(tableFolder(b.area)) || a.name.localeCompare(b.name),
  );
  const checked: string[] = [];
  for (const table of catalog) {
    const path = uniquePath(taken, `data/${tableFolder(table.area)}/${table.name}.csv`);
    if (shouldStop()) {
      files.push({
        path,
        about: aboutTable(table),
        rows: null,
        first: null,
        last: null,
        note: "Not reached",
      });
      continue;
    }
    const file = await writeTableEntry({
      zip,
      supabase: ctx.supabase,
      path,
      about: aboutTable(table),
      table,
      filters: [{ column: "organisation_id", value: ctx.organisationId }],
      cell: encrypted,
      shouldStop,
      off: ctx.plan.off,
    });
    if (file.rows === 0 && !file.note) checked.push(table.name);
    else files.push(file);
  }

  // The company's own row and the team's names.
  files.push(await writeCompanyRow(ctx, zip, taken));
  files.push(await writeTeamMembers(ctx, zip, taken, shouldStop));

  let attachments = 0;
  if (ctx.plan.withFiles) {
    for (const object of ctx.plan.objects) {
      const rest = object.name.slice(ctx.organisationId.length + 1);
      const path = uniquePath(taken, `files/${safeZipPath(object.bucket)}/${safeZipPath(rest)}`);
      if (shouldStop()) {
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
      const bytes = await readObject(ctx.admin, object.bucket, object.name, ctx.organisationId);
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
    }
  }

  if (checked.length > 0) {
    files.push({
      path: "(none)",
      about: `Checked and empty: ${checked.join(", ")}`,
      rows: null,
      first: null,
      last: null,
    });
  }
  if (incomplete === null && (await partsChanged(ctx.supabase, ctx.plan.off))) {
    incomplete =
      "A part of the app was switched off while this export was being made, so some of its records may be missing. Export again.";
  }
  const readme = buildReadme({
    kind: "company",
    companyName: ctx.plan.companyName,
    madeAt: madeAt.toISOString(),
    madeBy: ctx.madeBy,
    since: ctx.plan.since,
    withFiles: ctx.plan.withFiles,
    skippedBuckets: LEFT_OUT_BUCKETS,
    files,
    attachments: ctx.plan.withFiles
      ? { count: attachments, size: formatBytes(ctx.plan.fileBytes) }
      : null,
    incomplete,
    leftOut: ctx.plan.leftOut,
    switchedOff: ctx.plan.off ? offPartNames(ctx.plan.off) : [],
  });
  await zip.addEntry(uniquePath(taken, "README.txt"), [readme], { compress: true });
  await zip.finish();

  const rows = files.reduce((sum, f) => sum + (f.rows ?? 0), 0);
  try {
    await logAuditEvent(ctx.supabase, {
      organisationId: ctx.organisationId,
      action: "data_export.company_finished",
      entity: "data_exports",
      entityId: ctx.plan.exportId,
      after: { tables: files.length, rows, files: attachments, complete: incomplete === null },
    });
  } catch {
    // The start was audited; a failed finishing row never breaks the download.
  }
  return { files: files.length, rows, attachments, incomplete: incomplete !== null };
}

function aboutTable(table: ExportTable): string {
  return `${table.name.replace(/_/g, " ")} (${table.columns.length} columns)`;
}

async function writeCompanyRow(
  ctx: CompanyExportContext,
  zip: ZipStreamWriter,
  taken: Set<string>,
): Promise<ReadmeFile> {
  const path = uniquePath(taken, "data/company/organisations.csv");
  const { data, error } = await ctx.supabase
    .from("organisations")
    .select("*")
    .eq("id", ctx.organisationId)
    .maybeSingle();
  if (error || !data) {
    return {
      path,
      about: "The company's details",
      rows: null,
      first: null,
      last: null,
      note: "Couldn't be read",
    };
  }
  const row = data as unknown as Record<string, unknown>;
  const columns = Object.keys(row);
  async function* one() {
    yield [row];
  }
  await zip.addEntry(path, csvPieces(columns, one()), { compress: true });
  return { path, about: "The company's details", rows: 1, first: null, last: null };
}

async function writeTeamMembers(
  ctx: CompanyExportContext,
  zip: ZipStreamWriter,
  taken: Set<string>,
  shouldStop: () => boolean,
): Promise<ReadmeFile> {
  const path = uniquePath(taken, "data/company/team-members.csv");
  const about = "Managers with a login: name, role packs and status (no email or phone)";
  if (shouldStop())
    return { path, about, rows: null, first: null, last: null, note: "Not reached" };
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("user_id, role, packs, created_at")
    .eq("organisation_id", ctx.organisationId)
    .neq("role", "worker")
    .order("created_at", { ascending: true })
    .limit(1000);
  if (error)
    return {
      path,
      about,
      rows: null,
      first: null,
      last: null,
      note: `Couldn't be read (${error.code})`,
    };
  const members = data ?? [];
  const names = new Map<string, string>();
  for (let i = 0; i < members.length; i += 100) {
    const ids = members.slice(i, i + 100).map((m) => m.user_id);
    const { data: profiles } = await ctx.supabase
      .from("profiles")
      .select("user_id, full_name")
      .in("user_id", ids);
    for (const p of profiles ?? []) if (p.full_name) names.set(p.user_id, p.full_name);
  }
  const rows = members.map((m) => ({
    user_id: m.user_id,
    name: names.get(m.user_id) ?? "",
    role: m.role,
    packs: m.packs,
    since: m.created_at,
  }));
  async function* one() {
    yield rows;
  }
  await zip.addEntry(path, csvPieces(["user_id", "name", "role", "packs", "since"], one()), {
    compress: true,
  });
  return { path, about, rows: rows.length, first: null, last: null };
}
