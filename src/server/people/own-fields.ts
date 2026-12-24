import "server-only";

import { createHash } from "node:crypto";

import type { PostgrestError, SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

import { canSeeArea, hasAnyPack, type Access } from "@/lib/access";
import {
  OWN_FIELD_KINDS,
  OWN_FIELD_VISIBILITIES,
  TAKEN_HEADERS,
  TAKEN_HEADER_MESSAGE,
  ownFieldCell,
  ownFieldColumns,
  ownFieldKey,
  ownFieldText,
  type OrgChart,
  type OwnField,
  type OwnFieldAnswers,
  type OwnFieldKind,
} from "@/lib/own-fields";
import type { OwnFilter } from "@/lib/people-filters";
import type { ManagerRole } from "@/lib/roles";
import { MutationError, type MutationContext, type MutationSpec } from "@/server/identity/mutate";
import type { Database, Json } from "@/types/db";

import { IMPORT_LIMITS } from "./import/limits";
import { readImportFile, type ImportFile } from "./import/read-file";
import { loadOwnWorkerIds } from "./own-records";
import { PEOPLE_EDITORS } from "./workers";

/**
 * The company's own fields about its people (slice 2.5). Reads run with the caller's own client, so
 * row-level security decides what each role sees: an HR-only field and its values reach the owner, a
 * super admin and HR alone, a line manager reads their own people's open fields. Writes go through
 * one function that checks every value (public.save_person_field_values); its `dry run` is how a file
 * is checked, so there is no second set of rules here.
 *
 * Nothing in pay, tax, leave, rotas or access may import from this file (tests/unit/own-fields.test.ts).
 */

type Client = SupabaseClient<Database>;

/** Owner, super admin, admin and HR set open fields up and fill them in. */
export const OWN_FIELD_EDITORS = PEOPLE_EDITORS;
/** Who has HR-only fields at all. */
export const OWN_FIELD_HR = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];
/** Who reads open fields; a line manager for their own people. */
export const OWN_FIELD_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "ops_manager",
  "line_manager",
] as const satisfies readonly ManagerRole[];

export function canReadOwnFields(access: Access): boolean {
  return hasAnyPack(access, OWN_FIELD_READERS) && canSeeArea(access, "people");
}

// ---------------------------------------------------------------------------
// Reads
// ---------------------------------------------------------------------------

/** The fields the caller may read, in the company's order. Archived ones only when asked for. */
export async function loadOwnFields(
  supabase: Client,
  organisationId: string,
  { archived = false }: { archived?: boolean } = {},
): Promise<OwnField[]> {
  let query = supabase
    .from("person_fields")
    .select("id, name, kind, choices, visibility, is_filter, archived_at")
    .eq("organisation_id", organisationId)
    .order("position")
    .order("id");
  if (!archived) query = query.is("archived_at", null);
  const { data, error } = await query;
  if (error) throw new Error(`Could not read your own fields (${error.code})`);
  return (data ?? []).map((f) => ({
    id: f.id,
    name: f.name,
    kind: f.kind as OwnFieldKind,
    choices: f.choices ?? [],
    visibility: f.visibility === "open" ? "open" : "hr",
    isFilter: f.is_filter,
    archived: f.archived_at !== null,
  }));
}

/** What people's fields say now. Leave `workerIds` out for everyone the caller may read. */
export async function loadOwnFieldAnswers(
  supabase: Client,
  organisationId: string,
  fields: readonly Pick<OwnField, "id">[],
  workerIds?: readonly string[],
): Promise<OwnFieldAnswers> {
  if (fields.length === 0 || workerIds?.length === 0) return {};
  const { data, error } = await supabase.rpc("person_field_current", {
    p_organisation_id: organisationId,
    p_field_ids: fields.map((f) => f.id),
    ...(workerIds ? { p_worker_ids: [...workerIds] } : {}),
  });
  if (error) throw new Error(`Could not read your own fields' answers (${error.code})`);
  return (data ?? {}) as OwnFieldAnswers;
}

export interface OwnFilters {
  options: OwnFilter[];
  /** A person's answers to those fields, "" when there is none. */
  answersOf: (workerId: string) => Record<string, string>;
}

