import "server-only";

import { createHash } from "node:crypto";

import { z } from "zod";

import { accessFromRole, billingOff, projectsOff, type Access } from "@/lib/access";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  countUnder,
  departmentPaths,
  isDepartmentNamed,
  isInDepartment,
  pathLabel,
  withUnderLabel,
} from "@/lib/departments";
import { decodeLineManager, encodeLineManager } from "@/lib/people";
import { importReviewHref } from "@/lib/people-import";
import type { ManagerRole } from "@/lib/roles";
import { describeImportCommit } from "@/server/capabilities/import-previews";
import { chooseImportFix } from "@/server/capabilities/import-previews";
import {
  describeCopyPreview,
  describePublishPreview,
  outsideTeamText,
} from "@/server/capabilities/roster-previews";
import { accessOf, MutationError, type MutationContext } from "@/server/identity/mutate";
import {
  bulkDepartmentSpec,
  bulkLineManagerSpec,
  previewBulkReassignSpec,
} from "@/server/people/bulk";
import { bulkMapSpec, previewBulkMapSpec } from "@/server/people/bulk-mapping";
import {
  applyImportFixSpec,
  commitImportSpec,
  planImportCommit,
  type CommittedImport,
  type ImportCommitPlan,
} from "@/server/people/imports/batches";
import { saveMappingSpec } from "@/server/people/mapping";
import {
  loadManagerUsers,
  loadPeopleDirectory,
  type ManagerUser,
  type PeopleRow,
} from "@/server/people/people-data";
import {
  copyLastWeekSpec,
  publishRosterSpec,
  type CopyWeekResult,
} from "@/server/workforce/roster";
import {
  copyWeekRowKeys,
  loadRosterSites,
  previewCopyLastWeek,
} from "@/server/workforce/roster-data";
import { previewPublishRoster } from "@/server/workforce/roster-publish-data";
import type { PublishResult } from "@/lib/roster-publish";

import {
  followBulkLineManager,
  followBulkMap,
  followPublish,
  followSaveMapping,
} from "./card-follow";
import type { CardConfig, CardContext, CardPlan } from "./cards";
import { SHOWN_KEY } from "./shown";

/**
 * Lira's cards for slice L2.5 (docs/LIRA.md, owner decisions 1 to 3): CSV onboarding, mapping and
 * bulk people actions, roster copy and publish. Each runs the screen's own `mutate()` spec as the
 * person (cards.ts), with the screen's own follow-up notices (./card-follow.ts).
 *
 * The model names people, departments, line managers, sites and projects as the person did ("Bisi
 * Ade", "EMP-0012", "Apapa Warehouse 1 for Greenfield Foods"). The card's prepare step finds them
 * on the server, as the person, under their own row-level security, and refuses a name that isn't
 * found or that fits more than one ("Two sites are called Apapa Warehouse 1: say which client").
 * It never guesses. The ids, the selection digest the bulk screens send back, and an import's row
 * count are worked out here, never taken from the model: those keys aren't in any card's `fields`.
 */

type Raw = Record<string, unknown>;
type Ctx = Omit<MutationContext, "role"> & { role: ManagerRole };
type ReadCtx = Pick<MutationContext, "supabase" | "organisationId">;

