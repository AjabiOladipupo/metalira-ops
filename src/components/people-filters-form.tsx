import type { Say } from "@/lib/words";
import Link from "next/link";

import { Button } from "@/components/ui/button";
import { PAY_TYPE_LABELS, WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import {
  ANY_STATUS,
  APP_ROLES,
  APP_ROLE_LABELS,
  DEFAULT_STATUS,
  NONE,
  PAY_TYPES,
  PEOPLE_STATUSES,
  PEOPLE_STATUS_LABELS,
  activeFilterCount,
  ownFilterName,
  type FilterOption,
  type PeopleFilterOptions,
  type PeopleFilters,
  type PeopleStatusFilter,
} from "@/lib/people-filters";

import { FilterDisclosure } from "@/components/filter-disclosure";

export const FILTER_FIELD =
  "h-10 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-sm text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

export function FilterSelect({
  name,
  label,
  value,
  options,
  any = "Any",
}: {
  name: string;
  label: string;
  value: string;
  options: readonly FilterOption[];
  any?: string | null;
}) {
  const id = `people-filter-${name}`;
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <select id={id} name={name} defaultValue={value} className={FILTER_FIELD}>
        {any !== null ? <option value="">{any}</option> : null}
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </div>
  );
}

/**
 * The People list filters (slice U.1): a plain GET form, so a filtered list is a shareable URL.
 * It keeps the search and page size and leaves out the page, so new filters start on page 1.
 * Filters combine with AND; "Clear filters" keeps only the search and page size.
 *
 * Shared with /app/timesheets (slice TS.1): `action` is the list's path, `keep` the params it
 * carries through (the pay period), `search` adds the name or staff ID box to the form (the
 * People list has its own search box), and `defaultStatus` "any" offers Any status first.
 */
export function PeopleFiltersForm({
  say,
  filters,
  options,
  departments,
  size,
  showDepartment = true,
  action = "/app/people",
  keep = {},
  search = false,
  defaultStatus = DEFAULT_STATUS,
  label,
  extra = null,
  extraActive = 0,
  siteLabel,
  underBar = false,
}: {
  /** The company's own words (slice 12.5). */
  say: Say;
  filters: PeopleFilters;
  options: PeopleFilterOptions;
  departments: readonly FilterOption[];
  size?: number;
  showDepartment?: boolean;
  action?: string;
  keep?: Readonly<Record<string, string>>;
  search?: boolean;
  defaultStatus?: PeopleStatusFilter;
  label?: string;
  /** Slice TS.2: more fields before the people filters (Timesheets' dates and day status). */
  extra?: React.ReactNode;
  /** How many of the `extra` fields are on. */
  extraActive?: number;
  /** Slice 13.10: what the site filter says, on a page that also filters by where a day was. */
  siteLabel?: string;
  /**
   * Slice 13.10: these are the filters left after the page's filter bar, which has the department
   * and "Clear filters". Only the form: the bar opens it (`FilterBar`'s `more`, slice 13.12).
   */
  underBar?: boolean;
}) {
  const active =
    activeFilterCount(filters, defaultStatus) + (search && filters.q ? 1 : 0) + extraActive;
  const clear = new URLSearchParams(keep);
  if (filters.q && !search) clear.set("q", filters.q);
  if (size) clear.set("size", String(size));
  const clearHref = clear.size ? `${action}?${clear.toString()}` : action;
  const statuses = PEOPLE_STATUSES.filter((s) => s !== "invited" || options.invited);
  const statusOptions = [
    ...(defaultStatus === ANY_STATUS ? [{ value: ANY_STATUS, label: "Any" }] : []),
    ...statuses.map((s) => ({ value: s, label: PEOPLE_STATUS_LABELS[s] })),
  ];

  const form = (
    <form
      action={action}
      method="get"
      aria-label={label ?? say("Filter {employees}")}
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
    >
      {Object.entries(keep).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      {filters.q && !search ? <input type="hidden" name="q" value={filters.q} /> : null}
      {size ? <input type="hidden" name="size" value={size} /> : null}
      {search ? (
        <div className="flex min-w-0 flex-col gap-1.5">
          <label htmlFor="people-filter-q" className="text-[13px] font-medium">
            Name or staff ID
          </label>
          <input
            id="people-filter-q"
            name="q"
            type="search"
            defaultValue={filters.q}
            maxLength={100}
            autoComplete="off"
            className={FILTER_FIELD}
          />
        </div>
      ) : null}
      {extra}
      <div className="grid grid-cols-1 gap-3 min-[420px]:grid-cols-2 md:grid-cols-3 xl:grid-cols-4">
        <FilterSelect
          name="site"
          label={siteLabel ?? say("{Site}")}
          value={filters.site}
          options={[...options.sites, { value: NONE, label: say("No {site}") }]}
        />
        <FilterSelect
          name="manager"
          label="Line manager"
          value={filters.manager}
          options={[...options.lineManagers, { value: NONE, label: "No line manager" }]}
        />
        <FilterSelect
          name="title"
          label="Job title"
          value={filters.title}
          options={[...options.jobTitles, { value: NONE, label: "No job title" }]}
        />
        {options.categories.length > 0 || filters.category ? (
          <FilterSelect
            name="category"
            label="Category"
            value={filters.category}
            options={[
              ...(options.categories.length > 0 ? options.categories : WORKER_CATEGORY_OPTIONS),
              { value: NONE, label: "No category" },
            ]}
          />
        ) : null}
        <FilterSelect
          name="role"
          label="App access"
          value={filters.role}
          options={APP_ROLES.map((r) => ({ value: r, label: APP_ROLE_LABELS[r] }))}
        />
        {showDepartment ? (
          <FilterSelect
            name="dept"
            label="Department"
            value={filters.dept}
            options={[...departments, { value: NONE, label: "No department" }]}
          />
        ) : null}
        {options.payTypes ? (
          <FilterSelect
            name="type"
            label="Employment type"
            value={filters.type}
            options={PAY_TYPES.map((t) => ({ value: t, label: PAY_TYPE_LABELS[t] }))}
          />
        ) : null}
        {options.groups?.length ? (
          <FilterSelect
            name="group"
            label="Group"
            value={filters.group ?? ""}
            options={options.groups}
          />
        ) : null}
        {filters.own !== undefined
          ? options.own?.map((f) => (
              <FilterSelect
                key={f.fieldId}
                name={ownFilterName(f.fieldId)}
                label={f.label}
                value={filters.own?.[f.fieldId] ?? ""}
                options={[...f.options, { value: NONE, label: "Not set" }]}
              />
            ))
          : null}
        <FilterSelect
          name="status"
          label="Status"
          value={filters.status}
          any={null}
          options={statusOptions}
        />
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="outline" className="h-10 rounded-lg">
          Apply filters
        </Button>
      </div>
    </form>
  );
  if (underBar) return form;
  return (
    <FilterDisclosure
      active={active}
      clear={active > 0 ? <Link href={clearHref}>Clear filters</Link> : null}
    >
      {form}
    </FilterDisclosure>
  );
}
