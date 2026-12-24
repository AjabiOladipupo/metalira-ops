/**
 * The company's own fields about its people (slice 2.5, docs/PHASE_12_WAVE_2.md). Browser-safe.
 *
 * Information only: nothing in pay, tax, leave, rotas or access reads them. What a value or a name
 * may hold is decided by the database alone (private.person_field_parse, person_field_name_ok), so a
 * form, a file and the people import can't differ.
 */

export const OWN_FIELD_KINDS = ["text", "number", "date", "yes_no", "choice"] as const;
export type OwnFieldKind = (typeof OWN_FIELD_KINDS)[number];

export const OWN_FIELD_KIND_LABELS: Record<OwnFieldKind, string> = {
  text: "Short text",
  number: "Number",
  date: "Date",
  yes_no: "Yes or no",
  choice: "Choose from a list",
};

/** `open`: managers who may see the person, and the person. `hr`: owner, super admin and HR. */
export const OWN_FIELD_VISIBILITIES = ["open", "hr"] as const;
export type OwnFieldVisibility = (typeof OWN_FIELD_VISIBILITIES)[number];

export const OWN_FIELD_VISIBILITY_LABELS: Record<OwnFieldVisibility, string> = {
  open: "Managers, and the person",
  hr: "HR only",
};

export const OWN_FIELD_LIMIT = 30;
export const OWN_FIELD_FILTER_LIMIT = 5;

export interface OwnField {
  id: string;
  name: string;
  kind: OwnFieldKind;
  choices: string[];
  visibility: OwnFieldVisibility;
  isFilter: boolean;
  archived: boolean;
}

/** What people's fields say now, as the caller may read them: person, then field, then the value. */
export type OwnFieldAnswers = Readonly<Record<string, Readonly<Record<string, string>>>>;

/**
 * One header for one field, as the database compares names (private.person_field_key): "Uniform
 * size", "uniform-size" and "UNIFORM_SIZE" are the same column.
 */
export function ownFieldKey(name: string): string {
  return name
    .replace(/^\uFEFF/, "")
    .normalize("NFKC")
    .trim()
    .toLowerCase()
    .replace(/[\s_-]+/g, "_");
}

/** Which of the company's fields each header cell is; the rest are null. */
export function ownFieldColumns<F extends Pick<OwnField, "id" | "name">>(
  header: readonly string[],
  fields: readonly F[],
): (F | null)[] {
  const byKey = new Map(fields.map((f) => [ownFieldKey(f.name), f]));
  return header.map((cell) => byKey.get(ownFieldKey(cell)) ?? null);
}

/** A cell as typed: our own exports put `'` before a value Excel would run as a formula. */
export function ownFieldCell(raw: string): string {
  return raw.trim().replace(/^'(?=\s*[=+\-@])/, "");
}

/** A stored value as people read it: dates and numbers written out, the rest as it is. */
export function ownFieldText(kind: OwnFieldKind, value: string): string {
  if (kind === "date") {
    const [year, month, day] = value.split("-").map(Number);
    if (!year || !month || !day) return value;
    return new Intl.DateTimeFormat("en-GB", {
      day: "numeric",
      month: "short",
      year: "numeric",
      timeZone: "UTC",
    }).format(new Date(Date.UTC(year, month - 1, day)));
  }
  if (kind === "number") {
    const [whole = "", part] = value.split(".");
    const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ",");
    return part ? `${grouped}.${part}` : grouped;
  }
  return value;
}

/**
 * Names the staff file already uses, so a field with one would be two columns with one header: the
 * import template's columns and their other spellings, and the People export's.
 */
export const TAKEN_HEADERS: ReadonlySet<string> = new Set([
  "employee_id",
  "staff_id",
  "first_name",
  "last_name",
  "name",
  "phone",
  "email",
  "job_title",
  "department",
  "employment_type",
  "start_date",
  "end_date",
  "line_manager",
  "line_manager_employee_id",
  "line_manager_staff_id",
  "line_manager_id",
  "client_company",
  "client",
  "project",
  "site",
  "shift_pattern",
  "pay_type",
  "basic_monthly",
  "housing_monthly",
  "transport_monthly",
  "other_allowances_monthly",
  "daily_rate",
  "tin",
  "tax_state",
  "pfa_name",
  "nhf_opt_in",
  "annual_rent_declared",
  "next_of_kin_name",
  "next_of_kin_phone",
  "staff_category",
  "category",
  "status",
]);

export const TAKEN_HEADER_MESSAGE =
  "The app already keeps that detail, and a staff file uses that name. Choose another.";

/** A person on the org chart, or a manager who isn't on the employee list (`m:`). */
export interface ChartNode {
  id: string;
  name: string;
  title: string | null;
  department: string | null;
  parent: string | null;
}

export interface OrgChart {
  /** `team`: a line manager's own people, themselves, and by name the people above them. */
  scope: "all" | "team";
  me: string | null;
  nodes: ChartNode[];
}

