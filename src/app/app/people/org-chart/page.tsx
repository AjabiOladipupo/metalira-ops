import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { loadOrgChart } from "@/server/people/own-fields";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { OrgChartTree } from "./org-chart-tree";

export const metadata: Metadata = { title: "Org chart" };

/**
 * People > Org chart (slice 2.5): who reports to whom, drawn from line managers. Names, job titles
 * and departments only. Managers only; a line manager sees their own people and, by name, the people
 * above them (private.org_chart decides).
 */
async function OrgChart({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/org-chart">["searchParams"];
}) {
  const { view } = await searchParams;
  const ctx = await peoplePageContext();
  const chart = await loadOrgChart(ctx.supabase, ctx.organisationId);
  const people = chart.nodes.filter((n) => n.id.startsWith("w:"));
  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Org chart"
        description={
          chart.scope === "all"
            ? "Who reports to whom, from each person's line manager."
            : "Your team, and the people above you by name."
        }
      />
      {people.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message={
            ctx.canEdit
              ? "Nobody to show yet. Add people and set who each one reports to."
              : "Nobody reports to you yet. An owner or HR sets line managers."
          }
          action={
            ctx.canEdit ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/people">Go to People</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that may not set line managers are told who can."
          help="org-chart"
        />
      ) : (
        <OrgChartTree
          chart={chart}
          canPlace={ctx.canEdit}
          initialView={view === "list" ? "list" : "chart"}
        />
      )}
    </>
  );
}

export default function Page({ searchParams }: PageProps<"/app/people/org-chart">) {
  return (
    <RouteGate href="/app/people/org-chart">
      <OrgChart searchParams={searchParams} />
    </RouteGate>
  );
}
