import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { ReviewCard } from "@/app/app/expenses/_components/review";
import { DecideLeaveForm } from "@/app/app/leave/_components/leave-decision-forms";
import { ExtraDecision } from "@/app/app/inbox/_components/extra-decision";
import { ClaimDecision } from "@/app/app/roster/swaps/swap-forms";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { BARRED_APPROVAL_TEXT } from "@/lib/extra-approvals";
import { formatNaira, toKobo } from "@/lib/money";
import { couldntCheck, type TodayList } from "@/lib/home/today";
import { INBOX_KIND_LABEL, isInboxKey } from "@/lib/manager-inbox";
import { formatDayCount } from "@/lib/leave/days";
import { formatLeaveSpan, toLeaveHalf } from "@/lib/leave/requests";
import { createServerSupabase } from "@/lib/supabase/server";
import { pageSay } from "@/server/identity/company-words";
import { getActiveCompany } from "@/server/identity/company-data";
import { getPageSession } from "@/server/identity/session";
import { loadInbox, type Inbox, type InboxItem } from "@/server/home/inbox";
import { loadStandInWaiting } from "@/server/people/stand-ins";
import { getTodayList } from "@/server/home/page";

import { RouteGate } from "../_shell/slots";

export const metadata: Metadata = { title: "Inbox" };

function ItemBody({ item, inbox }: { item: InboxItem; inbox: Inbox }) {
  switch (item.kind) {
    case "leave": {
      const r = item.row;
      return (
        <>
          <p className="m-0 text-sm break-words">
            {r.leaveTypeName} · {formatLeaveSpan(r.startDate, r.endDate, r.half)} ·{" "}
            {formatDayCount(r.days, r.counting)}
            {r.reason ? ` · ${r.reason}` : ""}
          </p>
          {/* Keyed by step: after the manager's approval, HR's starts fresh and closed. */}
          <details key={r.canDecideStep2 ? "hr" : "line_manager"}>
            <summary className="min-h-11 cursor-pointer py-2.5 text-sm font-medium">
              Decide ({r.canDecideStep2 ? "HR approval" : "line manager"})
            </summary>
            <div className="flex flex-col gap-3 pt-2">
              {item.preview ? (
                <div
                  data-testid="hr-preview"
                  className="flex flex-col gap-1 rounded-lg bg-surface px-3 py-2.5 text-sm"
                >
                  <p className="m-0 font-medium">{item.preview.summary}</p>
                  {item.preview.changes.map((c) => (
                    <p key={c.label} className="m-0 text-fg-muted">
                      {c.label}: {c.before ? `${c.before} → ` : ""}
                      {c.after}
                    </p>
                  ))}
                </div>
              ) : null}
              {item.barred ? (
                <p className="m-0 text-sm font-medium">{BARRED_APPROVAL_TEXT}</p>
              ) : null}
              <DecideLeaveForm
                approveWaits={item.barred}
                step={r.canDecideStep2 ? "hr" : "line_manager"}
                requestId={r.id}
                needsCertificate={r.needsCertificate}
                certificateSeen={r.certificateSeen}
              />
            </div>
          </details>
          <Link
            href={`/app/leave/${r.id}`}
            className="min-h-11 self-start py-2.5 text-sm font-medium underline"
          >
            Open the request
          </Link>
        </>
      );
    }
    case "expense_claims":
      // The Expense claims page's own card: receipt, warnings and the same confirm-and-approve.
      return (
        <ul className="m-0 list-none p-0">
          <ReviewCard
            claim={item.claim}
            options={item.options}
            costWriter={inbox.costWriter}
            finance={inbox.finance}
          />
        </ul>
      );
    case "extra_approvals": {
      const r = item.request;
      return (
        <>
          <p className="m-0 text-sm break-words">
            {r.kind === "leave"
              ? `${r.leave_type} · ${formatLeaveSpan(r.start_date, r.end_date, toLeaveHalf(r.half))} · ${formatDayCount(r.days, r.counting === "calendar_days" ? "calendar_days" : "working_days")}${r.reason ? ` · ${r.reason}` : ""}`
              : `Expense claim · ${formatNaira(toKobo(r.amount_kobo))} · ${formatDate(r.spent_on)} · ${r.note}`}
          </p>
          {r.kind === "expense" ? (
            <a
              href={`/app/expenses/receipt/${r.id}`}
              target="_blank"
              rel="noreferrer"
              className="min-h-11 self-start py-2.5 text-sm font-medium underline"
            >
              See the receipt
            </a>
          ) : null}
          <ExtraDecision kind={r.kind} id={r.id} />
        </>
      );
    }
    case "shift_swaps":
      return (
        <>
          <p className="m-0 text-sm break-words">{item.detail}</p>
          <ClaimDecision claim={item.claim} lines={item.lines} />
        </>
      );
    default:
      return (
        <>
          <p className="m-0 text-sm break-words">{item.detail}</p>
          <Button asChild variant="outline" className="h-11 w-full sm:w-auto sm:self-start">
            <Link href={item.href}>{item.action}</Link>
          </Button>
        </>
      );
  }
}

