import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { ALL_MODULES_ON } from "@/lib/modules";
import { searchText, searchWords, SEARCH_PER_GROUP } from "@/lib/search";
import { createServerSupabase } from "@/lib/supabase/server";
import { getActiveCompany } from "@/server/identity/company-data";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { searchCompany, type SearchKind } from "@/server/search/search";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Search" };

/** Slice 4.1a: what the top bar's search found, among the things this person can already open. */
async function SearchPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/search">["searchParams"];
}) {
  const text = searchText((await searchParams).q);
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const [say, company] = await Promise.all([pageSay(), getActiveCompany()]);
  const words = searchWords(text);
  const groups = await searchCompany(
    await createServerSupabase(),
    { organisationId, access, modules: company?.modules ?? ALL_MODULES_ON },
    words,
  );
  const headings: Record<SearchKind, string> = {
    people: "People",
    clients: "Clients",
    sites: say("{Sites}"),
    invoices: "Invoices",
    projects: "Projects",
  };

  return (
    <>
      <PageHeader
        title="Search"
        description={words.length > 0 ? `Results for "${text}".` : undefined}
      />
      {words.length === 0 ? (
        <EmptyState
          message="Type at least 2 letters or numbers in the search box at the top, then press Enter."
          noAction="The search box at the top is the next step."
        />
      ) : groups.length === 0 ? (
        <EmptyState
          message={`Nothing found for "${text}". Try part of a name, a staff ID or an invoice number.`}
          noAction="Change what is typed in the search box at the top."
        />
      ) : (
        groups.map((g) => (
          <section
            key={g.kind}
            aria-labelledby={`search-${g.kind}`}
            data-testid={`search-${g.kind}`}
            className="flex flex-col gap-2"
          >
            <h2 id={`search-${g.kind}`} className="m-0 type-h3">
              {headings[g.kind]}
            </h2>
            <ul className="fx-frost m-0 flex list-none flex-col divide-y divide-line rounded-lg border border-line p-0">
              {g.results.map((r) => (
                <li key={r.id}>
                  <Link
                    href={r.href}
                    className="flex min-h-14 flex-wrap items-center justify-between gap-x-4 gap-y-1 px-4 py-2.5 text-foreground no-underline hover:bg-surface"
                  >
                    <span className="flex min-w-0 flex-col">
                      <span className="font-semibold wrap-anywhere">{r.title}</span>
                      {r.detail ? (
                        <span className="text-sm wrap-anywhere text-fg-muted">{r.detail}</span>
                      ) : null}
                    </span>
                    {r.note ? <Status tone="pending">{r.note}</Status> : null}
                  </Link>
                </li>
              ))}
            </ul>
            {g.more ? (
              <p className="m-0 text-sm text-fg-muted">
                First {SEARCH_PER_GROUP} shown. Type more to narrow them.
              </p>
            ) : null}
          </section>
        ))
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/search">) {
  return (
    <RouteGate href="/app/search">
      <SearchPage searchParams={searchParams} />
    </RouteGate>
  );
}
