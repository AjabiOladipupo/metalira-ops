import type { FitLine } from "@/lib/revenue/cost-dashboard";
import type { Say } from "@/lib/words";

import { figureText, markText } from "../../revenue/_components/figures";

const EMPTY: Record<NonNullable<FitLine["empty"]>, string> = {
  not_worked_out: "None worked out yet",
  none: "None this month",
  no_hours: "Not shared yet: no approved hours",
  not_shared: "Not shared yet: nothing to share it by",
};

/** The parts of Money overview's "Other costs", with the marks that page gives them. */
export function CostFitTable({ lines, say }: { lines: readonly FitLine[]; say: Say }) {
  const label: Record<FitLine["id"], string> = {
    logged: "Costs logged",
    materials: "Materials from your stores",
    office_pay: say("{Office} {staff|adj} pay"),
    overhead_share: say("This {site}'s share of overheads, with {office} {staff|adj} pay"),
    other: "Other costs in Money overview",
  };
  return (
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
              {l.empty ? EMPTY[l.empty] : figureText(l.figure)}
              {!l.empty &&
              l.figure.kobo !== null &&
              (l.figure.estimate || l.figure.approvedOnly) ? (
                <span className="block type-caption font-normal text-fg-muted">
                  {markText(l.figure)}
                </span>
              ) : null}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