/** Home's other rows (counts, not approvals made here), each with its own button. */
function Others({ list }: { list: TodayList | null }) {
  const rows = (list?.rows ?? []).filter((r) => !isInboxKey(r.key));
  // The items above say for themselves when they couldn't be read.
  const problem =
    list &&
    couldntCheck({ ...list, unavailable: list.unavailable.filter((u) => !isInboxKey(u.key)) });
  if (rows.length === 0 && !problem) return null;
  return (
    <section aria-labelledby="inbox-also" className="flex flex-col gap-3">
      <h2 id="inbox-also" className="m-0 type-h3">
        Also needs you
      </h2>
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {rows.map((row) => (
          <li key={row.key} className="flex flex-col gap-2 rounded-xl border border-line p-4">
            <span className="font-semibold">
              {row.title}: {row.figure}
            </span>
            <span className="text-sm text-fg-muted">{row.sentence}</span>
            <Button asChild variant="outline" className="h-11 w-full sm:w-auto sm:self-start">
              <Link href={row.action.href}>{row.action.label}</Link>
            </Button>
          </li>
        ))}
      </ul>
      {problem ? <p className="m-0 text-sm text-fg-muted">{problem}</p> : null}
    </section>
  );
}

async function Waiting() {
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const [say, company] = await Promise.all([pageSay(), getActiveCompany()]);
  if (!company) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const [standingIn, inbox, today] = await Promise.all([
    loadStandInWaiting(supabase, organisationId).then(
      (items) => items.length,
      () => 0,
    ),
    loadInbox({
      supabase,
      organisationId,
      userId: session.user.id,
      access,
      modules: company.modules,
      say,
    }),
    getTodayList(),
  ]);

  return (
    <>
      {inbox.unavailable.length > 0 ? (
        <p className="m-0 text-sm font-medium" data-testid="inbox-unavailable">
          Couldn&apos;t check{" "}
          {inbox.unavailable.map((k) => INBOX_KIND_LABEL[k].toLowerCase()).join(", ")} just now.
          Reload the page to try again.
        </p>
      ) : null}
      {inbox.items.length === 0 && inbox.more.length === 0 ? (
        inbox.unavailable.length === 0 ? (
          <EmptyState
            message="Nothing is waiting for your approval."
            noAction="Requests show here as they arrive."
          />
        ) : null
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0">
          {inbox.items.map((item) => (
            <li
              key={item.key}
              data-testid={`inbox-${item.kind}`}
              className="flex flex-col gap-2 rounded-xl border border-line p-4"
            >
              <p className="m-0 text-xs font-medium text-fg-muted">
                {INBOX_KIND_LABEL[item.kind]} · waiting since{" "}
                {formatDate(item.since.length > 10 ? lagosToday(new Date(item.since)) : item.since)}
              </p>
              {item.kind === "expense_claims" ? null : (
                <h2 className="m-0 text-base font-semibold break-words">{item.name}</h2>
              )}
              <ItemBody item={item} inbox={inbox} />
            </li>
          ))}
        </ul>
      )}
      {inbox.more.map((m) => (
        <Link key={m.kind} href={m.href} className="min-h-11 py-2.5 text-sm font-medium underline">
          {m.count} more: {INBOX_KIND_LABEL[m.kind].toLowerCase()}
        </Link>
      ))}
      <Link href="/app/stand-ins" className="min-h-11 py-2.5 text-sm font-medium underline">
        {standingIn > 0 ? `${standingIn} waiting for you as stand-in` : "Stand-ins"}
      </Link>
      <Others list={today} />
    </>
  );
}

/** Slice 4.1b: everything waiting on this person, the oldest first. */
export default function Page() {
  return (
    <RouteGate href="/app/inbox">
      <div className="flex w-full max-w-2xl flex-col gap-4">
        <PageHeader title="Inbox" description="What is waiting for you, oldest first." />
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Waiting />
        </Suspense>
      </div>
    </RouteGate>
  );
}
