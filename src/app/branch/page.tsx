import Link from "next/link";
import { Suspense } from "react";

import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { loadBranchStaff } from "@/server/people/branch-staff";

export default function BranchStaffPage() {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading your staff.</p>}>
      <StaffList />
    </Suspense>
  );
}

async function StaffList() {
  const { company, staff } = await loadBranchStaff();
  return (
    <>
      <div className="flex flex-col gap-1">
        <h1 className="m-0 type-h1">
          {staff.length} {staff.length === 1 ? "person" : "people"} at your branches
        </h1>
        <p className="m-0 text-sm text-fg-muted">
          {company}. Your role is limited to your branches.
        </p>
      </div>
      {staff.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          Nobody is mapped to your branches. Ask an owner to check them.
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