/** Choices offered for one filter; a free-text field could have one for each person. */
const FILTER_CHOICES = 200;

/** The own fields the People list can be filtered by, with the answers in use. */
export async function loadOwnFilters(
  supabase: Client,
  organisationId: string,
): Promise<OwnFilters> {
  const fields = (await loadOwnFields(supabase, organisationId)).filter((f) => f.isFilter);
  const answers = await loadOwnFieldAnswers(supabase, organisationId, fields);
  return {
    options: fields.map((f) => {
      const used = new Set(
        Object.values(answers).flatMap((a) => (a[f.id] !== undefined ? [a[f.id]!] : [])),
      );
      const values =
        f.kind === "choice"
          ? f.choices.filter((c) => used.has(c))
          : [...used].sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
      return {
        fieldId: f.id,
        label: f.name,
        options: values
          .slice(0, FILTER_CHOICES)
          .map((value) => ({ value, label: ownFieldText(f.kind, value) })),
      };
    }),
    answersOf: (workerId) =>
      Object.fromEntries(fields.map((f) => [f.id, answers[workerId]?.[f.id] ?? ""])),
  };
}

export interface OwnFieldChange {
  id: string;
  fieldId: string;
  /** Null: cleared. */
  value: string | null;
  at: string;
  byName: string | null;
}

/** The latest changes to one person's fields, newest first. */
export async function loadOwnFieldHistory(
  supabase: Client,
  organisationId: string,
  workerId: string,
  limit = 30,
): Promise<OwnFieldChange[]> {
  const { data, error } = await supabase
    .from("person_field_values")
    .select("id, field_id, value, created_at, created_by")
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .order("seq", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`Could not read the fields' history (${error.code})`);
  const rows = data ?? [];
  if (rows.length === 0) return [];
  const { data: people, error: peopleError } = await supabase
    .from("profiles")
    .select("user_id, full_name")
    .in("user_id", [...new Set(rows.map((r) => r.created_by))]);
  if (peopleError) throw new Error(`Could not read managers' names (${peopleError.code})`);
  const names = new Map((people ?? []).map((p) => [p.user_id, p.full_name?.trim() || null]));
  return rows.map((r) => ({
    id: r.id,
    fieldId: r.field_id,
    value: r.value,
    at: r.created_at,
    byName: names.get(r.created_by) ?? null,
  }));
}

/**
 * Whether a copy of a person's data would hold something kept as HR only, as the reader may see it: an
 * HR person asking about their own record is told nothing.
 */
export async function hasHrOnlyAnswers(
  supabase: Client,
  organisationId: string,
  workerId: string,
): Promise<boolean> {
  const hidden = (await loadOwnFields(supabase, organisationId, { archived: true })).filter(
    (f) => f.visibility === "hr",
  );
  if (hidden.length === 0) return false;
  const { data, error } = await supabase
    .from("person_field_values")
    .select("id")
    .eq("organisation_id", organisationId)
    .eq("worker_id", workerId)
    .in(
      "field_id",
      hidden.map((f) => f.id),
    )
    .limit(1);
  if (error) throw new Error(`Could not read the fields' answers (${error.code})`);
  return (data ?? []).length > 0;
}

/** The worker app: one's own open fields. */
export async function loadMyOwnFields(
  supabase: Client,
  organisationId: string,
): Promise<{ name: string; kind: OwnFieldKind; value: string }[]> {
  const { data, error } = await supabase.rpc("my_person_fields", {
    p_organisation_id: organisationId,
  });
  if (error) throw new Error(`Could not read your details (${error.code})`);
  return (data ?? []).map((f) => ({
    name: f.name,
    kind: f.kind as OwnFieldKind,
    value: f.value,
  }));
}

const chartPage = z.object({
  scope: z.enum(["all", "team"]),
  me: z.string().nullable(),
  rows: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      title: z.string().nullable(),
      department: z.string().nullable(),
      parent: z.string().nullable(),
    }),
  ),
  next: z.string().nullable(),
});

