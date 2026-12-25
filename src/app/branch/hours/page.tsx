import { Suspense } from "react";

import { formatDate } from "@/lib/dates";
import { loadBranchHours, loadBranchPlaces } from "@/server/people/branch-work";

import { DecideHoursForm } from "../forms";

export default function BranchHoursPage() {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading hours.</p>}>
      <Hours />
    </Suspense>
  );
}

const hm = (minutes: number) => `${Math.floor(minutes / 60)}h ${minutes % 60}m`;

async function Hours() {
  const { today, people, shifts } = await loadBranchPlaces();
  if (!people) return <p className="m-0 text-sm">Your company has People switched off.</p>;
  if (!shifts) return <p className="m-0 text-sm">Your company has shifts switched off.</p>;
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 31 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const days = await loadBranchHours(from, today);
  const waiting = days.filter((d) => d.status === "pending" || d.status === "disputed");
  return (
    <>
      <h1 className="m-0 type-h1">
        {waiting.length} {waiting.length === 1 ? "day" : "days"} waiting
      </h1>
      <p className="m-0 text-sm text-fg-muted">
        Hours worked at your branches in the last 31 days.
      </p>
      <ul className="m-0 flex list-none flex-col divide-y p-0">
        {days.map((d) => (
          <li key={d.id} className="flex flex-col gap-2 py-3">
            <div className="flex justify-between gap-3">
              <span className="flex flex-col">
                <span className="font-medium">{d.name}</span>
                <span className="text-sm text-fg-muted">
                  {formatDate(d.date)} · {d.place}
                </span>
              </span>
              <span className="text-right text-sm">
                {hm(d.worked_minutes)}
                {d.ot_minutes > 0 ? ` + ${hm(d.ot_minutes)} overtime` : ""}
                <br />
                {d.status}
              </span>
            </div>
            {d.exceptions.length > 0 ? (
              <p className="m-0 text-sm text-fg-muted">
                {d.exceptions.map((e) => e.replaceAll("_", " ")).join(", ")}
              </p>
            ) : null}
            {d.status === "disputed" || (d.status === "pending" && d.needs_review) ? (
              <p className="m-0 text-sm text-fg-muted">
                {d.status === "disputed" ? "Disputed" : "Needs a closer look"}. An owner or another
                manager decides this day on Timesheets.
              </p>
            ) : !d.mine && d.status === "pending" ? (
              <DecideHoursForm lineId={d.id} name={d.name} />
            ) : null}
          </li>
        ))}
      </ul>
    </>
  );
}