const sha256Hex = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** JSON with object keys sorted (the same set of values always hashes the same). */
function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value !== null && typeof value === "object") {
    const entries = Object.entries(value as Raw)
      .filter(([, v]) => v !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(",")}}`;
  }
  return JSON.stringify(value ?? null);
}

const MAX_NAME = 200;

/** A list of names (people, projects): long enough for a full card of names, each checked. */
const MAX_LIST = 4000;

/**
 * A text value the model sent, trimmed, or "" when absent. Cut one past `max`, so an over-long
 * name is refused as too long, never matched as a shorter one.
 */
export function text(raw: Raw, key: string, max = MAX_NAME): string {
  const value = Object.hasOwn(raw, key) ? raw[key] : undefined;
  return typeof value === "string" ? value.trim().slice(0, max + 1) : "";
}

/** Case, spacing and width folded, to compare names the way a person reads them. */
export function key(value: string): string {
  return value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();
}

const NONE = new Set(["none", "no one", "nobody", "not set", "clear"]);

/** The model's way to clear a field: "none". */
export function isNone(value: string): boolean {
  return NONE.has(key(value));
}

/** A list the model sent as "Bisi Ade, Tunde Bakare" (an array arrives comma-joined). */
function list(value: string): string[] {
  return [
    ...new Set(
      value
        .split(/[,;\n]+/)
        .map((v) => v.trim())
        .filter(Boolean),
    ),
  ];
}

const plural = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

// ---------------------------------------------------------------------------------------------
// Finding people, departments, line managers, sites and projects by name
// ---------------------------------------------------------------------------------------------

interface SiteRef {
  id: string;
  name: string;
  clientId: string | null;
  clientName: string | null;
}

export interface PeopleIndex {
  /** Active employees the person can read. */
  people: PeopleRow[];
  /**
   * Slice 12.6: `path` is the name with what it sits under, `under` how many departments sit
   * under it.
   */
  departments: { id: string; name: string; path?: string; under?: number }[];
  managers: ManagerUser[];
  sites: SiteRef[];
  projects: { id: string; name: string; clientId: string }[];
}

const LIMIT = 5000;

/** Open sites with their clients, and open clients' projects, as the person may read them. */
async function loadPlaces(ctx: ReadCtx): Promise<Pick<PeopleIndex, "sites" | "projects">> {
  const [sites, clients, projects] = await Promise.all([
    ctx.supabase
      .from("sites")
      .select("id, name, client_id, status")
      .eq("organisation_id", ctx.organisationId)
      .limit(LIMIT),
    ctx.supabase
      .from("clients")
      .select("id, name, status")
      .eq("organisation_id", ctx.organisationId)
      .limit(LIMIT),
    ctx.supabase
      .from("projects")
      .select("id, name, client_id")
      .eq("organisation_id", ctx.organisationId)
      // Slice 8.0: internal projects have no client and are never mapped.
      .not("client_id", "is", null)
      .limit(LIMIT),
  ]);
  for (const read of [sites, clients, projects]) {
    if (read.error) throw new Error(`Could not read the mapping choices (${read.error.code})`);
  }
  const clientOf = new Map((clients.data ?? []).map((c) => [c.id, c]));
  const open = (clientId: string | null) =>
    clientId === null || clientOf.get(clientId)?.status !== "archived";
  return {
    sites: (sites.data ?? [])
      .filter((s) => s.status !== "archived" && open(s.client_id))
      .map((s) => ({
        id: s.id,
        name: s.name,
        clientId: s.client_id,
        clientName: s.client_id ? (clientOf.get(s.client_id)?.name ?? null) : null,
      })),
    projects: (projects.data ?? []).flatMap((p) =>
      p.client_id !== null && open(p.client_id)
        ? [{ id: p.id, name: p.name, clientId: p.client_id }]
        : [],
    ),
  };
}

export async function loadIndex(ctx: Ctx): Promise<PeopleIndex> {
  const [directory, managers, places] = await Promise.all([
    // The person's own packs, from the session (CR.5: a custom role's too).
    loadPeopleDirectory(ctx.supabase, ctx.organisationId, lagosToday(), {}, accessOf(ctx)),
    loadManagerUsers(ctx.supabase, ctx.organisationId),
    loadPlaces(ctx),
  ]);
  const paths = departmentPaths(directory.departments);
  return {
    people: directory.everyone.filter((p) => p.status === "active"),
    departments: directory.departments.map((d) => ({
      id: d.id,
      name: d.name,
      path: pathLabel(paths.get(d.id) ?? [d]),
      under: countUnder(directory.departments, d.id),
    })),
    managers,
    ...places,
  };
}

export function findWorker(index: PeopleIndex, value: string): PeopleRow | string {
  if (value.length > MAX_NAME) return "That name is too long.";
  const k = key(value);
  const byStaffId = index.people.filter((p) => key(p.staffId) === k);
  const byName = index.people.filter((p) => key(p.name) === k);
  // One person's staff ID that is also another person's name: never guess which was meant.
  if (byStaffId.length > 0 && byName.some((p) => !byStaffId.includes(p))) {
    return `${value} is one employee's staff ID and another employee's name. Name them another way.`;
  }
  if (byStaffId.length === 1) return byStaffId[0]!;
  if (byName.length === 1) return byName[0]!;
  if (byName.length > 1) {
    return `${byName.length} employees are called ${value}. Name them by staff ID.`;
  }
  return `No active employee called ${value} was found.`;
}

/**
 * The people a bulk card acts on: named ones, or everyone in a department (with those under it) or
 * at a site.
 */
export function selectionIds(index: PeopleIndex, raw: Raw): string[] | string {
  const named = text(raw, "people", MAX_LIST);
  const fromDepartment = text(raw, "fromDepartment");
  const fromSite = text(raw, "fromSite");
  if (!named && !fromDepartment && !fromSite) {
    return "Say who: name the employees, or a department or site whose people this is for.";
  }
  if (named && (fromDepartment || fromSite)) {
    return "Name the employees, or a department or site, not both.";
  }
  if (named) {
    if (named.length > MAX_LIST) return "That list is too long for a card. Use the People screen.";
    const ids: string[] = [];
    const names = list(named);
    if (names.length > MAX_PEOPLE) return capped(names);
    for (const one of names) {
      const found = findWorker(index, one);
      if (typeof found === "string") return found;
      ids.push(found.id);
    }
    return [...new Set(ids)];
  }
  let people = index.people;
  if (fromDepartment) {
    const department = findDepartment(index, fromDepartment);
    if (typeof department === "string") return department;
    // Slice 12.6: everyone in it and in the departments under it, as the People filter reads it.
    people = people.filter((p) => isInDepartment(p.departmentPath, department.id));
  }
  if (fromSite) {
    const site = findSite(index, fromSite, text(raw, "fromClient"));
    if (typeof site === "string") return site;
    people = people.filter((p) => p.siteIds.includes(site.id));
  }
  if (people.length === 0) return "Nobody active matches that.";
  return capped(people.map((p) => p.id));
}

/**
 * How the card shows "everyone in department" (review L1): with the departments under it, whose
 * people the card changes too. Goes into the prepared input; cards.ts takes it off again.
 */
export function shownWho(index: PeopleIndex, raw: Raw): Raw {
  const named = text(raw, "fromDepartment");
  const department = named ? findDepartment(index, named) : "";
  if (typeof department === "string") return {};
  return {
    [SHOWN_KEY]: { fromDepartment: withUnderLabel(department.name, department.under ?? 0) },
  };
}

/** People on one card at most: a card shows each of them (MAX_ROWS in cards.ts). */
const MAX_PEOPLE = 30;

/** Refuses a larger selection before any dry run reads it (security review L3). */
function capped(ids: string[]): string[] | string {
  return ids.length > MAX_PEOPLE
    ? `That is ${ids.length.toLocaleString("en-NG")} people; a card shows at most ${MAX_PEOPLE}. Make this change on the People screen, or ask for a smaller group.`
    : ids;
}

export function findDepartment(
  index: PeopleIndex,
  value: string,
): PeopleIndex["departments"][number] | string {
  const found = index.departments.filter((d) => isDepartmentNamed(d, value));
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    return `${found.length} departments are called ${value}. Rename one under People > Departments first.`;
  }
  return `No department called ${value} was found. Add it under People > Departments first.`;
}

/** A line manager: an active employee (by staff ID or name) or a manager-app user (by name). */
export function findLineManager(index: PeopleIndex, value: string): string {
  const k = key(value);
  const workers = index.people.filter((p) => key(p.staffId) === k || key(p.name) === k);
  const managers = index.managers.filter((m) => key(m.name) === k);
  if (workers.length + managers.length === 1) {
    return workers[0]
      ? encodeLineManager({ kind: "worker", id: workers[0].id })
      : encodeLineManager({ kind: "membership", id: managers[0]!.membershipId });
  }
  if (workers.length + managers.length > 1) {
    throw new MutationError(
      "invalid",
      `More than one person is called ${value}. Name the line manager by staff ID.`,
    );
  }
  throw new MutationError("invalid", `No line manager called ${value} was found.`);
}

/** "office", "head office", "our office": a client named so means one of the company's offices. */
const OFFICE_WORDS = new Set(["office", "head office", "our office", "your office", "the office"]);

function findSite(
  index: Pick<PeopleIndex, "sites">,
  site: string,
  client: string,
): SiteRef | string {
  let found = index.sites.filter((s) => key(s.name) === key(site));
  if (client) {
    // Slice HO.2: an office has no client; "Head office, office" picks the office.
    found = OFFICE_WORDS.has(key(client))
      ? found.filter((s) => s.clientId === null)
      : found.filter((s) => key(s.clientName ?? "") === key(client));
  }
  if (found.length === 1) return found[0]!;
  if (found.length > 1) {
    return `${found.length} sites are called ${site}. Say which client's site it is, or "office" for your own office.`;
  }
  return client
    ? `No open site called ${site} was found for ${client}.`
    : `No open site called ${site} was found.`;
}