export interface ChartTree {
  /** People at the top who have someone under them, by name. */
  roots: ChartNode[];
  /** People with no line manager and nobody under them: gaps to fix. */
  unplaced: ChartNode[];
  children: ReadonlyMap<string, readonly ChartNode[]>;
  /** Everyone under a person, at any level. */
  under: ReadonlyMap<string, number>;
  /** The person above each one, after loops are cut. */
  parentOf: ReadonlyMap<string, string>;
}

const byName = (a: ChartNode, b: ChartNode) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || (a.id < b.id ? -1 : 1);

/**
 * The branches of an org chart. A parent who isn't in the list counts as none. A loop (possible when
 * a manager off the employee list is later linked to a record under them) is cut at its first person
 * by name, so everyone is always shown once.
 */
export function chartTree(nodes: readonly ChartNode[]): ChartTree {
  const byId = new Map(nodes.map((n) => [n.id, n]));
  const sorted = [...nodes].sort(byName);
  const parentOf = new Map<string, string>();
  for (const n of sorted) {
    if (n.parent && n.parent !== n.id && byId.has(n.parent)) parentOf.set(n.id, n.parent);
  }
  const settled = new Set<string>();
  for (const n of sorted) {
    const path = new Set<string>();
    let at: string | undefined = n.id;
    while (at !== undefined && !settled.has(at)) {
      if (path.has(at)) {
        // `at` is on a loop. Cut it at the loop's first person by name.
        const loop: ChartNode[] = [];
        let step: string = at;
        do {
          loop.push(byId.get(step)!);
          step = parentOf.get(step)!;
        } while (step !== at);
        parentOf.delete(loop.sort(byName)[0]!.id);
        break;
      }
      path.add(at);
      at = parentOf.get(at);
    }
    for (const id of path) settled.add(id);
  }
  const children = new Map<string, ChartNode[]>();
  for (const n of sorted) {
    const parent = parentOf.get(n.id);
    if (!parent) continue;
    const list = children.get(parent);
    if (list) list.push(n);
    else children.set(parent, [n]);
  }
  const top = sorted.filter((n) => !parentOf.has(n.id));
  // Counted from the bottom up without recursion, so depth never matters.
  const under = new Map<string, number>();
  const order: string[] = [];
  const queue = top.map((n) => n.id);
  while (queue.length > 0) {
    const id = queue.pop()!;
    order.push(id);
    for (const c of children.get(id) ?? []) queue.push(c.id);
  }
  for (const id of order.reverse()) {
    under.set(
      id,
      (children.get(id) ?? []).reduce((sum, c) => sum + 1 + (under.get(c.id) ?? 0), 0),
    );
  }
  return {
    roots: top.filter((n) => children.has(n.id)),
    unplaced: top.filter((n) => !children.has(n.id)),
    children,
    under,
    parentOf,
  };
}

/** A drawn chart starts with at most this many people on it, whatever the company's size. */
export const CHART_START = 60;

/**
 * The teams a drawn chart opens with: the people at the top, then the level under them while it stays
 * readable, so two or three levels show. The rest are not drawn until somebody opens them.
 */
export function chartStart(tree: Pick<ChartTree, "roots" | "children">): string[] {
  const open: string[] = [];
  let shown = tree.roots.length;
  const openWhileItFits = (level: readonly ChartNode[]) => {
    for (const n of level) {
      const team = tree.children.get(n.id)?.length ?? 0;
      // The first team always opens: a chart of one box says nothing.
      if (team === 0 || (open.length > 0 && shown + team > CHART_START)) continue;
      open.push(n.id);
      shown += team;
    }
  };
  openWhileItFits(tree.roots);
  openWhileItFits(open.flatMap((id) => tree.children.get(id) ?? []));
  return open;
}

/** People side by side in one row of a drawn team. */
export const CHART_ROW = 5;

/**
 * A team wider than a row, in rows under its manager. Somebody whose own team is open gets a row to
 * themselves, so it has room underneath.
 */
export function chartRows<N extends { id: string }>(
  team: readonly N[],
  isOpen: (id: string) => boolean,
): N[][] {
  const rows: N[][] = [];
  let row: N[] = [];
  const end = () => {
    if (row.length > 0) rows.push(row);
    row = [];
  };
  for (const n of team) {
    if (isOpen(n.id)) {
      end();
      rows.push([n]);
      continue;
    }
    row.push(n);
    if (row.length === CHART_ROW) end();
  }
  end();
  return rows;
}

/** The ids to open so a person can be seen: everyone above them. */
export function chartPath(tree: Pick<ChartTree, "parentOf">, id: string): string[] {
  const path: string[] = [];
  let at = tree.parentOf.get(id);
  while (at !== undefined) {
    path.push(at);
    at = tree.parentOf.get(at);
  }
  return path;
}
