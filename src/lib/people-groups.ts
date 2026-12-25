/**
 * Saved groups (slice 4.3a): pure and browser-safe. A group is a rule, never a list of names: any one
 * of each kind that is set, and every kind that is set. It decides nothing about pay, clock-in or who
 * can see what. "Who is in it" is answered by the database (`private.group_worker_ids`).
 */
import { WORKER_CATEGORY_OPTIONS } from "@/lib/people";

export const MAX_GROUP_NAME = 60;
export const MAX_GROUP_PLACES = 100;
export const MAX_GROUP_TITLES = 50;

export interface GroupRules {
  siteIds: readonly string[];
  departmentIds: readonly string[];
  jobTitles: readonly string[];
  categories: readonly string[];
}

export interface PeopleGroup extends GroupRules {
  id: string;
  name: string;
}

export function hasRule(rules: GroupRules): boolean {
  return (
    rules.siteIds.length +
      rules.departmentIds.length +
      rules.jobTitles.length +
      rules.categories.length >
    0
  );
}

/** A group's rule in words, one line a kind: "Branch: Ikeja or Lekki". */
export function groupRuleLines(
  rules: GroupRules,
  names: {
    site: string;
    sites: ReadonlyMap<string, string>;
    departments: ReadonlyMap<string, string>;
  },
): string[] {
  const line = (label: string, values: string[]) =>
    values.length > 0 ? `${label}: ${values.join(" or ")}` : null;
  const categories = new Map<string, string>(
    WORKER_CATEGORY_OPTIONS.map((o) => [o.value, o.label]),
  );
  return [
    line(
      names.site,
      rules.siteIds.map((id) => names.sites.get(id) ?? "one that was removed"),
    ),
    line(
      "Department",
      rules.departmentIds.map((id) => names.departments.get(id) ?? "one that was removed"),
    ),
    line("Job title", [...rules.jobTitles]),
    line(
      "Category",
      rules.categories.map((c) => categories.get(c) ?? c),
    ),
  ].filter((l): l is string => l !== null);
}