function findProjects(index: PeopleIndex, names: string, site: SiteRef): string[] | string {
  if (names.length > MAX_LIST) return "That list of projects is too long for a card.";
  const ids: string[] = [];
  for (const name of list(names)) {
    const found = index.projects.filter(
      (p) => p.clientId === site.clientId && key(p.name) === key(name),
    );
    if (found.length !== 1) {
      return `No project called ${name} was found for ${site.clientName ?? "that site"}.`;
    }
    ids.push(found[0]!.id);
  }
  return [...new Set(ids)];
}

// ---------------------------------------------------------------------------------------------
// People: bulk department, bulk line manager, bulk mapping, one person's mapping
// ---------------------------------------------------------------------------------------------

/** Who a bulk card is for, as the model may say it. */
export const WHO = {
  people: z
    .string()
    .optional()
    .describe(
      "The employees, by name or staff ID, comma-separated. Or use fromDepartment or fromSite.",
    ),
  fromDepartment: z
    .string()
    .optional()
    .describe("Everyone active in this department and any under it."),
  fromSite: z.string().optional().describe("Everyone active mapped to this site."),
  fromClient: z
    .string()
    .optional()
    .describe("The client of fromSite, when two clients have a site with that name."),
};

/** The labels of the rows a bulk card adds for how people were chosen. */
export const WHO_FIELDS = {
  people: null,
  fromDepartment: "Everyone in department",
  fromSite: "Everyone at site",
  fromClient: "Site's client",
} as const;

