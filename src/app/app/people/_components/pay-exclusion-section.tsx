import { canSeeArea, hasAnyPack } from "@/lib/access";
import { formatDate } from "@/lib/dates";
import { formatLeaveRange } from "@/lib/leave/requests";
import { missedText } from "@/lib/payroll/left-out";
import {
  PAY_EXCLUSION_WRITERS,
  loadPayExclusionView,
  type PayExclusionVersion,
} from "@/server/payroll/pay-exclusions";
import type { PeoplePageContext } from "@/server/people/page-context";

import { Section } from "./display";
import { PayExclusionForm, SettleOutsideForm, UndoSettlementForm } from "./tax-relief-forms";

function versionText(v: PayExclusionVersion): string {
  return `${v.excluded ? "Not paid here" : "Paid here again"} from ${formatDate(v.effectiveFrom)}: ${v.reason}`;
}

/**
 * The person page's "Paid through Metalira" section (slice 12.4): whether pay runs include this
 * person, from which pay cycle and why, for the roles that read payroll. The owner, a super admin
 * or HR changes it, never on their own record.
 */
export async function PayExclusionSection({
  ctx,
  workerId,
  own,
  leftBefore,
}: {
  ctx: PeoplePageContext;
  workerId: string;
  /** The viewer's own employee record. */
  own: boolean;
  /** Their last working day, when they have one. */
  leftBefore: string | null;
}) {
  if (!canSeeArea(ctx.access, "payroll")) return null;
  const view = await loadPayExclusionView(ctx.supabase, ctx.organisationId, workerId, ctx.today);
  const { current, next, versions, cycle, settlements } = view;
  // Slice 3.9: weekly-paid people are changed on Payroll, never from here.
  if (current?.weekly) {
    return (
      <Section
        id="paid-here"
        title="Paid by the week"
        description="The monthly run leaves them out. Change this under Weekly pay on the Payroll page."
      >
        <p className="m-0 text-sm">
          Since the pay cycle starting {formatDate(current.effectiveFrom)}.
        </p>
      </Section>
    );
  }
  const out = current?.excluded === true;
  const canEdit = hasAnyPack(ctx.access, PAY_EXCLUSION_WRITERS);
  const cycles = view.cycles.filter((c) => leftBefore === null || c.start <= leftBefore);
  // Whenever any cycle is paid outside, both changes are offered (12.4 review): a return from any of
  // those cycles, one already past included, and a stop from another.
  const changes = [
    { excluded: false, title: "Pay them here again", cycles: view.outCycles },
    { excluded: true, title: "Stop paying them here", cycles },
  ].filter((c) => c.cycles.length > 0);
  return (
    <Section
      id="paid-here"
      title={out ? "Not paid through Metalira" : "Paid through Metalira"}
      description={
        out
          ? "The company pays this person outside Metalira. Every pay run lists them by name with the reason."
          : "Pay runs include this person."
      }
    >
      <div className="flex flex-col gap-1 text-sm" data-testid="pay-exclusion-state">
        {out && current ? (
          <p className="m-0">
            <span className="font-semibold">Not paid here</span> since the pay cycle starting{" "}
            {formatDate(current.effectiveFrom)}: {current.reason}
          </p>
        ) : (
          <p className="m-0">
            Paid here in the pay cycle {formatLeaveRange(cycle.start, cycle.end)}.
          </p>
        )}
        {next ? <p className="m-0">Later: {versionText(next)}</p> : null}
        {view.missed.length > 0 ? (
          <p className="m-0 font-medium">{missedText(view.missed)}</p>
        ) : null}
        {view.owed.length > 0 ? (
          <p className="m-0 font-medium">
            {view.owed.length} {view.owed.length === 1 ? "day is" : "days are"} owed here from
            earlier pay cycles. The next run they&apos;re on pays those up to 400 days old, unless
            you mark them settled outside.
          </p>
        ) : null}
      </div>
      {versions.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">History · {versions.length}</summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-[13px] text-fg-muted">
            {versions.map((v) => (
              <li key={v.id}>
                {versionText(v)}. {v.byName ?? "A manager"}, {formatDate(v.createdAt.slice(0, 10))}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {settlements.length > 0 ? (
        <details className="text-sm">
          <summary className="cursor-pointer text-fg-muted">
            Settled outside · {settlements.length}
          </summary>
          <ul className="m-0 mt-2 flex list-none flex-col gap-3 p-0 text-[13px] text-fg-muted">
            {settlements.map((t) => (
              <li key={t.id} className="flex flex-col gap-2">
                <span>
                  {t.what
                    ? `Settled outside${t.undone ? " (undone)" : ""}: ${t.what}. `
                    : "Undid a record. "}
                  {t.reason}. {t.byName ?? "A manager"}, {formatDate(t.createdAt.slice(0, 10))}
                </span>
                {t.what && !t.undone && canEdit && !own ? (
                  <details className="text-sm text-foreground">
                    <summary className="cursor-pointer font-medium">Undo this</summary>
                    <div className="mt-3">
                      <UndoSettlementForm workerId={workerId} undoes={t.id} />
                    </div>
                  </details>
                ) : null}
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      {!canEdit ? null : own ? (
        <p className="m-0 text-sm text-fg-muted">
          Someone else changes this for you: nobody changes their own pay.
        </p>
      ) : (
        <>
          {changes.map((change) => (
            <details key={String(change.excluded)} className="text-sm">
              <summary className="cursor-pointer font-medium">{change.title}</summary>
              <div className="mt-3">
                <PayExclusionForm
                  key={`${change.excluded}-${versions[0]?.id ?? ""}`}
                  workerId={workerId}
                  excluded={change.excluded}
                  cycles={change.cycles.map((c) => ({
                    value: c.start,
                    label: formatLeaveRange(c.start, c.end),
                  }))}
                  defaultCycle={
                    change.cycles.some((c) => c.start === cycle.start)
                      ? cycle.start
                      : (change.cycles.at(-1)?.start ?? cycle.start)
                  }
                />
              </div>
            </details>
          ))}
          {view.missed.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">
                Mark a pay cycle settled outside
              </summary>
              <div className="mt-3">
                <SettleOutsideForm
                  key={`${settlements[0]?.id ?? ""}-${view.missed.length}`}
                  workerId={workerId}
                  cycles={view.missed.map((m) => ({
                    value: m.runId,
                    label: formatLeaveRange(m.start, m.end),
                  }))}
                  owed={[]}
                />
              </div>
            </details>
          ) : null}
          {view.owed.length > 0 ? (
            <details className="text-sm">
              <summary className="cursor-pointer font-medium">
                Mark owed days settled outside
              </summary>
              <div className="mt-3">
                <SettleOutsideForm
                  key={`${settlements[0]?.id ?? ""}-${view.owed.length}`}
                  workerId={workerId}
                  cycles={[]}
                  owed={view.owed.map((d) => ({ value: d, label: formatDate(d) }))}
                />
              </div>
            </details>
          ) : null}
        </>
      )}
    </Section>
  );
}
