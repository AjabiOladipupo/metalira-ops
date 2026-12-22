"use client";

import { CheckIcon, ChevronDown, SlidersHorizontal } from "lucide-react";
import Link from "next/link";
import { useId, useState } from "react";

import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { cn } from "@/lib/utils";

/**
 * The dashboards' top filter bar (slice 13.4; docs/DESIGN_SYSTEM.md "Dashboards"). Each filter is a
 * menu of links the server worked out, so the state lives in the URL, Back works, a link can be
 * shared and nothing is filtered in the browser. On a phone the first two filters stay in view and
 * the rest open from "Filters", which says how many of those are on. A page with more filters than
 * the pills passes them as `more` (slice 13.12): on a phone they open from the same button, so there
 * is only ever one, and on a wider screen from "More filters" at the end of the bar.
 */
export type DashboardFilter = {
  id: string;
  /** What it filters, e.g. "Site"; read out before the choice. */
  label: string;
  /** The chosen option's value. */
  value: string;
  /** True when it narrows the page (or is the month, which is always chosen): the pill is filled. */
  on: boolean;
  /** The choice in fewer letters for a phone, e.g. "Dec 2026". */
  short?: string;
  options: readonly { value: string; label: string; href: string }[];
};

const PILL =
  "inline-flex h-11 min-w-0 shrink items-center gap-1.5 rounded-full border px-3 text-sm sm:px-4 whitespace-nowrap no-underline";

function FilterMenu({ filter, className }: { filter: DashboardFilter; className?: string }) {
  const chosen = filter.options.find((o) => o.value === filter.value) ?? filter.options[0];
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={`${filter.label}: ${chosen?.label ?? ""}`}
        data-testid={`filter-${filter.id}`}
        className={cn(
          PILL,
          filter.on
            ? "border-foreground bg-foreground text-background"
            : "border-line bg-background text-foreground hover:border-foreground",
          className,
        )}
      >
        <span className={cn("max-w-[16rem] min-w-0 truncate", filter.short && "max-sm:hidden")}>
          {chosen?.label}
        </span>
        {filter.short ? <span className="sm:hidden">{filter.short}</span> : null}
        <ChevronDown aria-hidden strokeWidth={1.75} className="size-4 shrink-0" />
      </DropdownMenuTrigger>
      <DropdownMenuContent
        aria-label={filter.label}
        className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] w-auto max-w-[min(22rem,calc(100vw-2rem))] min-w-48"
      >
        {filter.options.map((o) => (
          <DropdownMenuItem key={o.value} asChild>
            <Link
              href={o.href}
              prefetch={false}
              scroll={false}
              aria-current={o.value === filter.value ? "true" : undefined}
              className="flex min-h-10 items-center justify-between gap-3 px-2.5 text-foreground no-underline"
            >
              <span className="min-w-0 [overflow-wrap:anywhere]">{o.label}</span>
              {o.value === filter.value ? <CheckIcon aria-hidden /> : null}
            </Link>
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

export function FilterBar({
  label,
  filters,
  clearHref,
  extra,
  more,
}: {
  /** e.g. "Filter the money overview". */
  label: string;
  filters: readonly DashboardFilter[];
  /** Where "Clear filters" goes; leave out while nothing is filtered. */
  clearHref?: string;
  /** Other controls, such as Previous and Next month: at the end, or inside "Filters" on a phone. */
  extra?: React.ReactNode;
  /** The filters that aren't pills: their form, and how many of them are on. */
  more?: { form: React.ReactNode; active: number };
}) {
  const id = useId();
  const [open, setOpen] = useState(false);
  const first = filters.slice(0, 2);
  const rest = filters.slice(2);
  const on = rest.filter((f) => f.on).length + (more?.active ?? 0);
  const hasRest = rest.length > 0 || extra !== undefined || more !== undefined;
  const bar = (
    <div
      role="group"
      aria-label={label}
      data-testid="filter-bar"
      className="flex min-w-0 flex-wrap items-start gap-2 sm:rounded-[30px] sm:border sm:border-line sm:bg-background sm:p-2 max-xl:sm:rounded-lg"
    >
      <div className="flex max-w-full min-w-0 items-center gap-2 max-sm:w-full">
        {first.map((f, i) => (
          <FilterMenu key={f.id} filter={f} className={i === 0 ? "max-sm:shrink-0" : undefined} />
        ))}
        {hasRest ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={more ? `${id} ${id}-more` : id}
            onClick={() => setOpen(!open)}
            className={cn(
              PILL,
              "shrink-0 sm:hidden",
              on > 0 ? "border-foreground font-semibold" : "border-line",
            )}
          >
            <SlidersHorizontal
              aria-hidden
              strokeWidth={1.75}
              className="size-4 max-[379px]:hidden"
            />
            {on > 0 ? `Filters (${on})` : "Filters"}
          </button>
        ) : null}
      </div>
      <div
        id={id}
        className={cn(
          "min-w-0 flex-wrap items-center gap-2 max-sm:w-full sm:flex sm:flex-1",
          open ? "flex" : "hidden",
        )}
      >
        {rest.map((f) => (
          <FilterMenu key={f.id} filter={f} />
        ))}
        {more ? (
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`${id}-more`}
            onClick={() => setOpen(!open)}
            className={cn(
              PILL,
              "max-sm:hidden",
              more.active > 0 ? "border-foreground font-semibold" : "border-line",
            )}
          >
            <SlidersHorizontal aria-hidden strokeWidth={1.75} className="size-4" />
            {more.active > 0 ? `More filters (${more.active})` : "More filters"}
          </button>
        ) : null}
        {clearHref ? (
          <Link
            href={clearHref}
            scroll={false}
            className={cn(PILL, "border-transparent px-2 underline")}
          >
            Clear filters
          </Link>
        ) : null}
        {extra ? (
          <div className="flex flex-wrap items-center gap-2 max-sm:w-full sm:ml-auto">{extra}</div>
        ) : null}
      </div>
    </div>
  );
  if (!more) return bar;
  return (
    <div className="flex min-w-0 flex-col gap-3">
      {bar}
      <div id={`${id}-more`} hidden={!open}>
        {more.form}
      </div>
    </div>
  );
}