const PEOPLE_PAGES = [{ path: "/app/people", type: "layout" }] as const;
const PEOPLE_LINK = { href: "/app/people", label: "Open People" };

/** Refuses a bulk change some of whose people can't be changed: the screen shows why. */
function blockedRefusal(blocked: number): string {
  return `${blocked.toLocaleString("en-NG")} of these people can't be changed. Open People to see why.`;
}

async function prepareBulkDepartment(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const ids = selectionIds(index, raw);
  if (typeof ids === "string") return ids;
  const department = findDepartment(index, text(raw, "department"));
  if (typeof department === "string") return department;
  const selection = { kind: "ids" as const, ids };
  const preview = await previewBulkReassignSpec.run({
    ...ctx,
    data: { selection, departmentId: department.id, change: "department" },
  } as never);
  const blocked = preview.people.filter((p) => p.refusal).length + preview.notFound;
  if (blocked > 0) return blockedRefusal(blocked);
  return {
    selection,
    departmentId: department.id,
    expectedDigest: preview.selection.digest,
    ...shownWho(index, raw),
  };
}

async function prepareBulkLineManager(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const ids = selectionIds(index, raw);
  if (typeof ids === "string") return ids;
  const lineManager = findLineManager(index, text(raw, "lineManager"));
  const selection = { kind: "ids" as const, ids };
  const preview = await previewBulkReassignSpec.run({
    ...ctx,
    data: { selection, lineManager, change: "line_manager" },
  } as never);
  const blocked = preview.people.filter((p) => p.refusal).length + preview.notFound;
  if (blocked > 0) return blockedRefusal(blocked);
  return {
    selection,
    lineManager,
    expectedDigest: preview.selection.digest,
    ...shownWho(index, raw),
  };
}

/** Slice 12.0: while Projects or Clients and billing is off, projects are neither offered nor changed. */
const PROJECTS_KEPT =
  "Projects can't be chosen while Projects or Clients and billing is switched off for the company. The projects people are on stay as they are.";

function projectsKept(ctx: Ctx): boolean {
  const access = accessOf(ctx);
  return projectsOff(access) || billingOff(access);
}

async function prepareBulkMap(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const ids = selectionIds(index, raw);
  if (typeof ids === "string") return ids;
  const site = findSite(index, text(raw, "site"), text(raw, "client"));
  if (typeof site === "string") return site;
  const names = text(raw, "projects", MAX_LIST);
  if (names && projectsKept(ctx)) return PROJECTS_KEPT;
  const projectIds = names ? findProjects(index, names, site) : [];
  if (typeof projectIds === "string") return projectIds;
  const mode = text(raw, "mode") === "add" ? "add" : "replace";
  const preview = await previewBulkMapSpec.run({
    ...ctx,
    data: { selection: { kind: "ids", ids }, siteId: site.id, projectIds, mode },
  } as never);
  const refused = preview.rows.filter((r) => r.refusal).length;
  if (refused > 0) return blockedRefusal(refused);
  if (!preview.rows.some((r) => r.changed)) {
    return preview.rows.length === 1
      ? "This person is already mapped this way."
      : "They are all already mapped this way.";
  }
  const { selection } = preview;
  return {
    workerIds: selection.ids,
    actIds: selection.act,
    expectedDigest: selection.digest,
    siteId: site.id,
    projectIds,
    mode,
    ...shownWho(index, raw),
  };
}

/**
 * One person's mapping: the fields the model doesn't mention stay as they are ("none" clears
 * one), as the mapping panel sends every field. A new site without projects clears the old
 * site's projects (they belong to its client); the card shows it.
 */
