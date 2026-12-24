import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import {
  describeRow,
  nameKey,
  refsOf,
  type HistoryLine,
  type HistoryRow,
} from "@/lib/change-history/describe";
import {
  HISTORY_CHANNELS,
  HISTORY_CSV_LINES,
  HISTORY_PAGE,
  type HistoryFilters,
} from "@/lib/change-history/filters";
import type { RefKind } from "@/lib/change-history/words";
import type { Say } from "@/lib/words";
import type { Database } from "@/types/db";

/**
 * Slice 2.6b: reads Settings > Change history. Everything goes through the reader's own client:
 * `change_history` runs under audit_log's row-level security, and each name is read under its own
 * table's, so a name the reader may not see reads "not shown". Rows are put into words here, on the
 * server; before and after never leave it.
 */

type Db = SupabaseClient<Database>;

async function readRows(
  db: Db,
  organisationId: string,
  filters: HistoryFilters,
  limit: number,
  before: HistoryFilters["before"] = filters.before,
): Promise<HistoryRow[]> {
  const channel = filters.by !== null && Object.hasOwn(HISTORY_CHANNELS, filters.by);
  const { data, error } = await db.rpc("change_history", {
    p_organisation_id: organisationId,
    p_from: filters.from,
    p_to: filters.to,
    p_worker_id: filters.person ?? undefined,
    p_actor_id: (!channel && filters.by) || undefined,
    p_channel: (channel && filters.by) || undefined,
    p_kind: filters.kind ?? undefined,
    p_background: filters.all,
    p_before_at: before?.at,
    p_before_id: before?.id,
    p_limit: limit,
  });
  if (error) throw error;
  return data.map((r) => ({
    id: r.id,
    at: r.at,
    actorId: r.actor_id,
    channel: r.channel,
    action: r.action,
    entity: r.entity,
    entityId: r.entity_id,
    before: r.before,
    after: r.after,
    reason: r.reason,
  }));
}

/** Where each kind of name lives. */
const NAMED = {
  department: ["departments", "name"],
  site: ["sites", "name"],
  client: ["clients", "name"],
  contract: ["contracts", "name"],
  post: ["posts", "name"],
  project: ["projects", "name"],
  phase: ["project_phases", "name"],
  task: ["project_tasks", "title"],
  leaveType: ["leave_types", "name"],
  certificateType: ["certificate_types", "name"],
  documentType: ["document_types", "name"],
  pattern: ["rotation_patterns", "name"],
  customRole: ["custom_roles", "name"],
  costCategory: ["cost_categories", "name"],
  store: ["stores", "name"],
  item: ["items", "name"],
  invoice: ["invoices", "number"],
} as const satisfies Partial<
  Record<RefKind, readonly [keyof Database["public"]["Tables"], string]>
>;

const CHUNK = 200;

async function inChunks(ids: readonly string[], read: (chunk: string[]) => Promise<void>) {
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += CHUNK) chunks.push(ids.slice(i, i + CHUNK));
  await Promise.all(chunks.map(read));
}

/** Adds the names `rows` need to `names`. An id already looked for is not read again. */
async function addNames(
  db: Db,
  organisationId: string,
  rows: readonly HistoryRow[],
  names: Map<string, string>,
  tried: Set<string>,
): Promise<void> {
  const wanted = new Map<RefKind, Set<string>>();
  const want = (kind: RefKind, id: string) => {
    if (tried.has(nameKey(kind, id))) return;
    tried.add(nameKey(kind, id));
    let ids = wanted.get(kind);
    if (!ids) wanted.set(kind, (ids = new Set()));
    ids.add(id);
  };
  for (const row of rows) {
    if (row.actorId) want("user", row.actorId);
    for (const ref of refsOf(row)) want(ref.kind, ref.id);
  }

  // A membership is a person: its login first, then that login's name.
  const members = new Map<string, string>();
  await inChunks([...(wanted.get("member") ?? [])], async (ids) => {
    const { data, error } = await db
      .from("memberships")
      .select("id, user_id")
      .eq("organisation_id", organisationId)
      .in("id", ids);
    if (error) throw error;
    for (const m of data) {
      members.set(m.id, m.user_id);
      want("user", m.user_id);
    }
  });

  await Promise.all([
    inChunks([...(wanted.get("worker") ?? [])], async (ids) => {
      const { data, error } = await db
        .from("workers")
        .select("id, first_name, last_name")
        .eq("organisation_id", organisationId)
        .in("id", ids);
      if (error) throw error;
      for (const w of data)
        names.set(nameKey("worker", w.id), `${w.first_name} ${w.last_name}`.trim());
    }),
    inChunks([...(wanted.get("user") ?? [])], async (ids) => {
      const { data, error } = await db.rpc("change_history_people", {
        p_organisation_id: organisationId,
        p_user_ids: ids,
      });
      if (error) throw error;
      for (const u of data) {
        const name = u.support ? "Metalira support" : u.full_name;
        if (name) names.set(nameKey("user", u.user_id), name);
      }
    }),
    ...(Object.keys(NAMED) as (keyof typeof NAMED)[]).map((kind) =>
      inChunks([...(wanted.get(kind) ?? [])], async (ids) => {
        const [table, column] = NAMED[kind];
        const { data, error } = await db
          .from(table as "departments")
          .select(`id, label:${column}` as "id, label:name")
          .eq("organisation_id", organisationId)
          .in("id", ids);
        if (error) throw error;
        for (const r of data) if (r.label) names.set(nameKey(kind, r.id), r.label);
      }),
    ),
  ]);
  for (const [id, user] of members) {
    const name = names.get(nameKey("user", user));
    if (name) names.set(nameKey("member", id), name);
  }
}

