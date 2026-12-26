import { Suspense } from "react";

import { loadBranchPlaces, loadBranchToday } from "@/server/people/branch-work";

export default function BranchTodayPage() {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading today.</p>}>
      <Today />
    </Suspense>
  );
}

async function Today() {
  const { shifts, time_zone: timeZone } = await loadBranchPlaces();
  if (!shifts) return <p className="m-0 text-sm">Your company has shifts switched off.</p>;
  const rows = await loadBranchToday();
  const time = (at: string) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(
      new Date(at),
    );
  const inCount = rows.filter((r) => r.in_at).length;
  return (
    <>
      <h1 className="m-0 type-h1">
        {inCount} of {rows.length} clocked in today
      </h1>
      <ul className="m-0 flex list-none flex-col divide-y p-0">
        {rows.map((r) => (
          <li key={r.assignment_id} className="flex justify-between gap-3 py-2">
            <span className="flex flex-col">
              <span className="font-medium">{r.name}</span>
              <span className="text-sm text-fg-muted">
                {r.place} · {r.post} · {time(r.starts_at)} to {time(r.ends_at)}
              </span>
            </span>
            <span className="text-right text-sm">
              {r.in_at ? `In ${time(r.in_at)}` : "Not clocked in"}
              {r.out_at ? `, out ${time(r.out_at)}` : ""}
            </span>
          </li>
        ))}
      </ul>
      {rows.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">Nobody is on the rota at your branches today.</p>
      ) : null}
    </>
  );
}
