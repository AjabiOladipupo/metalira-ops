import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { NO_ACCESS_PATH } from "@/lib/auth/routes";
import { firstOfNextMonth, formatDate, lagosToday } from "@/lib/dates";
import { formatNaira, koboToMajorString } from "@/lib/money";
import { PAY_EDITORS } from "@/lib/pay-access";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import {
  gradeTotal,
  listGrades,
  listPendingChanges,
  loadChangePeople,
  payGradesOn,
  type GradeAmounts,
  type GradeChange,
  type ChangePerson,
} from "@/server/payroll/pay-grades";
import { listPayItems, type PayItem } from "@/server/payroll/pay-items";

import { RouteGate } from "../../_shell/slots";
import { AddGradeForm, DecideForm, PayGradesSwitch, StepForm } from "./grade-forms";

export const metadata: Metadata = { title: "Pay grades" };

const PATH = "/app/settings/pay-grades";

function parts(a: GradeAmounts, items: PayItem[]): string {
  const out = [`${formatNaira(a.basic)} basic`];
  if (a.housing) out.push(`${formatNaira(a.housing)} housing`);
  if (a.transport) out.push(`${formatNaira(a.transport)} transport`);
  if (a.otherAllowances) out.push(`${formatNaira(a.otherAllowances)} other`);
  for (const i of a.items) {
    out.push(`${formatNaira(i.amount)} ${items.find((x) => x.id === i.id)?.name ?? "allowance"}`);
  }
  return out.join(" + ");
}

const SKIPPED: Record<Exclude<ChangePerson["state"], "raise">, string> = {
  changed: "Pay changed by hand since. Not touched.",
  later: "Already has pay from that date or later. Not touched.",
};

function People({ people }: { people: ChangePerson[] }) {
  return (
    <ul className="m-0 flex max-h-80 list-none flex-col overflow-y-auto p-0">
      {people.map((p) => (
        <li
          key={p.workerId}
          className="flex flex-wrap justify-between gap-x-3 border-b border-line py-2 text-sm"
        >
          <span className="font-medium break-words">
            {p.name} <span className="text-fg-muted">{p.staffId}</span>
          </span>
          <span>
            {p.state === "raise"
              ? `${p.nowKobo === null ? "" : `${formatNaira(p.nowKobo)} to `}${formatNaira(p.newKobo)} a month`
              : SKIPPED[p.state]}
          </span>
        </li>
      ))}
    </ul>
  );
}

async function Waiting({
  change,
  people,
  title,
  items,
  own,
}: {
  change: GradeChange;
  people: ChangePerson[];
  title: string;
  items: PayItem[];
  own: boolean;
}) {
  const raised = people.filter((p) => p.state === "raise");
  return (
    <div className="flex flex-col gap-2 rounded-xl border border-line p-4">
      <h3 className="m-0 text-base font-semibold">
        {title}: new amounts from {formatDate(change.effectiveFrom)}
      </h3>
      <p className="m-0 text-sm">
        {formatNaira(gradeTotal(change))} a month ({parts(change, items)})
      </p>
      <p className="m-0 text-sm font-medium">
        {raised.length} {raised.length === 1 ? "person" : "people"} will get a new pay rate.
        {people.length > raised.length ? ` ${people.length - raised.length} left as they are.` : ""}
      </p>
      <People people={people} />
      {own ? (
        <p className="m-0 text-sm text-fg-muted">
          You proposed this. A second person, such as an owner or Finance, approves it.
        </p>
      ) : null}
      <DecideForm changeId={change.id} workerIds={raised.map((p) => p.workerId)} own={own} />
    </div>
  );
}

