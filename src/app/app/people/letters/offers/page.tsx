import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Pagination } from "@/components/pagination";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate, lagosToday } from "@/lib/dates";
import { LETTERS_PAGE_SIZE } from "@/lib/letters";
import {
  OFFERS_PATH,
  OFFER_LISTS,
  OFFER_LIST_LABELS,
  OFFER_STATE_LABELS,
  OFFER_STATE_TONES,
  type OfferList,
} from "@/lib/offers";
import { pageWindow, parsePage } from "@/lib/pagination";
import { loadOffers } from "@/server/people/offers-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";

export const metadata: Metadata = { title: "Job offers" };

const first = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v)?.trim() ?? "";
const day = (at: string) => formatDate(lagosToday(new Date(at)));
const NONE: Record<OfferList, string> = {
  waiting: "No offer is waiting for an answer.",
  todo: "Nobody has accepted an offer that still needs you.",
  answered: "No offer is finished yet.",
  all: "No job offers sent yet.",
};

/** People > Letters > Job offers (slice 2.2b): owner, super admin and HR. No pay and no text here. */
async function Offers({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/letters/offers">["searchParams"];
}) {
  const [query, ctx] = await Promise.all([searchParams, peoplePageContext()]);
  const list = OFFER_LISTS.find((l) => l === first(query.list)) ?? "waiting";
  const page = parsePage(first(query.page));
  const shown = await loadOffers(ctx.supabase, ctx.organisationId, list, page);
  const hrefFor = (over: Partial<Record<"list" | "page", string>>) =>
    `${OFFERS_PATH}?${new URLSearchParams({ list, ...over })}`;
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/letters", label: "Letters" }}
        eyebrow="Letters"
        title="Job offers"
        description="For people who don't work here yet. They read and answer from a link sent to their email."
        actions={
          <Button asChild>
            <Link href={`${OFFERS_PATH}/new`}>Send an offer</Link>
          </Button>
        }
      />
      <nav aria-label="Which offers" className="flex flex-wrap gap-2">
        {OFFER_LISTS.map((l) => (
          <Button
            key={l}
            asChild
            variant={l === list ? "default" : "outline"}
            className="h-11 rounded-lg"
          >
            <Link
              href={hrefFor({ list: l, page: "1" })}
              aria-current={l === list ? "page" : undefined}
            >
              {OFFER_LIST_LABELS[l]}
              <span className="ml-2 tabular-nums">{shown.counts[l].toLocaleString("en-NG")}</span>
            </Link>
          </Button>
        ))}
      </nav>
      {shown.rows.length === 0 ? (
        <EmptyState
          message={NONE[list]}
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href={`${OFFERS_PATH}/new`}>Send an offer</Link>
            </Button>
          }
        />
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="offers-list">
          {shown.rows.map((o) => (
            <li key={o.id}>
              <Link
                href={`${OFFERS_PATH}/${o.id}`}
                className="flex min-h-14 flex-col gap-1 rounded-xl border border-line px-4 py-3 text-foreground no-underline hover:bg-surface hover:text-foreground sm:flex-row sm:items-center sm:justify-between sm:gap-6"
              >
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span className="text-[15px] font-semibold break-words">{o.person}</span>
                  <span className="text-sm break-words text-fg-muted">
                    {o.name} · {o.email}
                  </span>
                </span>
                <span className="flex shrink-0 flex-col gap-0.5 sm:max-w-[45%] sm:items-end sm:text-right">
                  <Status tone={OFFER_STATE_TONES[o.state]}>{OFFER_STATE_LABELS[o.state]}</Status>
                  <span className="text-xs text-fg-muted">Sent {day(o.sent_at)}</span>
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
      {shown.total > LETTERS_PAGE_SIZE ? (
        <Pagination
          pages={pageWindow(shown.total, page, LETTERS_PAGE_SIZE as 50)}
          label="Job offers pages"
          hrefFor={(n) => hrefFor({ page: String(n) })}
        />
      ) : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/letters/offers">) {
  return (
    <RouteGate href={OFFERS_PATH}>
      <Offers searchParams={searchParams} />
    </RouteGate>
  );
}