async function prepareSaveMapping(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const index = await loadIndex(ctx);
  const person = findWorker(index, text(raw, "person"));
  if (typeof person === "string") return person;
  const given = (field: string) => text(raw, field) !== "";

  let departmentId = person.departmentId;
  if (given("department")) {
    const value = text(raw, "department");
    if (isNone(value)) departmentId = null;
    else {
      const found = findDepartment(index, value);
      if (typeof found === "string") return found;
      departmentId = found.id;
    }
  }

  let lineManager = person.lineManager;
  if (given("lineManager")) {
    const value = text(raw, "lineManager");
    lineManager = isNone(value) ? "" : findLineManager(index, value);
    if (lineManager === `w:${person.id}`) return "An employee can't be their own line manager.";
  }

  let site: SiteRef | null = null;
  let siteChanged = false;
  if (given("site")) {
    const value = text(raw, "site");
    if (!isNone(value)) {
      const found = findSite(index, value, text(raw, "client"));
      if (typeof found === "string") return found;
      site = found;
    }
    siteChanged = (site?.id ?? null) !== (person.siteIds[0] ?? null) || person.siteIds.length > 1;
  } else {
    if (person.siteIds.length > 1) {
      return `${person.name} is at more than one site. Make this change on the People screen.`;
    }
    const current = person.siteIds[0];
    site = current ? (index.sites.find((s) => s.id === current) ?? null) : null;
    if (current && !site) {
      return `${person.name}'s site is archived. Make this change on the People screen.`;
    }
  }

  const kept = projectsKept(ctx);
  if (given("projects") && kept) return PROJECTS_KEPT;
  // Slice 12.0: with a part off only a move to an office (no client) ends the person's projects.
  const endsProjects = siteChanged && (!kept || (site !== null && !site.clientId));
  let projectIds: string[] = endsProjects ? [] : [...person.projectIds];
  if (given("projects")) {
    const value = text(raw, "projects", MAX_LIST);
    if (isNone(value)) projectIds = [];
    else if (!site) return "Choose a site for the projects first.";
    else {
      const found = findProjects(index, value, site);
      if (typeof found === "string") return found;
      projectIds = found;
    }
  }

  const lm = decodeLineManager(lineManager);
  const out: Raw = { workerId: person.id, projectIds };
  if (departmentId) out.departmentId = departmentId;
  if (lm.lineManagerWorkerId) out.lineManagerWorkerId = lm.lineManagerWorkerId;
  if (lm.lineManagerMembershipId) out.lineManagerMembershipId = lm.lineManagerMembershipId;
  if (site) out.siteId = site.id;
  return out;
}

/**
 * What one person's mapping card was made from (security review M3): their department, line
 * manager, sites and projects now. Confirm works it out again and refuses if any changed, so
 * the fields the card kept as they were aren't written over a newer change.
 */
async function mappingPin(
  ctx: ReadCtx & { role?: ManagerRole; access?: Access },
  data: { workerId: string },
) {
  const directory = await loadPeopleDirectory(
    ctx.supabase,
    ctx.organisationId,
    lagosToday(),
    {},
    // The session's access when the card's context carries it (CR.5), as before otherwise.
    ctx.access ?? accessFromRole(ctx.role ?? "owner"),
  );
  const person = directory.everyone.find((p) => p.id === data.workerId);
  return sha256Hex(
    stableJson(
      person
        ? {
            status: person.status,
            departmentId: person.departmentId,
            lineManager: person.lineManager,
            siteIds: [...person.siteIds].sort(),
            projectIds: [...person.projectIds].sort(),
          }
        : null,
    ),
  );
}

const changedCount = (result: unknown) => {
  const value = typeof result === "object" && result !== null ? (result as Raw).changed : undefined;
  return typeof value === "number" ? value : 0;
};

const PEOPLE_CARDS: Readonly<Record<string, CardConfig>> = {
  "people.bulk_set_department": {
    spec: bulkDepartmentSpec,
    title: "Move people to a department",
    toolInput: z.object({
      ...WHO,
      department: z.string().describe("The department to move them into, by name."),
    }),
    fields: { ...WHO_FIELDS, department: null },
    prepare: prepareBulkDepartment,
    done: (result) => ({
      message: `Department changed for ${plural(changedCount(result), "person", "people")}.`,
      link: PEOPLE_LINK,
    }),
    revalidate: PEOPLE_PAGES,
  },
  "people.bulk_set_line_manager": {
    spec: bulkLineManagerSpec,
    title: "Set a line manager",
    toolInput: z.object({
      ...WHO,
      lineManager: z
        .string()
        .describe("The new line manager: an employee's name or staff ID, or a manager's name."),
    }),
    fields: { ...WHO_FIELDS, lineManager: null },
    prepare: prepareBulkLineManager,
    follow: followBulkLineManager,
    done: (result) => ({
      message: `Line manager changed for ${plural(changedCount(result), "person", "people")}.`,
      link: PEOPLE_LINK,
    }),
    revalidate: PEOPLE_PAGES,
  },
  "people.bulk_map": {
    spec: bulkMapSpec,
    title: "Map people to a site",
    toolInput: z.object({
      ...WHO,
      site: z.string().describe("The site to map them to, by name."),
      client: z
        .string()
        .optional()
        .describe("The site's client, when two clients have a site with that name."),
      projects: z.string().optional().describe("Projects of the site's client, comma-separated."),
      mode: z
        .enum(["replace", "add"])
        .optional()
        .describe(
          "replace (the default): only this site and these projects. add: keep current projects.",
        ),
    }),
    fields: { ...WHO_FIELDS, site: null, client: null, projects: null, mode: null },
    prepare: prepareBulkMap,
    // The preview names the site only: the row adds its client.
    context: siteContext,
    follow: followBulkMap,
    done: (result) => ({
      message: `Mapping saved for ${plural(changedCount(result), "person", "people")}.`,
      link: PEOPLE_LINK,
    }),
    revalidate: PEOPLE_PAGES,
  },
  "people.save_mapping": {
    spec: saveMappingSpec,
    title: "Change an employee's mapping",
    toolInput: z.object({
      person: z.string().describe("The employee, by name or staff ID."),
      department: z.string().optional().describe('New department by name, or "none".'),
      lineManager: z
        .string()
        .optional()
        .describe(
          "New line manager: an employee's name or staff ID, a manager's name, or \"none\".",
        ),
      site: z.string().optional().describe('New site by name, or "none".'),
      client: z
        .string()
        .optional()
        .describe("The site's client, when two clients have a site with that name."),
      projects: z
        .string()
        .optional()
        .describe('Projects of the site\'s client, comma-separated, or "none".'),
    }),
    fields: {
      person: null,
      department: null,
      lineManager: null,
      site: null,
      client: null,
      projects: null,
    },
    prepare: prepareSaveMapping,
    pin: mappingPin,
    pinMessage: "This employee's mapping changed since the card was made. Ask Lira again.",
    follow: followSaveMapping,
    done: (result) => {
      const saved = result as {
        changed?: boolean;
        assignmentsChanged?: boolean;
        effectiveFrom?: string;
      };
      return {
        message: !saved.changed
          ? "No changes to save."
          : saved.assignmentsChanged && saved.effectiveFrom
            ? `Saved. Site and project changes apply from ${formatDate(saved.effectiveFrom)}.`
            : "Saved.",
        link: PEOPLE_LINK,
      };
    },
    revalidate: PEOPLE_PAGES,
  },
};

