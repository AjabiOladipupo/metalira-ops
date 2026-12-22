import Link from "next/link";

import { formatDate } from "@/lib/dates";
import {
  leftOutDaysText,
  leftOutHeading,
  leftOutNeedsWarning,
  owedHereText,
  broughtBackDetail,
  broughtBackHeading,
  isBack,
  type BroughtBackPerson,
  type LeftOutPerson,
} from "@/lib/payroll/left-out";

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
                  <Link href={`/app/people/${p.workerId}#paid-here`}>{p.name}</Link>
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
 * Who this run pays that the company paid outside Metalira before (12.4 review): from when, why, who
 * said so, the earlier days it pays and any cycle only a missed-worker run still pays.
 */
export function BroughtBackPanel({
  people,
  linkPeople,
}: {
  people: readonly BroughtBackPerson[];
  linkPeople: boolean;
}) {
  const back = people.filter(isBack);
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
      <p className="m-0 text-sm text-fg-muted">The company paid them outside Metalira before.</p>
      <ul className="m-0 flex list-none flex-col gap-2 p-0 text-sm">
        {back.map((p) => {
          const detail = broughtBackDetail(p);
          return (
            <li key={p.workerId} className="flex flex-col gap-0.5 break-words">
              <span>
                {linkPeople ? (
                  <Link href={`/app/people/${p.workerId}#paid-here`}>{p.name}</Link>
                ) : (
                  <span className="font-medium">{p.name}</span>
                )}{" "}
                <span className="text-fg-muted">
                  ({p.staffId}) from {formatDate(p.since)}, set by {p.setBy ?? "a manager"}:
                </span>{" "}
                {p.reason}
              </span>
              {detail ? <span className="font-medium">{detail}</span> : null}
            </li>
          );
        })}
      </ul>
    </section>
  );
}
