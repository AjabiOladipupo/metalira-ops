import Link from "next/link";

import { personHref } from "@/lib/person-tabs";
import { formatDate } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";
import type { LeftOutPerson } from "@/lib/payroll/left-out";
import { skippedText } from "@/lib/payroll/run-compare";
import { runMonth } from "@/lib/payroll/run-format";
import { pageSay } from "@/server/identity/company-words";
import type { RunComparisonResult } from "@/server/payroll/run-compare";
import type { PayrollRunRow } from "@/server/payroll/run-data";

/** To the kobo, unlike the page's whole-naira tiles, so the parts visibly add up. */
const naira = (k: Kobo) => formatNaira(k);
const signed = (k: Kobo) => (k > 0n ? `+${naira(k)}` : k < 0n ? `−${naira(-k)}` : naira(0n));
const SHOWN = 10;

interface Row {
  key: string;
  name: string;
  note: string | null;
  figure: string;
  detail: string | null;
}

/**
 * This run against the last released monthly run (slice 13.2), for the person approving it: the
 * total, the difference, who joined, who is gone, whose pay changed and who is left out. Shown to
 * everyone who opens the run: they already see every payslip on it.
 */
export async function ComparePanel({
  run,
  result,
  leftOut,
  linkPeople,
  outOfDate,
}: {
  run: PayrollRunRow;
  result: RunComparisonResult;
  leftOut: readonly LeftOutPerson[];
  linkPeople: boolean;
  /** The run needs recalculating, so its figures aren't final. */
  outOfDate: boolean;
}) {
  const say = await pageSay();
  if (result.kind !== "compared") {
    const text = {
      off_cycle:
        "This run is off-cycle, so it isn't compared with a monthly run. Check each amount below.",
      first: "No earlier run has been released, so there is nothing to compare this one with.",
      unavailable:
        "The comparison with the last run couldn't be worked out just now. Reload the page, and check the totals yourself.",
    }[result.kind];
    return (
      <p
        className="m-0 rounded-xl border border-line p-4 text-sm"
        data-testid="run-compare-none"
        data-reason={result.kind}
      >
        {text}
        {result.kind === "first" && result.skipped.length > 0
          ? ` ${skippedText(result.skipped)}`
          : ""}
      </p>
    );
  }
  const { previous, comparison: c, people } = result;
  const month = runMonth(previous.periodEnd);
  const nameOf = (id: string) => people.get(id)?.name ?? say("{A worker}");
  const out = new Set(leftOut.map((p) => p.workerId));
  const joined: Row[] = c.joined.map((j) => {
    const start = people.get(j.workerId)?.startDate;
    return {
      key: j.workerId,
      name: nameOf(j.workerId),
      note: start && start > previous.periodEnd ? `Started ${formatDate(start)}` : null,
      figure: signed(j.netKobo),
      detail: null,
    };
  });
  const gone: Row[] = c.gone.map((g) => {
    const end = people.get(g.workerId)?.endDate;
    return {
      key: g.workerId,
      name: nameOf(g.workerId),
      note: out.has(g.workerId)
        ? "Now paid outside Metalira"
        : end && end <= run.periodEnd
          ? `Last day ${formatDate(end)}`
          : null,
      figure: signed(-g.netKobo),
      detail: null,
    };
  });
  const changed: Row[] = c.changed.map((x) => ({
    key: x.workerId,
    name: nameOf(x.workerId),
    note: null,
    figure: signed(x.changeKobo),
    detail: `${naira(x.beforeKobo)} to ${naira(x.afterKobo)}`,
  }));
  const stale = outOfDate
    ? run.needsRecalculation
      ? "This run needs recalculating, so these figures aren't final."
      : "When last checked, something this run was worked out from had changed, so these figures may not be final."
    : run.status === "draft"
      ? "This run is still a draft, so these figures can change."
      : null;
  return (
    <section
      aria-labelledby="compare"
      data-testid="run-compare"
      className="flex flex-col gap-4 rounded-xl border border-line p-5"
    >
      <div className="flex flex-col gap-1">
        <h3 id="compare" className="m-0 type-h3">
          Compared with {month}
        </h3>
        <p className="m-0 text-sm text-fg-muted">
          Net pay against the last released monthly run. Off-cycle runs in between aren&apos;t
          counted.{result.skipped.length > 0 ? ` ${skippedText(result.skipped)}` : ""}
        </p>
        {stale ? (
          <p
            className={outOfDate ? "m-0 text-sm font-semibold" : "m-0 text-sm text-fg-muted"}
            data-testid="compare-stale"
          >
            {stale}
          </p>
        ) : null}
      </div>
      <dl className="m-0 grid grid-cols-[minmax(0,1fr)_auto] gap-y-2 text-[15px]">
        <dt>
          {month} · {c.peopleBefore} {c.peopleBefore === 1 ? say("{worker}") : say("{workers}")}
        </dt>
        <dd className="m-0 text-right tabular-nums" data-testid="compare-before">
          {naira(c.beforeKobo)}
        </dd>
        <dt>
          This run · {c.peopleAfter} {c.peopleAfter === 1 ? say("{worker}") : say("{workers}")}
        </dt>
        <dd className="m-0 text-right tabular-nums" data-testid="compare-after">
          {naira(c.afterKobo)}
        </dd>
        <dt className="border-t border-line pt-2 font-semibold">
          {outOfDate ? "Difference, not final" : "Difference"}
        </dt>
        <dd
          className="m-0 border-t border-line pt-2 pl-4 text-right font-semibold tabular-nums"
          data-testid="compare-change"
        >
          {signed(c.changeKobo)}
        </dd>
      </dl>
      <Group
        title="Joined"
        total={signed(c.joinedKobo)}
        rows={joined}
        link={linkPeople}
        testId="compare-joined"
      />
      <Group
        title="No longer on the run"
        total={signed(-c.goneKobo)}
        rows={gone}
        link={linkPeople}
        testId="compare-gone"
      />
      <Group
        title="Net pay changed"
        total={signed(c.changedKobo)}
        rows={changed}
        link={linkPeople}
        testId="compare-changed"
      />
      <p className="m-0 text-sm text-fg-muted">
        {c.unchanged} {c.unchanged === 1 ? say("{worker} has") : say("{workers} have")} the same net
        pay as {month}.
        {leftOut.length > 0
          ? ` ${leftOut.length} ${leftOut.length === 1 ? "person is" : "people are"} left out of this run and named at the top.`
          : " Nobody is left out as paid outside Metalira."}
      </p>
    </section>
  );
}