// ---------------------------------------------------------------------------------------------
// CSV onboarding: one fix, then the import
// ---------------------------------------------------------------------------------------------

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IMPORT_PAGES = [
  { path: "/app/people/import" },
  { path: "/app/setup/employees" },
  { path: "/app/people", type: "layout" },
] as const;

function importLink(batchId: unknown) {
  return typeof batchId === "string" && UUID.test(batchId)
    ? { href: importReviewHref("/app/people/import", batchId), label: "Open the import" }
    : { href: "/app/people/import", label: "Open the import" };
}

/** The file's name, for the person only: never in the card's sentence (which the model reads). */
async function fileContext(ctx: ReadCtx, data: { batchId: string }): Promise<CardContext> {
  const { data: batch } = await ctx.supabase
    .from("import_batches")
    .select("file_name")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.batchId)
    .maybeSingle();
  return { rows: batch ? [{ label: "File", after: batch.file_name }] : [] };
}

/** The row's one suggested fix, from the stored check; the model can't send a fix's label. */
async function prepareImportFix(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const batchId = text(raw, "batchId");
  const rowNumber = Number(text(raw, "rowNumber"));
  if (!UUID.test(batchId)) return "That import wasn't found. Attach the file again.";
  if (!Number.isInteger(rowNumber) || rowNumber < 2) return "Say which row to fix.";
  const choice = await chooseImportFix(ctx, batchId, rowNumber, text(raw, "column") || undefined);
  if (typeof choice === "string") return choice;
  return { batchId, rowNumber: String(rowNumber), fixLabel: choice.fixLabel };
}

/**
 * The import's count, from the fresh check commit runs (the plan below), never from the model.
 * Here it only has to satisfy the schema; Confirm imports with the plan's own count.
 */
async function prepareImportCommit(_ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const batchId = text(raw, "batchId");
  if (!UUID.test(batchId)) return "That import wasn't found. Attach the file again.";
  return { batchId, expected: "0" };
}

/** One fresh check gives the card's figures, its pin and, at Confirm, the count imported. */
const IMPORT_PLAN: CardPlan<ImportCommitPlan> = {
  make: (ctx, data: { batchId: string }) =>
    planImportCommit(ctx.supabase, ctx.organisationId, data.batchId),
  preview: async (_ctx, _data, plan) => describeImportCommit(plan),
  pin: (plan) => plan.pin,
  write: (ctx, plan) =>
    commitImportSpec.run({
      ...ctx,
      data: { batchId: plan.batchId, expected: plan.importable, pin: plan.pin },
    } as never),
};

