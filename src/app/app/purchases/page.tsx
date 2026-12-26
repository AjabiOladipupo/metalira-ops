import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import {
  PURCHASE_LISTS,
  PURCHASE_PAGE_SIZE,
  purchaseStatusLine,
  type PurchaseList,
  type PurchaseRequest,
} from "@/lib/purchases";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadPurchaseState, loadPurchases } from "@/server/business/purchases";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../_shell/slots";
import { DecideForm, PurchaseForm, WithdrawForm } from "./forms";

export const metadata: Metadata = { title: "Purchases" };

const PATH = "/app/purchases";
type Search = PageProps<"/app/purchases">["searchParams"];

function Request({
  request: r,
  today,
  on,
}: {
  request: PurchaseRequest;
  today: string;
  on: boolean;
}) {
  const open = r.status === "waiting" || r.status === "approved";
  return (
    <li className="flex flex-col gap-2 rounded-lg border border-line p-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 text-base font-semibold break-words">{r.title}</h2>
        <span className="text-base font-semibold tabular-nums">{formatNaira(r.amountKobo)}</span>
      </div>
      <p className="m-0 text-sm font-medium">{purchaseStatusLine(r)}</p>
      <p className="m-0 text-sm text-fg-muted">
        {r.mine ? "You" : r.requestedByName} · needed by {formatDate(r.neededBy)}
      </p>
      <p className="m-0 text-sm break-words whitespace-pre-line">{r.reason}</p>
      {r.quoteId ? (
        <a
          href={`${PATH}/quote/${r.id}`}
          className="inline-flex min-h-11 items-center text-sm underline"
        >
          Open the quote
        </a>
      ) : null}
      {r.history.length ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {r.history.map((d) => (
            <li key={`${d.version}-${d.step}`}>
              {d.decision === "approved" ? "Approved" : "Not approved"} by {d.name},{" "}
              {formatDateTime(d.at)}
              {d.version === r.version ? "" : " (before a change)"}
              {d.noSecondApprover ? ". No second approver" : ""}
              {d.reason ? `. ${d.reason}` : ""}
            </li>
          ))}
        </ul>
      ) : null}
      {on && r.turn ? <DecideForm requestId={r.id} version={r.version} step={r.turn} /> : null}
      {on && r.mine && r.status !== "withdrawn" ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Change or take back
          </summary>
          <div className="flex flex-col gap-3">
            <PurchaseForm
              key={r.version}
              today={today}
              values={{
                requestId: r.id,
                version: r.version,
                title: r.title,
                reason: r.reason,
                amount: formatNaira(r.amountKobo).replace("₦", ""),
                neededBy: r.neededBy,
                quoteId: r.quoteId,
              }}
            />
            {open ? <WithdrawForm requestId={r.id} /> : null}
          </div>
        </details>
      ) : null}
    </li>
  );
}

async function Purchases({ searchParams }: { searchParams: Search }) {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const params = await searchParams;
  const list: PurchaseList = PURCHASE_LISTS.find(([id]) => id === params.list)?.[0] ?? "all";
  const wanted = Number(params.page);
  const page = Number.isInteger(wanted) && wanted > 0 && wanted <= 100000 ? wanted : 1;
  const supabase = await createServerSupabase();
  const state = await loadPurchaseState(supabase, active.organisationId);
  if (!state) return <p className="m-0 text-sm">This could not be loaded. Try again.</p>;
  const rows = await loadPurchases(supabase, active.organisationId, { list, page });
  const today = lagosToday();

  if (!state.enabled && rows.length === 0 && list === "all" && page === 1) {
    return (
      <EmptyState
        message="Buying is off. When it is on, managers ask here before they buy."
        help="purchase-requests"
        action={
          state.canSwitch ? (
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/settings/purchases">Switch it on</Link>
            </Button>
          ) : undefined
        }
        noAction="An owner or admin switches it on."
      />
    );
  }
  const href = (to: PurchaseList, n = 1) => `${PATH}?list=${to}${n > 1 ? `&page=${n}` : ""}`;
  return (
    <div className="flex w-full max-w-2xl flex-col gap-4">
      {state.enabled && !state.firstApproverOk ? (
        <p role="status" className="m-0 rounded-lg border border-foreground bg-surface p-3 text-sm">
          Nobody can approve first yet, so requests can&apos;t be sent.{" "}
          {state.canChoose ? (
            <Link href="/app/settings/purchases" className="underline">
              Choose who approves first
            </Link>
          ) : (
            "An owner chooses the person in Settings > Buying."
          )}
        </p>
      ) : null}
      {state.canRaise && state.firstApproverOk ? (
        <details className="rounded-lg border border-line p-4">
          <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
            Ask to buy something
          </summary>
          <PurchaseForm today={today} />
        </details>
      ) : null}
      <nav aria-label="Requests" className="flex flex-wrap gap-2">
        {PURCHASE_LISTS.map(([id, label]) => (
          <Button
            key={id}
            asChild
            variant={id === list ? "default" : "outline"}
            className="h-11 no-underline"
          >
            <Link href={href(id)} aria-current={id === list ? "page" : undefined}>
              {label}
            </Link>
          </Button>
        ))}
      </nav>
      {rows.length ? (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {rows.map((r) => (
            <Request key={r.id} request={r} today={today} on={state.enabled} />
          ))}
        </ul>
      ) : (
        <EmptyState
          message={
            list === "to_decide" ? "Nothing waits for you." : "No purchase requests here yet."
          }
          help="purchase-requests"
          noAction="The form above sends one."
        />
      )}
      {page > 1 || rows.length === PURCHASE_PAGE_SIZE ? (
        <div className="flex gap-2">
          {page > 1 ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={href(list, page - 1)}>Newer</Link>
            </Button>
          ) : null}
          {rows.length === PURCHASE_PAGE_SIZE ? (
            <Button asChild variant="outline" className="h-11">
              <Link href={href(list, page + 1)}>Older</Link>
            </Button>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/** Purchases (slice 6.2): ask to buy, and approve what others ask. No money moves here. */
export default function Page({ searchParams }: { searchParams: Search }) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader title="Purchases" description="Ask before you buy. Approving moves no money." />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <Purchases searchParams={searchParams} />
        </Suspense>
      </div>
    </RouteGate>
  );
}
