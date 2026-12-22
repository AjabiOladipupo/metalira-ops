/**
 * Department levels (slice 12.6, docs/PHASE_12.md "12.6"): pure, browser-safe helpers for
 * departments that sit under one another (Operations > Warehouse > Dispatch).
 *
 * The rules (same company, no loops, 3 levels at most) are enforced by the database for every
 * writer (`private.departments_check_levels`); here they only decide what the screens offer.
 * Names stay unique in a company, so a department is still found by its own name alone.
 */

/** Levels at most, the top one included. The database refuses a fourth (MLDL2). */
export const MAX_DEPARTMENT_LEVELS = 3;

/** Between the names of a path. A department's name can never hold ">" (`departments_name_text`). */
export const DEPARTMENT_PATH_SEPARATOR = " > ";

export interface DepartmentRef {
  id: string;
  name: string;
}

export interface DepartmentNode extends DepartmentRef {
  /** The department it sits under, or null at the top. */
  parentId: string | null;
}

const byName = (a: DepartmentRef, b: DepartmentRef) =>
  a.name.localeCompare(b.name, "en", { sensitivity: "base" }) || a.id.localeCompare(b.id);

/**
 * Each department's path, from the top one down to itself. A parent that isn't in the list is
 * left out, and a loop (which the database refuses) stops rather than running for ever.
 */
export function departmentPaths(
  departments: readonly DepartmentNode[],
): Map<string, DepartmentRef[]> {
  const byId = new Map(departments.map((d) => [d.id, d]));
  const paths = new Map<string, DepartmentRef[]>();
  for (const department of departments) {
    const path: DepartmentRef[] = [];
    const seen = new Set<string>();
    let at: DepartmentNode | undefined = department;
    while (at && !seen.has(at.id)) {
      seen.add(at.id);
      path.unshift({ id: at.id, name: at.name });
      at = at.parentId ? byId.get(at.parentId) : undefined;
    }
    paths.set(department.id, path);
  }
  return paths;
}

/** "Operations > Warehouse > Dispatch". A department with nothing above it is just its name. */
export function pathLabel(path: readonly DepartmentRef[]): string {
  return path.map((d) => d.name).join(DEPARTMENT_PATH_SEPARATOR);
}

/** What a department sits under ("Operations > Warehouse"), or null at the top. */
export function parentLabel(path: readonly DepartmentRef[]): string | null {
  return path.length > 1 ? pathLabel(path.slice(0, -1)) : null;
}

/** Is this person in the department, or in one under it? `path` is their own department's path. */
export function isInDepartment(path: readonly DepartmentRef[], departmentId: string): boolean {
  return path.some((d) => d.id === departmentId);
}

/** How many departments sit under this one, at any level. */
export function countUnder(departments: readonly DepartmentNode[], id: string): number {
  let count = 0;
  for (const path of departmentPaths(departments).values()) {
    if (path.at(-1)?.id !== id && isInDepartment(path, id)) count += 1;
  }
  return count;
}

/** "Operations and 2 departments under it", so nobody reads the name as that department alone. */
export function withUnderLabel(name: string, under: number): string {
  if (under === 0) return name;
  return `${name} and ${under} ${under === 1 ? "department" : "departments"} under it`;
}

const typed = (value: string) =>
  value
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s*>\s*/g, ">")
    .replace(/\s+/g, " ")
    .trim();

/**
 * Is this the department a person named, by its own name ("Warehouse") or with what it sits under
 * ("Operations > Warehouse")? Case, spacing and width are ignored.
 */
export function isDepartmentNamed(
  department: { name: string; path?: string },
  value: string,
): boolean {
  const wanted = typed(value);
  return (
    typed(department.name) === wanted ||
    (department.path !== undefined && typed(department.path) === wanted)
  );
}

/** Departments as a tree reads: each one followed by those under it, by name at every level. */
export function inTreeOrder<T extends DepartmentNode>(departments: readonly T[]): T[] {
  const ids = new Set(departments.map((d) => d.id));
  const under = new Map<string | null, T[]>();
  for (const d of departments) {
    const parent = d.parentId && ids.has(d.parentId) ? d.parentId : null;
    under.set(parent, [...(under.get(parent) ?? []), d]);
  }
  const out: T[] = [];
  const add = (parent: string | null) => {
    for (const d of [...(under.get(parent) ?? [])].sort(byName)) {
      out.push(d);
      add(d.id);
    }
  };
  add(null);
  return out;
}

/** Choices for a department select, in tree order, each labelled with its path. */
export function departmentOptions(
  departments: readonly DepartmentNode[],
): { value: string; label: string }[] {
  const paths = departmentPaths(departments);
  return inTreeOrder(departments).map((d) => ({
    value: d.id,
    label: pathLabel(paths.get(d.id) ?? [d]),
  }));
}

/**
 * Choices for people who carry their own department's path (a line manager's team): only the
 * departments those people are in and the ones above them, never the whole company's.
 */
export function departmentOptionsOf(
  people: readonly { departmentPath: readonly DepartmentRef[] }[],
): { value: string; label: string }[] {
  const nodes = new Map<string, DepartmentNode>();
  for (const { departmentPath } of people) {
    departmentPath.forEach((d, i) =>
      nodes.set(d.id, { ...d, parentId: departmentPath[i - 1]?.id ?? null }),
    );
  }
  return departmentOptions([...nodes.values()]);
}

/** Levels in the department's own branch, itself included: 1 with nothing under it. */
export function levelsUnder(departments: readonly DepartmentNode[], id: string): number {
  const paths = departmentPaths(departments);
  let levels = 1;
  for (const path of paths.values()) {
    const at = path.findIndex((d) => d.id === id);
    if (at >= 0) levels = Math.max(levels, path.length - at);
  }
  return levels;
}

/**
 * The departments this one may sit under: never itself or one under it, and never so deep that
 * it, or anything under it, would be on a fourth level. Null for a new department.
 */
export function parentChoices(
  departments: readonly DepartmentNode[],
  id: string | null,
): { value: string; label: string }[] {
  const paths = departmentPaths(departments);
  const own = id ? levelsUnder(departments, id) : 1;
  return departmentOptions(departments).filter(({ value }) => {
    const path = paths.get(value) ?? [];
    if (id && isInDepartment(path, id)) return false;
    return path.length + own <= MAX_DEPARTMENT_LEVELS;
  });
}