const IMPORT_CARDS: Readonly<Record<string, CardConfig>> = {
  "imports.apply_fix": {
    spec: applyImportFixSpec,
    title: "Fix a row in the employee file",
    toolInput: z.object({
      batchId: z.string().describe("The attached file's import id."),
      rowNumber: z.number().int().describe("The row to fix, as the review lists it."),
      column: z.string().optional().describe("The column, when the row has more than one fix."),
    }),
    fields: { batchId: null, rowNumber: null, column: null },
    refuse: {
      fixLabel: "Lira uses the row's own suggested fix. Ask again with the row number only.",
    },
    prepare: prepareImportFix,
    context: fileContext,
    done: (result, input) => {
      const row =
        typeof result === "object" && result !== null ? (result as Raw).rowNumber : undefined;
      return {
        message: `Row ${String(row ?? input.rowNumber)} fixed and the file checked again. Nothing is imported yet.`,
        link: importLink(input.batchId),
      };
    },
    revalidate: IMPORT_PAGES,
  },
  "imports.commit": {
    spec: commitImportSpec,
    title: "Import employees",
    toolInput: z.object({ batchId: z.string().describe("The attached file's import id.") }),
    fields: { batchId: null },
    refuse: {
      expected: "Lira counts the rows from a fresh check itself. Ask again without a count.",
    },
    prepare: prepareImportCommit,
    plan: IMPORT_PLAN,
    pinMessage: "The file's rows changed since the card was made. Ask Lira again.",
    look: (data: { batchId: string }) => ({
      ...importLink(data.batchId),
      label: "Review the rows first",
    }),
    done: (result, input) => {
      const r = result as CommittedImport;
      if (r.status === "changed") {
        return {
          message: `The file changed since the card was made: ${r.importable} rows are ready now. Ask Lira again.`,
          link: importLink(input.batchId),
        };
      }
      const imported =
        r.created === 0
          ? "These employees are already imported."
          : `${plural(r.created, "employee", "employees")} imported.`;
      const bank =
        r.bankDetailsSaved > 0
          ? ` Bank details for ${r.bankDetailsSaved} were saved without a second approver.`
          : " Any bank details wait for a second approver in Bank-detail approvals.";
      return {
        message: `${imported}${r.created > 0 ? bank : ""}`,
        link: importLink(input.batchId),
      };
    },
    revalidate: IMPORT_PAGES,
  },
};

// ---------------------------------------------------------------------------------------------
// Roster: copy last week, publish
// ---------------------------------------------------------------------------------------------

/**
 * Which site, with its client: two clients can each have an "Apapa Warehouse 1". One of the
 * company's offices reads "Head office · Your office" (slice HO.2).
 */
async function siteContext(ctx: ReadCtx, data: { siteId: string }): Promise<CardContext> {
  const { data: site, error } = await ctx.supabase
    .from("sites")
    .select("name, client_id")
    .eq("organisation_id", ctx.organisationId)
    .eq("id", data.siteId)
    .maybeSingle();
  if (error || !site) throw new MutationError("invalid", "That site wasn't found.");
  let client: string | null = null;
  if (site.client_id) {
    const { data: row } = await ctx.supabase
      .from("clients")
      .select("name")
      .eq("organisation_id", ctx.organisationId)
      .eq("id", site.client_id)
      .maybeSingle();
    client = row?.name ?? null;
  }
  const office = !site.client_id;
  return {
    rows: [
      {
        label: "Site",
        after: office
          ? `${site.name} · Your office`
          : client
            ? `${site.name} · ${client}`
            : site.name,
      },
    ],
    note: office ? `Site: ${site.name} (your office, never billed).` : `Site: ${site.name}.`,
  };
}

function rosterLink(data: Raw) {
  const site = typeof data.siteId === "string" && UUID.test(data.siteId) ? data.siteId : "";
  const week =
    typeof data.weekStart === "string" && /^\d{4}-\d{2}-\d{2}$/.test(data.weekStart)
      ? data.weekStart
      : "";
  const params = new URLSearchParams();
  if (site) params.set("site", site);
  if (week) params.set("week", week);
  const query = params.toString();
  return { href: query ? `/app/roster?${query}` : "/app/roster", label: "Open the roster" };
}

/** The site and week a roster card is for, as the person said them (security review L1). */
const ROSTER_INPUT = z.object({
  site: z.string().describe("The site, by name."),
  client: z
    .string()
    .optional()
    .describe("The site's client, when two clients have a site with that name."),
  weekStart: z.string().describe("The Monday the week starts, YYYY-MM-DD."),
});

/**
 * The site found on the server, as the person: no site id comes from the model. Only a site the
 * person rosters (slice HO.2: HR and line managers roster offices only; the database checks again).
 */
async function prepareRoster(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const site = await resolveRosterSite(ctx, text(raw, "site"), text(raw, "client"));
  return typeof site === "string" ? site : { siteId: site.id, weekStart: text(raw, "weekStart") };
}

/**
 * A site the person rosters, found by its name (and client, or "office") as the person said it:
 * the screen's own scope (public.roster_manageable_sites, slice HO.2). A site they can see but
 * don't roster says whom to ask. Also used by decision 28's fill-gaps card.
 */
export async function resolveRosterSite(
  ctx: ReadCtx,
  siteName: string,
  clientName: string,
): Promise<{ id: string } | string> {
  const [places, manageable] = await Promise.all([
    loadPlaces(ctx),
    loadRosterSites(ctx.supabase, ctx.organisationId),
  ]);
  const ids = new Set(manageable.map((s) => s.id));
  const site = findSite(
    { sites: places.sites.filter((s) => ids.has(s.id)) },
    siteName.trim().slice(0, MAX_NAME + 1),
    clientName.trim().slice(0, MAX_NAME + 1),
  );
  if (typeof site !== "string") return { id: site.id };
  const anywhere = findSite(places, siteName, clientName);
  return typeof anywhere === "string"
    ? site
    : `You don't roster ${anywhere.name}. ${
        anywhere.clientId ? "Ask your operations manager." : "Ask HR."
      }`;
}

