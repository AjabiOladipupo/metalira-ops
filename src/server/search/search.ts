import "server-only";

import type { SupabaseClient } from "@supabase/supabase-js";

import { hasAnyPack, hasOnlyPacks, type Access } from "@/lib/access";
import type { Modules } from "@/lib/modules";
import { canAccessHref } from "@/lib/nav";
import { NO_FIXED_SITE_NAME } from "@/lib/no-fixed-site";
import { fullName } from "@/lib/people";
import { matchesWords, SEARCH_PER_GROUP } from "@/lib/search";
import { INVOICE_READERS } from "@/server/business/invoicing/invoices";
import { loadTeamMembers } from "@/server/people/team";
import type { Database } from "@/types/db";

/**
 * Search (slice 4.1a): only what the signed-in person can already open. Each kind is read with
 * their own client, so row-level security decides the rows, and only when the page a result opens
 * would let them in (role, areas, switched-off parts: canAccessHref). A line manager searches
 * their reportees only, as on the People list.
 */

type Client = SupabaseClient<Database>;

export type SearchKind = "people" | "clients" | "sites" | "invoices" | "projects";

export interface SearchResult {
  id: string;
  href: string;
  title: string;
  /** One line under the title: a staff ID and job title, a client's name. */
  detail: string | null;
  /** Ended, archived or cancelled, in one word. */
  note: string | null;
}

export interface SearchGroup {
  kind: SearchKind;
  results: SearchResult[];
  /** There are more than the ones shown. */
  more: boolean;
}

export interface SearchViewer {
  organisationId: string;
  access: Access;
  modules: Modules;
}

/** A stand-in id: whether a page opens depends on its path's shape, not on which row it is. */
const ANY = "00000000-0000-0000-0000-000000000000";

const LIMIT = SEARCH_PER_GROUP + 1;

const group = (kind: SearchKind, rows: SearchResult[]): SearchGroup => ({
  kind,
  results: rows.slice(0, SEARCH_PER_GROUP),
  more: rows.length > SEARCH_PER_GROUP,
});

function failed(what: string, code: string): never {
  throw new Error(`Could not search ${what} (${code})`);
}

async function people(supabase: Client, viewer: SearchViewer, words: string[]) {
  const toResult = (p: {
    id: string;
    firstName: string;
    lastName: string;
    staffId: string;
    jobTitle: string | null;
    status: string;
  }): SearchResult => ({
    id: p.id,
    href: `/app/people/${p.id}`,
    title: fullName(p),
    detail: [p.staffId, p.jobTitle].filter(Boolean).join(" · "),
    note: p.status === "ended" ? "Ended" : null,
  });
  if (hasOnlyPacks(viewer.access, ["line_manager"])) {
    const team = await loadTeamMembers(supabase, viewer.organisationId);
    return team
      .filter((m) => matchesWords(m, words))
      .map(toResult)
      .sort((a, b) => a.title.localeCompare(b.title));
  }
  let query = supabase
    .from("workers")
    .select("id, staff_id, first_name, last_name, job_title, status")
    .eq("organisation_id", viewer.organisationId);
  for (const w of words) {
    query = query.or(`first_name.ilike."%${w}%",last_name.ilike."%${w}%",staff_id.ilike."%${w}%"`);
  }
  const { data, error } = await query.order("first_name").order("last_name").limit(LIMIT);
  if (error) failed("people", error.code);
  return (data ?? []).map((r) =>
    toResult({
      id: r.id,
      firstName: r.first_name,
      lastName: r.last_name,
      staffId: r.staff_id,
      jobTitle: r.job_title,
      status: r.status,
    }),
  );
}

async function clients(supabase: Client, viewer: SearchViewer, words: string[]) {
  let query = supabase
    .from("clients")
    .select("id, name, status")
    .eq("organisation_id", viewer.organisationId);
  for (const w of words) query = query.ilike("name", `%${w}%`);
  const { data, error } = await query.order("name").limit(LIMIT);
  if (error) failed("clients", error.code);
  return (data ?? []).map((c): SearchResult => ({
    id: c.id,
    href: `/app/clients/${c.id}`,
    title: c.name,
    detail: null,
    note: c.status === "archived" ? "Archived" : null,
  }));
}

