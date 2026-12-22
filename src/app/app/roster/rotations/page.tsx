import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { ROTATION_MAX_WEEKS } from "@/lib/roster/rotation";
import { peoplePageContext } from "@/server/people/page-context";
import { loadRosterSites } from "@/server/workforce/roster-data";
import { applyRotationsPreviewOf, prepareRotationPlan } from "@/server/workforce/rotation-apply";

import { RouteGate } from "../../_shell/slots";
import { ApplyRotationsForm } from "../_components/apply-rotations-form";

export const metadata: Metadata = { title: "Apply rotations" };

function first(value: string | string[] | undefined): string | undefined {
  return Array.isArray(value) ? value[0] : value;
}

/**
 * Roster > Rotations (slice L2.19): each worker's rotation laid onto the coming weeks, one row a
 * person with the shifts it adds and the days it skips and why. The person unticks anyone, then
 * Apply. The same plan as Lira's "apply rotations" card. Roster editors only.
 */
async function ApplyRotations({
  searchParams,
}: {
  searchParams: PageProps<"/app/roster/rotations">["searchParams"];
}) {
  const say = await pageSay();
  const query = await searchParams;
  const ctx = await peoplePageContext();
  const weeksRaw = Number(first(query.weeks) ?? ROTATION_MAX_WEEKS);
  const weeks =
    Number.isInteger(weeksRaw) && weeksRaw >= 1 && weeksRaw <= ROTATION_MAX_WEEKS
      ? weeksRaw
      : ROTATION_MAX_WEEKS;
  const sites = (await loadRosterSites(ctx.supabase, ctx.organisationId)).filter(
    (s) => s.kind === "client" && !s.archived,
  );
  const site = sites.find((s) => s.id === first(query.site)) ?? null;
  const prepared = await prepareRotationPlan(ctx, weeks, site?.id ?? null);
  const preview = prepared.ok
    ? await applyRotationsPreviewOf(ctx, prepared.input, prepared.context)
    : null;

  return (
    <div className="flex max-w-3xl flex-col gap-5">
      <PageHeader
        back={{ href: "/app/roster", label: "Roster" }}
        eyebrow="Roster"
        title="Apply rotations"
        description="Adds each person's rotation shifts from tomorrow. Approved leave, full shifts and clashes are skipped. Nothing is published."
      />
      <form method="get" className="flex flex-wrap items-end gap-3" aria-label="Choose the weeks">
        <label className="flex flex-col gap-1.5 text-sm font-medium">
          Weeks ahead
          <select
            name="weeks"
            defaultValue={String(weeks)}
            className="h-11 rounded-lg border border-line bg-background px-3"
          >
            {Array.from({ length: ROTATION_MAX_WEEKS }, (_, i) => i + 1).map((n) => (
              <option key={n} value={n}>
                {n} {n === 1 ? "week" : "weeks"}
              </option>
            ))}
          </select>
        </label>
        <label className="flex min-w-0 flex-col gap-1.5 text-sm font-medium">
          {say("{Site}")}
          <select
            name="site"
            defaultValue={site?.id ?? ""}
            className="h-11 max-w-full rounded-lg border border-line bg-background px-3"
          >
            <option value="">{say("Every {site}")}</option>
            {sites.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name} · {s.clientName}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" variant="outline">
          Show
        </Button>
      </form>
      {!prepared.ok || !preview ? (
        <EmptyState
          illustration={<Illustration name="roster-empty" size="empty" decorative />}
          message={prepared.ok ? "Nothing to add." : prepared.reason}
          noAction="The sentence says what is missing; the pickers above change the view."
          help="publish-a-roster"
        />
      ) : !preview.pick ? (
        <p className="m-0 text-[15px] font-medium">{preview.summary}</p>
      ) : (
        <>
          <p className="m-0 text-[15px] font-medium" data-testid="rotation-preview">
            {preview.summary}
          </p>
          <ApplyRotationsForm
            from={prepared.input.from}
            weeks={prepared.input.weeks}
            siteId={prepared.input.siteId}
            rows={JSON.stringify(prepared.input.rows)}
            pick={preview.pick.rows}
          />
        </>
      )}
      <p className="m-0 text-sm text-fg-muted">
        {say("Set a rotation on {a worker}'s page.")}{" "}
        <Link href="/app/settings/rotations" className="underline underline-offset-2">
          Rotation patterns
        </Link>
      </p>
    </div>
  );
}

export default function Page({ searchParams }: PageProps<"/app/roster/rotations">) {
  return (
    <RouteGate href="/app/roster/rotations">
      <ApplyRotations searchParams={searchParams} />
    </RouteGate>
  );
}
