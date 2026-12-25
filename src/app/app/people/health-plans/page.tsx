import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { personHref } from "@/lib/person-tabs";
import { cn } from "@/lib/utils";
import {
  loadHealthPlans,
  loadHealthPlansEnabled,
  loadRegister,
} from "@/server/people/health-plans";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { EnrolmentForm, RemoveForm } from "./forms";

export const metadata: Metadata = { title: "Health plan register" };

const PATH = "/app/people/health-plans";

async function Register({
  searchParams,
}: {
  searchParams: PageProps<"/app/people/health-plans">["searchParams"];
}) {
  const { plan } = await searchParams;
  const { supabase, organisationId, today } = await peoplePageContext();
  const enabled = await loadHealthPlansEnabled(supabase, organisationId);
  const settings = (
    <Button asChild variant="outline">
      <Link href="/app/settings/health-plans">Open Health plans settings</Link>
    </Button>
  );
  if (!enabled) {
    return (
      <EmptyState
        message="The health plan register is switched off."
        action={settings}
        help="health-plans"
      />
    );
  }
  const [plans, { entries, people }] = await Promise.all([
    loadHealthPlans(supabase, organisationId),
    loadRegister(supabase, organisationId),
  ]);
  if (plans.length === 0) {
    return (
      <EmptyState message="Add the plans you use first." action={settings} help="health-plans" />
    );
  }
  const label = new Map(plans.map((p) => [p.id, `${p.providerName} · ${p.planName}`]));
  const offered = (current?: string) =>
    plans
      .filter((p) => !p.retired || p.id === current)
      .map((p) => ({ id: p.id, label: label.get(p.id) ?? "" }));
  const chosen = plans.some((p) => p.id === plan) ? plan : undefined;
  const shown = chosen ? entries.filter((e) => e.planId === chosen) : entries;
  const current = entries.filter(
    (e) => !e.left && e.startsOn <= today && (e.endsOn === null || e.endsOn >= today),
  );
  return (
    <>
      <p className="m-0 text-sm text-fg-muted">
        {new Set(current.map((e) => e.workerId)).size} working people are on a plan today.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {[
          { id: undefined, text: "All plans" },
          ...plans.map((p) => ({ id: p.id, text: label.get(p.id) })),
        ].map((p) => (
          <Link
            key={p.id ?? "all"}
            href={p.id ? `${PATH}?plan=${p.id}` : PATH}
            aria-current={p.id === chosen ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-lg border border-line px-3 text-sm",
              p.id === chosen && "border-foreground font-semibold",
            )}
          >
            {p.text}
          </Link>
        ))}
        {/* A plain link: the route streams the file. */}
        <a href={`${PATH}/export`} className="inline-flex min-h-11 items-center text-sm underline">
          Download CSV
        </a>
      </div>
      <details
        className="rounded-xl border border-foreground px-4 py-2"
        open={entries.length === 0}
      >
        <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
          Add someone
        </summary>
        <div className="py-2">
          <EnrolmentForm
            key={entries.length}
            people={people.filter((p) => p.active)}
            plans={offered()}
          />
        </div>
      </details>
      {shown.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">Nobody is listed here yet.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0">
          {shown.map((e) => (
            <li key={e.id} className="rounded-xl border border-line px-4 py-2">
              <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-1">
                <span className="flex min-w-0 flex-col">
                  <Link
                    href={personHref(e.workerId)}
                    className="inline-flex min-h-11 items-center font-semibold"
                  >
                    {e.workerName}
                  </Link>
                  <span className="text-sm text-fg-muted">
                    {e.staffId}
                    {e.left ? " · Left" : ""}
                  </span>
                </span>
                <span className="flex flex-col text-sm sm:items-end">
                  <span>{label.get(e.planId)}</span>
                  <span className="text-fg-muted">
                    {e.memberNumber ? `${e.memberNumber} · ` : ""}
                    {formatDate(e.startsOn)}
                    {e.endsOn ? ` to ${formatDate(e.endsOn)}` : " onwards"}
                  </span>
                </span>
              </div>
              <details>
                <summary className="flex min-h-11 cursor-pointer items-center text-sm underline">
                  Change
                </summary>
                <div className="flex flex-col gap-3 py-2">
                  <EnrolmentForm entry={e} plans={offered(e.planId)} />
                  <RemoveForm enrolmentId={e.id} />
                </div>
              </details>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** People > Health plan register (slice 3.8). Owner, super admin, HR. */
export default function Page({ searchParams }: PageProps<"/app/people/health-plans">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/people", label: "People" }}
          eyebrow="People"
          title="Health plan register"
          description="Who is on which HMO plan. Names, member numbers and dates only."
        />
        <Register searchParams={searchParams} />
      </div>
    </RouteGate>
  );
}
