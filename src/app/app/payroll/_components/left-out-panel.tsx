import Link from "next/link";

import { personHref } from "@/lib/person-tabs";
import { formatDate } from "@/lib/dates";
import {
  leftOutDaysText,
  leftOutHeading,
  leftOutNeedsWarning,
  owedHereText,
  backLines,
  broughtBackHeading,
  type BroughtBackPerson,
  type LeftOutPerson,
} from "@/lib/payroll/left-out";
import {
  notCheckedText,
  nothingDueHeading,
  type NothingDuePerson,
} from "@/lib/payroll/nothing-due";

/**
 * Who a regular pay run leaves out (slice 12.4), by name with the reason, on every step, so the
 * preparer and the approver both see it. Days and leave they have are said, never hidden.
 */
export function LeftOutPanel({
  people,
  linkPeople,
}: {
  people: readonly LeftOutPerson[];
  linkPeople: boolean;
}) {
  if (people.length === 0) return null;
  return (
    <section
      aria-labelledby="left-out"
      data-testid="left-out"
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
    >
      <h2 id="left-out" className="m-0 text-[15px] font-semibold">
        {leftOutHeading(people.length)}
      </h2>
      <p className="m-0 text-sm text-fg-muted">
        The company pays them outside Metalira. This run has no payslip for them.
      </p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
        {people.map((p) => {
          const has = leftOutDaysText(p);
          const owed = owedHereText(p.earlierDays);
          return (
            <li key={p.workerId} className="flex flex-col gap-0.5 break-words">
              <span>
                {linkPeople ? (
                  <Link href={personHref(p.workerId, "paid-here")}>{p.name}</Link>
                ) : (
                  <span className="font-medium">{p.name}</span>
                )}{" "}
                <span className="text-fg-muted">
                  ({p.staffId}) from {formatDate(p.since)}:
                </span>{" "}
                {p.reason}
              </span>
              {has ? (
                <span className={leftOutNeedsWarning(p) ? "font-medium" : "text-fg-muted"}>
                  Has {has} in this cycle. This run pays none of it.
                </span>
              ) : null}
              {owed ? <span className="font-medium">{owed}</span> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/**
 * People who left before this cycle and are owed nothing (slice PS.2): not on the run, and named so
 * nobody has to wonder. Closed until asked for: there is nothing to do.
 */
export function NothingDuePanel({
  people,
  linkPeople,
}: {
  people: readonly NothingDuePerson[];
  linkPeople: boolean;
}) {
  if (people.length === 0) return null;
  return (
    <details data-testid="nothing-due" className="rounded-xl border border-line p-4">
      <summary className="cursor-pointer text-sm font-semibold">
        {nothingDueHeading(people.length)}
      </summary>
      <p className="mt-2 mb-0 text-sm text-fg-muted">
        They left before this cycle. Nothing to pay on this run. Loans, days waiting for approval
        and final pay such as untaken leave aren&apos;t checked here.
      </p>
      <ul className="m-0 mt-2 flex list-none flex-col gap-1 p-0 text-sm">
        {people.map((p) => (
          <li key={p.workerId} className="break-words">
            {linkPeople ? (
              <Link href={personHref(p.workerId)}>{p.name}</Link>
            ) : (
              <span className="font-medium">{p.name}</span>
            )}{" "}
            <span className="text-fg-muted">
              ({p.staffId}){p.endDate ? `, last day ${formatDate(p.endDate)}` : ""}
            </span>
            {notCheckedText(p) ? (
              <span className="font-medium">. Has {notCheckedText(p)}</span>
            ) : null}
          </li>
        ))}
      </ul>
    </details>
  );
}

/**
 * People the company paid outside Metalira before, with something this run's preparer and approver
 * must see (12.4 review): who said so and why, the earlier days it pays, what is still open or was
 * settled outside, and on a missed-worker or final-pay run that the approved run left them out.
 */
export function BroughtBackPanel({
  people,
  linkPeople,
  approved,
}: {
  people: readonly BroughtBackPerson[];
  linkPeople: boolean;
  /** The run is approved: what is still open is worked out again each time. */
  approved: boolean;
}) {
  const back = backLines(people);
  if (back.length === 0) return null;
  return (
    <section
      aria-labelledby="brought-back"
      data-testid="brought-back"
      className="flex flex-col gap-2 rounded-xl border border-line p-4"
    >
      <h2 id="brought-back" className="m-0 text-[15px] font-semibold">
        {broughtBackHeading(back.length)}
      </h2>
      {approved ? (
        <p className="m-0 text-sm text-fg-muted">
          Days owed and cycles still to pay are as they stand today, not at approval.
        </p>
      ) : null}
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
        {back.map(({ person: p, title, why, detail }) => (
          <li key={p.workerId} className="flex flex-col gap-0.5 break-words">
            <span>
              {linkPeople ? (
                <Link href={personHref(p.workerId, "paid-here")}>{p.name}</Link>
              ) : (
                <span className="font-medium">{p.name}</span>
              )}{" "}
              <span className="text-fg-muted">
                ({p.staffId}) · {title}:
              </span>{" "}
              {why}
            </span>
            {detail ? <span className="font-medium">{detail}</span> : null}
          </li>
        ))}
      </ul>
    </section>
  );
}
