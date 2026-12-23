import Link from "next/link";

import { Button } from "@/components/ui/button";
import { formatMinutes } from "@/lib/billing/pricing";
import {
  dayCount,
  NO_RATE_YET,
  RATE_WAIT_LIMIT_DAYS,
  waitingText,
  type WaitingContract,
} from "@/lib/billing/waiting-rates";
import type { Say } from "@/lib/words";

/**
 * Slice 13.7: work done before its rates were agreed. Days and hours only: there is no price yet,
 * so nothing here is an amount and none of it is in the totals on this page.
 */
export function WaitingRates({
  rows,
  mayAgree,
  say,
}: {
  rows: readonly WaitingContract[];
  /** Agreeing rates is for those who set them (owner, super admin, admin, operations manager). */
  mayAgree: boolean;
  say: Say;
}) {
  if (rows.length === 0) return null;
  const days = rows.reduce((n, r) => n + r.days, 0);
  return (
    <section
      id="no-rate"
      aria-labelledby="no-rate-heading"
      className="flex flex-col gap-3 rounded-xl border border-line bg-surface p-4"
      data-testid="no-rate-agreed"
    >
      <div className="flex flex-col gap-1">
        <h2 id="no-rate-heading" className="m-0 type-h3">
          {NO_RATE_YET}
          {days > 0 ? `: ${dayCount(days)}` : ""}
        </h2>
        <p className="m-0 text-sm text-fg-muted">
          This work is kept off invoices and out of the totals here until you agree a price. Each day
          then takes the price for its own date.
        </p>
      </div>
      <ul className="m-0 flex list-none flex-col divide-y divide-line p-0">
        {rows.map((r) => {
          const base = `/app/clients/${r.clientId}/contracts/${r.contractId}`;
          return (
            <li
              key={r.contractId}
              className="flex flex-wrap items-center justify-between gap-3 py-3 last:pb-0"
            >
              <span className="flex min-w-0 flex-[1_1_16rem] flex-col gap-0.5">
                <span className="font-semibold break-words">
                  {r.clientName}
                  {r.siteNames.length > 0 ? (
                    <span className="font-normal text-fg-muted">
                      {" "}
                      · {r.siteNames.slice(0, 2).join(", ")}
                      {r.siteNames.length > 2 ? ` and ${r.siteNames.length - 2} more` : ""}
                    </span>
                  ) : null}
                </span>
                <span className="text-sm">
                  {waitingText(r)}
                  {r.monthly
                    ? say(" (calendar days: this client pays by the month)")
                    : r.workedMinutes > 0
                      ? `, ${formatMinutes(r.workedMinutes)}${r.overtimeMinutes > 0 ? ` and ${formatMinutes(r.overtimeMinutes)} overtime` : ""}`
                      : ""}
                  .
                </span>
                {r.ageDays > RATE_WAIT_LIMIT_DAYS ? (
                  <span className="text-sm font-medium">
                    Waiting too long: agree a price, or mark the days &quot;Won&apos;t be
                    billed&quot;.
                  </span>
                ) : null}
              </span>
              {mayAgree ? (
                <Button asChild variant="outline" className="h-11 px-4">
                  <Link href={`${base}/agree`} aria-label={`Agree rates with ${r.clientName}`}>
                    Agree rates
                  </Link>
                </Button>
              ) : (
                <Button asChild variant="outline" className="h-11 px-4">
                  <Link href={`${base}?tab=rates`} aria-label={`Open ${r.clientName}'s contract`}>
                    Open the contract
                  </Link>
                </Button>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
