import { personHref } from "@/lib/person-tabs";
import { pageSay } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { Illustration } from "@/components/illustration";
import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { addDays, formatDate } from "@/lib/dates";
import {
  PROBATION_ADVISER_NOTE,
  PROBATION_REMINDER_DAYS,
  PROBATION_STATE_LABELS,
  probationCountdown,
} from "@/lib/probation";
import { peoplePageContext } from "@/server/people/page-context";
import {
  loadOpenProbations,
  loadProbationPolicies,
  loadRecentProbations,
  policyOn,
  type ProbationView,
} from "@/server/people/probation";

import { RouteGate } from "../../_shell/slots";
import { PROBATION_TONES } from "../_components/probation-panel";

export const metadata: Metadata = { title: "Probation" };

function Row({ row, today }: { row: ProbationView; today: string }) {
  const open = row.decision === null && row.workerActive;
  return (
    <li className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2 rounded-xl border border-line px-4 py-3">
      <div className="flex min-w-0 flex-col gap-1">
        <Link href={personHref(row.workerId, "probation")} className="font-semibold">
          {row.name}
        </Link>
        <span className="text-sm text-fg-muted">
          {row.jobTitle ? `${row.jobTitle} · ` : ""}
          {row.staffId} · started {formatDate(row.startsOn)}
        </span>
      </div>
      <div className="flex flex-col items-start gap-1 sm:items-end">
        <Status tone={PROBATION_TONES[row.state]}>{PROBATION_STATE_LABELS[row.state]}</Status>
        <span className="text-sm text-fg-muted">
          Ends {formatDate(row.endsOn)}
          {open ? ` · ${probationCountdown(row.endsOn, today)}` : ""}
        </span>
      </div>
    </li>
  );
}

/**
 * People > Probation (slice L2.18): who needs a decision (ending within 14 days, or past their end
 * date with none: "Decision overdue"), then everyone else on probation and the recent decisions.
 * Owner, super admin, admin and HR read; owner and HR decide on each employee's page.
 */
async function Probation() {
  const say = await pageSay();
  const ctx = await peoplePageContext();
  const [versions, open, recent] = await Promise.all([
    loadProbationPolicies(ctx.supabase, ctx.organisationId),
    loadOpenProbations(
      ctx.supabase,
      ctx.organisationId,
      ctx.today,
      addDays(ctx.today, PROBATION_REMINDER_DAYS),
    ),
    loadRecentProbations(ctx.supabase, ctx.organisationId, ctx.today, 100),
  ]);
  const current = policyOn(versions, ctx.today);
  const onPreset = current?.preset === "three_months";
  // Counted in the database, so a large company's totals are whole (security review L1).
  const overdue = open.counts.overdue;
  const toDecide = open.counts.overdue + open.counts.inWindow;
  const later = recent.filter((r) => r.state === "on_probation");
  const decided = recent.filter(
    (r) => r.state !== "on_probation" && r.state !== "due" && r.state !== "overdue",
  );

  return (
    <>
      <PageHeader
        back={{ href: "/app/people", label: "People" }}
        eyebrow="People"
        title="Probation"
        description={
          toDecide === 0
            ? "Nobody needs a probation decision in the next 14 days."
            : `${toDecide} to decide${overdue > 0 ? ` · ${overdue} overdue` : ""}`
        }
        actions={
          <Button asChild variant="outline">
            <Link href="/app/settings/probation">Probation preset</Link>
          </Button>
        }
      />
      <p className="m-0 text-sm text-fg-muted">
        {onPreset
          ? say(
              "New permanent and contract {employees} are on probation for 3 months from their start date, with no extension.",
            )
          : say("No probation preset is in force: new {employees} get no probation.")}{" "}
        {PROBATION_ADVISER_NOTE}
      </p>

      {recent.length === 0 ? (
        <EmptyState
          illustration={<Illustration name="import-people" size="empty" decorative />}
          message={
            onPreset
              ? say(
                  "Nobody is on probation yet. {Employees} added from now get one from their start date.",
                )
              : say("Nobody is on probation. Choose a preset to give new {employees} a probation.")
          }
          action={
            <Button asChild variant="outline">
              <Link href="/app/settings/probation">Probation preset</Link>
            </Button>
          }
        />
      ) : (
        <>
          <section aria-labelledby="to-decide" className="flex flex-col gap-2">
            <h2 id="to-decide" className="m-0 text-base font-semibold">
              To decide
            </h2>
            {open.due.length === 0 ? (
              <p className="m-0 text-sm text-fg-muted">Nothing to decide in the next 14 days.</p>
            ) : (
              <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="probation-due">
                {open.due.map((r) => (
                  <Row key={r.id} row={r} today={ctx.today} />
                ))}
              </ul>
            )}
            {open.due.length < toDecide ? (
              <p className="m-0 text-sm text-fg-muted">
                Showing the {open.due.length} soonest of {toDecide}.
              </p>
            ) : null}
          </section>
          {later.length > 0 ? (
            <section aria-labelledby="on-probation" className="flex flex-col gap-2">
              <h2 id="on-probation" className="m-0 text-base font-semibold">
                On probation
              </h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {later.map((r) => (
                  <Row key={r.id} row={r} today={ctx.today} />
                ))}
              </ul>
            </section>
          ) : null}
          {decided.length > 0 ? (
            <section aria-labelledby="decided" className="flex flex-col gap-2">
              <h2 id="decided" className="m-0 text-base font-semibold">
                Decided or left
              </h2>
              <ul className="m-0 flex list-none flex-col gap-2 p-0">
                {decided.map((r) => (
                  <Row key={r.id} row={r} today={ctx.today} />
                ))}
              </ul>
            </section>
          ) : null}
        </>
      )}
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href="/app/people/probation">
      <Probation />
    </RouteGate>
  );
}