/** Everyone on the caller's org chart, 500 at a time. */
export async function loadOrgChart(supabase: Client, organisationId: string): Promise<OrgChart> {
  const chart: OrgChart = { scope: "team", me: null, nodes: [] };
  let after: string | undefined;
  do {
    const { data, error } = await supabase.rpc("org_chart", {
      p_organisation_id: organisationId,
      ...(after ? { p_after: after } : {}),
    });
    if (error) throw new Error(`Could not read the org chart (${error.code})`);
    const page = chartPage.parse(data);
    chart.scope = page.scope;
    chart.me = page.me;
    chart.nodes.push(...page.rows);
    after = page.next ?? undefined;
  } while (after);
  return chart;
}

// ---------------------------------------------------------------------------
// Setting fields up
// ---------------------------------------------------------------------------

/** The field of the form a refusal belongs to; the rest show above the button. */
const FORM_FIELD: Readonly<Record<string, string>> = {
  MLOF2: "name",
  MLOF4: "kind",
  MLOF8: "visibility",
  MLOF9: "choices",
};

/** The database says exactly what is wrong for these; its words hold no personal number. */
const OWN_WORDS = new Set(["MLOF2", "MLOF3", "MLOF4", "MLOF5", "MLOF7", "MLOF8", "MLOF9", "MLOFA"]);

function refused(error: PostgrestError): never {
  if (OWN_WORDS.has(error.code)) {
    const field = FORM_FIELD[error.code];
    throw new MutationError("invalid", error.message, field ? { [field]: error.message } : {}, {
      cause: error,
    });
  }
  if (error.code === "42501") {
    throw new MutationError("forbidden", "Your role can't make this change.", {}, { cause: error });
  }
  // The rest (own record, Lira, a hidden part) have their words in src/lib/refusals.ts.
  throw error;
}

const checkbox = z
  .union([z.literal("on"), z.literal("true"), z.boolean()])
  .optional()
  .transform((v) => v === "on" || v === "true" || v === true);

export const ownFieldSchema = z.object({
  fieldId: z
    .uuid()
    .optional()
    .or(z.literal("").transform(() => undefined)),
  name: z
    .string("Give the field a name")
    .trim()
    .min(1, "Give the field a name")
    .max(60, "Keep the name to 60 characters")
    .refine((name) => !TAKEN_HEADERS.has(ownFieldKey(name)), TAKEN_HEADER_MESSAGE),
  kind: z.enum(OWN_FIELD_KINDS, "Choose a kind"),
  /** One choice a line. */
  choices: z
    .string()
    .max(4000, "Give up to 50 choices")
    .optional()
    .transform((v) =>
      (v ?? "")
        .split(/\r?\n/)
        .map((c) => c.trim())
        .filter(Boolean),
    ),
  visibility: z.enum(OWN_FIELD_VISIBILITIES, "Choose who sees it"),
  isFilter: checkbox,
  archive: checkbox,
});

export const saveOwnFieldSpec: MutationSpec<typeof ownFieldSchema, { id: string }> = {
  area: "people",
  module: "people",
  schema: ownFieldSchema,
  roles: OWN_FIELD_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    if (data.kind === "choice" && data.choices.length === 0) {
      throw new MutationError("invalid", "Write at least one choice.", {
        choices: "Write at least one choice.",
      });
    }
    const { data: id, error } = await supabase.rpc("save_person_field", {
      p_organisation_id: organisationId,
      p_field_id: (data.fieldId ?? null) as unknown as string,
      p_name: data.name,
      p_kind: data.kind,
      p_choices: data.kind === "choice" ? data.choices : [],
      p_visibility: data.visibility,
      p_is_filter: data.isFilter,
      p_archived: data.archive,
    });
    if (error) refused(error);
    return { id };
  },
};

export const ownFieldOrderSchema = z.object({
  fieldId: z.uuid(),
  direction: z.enum(["up", "down"]),
});