/** Client sites and the company's own offices, each only for those who may open its page. */
async function sites(
  supabase: Client,
  viewer: SearchViewer,
  words: string[],
  may: { clientSites: boolean; offices: boolean },
) {
  let query = supabase
    .from("sites")
    .select("id, name, kind, status, client_id")
    .eq("organisation_id", viewer.organisationId)
    .neq("name", NO_FIXED_SITE_NAME);
  if (!may.offices) query = query.neq("kind", "office");
  if (!may.clientSites) query = query.eq("kind", "office");
  for (const w of words) query = query.ilike("name", `%${w}%`);
  const { data, error } = await query.order("name").order("id").limit(LIMIT);
  if (error) failed("sites", error.code);
  const rows = data ?? [];

  const clientIds = [...new Set(rows.flatMap((s) => (s.client_id ? [s.client_id] : [])))];
  const names = new Map<string, string>();
  if (clientIds.length > 0) {
    const found = await supabase.from("clients").select("id, name").in("id", clientIds);
    if (found.error) failed("clients", found.error.code);
    for (const c of found.data ?? []) names.set(c.id, c.name);
  }

  return rows.flatMap((s): SearchResult[] => {
    const office = s.kind === "office";
    // A client's site opens under its client.
    if (!office && !s.client_id) return [];
    return [
      {
        id: s.id,
        href: office
          ? `/app/settings/offices/${s.id}`
          : `/app/clients/${s.client_id}/sites/${s.id}`,
        title: s.name,
        detail: s.client_id ? (names.get(s.client_id) ?? null) : null,
        note: s.status === "archived" ? "Archived" : null,
      },
    ];
  });
}

async function invoices(supabase: Client, viewer: SearchViewer, words: string[]) {
  let query = supabase
    .from("invoices")
    .select("id, number, client_id")
    .eq("organisation_id", viewer.organisationId)
    .not("number", "is", null);
  for (const w of words) query = query.ilike("number", `%${w}%`);
  const { data, error } = await query.order("created_at", { ascending: false }).limit(LIMIT);
  if (error) failed("invoices", error.code);
  const rows = data ?? [];

  const names = new Map<string, string>();
  if (rows.length > 0) {
    const found = await supabase
      .from("clients")
      .select("id, name")
      .in("id", [...new Set(rows.map((r) => r.client_id))]);
    if (found.error) failed("clients", found.error.code);
    for (const c of found.data ?? []) names.set(c.id, c.name);
  }

  return rows.map((r): SearchResult => ({
    id: r.id,
    href: `/app/invoices/${r.id}`,
    title: r.number ?? "Invoice",
    detail: names.get(r.client_id) ?? null,
    note: null,
  }));
}

async function projects(supabase: Client, viewer: SearchViewer, words: string[]) {
  let query = supabase
    .from("projects")
    .select("id, name, status")
    .eq("organisation_id", viewer.organisationId)
    .neq("name", NO_FIXED_SITE_NAME);
  for (const w of words) query = query.ilike("name", `%${w}%`);
  const { data, error } = await query.order("name").order("id").limit(LIMIT);
  if (error) failed("projects", error.code);
  return (data ?? []).map((p): SearchResult => ({
    id: p.id,
    href: `/app/projects/${p.id}`,
    title: p.name,
    detail: null,
    note: p.status === "cancelled" ? "Cancelled" : null,
  }));
}

/** Every kind the viewer may open, empty kinds left out, in a fixed order. */
export async function searchCompany(
  supabase: Client,
  viewer: SearchViewer,
  words: string[],
): Promise<SearchGroup[]> {
  if (words.length === 0) return [];
  const { access, modules } = viewer;
  const may = (path: string) => canAccessHref(access, path, modules);
  const clientSites = may(`/app/clients/${ANY}/sites/${ANY}`);
  const offices = may(`/app/settings/offices/${ANY}`);
  const reads: Promise<SearchGroup>[] = [];
  const add = (kind: SearchKind, rows: Promise<SearchResult[]>) =>
    reads.push(rows.then((r) => group(kind, r)));

  if (may(`/app/people/${ANY}`)) add("people", people(supabase, viewer, words));
  if (may(`/app/clients/${ANY}`)) add("clients", clients(supabase, viewer, words));
  if (clientSites || offices) {
    add("sites", sites(supabase, viewer, words, { clientSites, offices }));
  }
  if (may(`/app/invoices/${ANY}`) && hasAnyPack(access, INVOICE_READERS)) {
    add("invoices", invoices(supabase, viewer, words));
  }
  if (may(`/app/projects/${ANY}`)) add("projects", projects(supabase, viewer, words));

  return (await Promise.all(reads)).filter((g) => g.results.length > 0);
}
