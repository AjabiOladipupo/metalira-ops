import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, toKobo } from "@/lib/money";
import {
  STAND_IN_KIND_LABEL,
  STAND_IN_STATE_LABEL,
  type StandInItem,
} from "@/lib/stand-ins";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadStandInOverview, loadStandInWaiting } from "@/server/people/stand-ins";

import { RouteGate } from "../_shell/slots";
import { EndStandIn, NameStandIn, StandInDecision } from "./forms";

export const metadata: Metadata = { title: "Stand-ins" };

const hours = (minutes: number) => `${Math.floor(minutes / 60)}h ${minutes % 60}m`;

function detail(item: StandInItem): string {
  switch (item.kind) {
    case "leave_line":
    case "leave_hr":
    case "extra_leave":
      return `${item.leave_type} · ${formatDate(item.start_date!)} to ${formatDate(item.end_date!)} · ${item.days} ${item.days === 1 ? "day" : "days"}${item.certificate ? " · needs a certificate check, so leave it for HR" : ""}`;
    case "claim":
    case "extra_expense":
      return `${formatNaira(toKobo(item.amount_kobo!))} · ${formatDate(item.spent_on!)} · ${item.note}`;
    case "hours":
      return `${formatDate(item.work_date!)} · ${hours(item.worked_minutes!)} worked · ${hours(item.ot_minutes!)} overtime · ${item.late_minutes} minutes late`;
    case "shift":
      return `${formatDate(item.shift_date!)} at ${item.site_name}${item.from_name ? ` · from ${item.from_name}` : " · open shift"}`;
  }
}

async function Body() {
  const active = (await getPageSession())?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const [overview, waiting] = await Promise.all([
    loadStandInOverview(supabase, active.organisationId),
    loadStandInWaiting(supabase, active.organisationId),
  ]);
  return (
    <>
      {waiting.length > 0 ? (
        <section aria-labelledby="si-waiting" className="flex flex-col gap-3">
          <h2 id="si-waiting" className="m-0 type-h3">
            Waiting for you as stand-in
          </h2>
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {waiting.map((item) => (
              <li
                key={`${item.kind}-${item.id}`}
                data-testid="stand-in-item"
                className="flex flex-col gap-2 rounded-xl border border-line p-4"
              >
                <p className="m-0 text-xs font-medium text-fg-muted">
                  {STAND_IN_KIND_LABEL[item.kind]} · for {item.for}
                </p>
                <h3 className="m-0 text-base font-semibold break-words">{item.worker_name}</h3>
                <p className="m-0 text-sm break-words">{detail(item)}</p>
                {item.kind === "claim" || item.kind === "extra_expense" ? (
                  <a
                    href={`/app/stand-ins/receipt/${item.id}?as=${item.stand_in_id}`}
                    target="_blank"
                    rel="noreferrer"
                    className="min-h-11 self-start py-2.5 text-sm font-medium underline"
                  >
                    See the receipt
                  </a>
                ) : null}
                <StandInDecision item={item} />
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {overview.can_name ? (
        <section aria-labelledby="si-name" className="flex flex-col gap-3">
          <h2 id="si-name" className="m-0 type-h3">
            While you are away
          </h2>
          <NameStandIn people={overview.people} today={overview.today} />
          <p className="m-0 max-w-md text-sm text-fg-muted">
            Another manager can approve what you could: leave, expense claims (not the Finance step),
            hours and shift requests. Never payroll or bank changes. Up to 30 days.
          </p>
        </section>
      ) : null}

      <section aria-labelledby="si-list" className="flex flex-col gap-3">
        <h2 id="si-list" className="m-0 type-h3">
          Stand-ins
        </h2>
        {overview.records.length === 0 ? (
          <p className="m-0 text-sm text-fg-muted">No stand-ins yet.</p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-3 p-0">
            {overview.records.map((r) => (
              <li key={r.id} className="flex flex-col gap-2 rounded-xl border border-line p-4">
                <span className="font-semibold break-words">
                  {r.stand_in}, for {r.for}
                </span>
                <span className="text-sm text-fg-muted">
                  {formatDate(r.start_date)} to {formatDate(r.end_date)} ·{" "}
                  {STAND_IN_STATE_LABEL[r.state] ?? r.state}
                </span>
                {r.can_end ? <EndStandIn id={r.id} /> : null}
              </li>
            ))}
          </ul>
        )}
      </section>

      {overview.given.length > 0 ? (
        <section aria-labelledby="si-given" className="flex flex-col gap-3">
          <h2 id="si-given" className="m-0 type-h3">
            Decided as stand-in
          </h2>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {overview.given.map((g) => (
              <li key={g.id} className="text-sm break-words">
                {formatDate(lagosToday(new Date(g.at)))} · {STAND_IN_KIND_LABEL[g.kind]} ·{" "}
                {g.worker_name} · {g.approved ? "Approved" : "Not approved"} by {g.by}, for {g.for}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

/** Slice 4.2b: name someone to approve while you are away, and decide what you were named for. */
export default function Page() {
  return (
    <RouteGate href="/app/stand-ins">
      <div className="flex w-full max-w-2xl flex-col gap-4">
        <PageHeader
          back={{ href: "/app/inbox", label: "Inbox" }}
          title="Stand-ins"
          description="Who approves while a manager is away."
        />
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Body />
        </Suspense>
      </div>
    </RouteGate>
  );
}
