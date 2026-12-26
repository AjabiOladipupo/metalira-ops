import { Suspense } from "react";

import { formatDate } from "@/lib/dates";
import { loadBranchLeave, loadBranchPlaces } from "@/server/people/branch-work";

import { DecideLeaveForm } from "../forms";

export default function BranchLeavePage() {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading leave.</p>}>
      <Leave />
    </Suspense>
  );
}

const STATUS: Record<string, string> = {
  pending_line_manager: "Waiting for the line manager",
  pending_hr: "With HR",
  approved: "Approved",
};

async function Leave() {
  const { people } = await loadBranchPlaces();
  if (!people) return <p className="m-0 text-sm">Your company has People switched off.</p>;
  const requests = await loadBranchLeave();
  const mine = requests.filter((r) => r.can_decide).length;
  return (
    <>
      <h1 className="m-0 type-h1">
        {mine} {mine === 1 ? "request waits" : "requests wait"} for you
      </h1>
      <ul className="m-0 flex list-none flex-col divide-y p-0">
        {requests.map((r) => (
          <li key={r.id} className="flex flex-col gap-2 py-3">
            <div className="flex justify-between gap-3">
              <span className="flex flex-col">
                <span className="font-medium">{r.name}</span>
                <span className="text-sm text-fg-muted">
                  {r.type} · {formatDate(r.start_date)} to {formatDate(r.end_date)} · {r.days}{" "}
                  {r.days === 1 ? "day" : "days"}
                </span>
              </span>
              <span className="text-right text-sm">{STATUS[r.status] ?? r.status}</span>
            </div>
            {r.can_decide ? <DecideLeaveForm requestId={r.id} name={r.name} /> : null}
          </li>
        ))}
      </ul>
      {requests.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">No leave to show for your branches.</p>
      ) : null}
    </>
  );
}
