import { ChevronRight, Search } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  findHelpPages,
  groupHelpPages,
  HELP_FILTER_ROLES,
  HELP_INDUSTRIES,
  HELP_INDUSTRY_LABELS,
  HELP_ROLE_LABELS,
  isHelpIndustry,
  isHelpRole,
  type HelpIndustry,
  type HelpRole,
} from "@/lib/help/pages";
import { cn } from "@/lib/utils";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Help" };

const PATH = "/app/help";

type Filters = { q: string; role: HelpRole | null; industry: HelpIndustry | null };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/** The index's URL with `change` applied to the current filters (empty values left out). */
function hrefWith(filters: Filters, change: Partial<Filters>): string {
  const next = { ...filters, ...change };
  const params = new URLSearchParams();
  if (next.q) params.set("q", next.q);
  if (next.role) params.set("role", next.role);
  if (next.industry) params.set("industry", next.industry);
  return params.size ? `${PATH}?${params.toString()}` : PATH;
}

function Chip({ href, selected, label }: { href: string; selected: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={selected ? "true" : undefined}
      className={cn(
        "inline-flex min-h-11 items-center rounded-full border px-4 text-sm font-medium no-underline",
        selected
          ? "border-foreground bg-foreground text-background hover:text-background"
          : "border-line text-foreground hover:bg-surface hover:text-foreground",
      )}
    >
      {label}
    </Link>
  );
}

function ChipRow({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2">
      <span className="type-label text-fg-muted">{label}</span>
      <div role="group" aria-label={label} className="flex flex-wrap gap-2">
        {children}
      </div>
    </div>
  );
}

/**
 * Help (slice 11.4): short task pages from content/help/, for any manager. Search by title,
 * filter by role and by industry (plain links, so every view is a URL), the pages grouped under
 * their headings. The pages hold no company data.
 */
async function HelpIndex({
  searchParams,
}: {
  searchParams: PageProps<"/app/help">["searchParams"];
}) {
  const params = await searchParams;
  const role = first(params.role);
  const industry = first(params.industry);
  const filters: Filters = {
    q: (first(params.q) ?? "").trim().slice(0, 100),
    role: isHelpRole(role) && HELP_FILTER_ROLES.includes(role) ? role : null,
    industry: isHelpIndustry(industry) ? industry : null,
  };
  const pages = findHelpPages("manager", filters);
  const groups = groupHelpPages(pages);
  const filtered = Boolean(filters.q || filters.role || filters.industry);

  return (
    <div className="flex flex-col gap-6">
      <form role="search" action={PATH} method="get" className="flex flex-wrap items-center gap-2">
        {filters.role ? <input type="hidden" name="role" value={filters.role} /> : null}
        {filters.industry ? <input type="hidden" name="industry" value={filters.industry} /> : null}
        <label htmlFor="help-search" className="sr-only">
          Search help by title
        </label>
        <div className="relative min-w-0 flex-1 basis-60">
          <Search
            strokeWidth={1.75}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 size-4 -translate-y-1/2 text-fg-muted"
          />
          <Input
            id="help-search"
            type="search"
            name="q"
            defaultValue={filters.q}
            maxLength={100}
            placeholder="Search help, for example payroll"
            className="h-11 rounded-lg pl-9 text-[15px]"
          />
        </div>
        <Button type="submit" variant="outline" className="h-11 rounded-lg">
          Search
        </Button>
        {filtered ? (
          <Button asChild variant="ghost" className="h-11 rounded-lg">
            <Link href={PATH}>Clear</Link>
          </Button>
        ) : null}
      </form>

      <div className="flex flex-col gap-4">
        <ChipRow label="By role">
          <Chip
            href={hrefWith(filters, { role: null })}
            selected={!filters.role}
            label="Everyone"
          />
          {HELP_FILTER_ROLES.map((r) => (
            <Chip
              key={r}
              href={hrefWith(filters, { role: r })}
              selected={filters.role === r}
              label={HELP_ROLE_LABELS[r]}
            />
          ))}
        </ChipRow>
        <ChipRow label="By kind of organisation">
          <Chip
            href={hrefWith(filters, { industry: null })}
            selected={!filters.industry}
            label="All"
          />
          {HELP_INDUSTRIES.map((i) => (
            <Chip
              key={i}
              href={hrefWith(filters, { industry: i })}
              selected={filters.industry === i}
              label={HELP_INDUSTRY_LABELS[i]}
            />
          ))}
        </ChipRow>
      </div>

      <p role="status" className="m-0 text-sm text-fg-muted" data-testid="help-count">
        {pages.length === 1 ? "1 page" : `${pages.length} pages`}
        {filters.q ? ` match "${filters.q}"` : ""}.
      </p>

      {groups.length === 0 ? (
        <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]">
          No help page matches. Try another word, or{" "}
          <Link href={PATH} className="text-signal">
            see every page
          </Link>
          .
        </p>
      ) : (
        <div className="grid grid-cols-1 gap-6 lg:grid-cols-2">
          {groups.map(({ group, pages: list }) => (
            <section
              key={group}
              aria-label={group}
              className="flex min-w-0 flex-col gap-2"
              data-testid="help-group"
            >
              <h2 className="m-0 type-h3">{group}</h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {list.map((page) => (
                  <li key={page.slug}>
                    <Link
                      href={`${PATH}/${page.slug}`}
                      className="flex min-h-14 items-center gap-3 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground"
                    >
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="font-semibold">{page.title}</span>
                        <span className="text-[13px] text-fg-muted">{page.summary}</span>
                      </span>
                      <ChevronRight
                        strokeWidth={1.75}
                        className="size-4 shrink-0 text-fg-muted"
                        aria-hidden
                      />
                    </Link>
                  </li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}

      <p className="m-0 text-sm text-fg-muted">
        Can&apos;t find it? If Lira is on for your company, ask Lira in the bottom-left corner.
      </p>
    </div>
  );
}

export default function Page({ searchParams }: PageProps<"/app/help">) {
  return (
    <RouteGate href={PATH}>
      <PageHeader
        back={{ href: "/app", label: "dashboard" }}
        title="Help"
        description="Short pages on how to do things in Metalira Ops, step by step."
      />
      <HelpIndex searchParams={searchParams} />
    </RouteGate>
  );
}