async function PayGrades() {
  const session = await getPageSession();
  const active = session?.active;
  if (!active) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const orgId = active.organisationId;
  const canSwitch = hasAnyPack(active.access, ["owner", "super_admin"]);
  const canEdit = hasAnyPack(active.access, PAY_EDITORS);

  if (!(await payGradesOn(supabase, orgId))) {
    return (
      <>
        <p className="m-0 max-w-xl text-sm text-fg-muted">
          Pay grades are off. Switch them on to keep a grade and step table, such as Grade 4 step 2
          at ₦180,000, and put people on it.{" "}
          {canSwitch
            ? "Nothing changes to anyone's pay until you do."
            : "An owner can switch them on."}
        </p>
        {canSwitch ? <PayGradesSwitch enabled={false} /> : null}
      </>
    );
  }

  const [grades, changes, items] = await Promise.all([
    listGrades(supabase, orgId),
    listPendingChanges(supabase, orgId),
    listPayItems(supabase, orgId),
  ]);
  const people = await Promise.all(changes.map((c) => loadChangePeople(supabase, orgId, c.id)));
  const allowances = items.filter((i) => !i.retired);
  const today = lagosToday();
  const nextMonth = firstOfNextMonth(today);
  const label = (gradeId: string, step: number) =>
    `${grades.find((g) => g.id === gradeId)?.name ?? "Grade"}, step ${step}`;

  return (
    <>
      {changes.length ? (
        <section aria-label="Waiting for approval" className="flex flex-col gap-3">
          <h2 className="m-0 text-base font-semibold">Waiting for approval</h2>
          {changes.map((c, n) => (
            <Waiting
              key={c.id}
              change={c}
              people={people[n] ?? []}
              title={label(c.gradeId, c.step)}
              items={items}
              own={c.proposedBy === session.user.id}
            />
          ))}
        </section>
      ) : null}

      {grades.length === 0 ? (
        <p className="m-0 text-sm text-fg-muted">
          No grades yet. Add one, give it steps, then put people on a step from their Pay tab.
        </p>
      ) : null}
      {grades.map((g) => (
        <section key={g.id} aria-label={g.name} className="flex max-w-2xl flex-col gap-2">
          <h2 className="m-0 text-base font-semibold break-words">{g.name}</h2>
          <ul className="m-0 flex list-none flex-col p-0">
            {g.steps.map(({ step, versions }) => {
              const inForce = versions.filter((v) => v.effectiveFrom <= today).at(-1);
              const later = versions.filter((v) => v.effectiveFrom > today);
              const latest = versions.at(-1)!;
              return (
                <li key={step} className="flex flex-col gap-1 border-b border-line py-3">
                  <span className="font-semibold">
                    Step {step}:{" "}
                    {inForce
                      ? `${formatNaira(gradeTotal(inForce))} a month`
                      : "nothing in force yet"}
                  </span>
                  {inForce ? (
                    <span className="text-sm text-fg-muted">
                      {parts(inForce, items)}. From {formatDate(inForce.effectiveFrom)}.
                    </span>
                  ) : null}
                  {later.map((v) => (
                    <span key={v.id} className="text-sm">
                      {formatNaira(gradeTotal(v))} from {formatDate(v.effectiveFrom)} (
                      {parts(v, items)}).
                    </span>
                  ))}
                  {canEdit && !changes.some((c) => c.gradeId === g.id && c.step === step) ? (
                    <details>
                      <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
                        Propose new amounts
                      </summary>
                      <StepForm
                        gradeId={g.id}
                        step={step}
                        defaultFrom={nextMonth > latest.effectiveFrom ? nextMonth : ""}
                        allowances={allowances}
                        defaults={{
                          basic: koboToMajorString(latest.basic),
                          housing: koboToMajorString(latest.housing),
                          transport: koboToMajorString(latest.transport),
                          otherAllowances: koboToMajorString(latest.otherAllowances),
                          ...Object.fromEntries(
                            latest.items.map((i) => [
                              `allowance.${i.id}`,
                              koboToMajorString(i.amount),
                            ]),
                          ),
                        }}
                      />
                    </details>
                  ) : null}
                </li>
              );
            })}
          </ul>
          {canEdit ? (
            <details>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
                Add a step to {g.name}
              </summary>
              <StepForm gradeId={g.id} defaultFrom={today} allowances={allowances} />
            </details>
          ) : null}
        </section>
      ))}
      {canEdit ? <AddGradeForm /> : null}
      <p className="m-0 max-w-xl text-sm text-fg-muted">
        Put a person on a step from their Pay tab. New amounts for a step need a second person, and
        then give everyone still on it a new dated pay rate. Pay already changed by hand is never
        overwritten. No past amount or payslip changes.
      </p>
      {canSwitch ? <PayGradesSwitch enabled /> : null}
    </>
  );
}

/** Settings > Pay grades (slice 3.7). */
export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <PageHeader
          back={{ href: "/app/settings", label: "Settings" }}
          eyebrow="Settings"
          title="Pay grades"
          description="A grade and step table with dated amounts."
        />
        <Suspense fallback={<span aria-hidden className="h-40 w-full rounded bg-surface" />}>
          <PayGrades />
        </Suspense>
      </div>
    </RouteGate>
  );
}
