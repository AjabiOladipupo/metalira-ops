import type { Say } from "@/lib/words";
import { pageSay } from "@/server/identity/company-words";
import { billingOff, hasAnyPack } from "@/lib/access";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { describeCandidate, type PayoutCandidate } from "@/lib/billing/payout-matching";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { cn } from "@/lib/utils";
import { createServerSupabase } from "@/lib/supabase/server";
import {
  loadMoneyOut,
  type DebitLine,
  type PayoutMatchGroup,
} from "@/server/business/collections/payout-matches-data";
import { PAYOUT_MATCHERS } from "@/server/business/collections/payout-matches";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../_shell/slots";
import {
  ConfirmPayoutMatchForm,
  MarkPaidOutsideForm,
  ReversePayoutMatchForm,
} from "./_components/payout-forms";

/** The same name as the heading and the menu (slice 13.3). */
export async function generateMetadata(): Promise<Metadata> {
  const active = (await getPageSession())?.active;
  return { title: active && billingOff(active.access) ? "Salary payments" : "Money out" };
}

const PATH = "/app/collections/money-out";
const TABS = ["suggested", "matched", "unmatched"] as const;
type Tab = (typeof TABS)[number];
const TAB_LABEL: Record<Tab, string> = {
  suggested: "Suggested",
  matched: "Matched",
  unmatched: "Not matched",
};

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

function DebitHead({ line }: { line: DebitLine }) {
  return (
    <div className="flex flex-wrap items-start justify-between gap-2">
      <div className="flex min-w-0 flex-col gap-0.5">
        <span className="text-sm text-fg-muted">{formatDate(line.valueDate)}</span>
        <span className="text-sm break-words" data-testid="debit-narration">
          {line.narration || <span className="text-fg-muted">No narration</span>}
        </span>
        {line.bankReference ? (
          <span className="text-xs text-fg-muted">Ref {line.bankReference}</span>
        ) : null}
      </div>
      <span className="font-heading text-lg font-medium tabular-nums" data-testid="debit-amount">
        −{formatNaira(line.amountKobo)}
      </span>
    </div>
  );
}

function groupLabel(
  g: PayoutMatchGroup,
  runs: Map<string, { periodEnd: string; kind: string }>,
  itemNames: Map<string, string>,
  say: Say,
): string {
  const run = runs.get(g.runId);
  const period = run
    ? `${MONTHS[Number(run.periodEnd.slice(5, 7)) - 1]} ${run.periodEnd.slice(0, 4)}${run.kind === "off_cycle" ? " off-cycle" : ""}`
    : "a";
  const workers = `${g.items} ${g.items === 1 ? say("{worker}") : say("{workers}")}`;
  const name = g.items === 1 ? (itemNames.get(g.itemIds[0] ?? "") ?? say("{A worker}")) : null;
  switch (g.basis) {
    case "batch_total":
      return `The ${period} bank file · ${workers}`;
    case "supplement_total":
      return `The ${period} supplementary file · ${workers}`;
    case "item":
      return `${name}'s pay in the ${period} bank file`;
    case "supplement_item":
      return `${name}'s pay in the ${period} supplementary file`;
    case "outside_file":
      return `${name}'s ${period} pay, paid outside the file`;
  }
}

function CandidateChoice({
  line,
  candidate,
  canEdit,
  today,
}: {
  line: DebitLine;
  candidate: PayoutCandidate;
  canEdit: boolean;
  today: string;
}) {
  const label = describeCandidate(candidate);
  return (
    <li
      className="flex min-w-0 flex-col gap-2 rounded-lg border border-line p-3"
      data-testid="payout-candidate"
    >
      <span className="text-sm font-semibold break-words">
        {label.charAt(0).toUpperCase() + label.slice(1)}
      </span>
      <span className="text-xs text-fg-muted">
        File made {formatDate(candidate.madeOn)} · {formatNaira(candidate.amountKobo)}
      </span>
      {canEdit ? (
        <details className="text-sm">
          <summary className="cursor-pointer font-medium text-signal">
            {candidate.basis === "outside_file" ? "Paid outside the file" : "Accept match"}
          </summary>
          <div className="mt-2">
            {candidate.basis === "outside_file" ? (
              <MarkPaidOutsideForm
                itemId={candidate.targetId}
                runId={candidate.runId}
                lineId={line.id}
                today={today}
                minDate={today}
              />
            ) : (
              <ConfirmPayoutMatchForm
                lineId={line.id}
                basis={candidate.basis}
                targetId={candidate.targetId}
                runId={candidate.runId}
                label={label}
              />
            )}
          </div>
        </details>
      ) : null}
    </li>
  );
}