/** Swaps a field with the one before or after it, among the fields the caller sees. */
export const moveOwnFieldSpec: MutationSpec<typeof ownFieldOrderSchema, null> = {
  area: "people",
  module: "people",
  schema: ownFieldOrderSchema,
  roles: OWN_FIELD_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const ids = (await loadOwnFields(supabase, organisationId)).map((f) => f.id);
    const from = ids.indexOf(data.fieldId);
    const to = from + (data.direction === "up" ? -1 : 1);
    if (from < 0 || to < 0 || to >= ids.length) return null;
    [ids[from], ids[to]] = [ids[to]!, ids[from]!];
    const { error } = await supabase.rpc("set_person_field_order", {
      p_organisation_id: organisationId,
      p_field_ids: ids,
    });
    if (error) refused(error);
    return null;
  },
};

// ---------------------------------------------------------------------------
// Filling them in
// ---------------------------------------------------------------------------

export interface OwnFieldRow {
  /** Null only when checking a new employee in a file. */
  worker_id: string | null;
  values: Record<string, string | null>;
  /** What each answer said when it was read (null or "": nothing). Left out for a new employee. */
  was?: Record<string, string | null>;
}

const savedSchema = z.object({
  people: z.number().int(),
  changes: z.number().int(),
  problems: z.array(z.object({ row: z.number().int(), field_id: z.string(), message: z.string() })),
  cells: z
    .array(
      z.object({
        row: z.number().int(),
        field_id: z.string(),
        was: z.string().nullable(),
        becomes: z.string().nullable(),
      }),
    )
    .default([]),
});
export type OwnFieldCheck = z.output<typeof savedSchema>;

async function sendRows(
  supabase: Client,
  organisationId: string,
  rows: readonly OwnFieldRow[],
  dryRun: boolean,
): Promise<OwnFieldCheck> {
  const { data, error } = await supabase.rpc("save_person_field_values", {
    p_organisation_id: organisationId,
    p_rows: rows as unknown as Json,
    p_dry_run: dryRun,
  });
  if (error) refused(error);
  return savedSchema.parse(data);
}

/** What saving would do and what can't be kept, writing nothing. */
export function checkOwnFieldRows(
  supabase: Client,
  organisationId: string,
  rows: readonly OwnFieldRow[],
): Promise<OwnFieldCheck> {
  return sendRows(supabase, organisationId, rows, true);
}

export const fillOwnFieldsSchema = z.object({
  workerId: z.uuid(),
  values: z.record(z.uuid(), z.string().max(400, "Keep it to 200 characters.")),
  /** What each said when the page was opened. */
  was: z.record(z.uuid(), z.string().max(400)),
});

/** One person's fields, from their page. A blank value clears it. */
export const fillOwnFieldsSpec: MutationSpec<typeof fillOwnFieldsSchema, { changes: number }> = {
  area: "people",
  module: "people",
  schema: fillOwnFieldsSchema,
  roles: OWN_FIELD_EDITORS,
  run: async ({ supabase, organisationId, data }) => {
    const ids = Object.keys(data.values);
    if (ids.length === 0) return { changes: 0 };
    if (ids.some((id) => data.was[id] === undefined)) {
      throw new MutationError("invalid", "Open the person's page again, then save.");
    }
    const saved = await sendRows(
      supabase,
      organisationId,
      [{ worker_id: data.workerId, values: data.values, was: data.was }],
      false,
    );
    return { changes: saved.changes };
  },
};

// ---------------------------------------------------------------------------
// Fill in many people from a file
// ---------------------------------------------------------------------------

/** A form post takes 2 MB (next.config.ts), so the file a little less. */
export const OWN_FIELD_FILE_BYTES = 1_900_000;
/** Answers one file may hold: a save is one step, and this many take about 3 seconds. */
export const OWN_FIELD_FILE_ANSWERS = 50_000;
/** Changes listed in the preview; the rest are counted. */
export const OWN_FIELD_PREVIEW_ROWS = 100;

export interface OwnFieldFilePreview {
  /** Send back with the save: it is refused when the file or the records have changed since. */
  digest: string;
  people: number;
  changes: number;
  columns: string[];
  ignored: string[];
  shown: { name: string; staffId: string; field: string; was: string | null; becomes: string }[];
  problems: { row: number; message: string }[];
  moreProblems: number;
}

interface FilePlan {
  preview: OwnFieldFilePreview;
  rows: OwnFieldRow[];
}

const STAFF_ID_KEYS = new Set(["staff_id", "employee_id"]);