function Group({
  title,
  total,
  rows,
  link,
  testId,
}: {
  title: string;
  total: string;
  rows: readonly Row[];
  link: boolean;
  testId: string;
}) {
  const more = rows.slice(SHOWN);
  return (
    <div className="flex flex-col gap-2" data-testid={testId}>
      <h4 className="m-0 flex flex-wrap items-baseline justify-between gap-x-4 text-sm font-semibold">
        <span>
          {title} · {rows.length === 0 ? "nobody" : rows.length}
        </span>
        {rows.length > 0 ? <span className="tabular-nums">{total}</span> : null}
      </h4>
      {rows.length > 0 ? <Rows rows={rows.slice(0, SHOWN)} link={link} /> : null}
      {more.length > 0 ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            Show {more.length} more
          </summary>
          <Rows rows={more} link={link} />
        </details>
      ) : null}
    </div>
  );
}

function Rows({ rows, link }: { rows: readonly Row[]; link: boolean }) {
  return (
    <ul className="m-0 flex list-none flex-col p-0 text-sm">
      {rows.map((r) => (
        <li
          key={r.key}
          className="flex items-start justify-between gap-4 border-t border-line py-2"
          data-testid="compare-row"
        >
          <span className="flex min-w-0 flex-col break-words">
            {link ? (
              <Link href={personHref(r.key, "pay")} className="inline-flex min-h-6 items-center">
                {r.name}
              </Link>
            ) : (
              <span className="font-medium">{r.name}</span>
            )}
            {r.note ? <span className="text-fg-muted">{r.note}</span> : null}
          </span>
          <span className="flex shrink-0 flex-col text-right tabular-nums">
            <span className="font-medium">{r.figure}</span>
            {r.detail ? <span className="text-fg-muted">{r.detail}</span> : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