async function MoneyOutPage({
  searchParams,
}: {
  searchParams: PageProps<"/app/collections/money-out">["searchParams"];
}) {
  const say = await pageSay();
  const [session, query] = await Promise.all([getPageSession(), searchParams]);
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const canEdit = hasAnyPack(access, PAYOUT_MATCHERS);
  // Slice 12.0: without Clients and billing the page is part of Pay staff.
  const header = billingOff(access) ? (
    <PageHeader
      back={{ href: "/app/payroll", label: say("Pay {staff}") }}
      eyebrow={say("Pay {staff}")}
      title="Salary payments"
      description="Salary debits on your bank statements, matched to the payroll bank files they paid. An exact match is made for you; the rest wait here for you to decide."
    />
  ) : (
    <PageHeader
      back={{ href: "/app/collections", label: "Money in" }}
      eyebrow="Money in"
      title="Money out"
      description="Salary debits on your bank statements, matched to the payroll bank files they paid. An exact match is made for you; the rest wait here for you to decide."
    />
  );
  if (!canEdit) {
    return (
      <>
        {header}
        <p className="m-0 text-sm text-fg-muted" data-testid="summary-only">
          {say(
            "Statement lines name {workers} and accounts: the owner and Finance see them here. The Pay step of each payroll run shows whether its bank file was matched.",
          )}
        </p>
      </>
    );
  }

  const supabase = await createServerSupabase();
  const data = await loadMoneyOut(supabase, organisationId);
  const tabParam = first(query.tab);
  const tab: Tab = TABS.includes(tabParam as Tab) ? (tabParam as Tab) : "suggested";
  const counts: Record<Tab, number> = {
    suggested: data.suggested.length,
    matched: data.matched.length,
    unmatched: data.unmatched.length,
  };
  const today = lagosToday();
  const person = (id: string | null) => (id && data.people.get(id)) || "a manager";

  return (
    <>
      {header}
      <nav aria-label="Money out" className="flex flex-wrap gap-2">
        {TABS.map((t) => (
          <Link
            key={t}
            href={`${PATH}?tab=${t}`}
            aria-current={t === tab ? "page" : undefined}
            className={cn(
              "rounded-lg border px-3 py-2 text-sm font-medium no-underline",
              t === tab ? "border-foreground text-foreground" : "border-line text-fg-muted",
            )}
            data-testid={`tab-${t}`}
          >
            {TAB_LABEL[t]} · {counts[t]}
          </Link>
        ))}
      </nav>

      {tab === "suggested" ? (
        data.suggested.length === 0 ? (
          <EmptyState
            message="No salary debit is waiting for you."
            noAction="A tab of the queue above; imports happen on Bank statements."
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {data.suggested.map(({ line, proposal }) => (
              <li
                key={line.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="suggested-debit"
              >
                <DebitHead line={line} />
                <p className="m-0 text-sm">
                  <Status tone="action">Suggested match</Status>{" "}
                  <span data-testid="suggested-reason">{proposal.reason}</span>
                </p>
                <ul className="m-0 grid list-none gap-2 p-0 sm:grid-cols-2">
                  {proposal.candidates.map((c) => (
                    <CandidateChoice
                      key={`${c.basis}-${c.targetId}`}
                      line={line}
                      candidate={c}
                      canEdit={canEdit}
                      today={today}
                    />
                  ))}
                </ul>
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "matched" ? (
        data.matched.length === 0 ? (
          <EmptyState
            message="No salary debit is matched yet."
            noAction="A tab of the queue above; imports happen on Bank statements."
          />
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {data.matched.map(({ line, group }) => (
              <li
                key={line.id}
                className="flex min-w-0 flex-col gap-3 rounded-xl border border-line p-4"
                data-testid="matched-debit"
              >
                <DebitHead line={line} />
                {group ? (
                  <>
                    <p className="m-0 flex flex-wrap items-center gap-2 text-sm">
                      <Status tone="done">Matched</Status>
                      <span className="font-semibold" data-testid="matched-to">
                        {groupLabel(group, data.runs, data.itemNames, say)}
                      </span>
                    </p>
                    <p className="m-0 text-xs text-fg-muted">
                      {group.confirmation === "auto"
                        ? "Matched automatically: an exact match."
                        : `Matched by ${person(group.actorId)}: ${group.reason}`}
                    </p>
                    <details className="text-sm">
                      <summary className="cursor-pointer font-medium text-signal">Reverse</summary>
                      <div className="mt-2">
                        <ReversePayoutMatchForm groupId={group.groupId} runId={group.runId} />
                      </div>
                    </details>
                  </>
                ) : (
                  <p className="m-0 text-sm text-fg-muted">Matched.</p>
                )}
              </li>
            ))}
          </ul>
        )
      ) : null}

      {tab === "unmatched" ? (
        data.unmatched.length === 0 ? (
          <EmptyState
            message="Every debit is matched or waiting for you."
            noAction="A tab of the queue above; nothing is left to do here."
          />
        ) : (
          <>
            <p className="m-0 text-sm text-fg-muted">
              Bank charges, the transfer levy and payments to suppliers equal no payroll file. They
              are listed here and become costs in a later phase.
            </p>
            <ul className="m-0 flex list-none flex-col gap-3 p-0">
              {data.unmatched.map((line) => (
                <li
                  key={line.id}
                  className="flex min-w-0 flex-col gap-2 rounded-xl border border-line p-4"
                  data-testid="unmatched-debit"
                >
                  <DebitHead line={line} />
                  <Status tone="pending">Not matched</Status>
                </li>
              ))}
            </ul>
          </>
        )
      ) : null}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/collections/money-out">) {
  return (
    <RouteGate href={PATH}>
      <MoneyOutPage searchParams={searchParams} />
    </RouteGate>
  );
}