function invalidFile(message: string): never {
  throw new MutationError("invalid", message, { file: message });
}

/**
 * What a file would change. Only the company's own fields are read: every other column is ignored and
 * named. People are matched by their exact staff ID. An empty cell changes nothing. A cell that can't
 * be kept, a staff ID nobody has and the caller's own row are listed and left out.
 */
export async function planOwnFieldFile(
  supabase: Client,
  organisationId: string,
  userId: string,
  file: ImportFile,
): Promise<FilePlan> {
  const read = await readImportFile(file);
  if (!read.ok) invalidFile(read.problem.message);
  const start = read.rows.findIndex((r) => r.some((c) => c.trim() !== ""));
  const header = read.rows[start];
  if (!header) invalidFile("The file has no rows.");
  const idColumn = header.findIndex((c) => STAFF_ID_KEYS.has(ownFieldKey(c)));
  if (idColumn < 0) invalidFile("The file needs a Staff ID column, so we know who each row is.");

  const fields = await loadOwnFields(supabase, organisationId);
  const columns = ownFieldColumns(header, fields);
  const used = columns.flatMap((f) => (f ? [f] : []));
  if (new Set(used.map((f) => f.id)).size !== used.length) {
    invalidFile("One of your fields appears in two columns. Keep one and try again.");
  }
  if (used.length === 0) {
    invalidFile(
      fields.length === 0
        ? "You have no fields of your own yet. Add them in Settings > Your own fields first."
        : `No column is one of your own fields. Name the columns exactly: ${fields
            .slice(0, 8)
            .map((f) => f.name)
            .join(", ")}.`,
    );
  }
  const body = read.rows
    .map((cells, i) => ({ cells, row: i + 1 }))
    .slice(start + 1)
    .filter((r) => r.cells.some((c) => c.trim() !== ""));
  if (body.length === 0) invalidFile("The file has a header but no people under it.");
  if (body.length > IMPORT_LIMITS.maxRows) {
    invalidFile("The file has more than 5,000 people. Split it into smaller files.");
  }

  const [people, own] = await Promise.all([
    readStaff(supabase, organisationId),
    loadOwnWorkerIds(supabase, organisationId, userId).then((ids) => new Set(ids)),
  ]);
  const problems: OwnFieldFilePreview["problems"] = [];
  const seen = new Map<string, number>();
  const rows: (OwnFieldRow & { worker_id: string })[] = [];
  const lines: { row: number; name: string; staffId: string }[] = [];
  for (const { cells, row } of body) {
    const staffId = ownFieldCell(cells[idColumn] ?? "");
    const values: Record<string, string> = {};
    columns.forEach((field, i) => {
      const value = field ? ownFieldCell(cells[i] ?? "") : "";
      if (field && value !== "") values[field.id] = value;
    });
    const person = people.get(staffId);
    if (!staffId) problems.push({ row, message: "No staff ID, so this row was left out." });
    else if (!person) {
      problems.push({ row, message: "Nobody has this staff ID, so this row was left out." });
    } else if (seen.has(person.id)) {
      problems.push({
        row,
        message: `The same person is on row ${seen.get(person.id)}, so this row was left out.`,
      });
    } else {
      seen.set(person.id, row);
      if (Object.keys(values).length === 0) continue;
      if (own.has(person.id)) {
        problems.push({
          row,
          message: "This is your own record, so someone else must fill it in. Left out.",
        });
        continue;
      }
      rows.push({ worker_id: person.id, values });
      lines.push({ row, name: person.name, staffId });
    }
  }

  if (rows.reduce((n, r) => n + Object.keys(r.values).length, 0) > OWN_FIELD_FILE_ANSWERS) {
    invalidFile("The file has more than 50,000 answers. Split it into smaller files.");
  }

  const nameOf = new Map(fields.map((f) => [f.id, f.name]));
  const check: OwnFieldCheck =
    rows.length > 0
      ? await checkOwnFieldRows(supabase, organisationId, rows)
      : { people: 0, changes: 0, problems: [], cells: [] };
  for (const p of check.problems) {
    const line = lines[p.row - 1]!;
    problems.push({ row: line.row, message: `${nameOf.get(p.field_id)}: ${p.message}` });
  }
  problems.sort((a, b) => a.row - b.row);
  // Only what changes is sent, each with what it said in the preview: the database refuses the lot when
  // one has moved since (MLOFA), after the digest and before anything is written.
  const changing = new Map<number, OwnFieldRow>();
  for (const c of check.cells) {
    const at = changing.get(c.row) ?? {
      worker_id: rows[c.row - 1]!.worker_id,
      values: {},
      was: {},
    };
    at.values[c.field_id] = c.becomes;
    at.was![c.field_id] = c.was;
    changing.set(c.row, at);
  }
  const send = [...changing.values()];
  return {
    rows: send,
    preview: {
      digest: createHash("sha256")
        .update(
          JSON.stringify(
            check.cells.map((c) => [rows[c.row - 1]!.worker_id, c.field_id, c.was, c.becomes]),
          ),
        )
        .digest("hex"),
      people: check.people,
      changes: check.changes,
      columns: used.map((f) => f.name),
      ignored: header.filter((c, i) => !columns[i] && i !== idColumn && c.trim() !== ""),
      shown: check.cells.slice(0, OWN_FIELD_PREVIEW_ROWS).map((c) => {
        const line = lines[c.row - 1]!;
        return {
          name: line.name,
          staffId: line.staffId,
          field: nameOf.get(c.field_id) ?? "Field",
          was: c.was,
          becomes: c.becomes ?? "",
        };
      }),
      problems: problems.slice(0, OWN_FIELD_PREVIEW_ROWS),
      moreProblems: Math.max(0, problems.length - OWN_FIELD_PREVIEW_ROWS),
    },
  };
}

