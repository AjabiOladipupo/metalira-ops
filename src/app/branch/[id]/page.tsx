import { notFound } from "next/navigation";
import { Suspense } from "react";
import { z } from "zod";

import { BackLink } from "@/components/back-link";
import { BRANCH_HOME_PATH } from "@/lib/auth/routes";
import { formatDate } from "@/lib/dates";
import { loadBranchStaff } from "@/server/people/branch-staff";

export default function BranchPersonPage({ params }: PageProps<"/branch/[id]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Loading.</p>}>
      <Person params={params} />
    </Suspense>
  );
}

const words = (value: string | null) => (value ? value.replaceAll("_", " ") : null);

async function Person({ params }: { params: Promise<{ id: string }> }) {
  const id = z.uuid().safeParse((await params).id);
  if (!id.success) notFound();
  const person = (await loadBranchStaff(id.data)).staff[0];
  // Someone outside their branches reads the same as someone who doesn't exist.
  if (!person) notFound();
  const rows: [string, string | null][] = [
    ["Staff ID", person.staff_id],
    ["Job title", person.job_title],
    ["Department", person.department_name],
    ["Category", words(person.category)],
    ["Employment", words(person.employment_type)],
    ["Status", words(person.status)],
    ["Start date", person.start_date ? formatDate(person.start_date) : null],
    ["Branches", person.places.join(", ")],
    ["Phone", person.phone],
    ["Email", person.email],
  ];
  return (
    <>
      <BackLink href={BRANCH_HOME_PATH} label="Your staff" />
      <h1 className="m-0 type-h1">
        {person.first_name} {person.last_name}
      </h1>
      <dl className="m-0 flex flex-col divide-y">
        {rows.map(([label, value]) => (
          <div key={label} className="flex justify-between gap-4 py-2">
            <dt className="text-sm text-fg-muted">{label}</dt>
            <dd className="m-0 inline-block text-right text-sm break-words first-letter:uppercase">
              {value || "Not recorded"}
            </dd>
          </div>
        ))}
      </dl>
    </>
  );
}
