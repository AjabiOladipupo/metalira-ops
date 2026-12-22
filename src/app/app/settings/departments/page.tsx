import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";

import { PageHeader } from "@/components/page-header";
import { departmentPaths, inTreeOrder, parentChoices } from "@/lib/departments";
import { cn } from "@/lib/utils";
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

/** How far in each level sits. */
const INDENT = [
  "",
  "ml-3 border-l-2 border-line pl-3 sm:ml-6 sm:pl-6",
  "ml-6 border-l-2 border-line pl-3 sm:ml-12 sm:pl-6",
];

/**
 * The departments as a tree: each one followed by those under it, set further in. One flat list,
 * so a department that moves keeps its form, with its "Saved" message and the keyboard focus.
 */
function DepartmentTree({
  departments,
  heads,
}: {
  departments: DepartmentSummary[];
  heads: Option[];
}) {
  const paths = departmentPaths(departments);
  return (
    <ul className="m-0 flex min-w-0 list-none flex-col gap-5 p-0">
      {departments.map((d) => (
        <li
          key={d.id}
          data-level={paths.get(d.id)?.length ?? 1}
          className={cn("min-w-0", INDENT[(paths.get(d.id)?.length ?? 1) - 1])}
        >
          <DepartmentRowForm
            department={d}
            heads={heads}
            parents={parentChoices(departments, d.id)}
          />
        </li>
      ))}
    </ul>
  );
}

/** Add, rename, set the head of and arrange departments. Owner, admin and hr. */
async function Departments() {
  const say = await pageSay();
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
        description={say`${departments.length} ${departments.length === 1 ? "department" : "departments"} · every {employee} belongs to one. Each can have a head and sit under another, 3 levels at most.`}
      />
      <AddDepartmentForm heads={heads} parents={parentChoices(departments, null)} />
      {departments.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          {say(
            "No departments yet. Add one above, or import {a staff|adj} list and its departments come in with it.",
          )}
        </p>
      ) : (
        <DepartmentTree departments={departments} heads={heads} />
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