/** Everyone by staff ID, as the caller may read them, a page at a time. */
async function readStaff(supabase: Client, organisationId: string) {
  const byStaffId = new Map<string, { id: string; name: string }>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from("workers")
      .select("id, staff_id, first_name, last_name")
      .eq("organisation_id", organisationId)
      .order("id")
      .range(from, from + 999);
    if (error) throw new Error(`Could not read employees (${error.code})`);
    for (const w of data ?? []) {
      byStaffId.set(w.staff_id, { id: w.id, name: `${w.first_name} ${w.last_name}`.trim() });
    }
    if (!data || data.length < 1000) return byStaffId;
  }
}

export const ownFieldFileSchema = z.object({
  file: z
    .instanceof(File, { error: "Choose a file" })
    .refine((f) => f.size > 0, "Choose a file")
    .refine((f) => f.size <= OWN_FIELD_FILE_BYTES, "Keep the file under 2 MB, or split it."),
  digest: z
    .string()
    .regex(/^[0-9a-f]{64}$/)
    .optional()
    .or(z.literal("").transform(() => undefined)),
});

const planOf = async ({ supabase, organisationId, userId }: MutationContext, file: File) =>
  planOwnFieldFile(supabase, organisationId, userId, {
    name: file.name,
    bytes: new Uint8Array(await file.arrayBuffer()),
  });

export const checkOwnFieldFileSpec: MutationSpec<typeof ownFieldFileSchema, OwnFieldFilePreview> = {
  area: "people",
  module: "people",
  schema: ownFieldFileSchema,
  roles: OWN_FIELD_EDITORS,
  run: async (ctx) => (await planOf(ctx, ctx.data.file)).preview,
};

export const saveOwnFieldFileSpec: MutationSpec<
  typeof ownFieldFileSchema,
  { people: number; changes: number }
> = {
  area: "people",
  module: "people",
  schema: ownFieldFileSchema,
  roles: OWN_FIELD_EDITORS,
  channel: "import",
  run: async (ctx) => {
    const plan = await planOf(ctx, ctx.data.file);
    if (plan.preview.digest !== ctx.data.digest) {
      invalidFile("Something changed since the preview. Check the file again.");
    }
    if (plan.preview.changes === 0) return { people: 0, changes: 0 };
    const saved = await sendRows(ctx.supabase, ctx.organisationId, plan.rows, false);
    return { people: saved.people, changes: saved.changes };
  },
};