type CopyPlan = CopyWeekResult & { rowKeys: string[] };

const COPY_PLAN: CardPlan<CopyPlan> = {
  make: async (ctx, data: { siteId: string; weekStart: string }) => {
    const [preview, rowKeys] = await Promise.all([
      previewCopyLastWeek(ctx.supabase, ctx.organisationId, data.siteId, data.weekStart),
      copyWeekRowKeys(ctx.supabase, ctx.organisationId, data.siteId, data.weekStart),
    ]);
    return { ...preview, rowKeys };
  },
  preview: async (_ctx, data: { weekStart: string }, plan) => {
    const described = describeCopyPreview(plan);
    if (plan.copied === 0) {
      return {
        summary:
          plan.source === 0
            ? described.summary
            : `Nothing new can be copied into the week of ${formatDate(data.weekStart)}: last week's assignments are already on the roster or can't be copied. Open the roster to see why.`,
        changes:
          plan.outsideTeam > 0
            ? [{ label: "Outside your team", after: `${outsideTeamText(plan.outsideTeam)}.` }]
            : [],
      };
    }
    return {
      summary: `${described.summary} Nothing is published yet.`,
      changes: [
        { label: "Week of", after: formatDate(data.weekStart) },
        { label: "Assignments copied", after: String(plan.copied) },
        ...described.changes,
      ],
    };
  },
  pin: (plan) =>
    sha256Hex(
      stableJson({
        source: plan.source,
        copied: plan.copied,
        already: plan.already,
        skipped: plan.skipped,
        outsideTeam: plan.outsideTeam,
        // Which rows, not only how many (money review L4, security review L6).
        rowKeys: plan.rowKeys,
      }),
    ),
  write: (ctx) => copyLastWeekSpec.run(ctx as never),
};

const PUBLISH_PLAN: CardPlan<PublishResult> = {
  make: (ctx, data: { siteId: string; weekStart: string }) =>
    previewPublishRoster(ctx.supabase, ctx.organisationId, data.siteId, data.weekStart),
  preview: async (_ctx, data: { weekStart: string }, plan) => {
    const described = describePublishPreview(plan);
    if (plan.nothingChanged) return { summary: described.summary, changes: [] };
    return {
      summary: described.summary,
      changes: [
        { label: "Week of", after: formatDate(data.weekStart) },
        {
          label: "How they are told",
          after:
            "In the worker app, and by email where they have one (within the daily email limit)",
        },
        ...described.changes,
      ],
    };
  },
  pin: (plan) =>
    sha256Hex(
      stableJson({
        version: plan.version,
        previousVersion: plan.previousVersion,
        assigned: plan.assigned,
        open: plan.open,
        counts: plan.counts,
        affected: plan.affected,
      }),
    ),
  write: (ctx) => publishRosterSpec.run(ctx as never),
};

const ROSTER_PAGES = [{ path: "/app/roster", type: "layout" }] as const;

const ROSTER_CARDS: Readonly<Record<string, CardConfig>> = {
  "roster.copy_last_week": {
    spec: copyLastWeekSpec,
    title: "Copy last week's roster",
    toolInput: ROSTER_INPUT,
    fields: { site: null, client: null, weekStart: null },
    prepare: prepareRoster,
    plan: COPY_PLAN,
    pinMessage: "The roster changed since the card was made. Ask Lira again.",
    context: siteContext,
    done: (result, input) => {
      const copied =
        typeof result === "object" && result !== null ? (result as Raw).copied : undefined;
      const n = typeof copied === "number" ? copied : 0;
      return {
        message: `${plural(n, "assignment", "assignments")} copied. Nothing is published yet.`,
        link: rosterLink(input),
      };
    },
    revalidate: ROSTER_PAGES,
  },
  "roster.publish": {
    spec: publishRosterSpec,
    title: "Publish the roster",
    toolInput: ROSTER_INPUT,
    fields: { site: null, client: null, weekStart: null },
    prepare: prepareRoster,
    plan: PUBLISH_PLAN,
    pinMessage: "The roster changed since the card was made. Ask Lira again.",
    context: siteContext,
    follow: followPublish,
    done: (result, input) => {
      const version =
        typeof result === "object" && result !== null ? (result as Raw).version : undefined;
      return { message: `Published version ${String(version ?? "")}.`, link: rosterLink(input) };
    },
    revalidate: ROSTER_PAGES,
  },
};

/** The L2.5 cards, added to LIRA_CARDS (cards.ts). */
export const ONBOARDING_CARDS: Readonly<Record<string, CardConfig>> = {
  ...IMPORT_CARDS,
  ...PEOPLE_CARDS,
  ...ROSTER_CARDS,
};
