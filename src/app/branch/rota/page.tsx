import Link from "next/link";
import { Suspense } from "react";

import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { loadBranchStaff } from "@/server/people/branch-staff";
import { loadBranchPlaces, loadBranchRota } from "@/server/people/branch-work";

import { AssignForm, PublishForm, RemoveForm } from "../forms";

export default function BranchRotaPage({ searchParams }: PageProps<"/branch/rota">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading the rota.</p>}>
      <Rota searchParams={searchParams} />
    </Suspense>
  );
}

const shift = (date: string, days: number) =>
  new Date(Date.parse(`${date}T00:00:00Z`) + days * 86_400_000).toISOString().slice(0, 10);
const monday = (date: string) =>
  shift(date, -((new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7));

async function Rota({ searchParams }: { searchParams: PageProps<"/branch/rota">["searchParams"] }) {
  const params = await searchParams;
  const { places, shifts, today, time_zone: timeZone } = await loadBranchPlaces();
  if (!shifts) return <p className="m-0 text-sm">Your company has shifts switched off.</p>;
  const place = places.find((p) => p.id === params.place) ?? places[0];
  if (!place) return <p className="m-0 text-sm">You have no branches. Ask an owner.</p>;
  const asked = typeof params.week === "string" && /^\d{4}-\d{2}-\d{2}$/.test(params.week);
  const week = monday(
    asked && !Number.isNaN(Date.parse(params.week as string)) ? (params.week as string) : today,
  );
  const [rota, { staff }] = await Promise.all([loadBranchRota(place.id, week), loadBranchStaff()]);
  const now = new Date();
  const href = (placeId: string, weekStart: string) =>
    `${BRANCH_HOME_PATH}/rota?place=${placeId}&week=${weekStart}`;
  const time = (at: string) =>
    new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit", timeZone }).format(
      new Date(at),
    );
  return (
    <>
      <h1 className="m-0 type-h1">
        {place.name}, week of {formatDate(week)}
      </h1>
      <div className="flex flex-wrap gap-2 text-sm">
        {places.length > 1
          ? places.map((p) => (
              <Link
                key={p.id}
                href={href(p.id, week)}
                aria-current={p.id === place.id ? "page" : undefined}
                className="flex min-h-11 items-center rounded-lg border px-3 aria-[current=page]:border-foreground"
              >
                {p.name}
              </Link>
            ))
          : null}
        <Link href={href(place.id, shift(week, -7))} className="flex min-h-11 items-center px-2">
          Week before
        </Link>
        <Link href={href(place.id, shift(week, 7))} className="flex min-h-11 items-center px-2">
          Week after
        </Link>
      </div>
      <p className="m-0 text-sm text-fg-muted">
        {rota.version ? `Published, version ${rota.version}.` : "Not published yet."}
      </p>
      {rota.slots.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">No posts need anyone here this week.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y p-0">
          {rota.slots.map((slot) => {
            const filled = slot.people.length + slot.others;
            const label = `${slot.post_name}, ${formatDate(slot.date)}`;
            return (
              <li key={`${slot.post_id}-${slot.date}`} className="flex flex-col gap-2 py-3">
                <h2 className="m-0 type-h3">{label}</h2>
                <p className="m-0 text-sm text-fg-muted">
                  {filled} of {slot.required} filled
                  {slot.others > 0 ? `, ${slot.others} from another branch` : ""}
                </p>
                {slot.people.map((p) => (
                  <div key={p.assignment_id} className="flex items-center justify-between gap-3">
                    <span className="text-sm">
                      {p.name}, {time(p.starts_at)} to {time(p.ends_at)}
                    </span>
                    {!p.mine && new Date(p.starts_at) > now ? (
                      <RemoveForm assignmentId={p.assignment_id} name={p.name} />
                    ) : null}
                  </div>
                ))}
                {slot.date >= today && filled < slot.required ? (
                  <AssignForm
                    postId={slot.post_id}
                    date={slot.date}
                    label={label}
                    people={staff
                      .filter((s) => !slot.people.some((p) => p.worker_id === s.id))
                      .map((s) => ({ value: s.id, label: `${s.first_name} ${s.last_name}` }))}
                  />
                ) : null}
              </li>
            );
          })}
        </ul>
      )}
      {shift(week, 6) >= today ? <PublishForm siteId={place.id} weekStart={week} /> : null}
    </>
  );
}
