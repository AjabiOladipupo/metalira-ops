import Link from "next/link";

import { AGEING_BUCKET_LABEL, OVERDUE_BUCKETS, type Ageing } from "@/lib/billing/ageing";
import { formatNaira } from "@/lib/money";

const invoices = (n: number) => `${n} ${n === 1 ? "invoice" : "invoices"}`;

/**
 * The Collections board's ageing tiles (slice 6.8, decision 13): the four overdue buckets by days
 * past the due date (1–30, 31–60, 61–90, over 90; the board's "0–30" reads 1–30, since day 0 is
 * the due date), then "Not due yet" and the total outstanding as their own figures.
 */
export function AgeingTiles({ ageing, href }: { ageing: Ageing; href?: string }) {
  return (
    <div className="flex flex-col gap-2">
      <ul className="m-0 grid list-none grid-cols-[repeat(auto-fit,minmax(min(100%,150px),1fr))] gap-3 p-0">
        {OVERDUE_BUCKETS.map((b) => (
          <li
            key={b}
            className="flex flex-col gap-1 rounded-xl border border-line p-4"
            data-testid={`tile-${b}`}
            aria-label={`${AGEING_BUCKET_LABEL[b]} past due`}
          >
            <span className="type-label text-fg-muted">{AGEING_BUCKET_LABEL[b]}</span>
            <span className="font-heading text-xl font-medium tabular-nums">
              {formatNaira(ageing.totals[b].kobo, { whole: true })}
            </span>
            <span className="text-[13px] text-fg-muted">{invoices(ageing.totals[b].count)}</span>
          </li>
        ))}
      </ul>
      <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm">
        <span data-testid="tile-not-due">
          Not due yet: {formatNaira(ageing.totals.not_due.kobo, { whole: true })} ·{" "}
          {invoices(ageing.totals.not_due.count)}
        </span>
        <span data-testid="tile-outstanding">
          Outstanding: {formatNaira(ageing.outstanding.kobo)} · {invoices(ageing.outstanding.count)}
        </span>
        {href ? (
          <Link href={href} className="font-semibold text-signal">
            Ageing by client
          </Link>
        ) : null}
      </p>
      <p className="m-0 text-xs text-fg-muted" data-testid="tile-rounding-note">
        Tiles are rounded to the nearest naira, so they can differ from the outstanding total by a
        naira or two. The outstanding total is exact to the kobo.
      </p>
    </div>
  );
}
