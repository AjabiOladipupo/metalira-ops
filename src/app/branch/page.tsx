import Link from "next/link";
import { Suspense } from "react";

import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { loadBranchStaff } from "@/server/people/branch-staff";
import { loadBranchHours, loadBranchLeave, loadBranchPlaces } from "@/server/people/branch-work";

export default function BranchStaffPage({ searchParams }: PageProps<"/branch">) {
  return (
    <>
      <Suspense fallback={null}>
        <Waiting />
      </Suspense>
      <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading your staff.</p>}>
        <StaffList searchParams={searchParams} />
      </Suspense>
    </>
  );
}

/** The inbox of a limited manager: what waits for them, at their branches only. */
async function Waiting() {
  const { today, people } = await loadBranchPlaces();
  if (!people) return null;
  const from = new Date(Date.parse(`${today}T00:00:00Z`) - 31 * 86_400_000)
    .toISOString()
    .slice(0, 10);
  const [leave, hours] = await Promise.all([loadBranchLeave(), loadBranchHours(from, today)]);
  const rows = [
    {
      href: `${BRANCH_HOME_PATH}/leave`,
      n: leave.filter((r) => r.can_decide).length,
      one: "leave request waits for you",
      many: "leave requests wait for you",
    },
    {
      href: `${BRANCH_HOME_PATH}/hours`,
      n: hours.filter((d) => !d.mine && (d.status === "pending" || d.status === "disputed")).length,
      one: "day of hours waits for you",
      many: "days of hours wait for you",
    },
  ].filter((r) => r.n > 0);
  if (rows.length === 0) return null;
  return (
    <section aria-label="Waiting for you" className="flex flex-col divide-y rounded-lg border">
      {rows.map((r) => (
        <Link key={r.href} href={r.href} className="flex min-h-11 items-center px-3 text-sm">
          {r.n} {r.n === 1 ? r.one : r.many}
        </Link>
      ))}
    </section>
  );
}

async function StaffList({ searchParams }: { searchParams: PageProps<"/branch">["searchParams"] }) {
  const raw = (await searchParams).q;
  const q = (typeof raw === "string" ? raw : "").trim().toLowerCase().slice(0, 100);
  const { company, staff: everyone } = await loadBranchStaff();
  // Search looks only through the people already listed here.
  const staff = q
    ? everyone.filter((p) =>
        `${p.first_name} ${p.last_name} ${p.staff_id}`.toLowerCase().includes(q),
      )
    : everyone;
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="m-0 type-h1">
          {everyone.length} {everyone.length === 1 ? "person" : "people"} at your branches
        </h1>
        <p className="m-0 text-sm text-fg-muted">
          {company}. Your role is limited to your branches.
        </p>
      </div>
      <form role="search" className="flex gap-2">
        <input
          type="search"
          name="q"
          defaultValue={q}
          aria-label="Search your staff by name or staff ID"
          placeholder="Name or staff ID"
          className="h-11 min-w-0 flex-1 rounded-lg border bg-background px-3 text-sm"
        />
        <button type="submit" className="h-11 rounded-lg border px-4 text-sm">
          Search
        </button>
      </form>
      {staff.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {q
            ? "Nobody at your branches matches."
            : "Nobody is mapped to your branches. Ask an owner to check them."}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col divide-y p-0">
          {staff.map((person) => (
            <li key={person.id}>
              <Link
                href={`${BRANCH_HOME_PATH}/${person.id}`}
                className="flex min-h-11 flex-col justify-center py-2"
              >
                <span className="font-medium">
                  {person.first_name} {person.last_name}
                </span>
                <span className="text-sm text-fg-muted">
                  {[person.staff_id, person.job_title, person.places.join(", ")]
                    .filter(Boolean)
                    .join(" · ")}
                </span>
              </Link>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
