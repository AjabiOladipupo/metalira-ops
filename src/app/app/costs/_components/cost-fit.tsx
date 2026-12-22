import Link from "next/link";

import type { Kobo } from "@/lib/money";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { monthLabel, type Month } from "@/lib/revenue/costs";
import type { FitLine } from "@/lib/revenue/cost-dashboard";
import { createServerSupabase } from "@/lib/supabase/server";
import { pageSay } from "@/server/identity/company-words";
import { getPageSession } from "@/server/identity/session";
import { loadCostFit } from "@/server/revenue/cost-dashboard";
import { redirect } from "next/navigation";

import { figureText } from "../../revenue/_components/figures";
import { MarginNotes } from "../../revenue/_components/overview";

/**
 * "How this fits Money overview" (slice 13.12): that page's "Other costs" for the same month and
 * site, and the parts of it that aren't in "Costs logged". It loads after the rest: pay is worked
 * out for it.
 */
export async function CostFitSection({
  month,
  thisMonth,
  site,
  logged,
}: {
  month: Month;
  thisMonth: Month;
  site: { id: string; name: string } | null;
  logged: Kobo;
}) {
  const say = await pageSay();
  const session = await getPageSession();
  if (!session?.active) redirect(NO_ACCESS_PATH);
  const { organisationId, access } = session.active;
  const supabase = await createServerSupabase();
  const { lines, notes } = await loadCostFit(supabase, organisationId, access, {
    month,
    siteId: site?.id ?? null,
    logged,
    thisMonth,
  });
  const label: Record<FitLine["id"], string> = {
    logged: "Costs logged",
    materials: "Materials from your stores",
    office_pay: say("{Office} {staff|adj} pay"),
    overhead_share: say("This {site}'s share of overheads, with {office} {staff|adj} pay"),
    other: "Other costs in Money overview",
  };
  const query = new URLSearchParams({ month: month.slice(0, 7) });
  if (site) query.set("site", site.id);
  return (
    <section
      aria-labelledby="cost-fit"
      data-testid="cost-fit"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-line p-4 sm:p-5"
    >
      <div className="flex flex-col gap-0.5">
        <h2 id="cost-fit" className="m-0 type-h3">
          How this fits Money overview
        </h2>
        <p className="m-0 type-caption text-fg-muted">
          {site ? `${site.name}, ` : ""}
          {monthLabel(month)}. <Link href={`/app/revenue?${query.toString()}`}>Money overview</Link>{" "}
          {say("also counts materials and {office} {staff|adj} pay.")}
        </p>
      </div>
      {lines ? (
        <table className="w-full max-w-2xl border-collapse text-sm">
          <caption className="sr-only">How costs logged fit Money overview</caption>
          <tbody>
            {lines.map((l) => (
              <tr
                key={l.id}
                data-testid={`fit-${l.id}`}
                className={
                  l.id === "other"
                    ? "border-t border-foreground font-semibold"
                    : "border-t border-line first:border-t-0"
                }
              >
                <th scope="row" className="py-2 pr-4 text-left font-[inherit]">
                  {label[l.id]}
                </th>
                <td className="py-2 text-right tabular-nums">
                  {figureText(l.figure)}
                  {l.figure.estimate && l.figure.kobo !== null ? (
                    <span className="block type-caption font-normal text-fg-muted">Estimate</span>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      ) : (
        <p className="m-0 text-sm" role="alert">
          Not shown: the figures couldn&apos;t be matched just now. Reload the page to try again.
        </p>
      )}
      {notes.length > 0 ? (
        <MarginNotes>
          {notes.map((n) => (
            <li key={n.id}>{n.text}</li>
          ))}
        </MarginNotes>
      ) : null}
    </section>
  );
}
