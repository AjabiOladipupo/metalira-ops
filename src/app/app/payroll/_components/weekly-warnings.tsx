import { formatDate } from "@/lib/dates";
import type { WeeklyAttention } from "@/server/payroll/weekly-attention";

/** Slice 3.9: plain warnings; none of them blocks anything. */
export function WeeklyWarnings({
  attention,
  show,
}: {
  attention: WeeklyAttention | null;
  show: readonly ("unpaid" | "leavers" | "claims")[];
}) {
  if (!attention) return null;
  const lines = [
    ...(show.includes("unpaid")
      ? attention.unpaid.map(
          (u) =>
            `${u.name}: ${u.days} approved ${u.days === 1 ? "day" : "days"} not paid for the week of ${formatDate(u.week_start)}. Prepare that week again.`,
        )
      : []),
    ...(show.includes("leavers") && attention.leavers.length > 0
      ? [
          `Final pay items aren't available for weekly pay: ${attention.leavers.join(", ")} (has a last day).`,
        ]
      : []),
    ...(show.includes("claims") && attention.claims.length > 0
      ? [
          `Approved expense claims a weekly run won't pay: ${attention.claims.join(", ")}. Mark them paid outside payroll.`,
        ]
      : []),
  ];
  if (lines.length === 0) return null;
  return (
    <ul
      data-testid="weekly-warnings"
      className="m-0 flex list-none flex-col gap-1 rounded-xl border border-line p-4 text-sm font-medium"
    >
      {lines.map((l) => (
        <li key={l}>{l}</li>
      ))}
    </ul>
  );
}
