import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { inTreeOrder, parentChoices } from "@/lib/departments";
import {
  loadHeadOptions,
  loadPeopleDirectory,
  type DepartmentSummary,
  type Option,
} from "@/server/people/people-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { AddDepartmentForm, DepartmentRowForm } from "./department-forms";

export const metadata: Metadata = { title: "Departments" };

/** One level of the tree, each department followed by those under it. 3 levels at most. */
function Branch({
  parentId,
  departments,
  heads,
}: {
  parentId: string | null;
  departments: DepartmentSummary[];
  heads: Option[];
}) {
  const here = departments.filter((d) => d.parentId === parentId);
  if (here.length === 0) return null;
  return (
    <ul
      className={
        parentId === null
          ? "m-0 flex min-w-0 list-none flex-col gap-5 p-0"
          : "m-0 mt-5 flex min-w-0 list-none flex-col gap-5 border-l-2 border-line p-0 pl-3 sm:pl-6"
      }
    >
      {here.map((d) => (
        <li key={d.id} className="min-w-0">
          <DepartmentRowForm
            department={d}
            heads={heads}
            parents={parentChoices(departments, d.id)}
          />
          <Branch parentId={d.id} departments={departments} heads={heads} />
        </li>
      ))}
    </ul>
  );
}

/** Add, rename, set the head of and arrange departments. Owner, admin and hr. */
async function Departments() {
  const ctx = await peoplePageContext();
  const [directory, heads] = await Promise.all([
    loadPeopleDirectory(ctx.supabase, ctx.organisationId, ctx.today),
    loadHeadOptions(ctx.supabase, ctx.organisationId),
  ]);
  const departments = inTreeOrder(directory.departments);

  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="Departments"
        description={`${departments.length} ${departments.length === 1 ? "department" : "departments"} · every employee belongs to one. Each can have a head and sit under another, 3 levels at most.`}
      />
      <AddDepartmentForm heads={heads} parents={parentChoices(departments, null)} />
      {departments.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          No departments yet. Add one above, or import a staff list and its departments come in with
          it.
        </p>
      ) : (
        <Branch parentId={null} departments={departments} heads={heads} />
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/settings/departments">
      <Departments />
    </RouteGate>
  );
}