export interface HistoryPage {
  lines: HistoryLine[];
  /** Where the next, older page starts; null when this is the last. */
  older: { at: string; id: string } | null;
}

export async function loadHistoryPage(
  db: Db,
  organisationId: string,
  filters: HistoryFilters,
  { say, zone }: { say: Say; zone: string },
): Promise<HistoryPage> {
  const read = await readRows(db, organisationId, filters, HISTORY_PAGE + 1);
  const rows = read.slice(0, HISTORY_PAGE);
  const names = new Map<string, string>();
  await addNames(db, organisationId, rows, names, new Set());
  const last = read.length > HISTORY_PAGE ? rows.at(-1) : undefined;
  return {
    lines: rows.map((row) => describeRow(row, { names, say, zone })),
    older: last ? { at: last.at, id: last.id } : null,
  };
}

/** The lines of a download, newest first, and whether there were more than it holds. */
export async function loadHistoryLines(
  db: Db,
  organisationId: string,
  filters: HistoryFilters,
  { say, zone }: { say: Say; zone: string },
): Promise<{ lines: HistoryLine[]; more: boolean }> {
  const lines: HistoryLine[] = [];
  const names = new Map<string, string>();
  const tried = new Set<string>();
  let before: HistoryFilters["before"] = null;
  // An API answer may hold fewer rows than asked for: only an empty one is the end.
  while (lines.length <= HISTORY_CSV_LINES) {
    const rows = await readRows(db, organisationId, filters, 1000, before);
    if (rows.length === 0) return { lines, more: false };
    await addNames(db, organisationId, rows, names, tried);
    for (const row of rows) lines.push(describeRow(row, { names, say, zone }));
    const last = rows.at(-1)!;
    before = { at: last.at, id: last.id };
  }
  return { lines: lines.slice(0, HISTORY_CSV_LINES), more: true };
}

export interface HistoryManager {
  id: string;
  name: string;
  left: boolean;
}

export async function loadHistoryManagers(
  db: Db,
  organisationId: string,
): Promise<HistoryManager[]> {
  const { data, error } = await db.rpc("change_history_managers", {
    p_organisation_id: organisationId,
  });
  if (error) throw error;
  return data.map((m) => ({ id: m.user_id, name: m.full_name, left: m.left_company }));
}

export interface HistoryPerson {
  id: string;
  name: string;
  staffId: string | null;
}

export async function loadHistoryPerson(
  db: Db,
  organisationId: string,
  id: string,
): Promise<HistoryPerson | null> {
  const { data, error } = await db
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId)
    .eq("id", id)
    .maybeSingle();
  if (error) throw error;
  return (
    data && {
      id: data.id,
      name: `${data.first_name} ${data.last_name}`.trim(),
      staffId: data.staff_id,
    }
  );
}

/** People whose name or staff ID holds every word typed: up to 11, so the page can say "too many". */
export async function findHistoryPeople(
  db: Db,
  organisationId: string,
  q: string,
): Promise<HistoryPerson[]> {
  // Only what a name or a staff ID is made of reaches the filter's own syntax.
  const words = q
    .normalize("NFKC")
    .split(/\s+/)
    .map((w) => w.replace(/[^\p{L}\p{M}\p{N}'’./-]/gu, ""))
    .filter(Boolean)
    .slice(0, 5);
  if (words.length === 0) return [];
  let query = db
    .from("workers")
    .select("id, first_name, last_name, staff_id")
    .eq("organisation_id", organisationId);
  for (const word of words) {
    query = query.or(
      ["first_name", "last_name", "staff_id"].map((c) => `${c}.ilike."%${word}%"`).join(","),
    );
  }
  const { data, error } = await query.order("first_name").order("last_name").order("id").limit(11);
  if (error) throw error;
  return data.map((w) => ({
    id: w.id,
    name: `${w.first_name} ${w.last_name}`.trim(),
    staffId: w.staff_id,
  }));
}
