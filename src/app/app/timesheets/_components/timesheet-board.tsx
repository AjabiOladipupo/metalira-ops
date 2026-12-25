"use client";

import { labelInWords } from "@/lib/label-words";
import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import Link, { useLinkStatus } from "next/link";
import { useRouter } from "next/navigation";
import { useActionState, useRef, useState, useTransition } from "react";

import { CorrectionExplainer } from "@/components/correction-explainer";
import { EmptyState } from "@/components/empty-state";
import { FormAlert } from "@/components/form";
import { ExportSelectedButton, type ExportParams } from "@/components/list-export";
import { Illustration } from "@/components/illustration";
import {
  RowCheckbox,
  RowSelection,
  SelectAllCheckbox,
  selectableRowClass,
} from "@/components/row-selection";
import { Status, type StatusTone } from "@/components/status";
import { Button } from "@/components/ui/button";
import { adjustDayExplainer, reopenDayExplainer } from "@/lib/corrections/timesheets";
import { formatDate } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import { formatHoursTotal, formatShortDay, timeIn } from "@/lib/roster";
import {
  CLEAN_REFUSAL_TEXT,
  DECISION_TEXT,
  LINE_STATUS_TEXT,
  deviceVsServer,
  distanceText,
  exceptionLabels,
  headlineFlag,
  methodText,
  reviewReasons,
  workUnitText,
} from "@/lib/timesheets/approval";
import {
  CLEAN_PART,
  cleanInChunks,
  cleanRunText,
  cleanStoppedText,
} from "@/lib/timesheets/clean-chunks";
import { formatMinutes } from "@/lib/timesheets/minutes";
import { moreText as moreDaysText, shownText as daysShownText } from "@/lib/timesheets/shown";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { punchSelfieLinkAction } from "@/server/workforce/punch-actions";
import {
  approveCleanTimesheetLinesAction,
  approveTimesheetLineAction,
  rejectTimesheetLineAction,
  reopenTimesheetLineAction,
  type CleanActionState,
} from "@/server/workforce/timesheet-approval-actions";
import type {
  ReviewDay,
  ReviewPunch,
  TimesheetReview,
} from "@/server/workforce/timesheet-review-data";

import { AdjustForm } from "./adjust-form";
import { TimesheetBulkBar } from "./timesheet-bulk";

/**
 * The timesheet board (slice 4.3, prototype Timesheets.dc.html): the period and "Approve N clean" in
 * the header, the attendance figures (slice 13.10), "N timesheets to decide", the list (disputed, then needs review with
 * why, then flagged, then clean, then decided) and the detail panel (clock in and out, distance,
 * device against server time, method, the selfie by a 60-second link, the Work Unit it makes)
 * with Approve, Adjust hours, Reject and Reopen. Times in the company's zone. No money: pay is
 * Phase 5, billing Phase 6.
 */

type Panel = "none" | "adjust" | "reject" | "reopen";

const STATUS_TONE: Record<ReviewDay["status"], StatusTone> = {
  pending: "action",
  disputed: "action",
  approved: "done",
  rejected: "pending",
};

function where(day: ReviewDay, billing: boolean, say: Say): string {
  if (!day.hasShift) return `${day.siteName ?? say("No {site}")} · no shift`;
  // Slice HO.2: an office shift is paid like any shift and never billed.
  if (day.office) {
    return [day.siteName, day.postName, billing ? say("{Office} · not billed") : null]
      .filter(Boolean)
      .join(" · ");
  }
  return [day.siteName, day.postName].filter(Boolean).join(" · ");
}

function hours(day: ReviewDay): string {
  return formatHoursTotal(day.workedMinutes + day.otMinutes);
}

function reviewPunch(p: ReviewPunch | null) {
  return p
    ? {
        recordedAt: Date.parse(p.recordedAt),
        deviceTime: Date.parse(p.deviceTime),
        receivedAt: Date.parse(p.receivedAt),
        timeSource: p.timeSource,
      }
    : null;
}

/** The sentence under the flag in the detail panel. */
function why(day: ReviewDay, say: Say): string {
  const parts: string[] = [];
  if (day.status === "disputed" && day.lastDecisionReason) {
    parts.push(say`The {worker} says: "${day.lastDecisionReason}".`);
  }
  if (day.exceptions.includes("late_punch_after_decision")) {
    parts.push(
      "A clock-in or clock-out arrived after this day was decided. Reopen it to count it.",
    );
  }
  if (day.exceptions.includes("no_clock_out")) {
    parts.push("No clock-out, so the day counts no hours until you set one with Adjust hours.");
  }
  if (day.exceptions.includes("no_show")) parts.push("No clock-in for this shift.");
  parts.push(
    ...reviewReasons(day.exceptions, [reviewPunch(day.inPunch), reviewPunch(day.outPunch)]),
  );
  if (day.lastCorrectionReason) parts.push(`Last correction: "${day.lastCorrectionReason}".`);
  if (day.status === "rejected" && day.lastDecisionReason) {
    parts.push(`Rejected: "${day.lastDecisionReason}".`);
  }
  if (parts.length === 0) {
    return day.exceptions.length === 0
      ? "Matches the rota with nothing to check."
      : exceptionLabels(day.exceptions).join(" · ");
  }
  return parts.join(" ");
}

function punchLine(p: ReviewPunch | null, zone: string): string {
  if (!p) return "None";
  const parts = [timeIn(p.recordedAt, zone)];
  if (p.source === "supervisor") parts.push("by supervisor");
  else {
    if (p.onTablet) parts.push("on a tablet");
    if (p.hasSelfie) parts.push("selfie taken");
  }
  if (p.timeSource === "device") parts.push("phone time");
  return parts.join(" · ");
}

/** What every day of the list adds up to, whatever part of it is drawn. */
export interface BoardCounts {
  days: number;
  /** Pending or disputed days the person may decide. */
  toDecide: number;
  /** Every pending or disputed day. */
  waiting: number;
  pending: number;
  approved: number;
}

export function TimesheetBoard({
  review,
  counts,
  cleanIds,
  moreHref,
  canCorrect,
  canReopen,
  canExport,
  canSeeSelfie,
  filtered = false,
  hidden = false,
  filterQuery = "",
  filterBar = null,
  sentence = null,
  overview = null,
  tabs = null,
  bySite = null,
  canOpenRoster = false,
  billing = true,
  checks = null,
}: {
  /** Slice 3.5: break, rest and shift length warnings. */
  checks?: React.ReactNode;
  /** Slice 12.0: false while the company has Clients and billing off. */
  billing?: boolean;
  /** Slice 11.3: the person may open the roster, so the empty screen can point there. */
  canOpenRoster?: boolean;
  /** `days` are the ones drawn: the first of the list, in its order. */
  review: TimesheetReview;
  counts: BoardCounts;
  /** Every clean day of the list, drawn or not: "Approve N clean" covers them all. */
  cleanIds: string[];
  /** The same list with 200 more days. */
  moreHref: string;
  canCorrect: boolean;
  canReopen: boolean;
  /** The server's own export rule: a finance user who reads their team's days makes no file. */
  canExport: boolean;
  canSeeSelfie: boolean;
  /** Slice TS.1: the People filters narrow the days (the page has already applied them). */
  filtered?: boolean;
  /** Slice 13.10: the filters need people this role can't see, so no day can be matched. */
  hidden?: boolean;
  /** The filters as URL params: another set starts with nothing ticked. */
  filterQuery?: string;
  /** Slice 13.10: dates, site and department, above everything they narrow. */
  filterBar?: React.ReactNode;
  /** Slice 13.10: the answer in one sentence, under the headline. */
  sentence?: string | null;
  /** Slice 13.10: the number cards and charts, from the same days as the list. */
  overview?: React.ReactNode;
  /** Slice 13.10: "Every day" and "By site". */
  tabs?: React.ReactNode;
  /** Slice 13.10: the days by site, shown in place of the list. */
  bySite?: React.ReactNode;
}) {
  const say = useSay();
  const zone = review.timeZone;
  const days = review.days;
  const shownText = daysShownText(days.length, counts.days);
  const partial = counts.days > days.length;
  // Somebody who can do nothing with ticked days gets no boxes to tick.
  const canTick = canCorrect || canReopen || canExport;
  // The list itself, however much of it is drawn: another period or filter starts afresh, with no day
  // open, nothing ticked and no "Approve N clean" waiting for its confirmation.
  const list = `${review.period.start}?${filterQuery}`;
  const [pickedOn, setPickedOn] = useState<{ list: string; day: ReviewDay | null }>({
    list,
    day: null,
  });
  const picked = pickedOn.list === list ? pickedOn.day : null;
  const drawn = days.find((d) => d.id === picked?.id);
  // Decided, a day leaves the filter or goes to the end of a long list: what was said about it stays,
  // and no other day takes its place under the pointer.
  const moved = picked !== null && drawn === undefined;
  const selected = drawn ?? (moved ? picked : days[0]) ?? null;
  const detailRef = useRef<HTMLElement>(null);

  const pick = (day: ReviewDay) => {
    setPickedOn({ list, day });
    if (window.matchMedia("(max-width: 1023px)").matches) {
      requestAnimationFrame(() => detailRef.current?.scrollIntoView({ block: "start" }));
    }
  };

  const open = canCorrect ? counts.toDecide : counts.waiting;
  const headline = hidden
    ? null
    : days.length === 0
      ? "No timesheet days yet"
      : open === 0
        ? "All timesheets decided"
        : `${open} ${open === 1 ? "timesheet" : "timesheets"} to decide`;

  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-wrap items-center gap-3" data-testid="timesheets-toolbar">
        <span className="type-label text-fg-muted" data-testid="timesheets-period">
          Period {formatDate(review.period.start)} – {formatDate(review.period.end)}
        </span>
        <span className="hidden flex-1 sm:block" />
        {canCorrect && !hidden ? <ApproveClean key={list} lineIds={cleanIds} /> : null}
      </header>

      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Timesheets</h1>
        {headline ? (
          <p className="m-0 type-h2" data-testid="timesheets-headline">
            {headline}
          </p>
        ) : null}
        {sentence ? (
          <p className="m-0 max-w-3xl type-body-lg text-fg-muted" data-testid="attendance-sentence">
            {sentence}
          </p>
        ) : null}
        {review.refreshed ? null : (
          <p className="m-0 text-sm">
            Couldn&apos;t bring the latest clock-ins in; showing what was saved.
          </p>
        )}
      </div>

      {filterBar}

      {overview}

      {checks}

      {tabs}

      {bySite ? null : (
        <p className="m-0 max-w-3xl text-sm text-fg-muted">
          Clean days match the rota with nothing to check. Flagged days need a decision.{" "}
          {billing
            ? "Approved days on a post are ready to bill; pay follows in payroll."
            : "Approved days are paid in payroll."}
        </p>
      )}

      {days.length === 0 && filtered ? (
        <EmptyState
          message={
            hidden
              ? "These filters can't be checked for the days here."
              : "No days in this period match these filters."
          }
          action={
            <Button asChild variant="outline" className="h-11 rounded-lg px-5">
              <Link href={`/app/timesheets?period=${review.period.start}`}>
                Show every day in this period
              </Link>
            </Button>
          }
          help="approve-timesheets"
        />
      ) : days.length === 0 ? (
        <EmptyState
          message="No one has worked a shift in this period yet. Days appear here once shifts start."
          action={
            canOpenRoster ? (
              <Button asChild className="h-11 rounded-lg px-5">
                <Link href="/app/roster">Open the rota</Link>
              </Button>
            ) : undefined
          }
          noAction="Roles that can't open the roster see the sentence only."
          help="approve-timesheets"
        />
      ) : open === 0 && counts.pending === 0 && !bySite ? (
        <EmptyState
          illustration={<Illustration name="all-covered" size="empty" decorative />}
          message={`Every day in this period is decided: ${counts.approved} approved.`}
          noAction="Nothing is waiting, so there is nothing to do."
        />
      ) : null}

      {bySite ? <div data-testid="site-attendance">{bySite}</div> : null}

      {days.length > 0 && !bySite ? (
        // Slice U.2: tick days to approve them together or export them. Keyed by the period, so
        // another period starts with nothing ticked.
        <RowSelection
          key={list}
          rowIds={days.map((d) => d.id)}
          matchingCount={days.length}
          shownOnly={partial}
          noun={{ one: "day", many: "days" }}
        >
          <TimesheetBulkBar
            period={review.period.start}
            canDecide={canCorrect}
            canReopen={canReopen}
            canExport={canExport}
          />
          <div className="grid min-w-0 gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,440px)]">
            <section
              aria-label="Timesheet days"
              className="min-w-0 overflow-hidden rounded-xl border border-line"
            >
              {canTick ? (
                <div className="flex items-center gap-2 border-b border-line px-4 py-1.5">
                  <SelectAllCheckbox
                    label={
                      partial
                        ? `Select the ${days.length} days shown`
                        : filtered
                          ? `Select all ${days.length} days matching the filters`
                          : "Select every day in this period"
                    }
                  />
                  <span aria-hidden className="text-[13px] text-fg-muted">
                    {partial
                      ? `Select the ${days.length} shown`
                      : filtered
                        ? `Select all ${days.length} filtered`
                        : "Select all"}
                  </span>
                </div>
              ) : null}
              <ul className="m-0 list-none p-0" data-testid="timesheet-list">
                {days.map((day) => {
                  const on = selected?.id === day.id;
                  const flag = headlineFlag(day.exceptions);
                  return (
                    <li
                      key={day.id}
                      className={cn("flex items-stretch border-b border-line", selectableRowClass)}
                    >
                      {canTick ? (
                        <span className="flex shrink-0 items-start pt-4 pl-4">
                          <RowCheckbox
                            rowId={day.id}
                            label={`Select ${day.workerName}, ${formatShortDay(day.workDate)}`}
                          />
                        </span>
                      ) : null}
                      <button
                        type="button"
                        aria-pressed={on}
                        onClick={() => pick(day)}
                        data-testid="timesheet-row"
                        data-status={day.status}
                        className={cn(
                          "flex w-full min-w-0 gap-4 border-0 p-4 text-left text-foreground focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-signal",
                          on
                            ? "bg-surface shadow-[inset_0_0_0_1.5px_var(--signal)]"
                            : "bg-background hover:bg-surface",
                        )}
                      >
                        <span className="flex min-w-0 flex-1 flex-col gap-1">
                          <span className="truncate font-semibold">{day.workerName}</span>
                          <span className="text-[13px] break-words text-fg-muted">
                            {where(day, billing, say)} · {formatShortDay(day.workDate)}
                          </span>
                          {day.needsReview ? (
                            <span className="text-[13px] font-medium" data-testid="review-why">
                              {reviewReasons(day.exceptions, [
                                reviewPunch(day.inPunch),
                                reviewPunch(day.outPunch),
                              ]).join(" · ")}
                            </span>
                          ) : null}
                          {flag ? (
                            <span className="flex flex-wrap gap-1.5">
                              <span className="inline-flex h-6 items-center rounded border border-foreground px-2 text-xs font-medium whitespace-nowrap">
                                {flag}
                              </span>
                            </span>
                          ) : null}
                        </span>
                        <span className="flex shrink-0 flex-col items-end gap-1">
                          <span className="text-[15px] font-semibold tabular-nums">
                            {hours(day)}
                          </span>
                          <Status tone={STATUS_TONE[day.status]}>
                            {day.status === "pending" && day.clean
                              ? "Clean"
                              : LINE_STATUS_TEXT[day.status]}
                          </Status>
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
              {shownText ? (
                <MoreDays
                  text={shownText}
                  more={moreDaysText(days.length, counts.days)}
                  href={moreHref}
                  params={{ list: "timesheets", period: review.period.start, filters: filterQuery }}
                  total={counts.days}
                  canExport={canExport}
                />
              ) : null}
            </section>

            {selected ? (
              <section
                ref={detailRef}
                aria-label="Day detail"
                // The first day is open without a click: deciding it picks it.
                onSubmitCapture={() => setPickedOn({ list, day: selected })}
                className="flex min-w-0 scroll-mt-4 flex-col gap-4 self-start rounded-xl border border-line p-4 sm:p-5"
                data-testid="timesheet-detail"
              >
                <Detail
                  key={selected.id}
                  day={selected}
                  moved={moved}
                  zone={zone}
                  canCorrect={canCorrect}
                  canReopen={canReopen}
                  canSeeSelfie={canSeeSelfie}
                  billing={billing}
                />
              </section>
            ) : null}
          </div>
        </RowSelection>
      ) : null}
    </div>
  );
}

/** Under a long list: how much of it is drawn, 200 more, and a file of all of it. */
function MoreDays({
  text,
  more,
  href,
  params,
  total,
  canExport,
}: {
  text: string;
  more: string | null;
  href: string;
  params: ExportParams;
  total: number;
  canExport: boolean;
}) {
  const [notice, setNotice] = useState<string | null>(null);
  return (
    <div className="flex flex-wrap items-center gap-3 px-4 py-4">
      <p className="m-0 w-full text-sm text-fg-muted" data-testid="days-shown">
        {text}. Days waiting for approval come first.
      </p>
      {more ? (
        <Button asChild variant="outline" className="h-11 rounded-lg lg:h-9">
          {/* The same list, longer: the page keeps its place and the ticks. */}
          <Link href={href} scroll={false} replace prefetch={false} data-testid="show-more-days">
            <Loading>{more}</Loading>
          </Link>
        </Button>
      ) : null}
      {canExport ? (
        <ExportSelectedButton
          params={params}
          ids="all"
          label={`Export all ${total.toLocaleString("en-NG")} days`}
          noun={{ one: "day", many: "days" }}
          onDone={setNotice}
        />
      ) : null}
      <p role="status" className="m-0 w-full text-sm empty:hidden">
        {notice ?? ""}
      </p>
    </div>
  );
}

function Loading({ children }: { children: string }) {
  const { pending } = useLinkStatus();
  return <>{pending ? "Loading…" : children}</>;
}

function Detail({
  day,
  moved,
  zone,
  canCorrect,
  canReopen,
  canSeeSelfie,
  billing,
}: {
  day: ReviewDay;
  /** No longer among the days drawn, so what is known of it is from before. */
  moved: boolean;
  zone: string;
  canCorrect: boolean;
  canReopen: boolean;
  canSeeSelfie: boolean;
  billing: boolean;
}) {
  const say = useSay();
  const [panel, setPanel] = useState<Panel>("none");
  const [approveState, approve] = useActionState<CompanyFormState, FormData>(
    approveTimesheetLineAction,
    null,
  );
  const open = day.status === "pending" || day.status === "disputed";
  const flag = headlineFlag(day.exceptions);
  const decide = !moved && open && day.canDecide && canCorrect;
  const reopen = !moved && canReopen && day.canReopen;
  const shift =
    day.startsAt && day.endsAt
      ? `${timeIn(day.startsAt, zone)}–${timeIn(day.endsAt, zone)}`
      : "No shift";

  return (
    <>
      <div className="flex flex-col gap-1">
        {moved ? null : (
          <span className="type-label text-fg-muted" data-testid="detail-work-unit">
            {workUnitText(day)}
          </span>
        )}
        <h2 className="m-0 type-h2 break-words">{day.workerName}</h2>
        <span className="text-sm break-words text-fg-muted">
          {where(day, billing, say)} · {formatShortDay(day.workDate)} · {shift}
        </span>
      </div>
      <p className="m-0 text-[15px]" data-testid="detail-why">
        {flag ? <b>{flag}. </b> : null}
        {why(day, say)}
      </p>
      <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-2 text-sm">
        <dt className="text-fg-muted">Worked</dt>
        <dd className="m-0 tabular-nums" data-testid="detail-minutes">
          {formatMinutes(day.workedMinutes)}
          {day.otMinutes > 0 ? ` + ${formatMinutes(day.otMinutes)} overtime` : ""}
          {day.lateMinutes > 0 ? ` · ${day.lateMinutes} min late` : ""}
          {day.earlyMinutes > 0 ? ` · left ${day.earlyMinutes} min early` : ""}
        </dd>
        <dt className="text-fg-muted">Clock in</dt>
        <dd className="m-0 tabular-nums">{punchLine(day.inPunch, zone)}</dd>
        <dt className="text-fg-muted">Clock out</dt>
        <dd className="m-0 tabular-nums">{punchLine(day.outPunch, zone)}</dd>
        <dt className="text-fg-muted">Distance</dt>
        <dd className="m-0">
          {day.inPunch ? distanceText(day.inPunch.distanceM, day.inPunch.geofence) : "None"}
          {day.outPunch
            ? ` at clock-in; ${distanceText(day.outPunch.distanceM, day.outPunch.geofence)} at clock-out`
            : ""}
        </dd>
        <dt className="text-fg-muted">Device vs server time</dt>
        <dd className="m-0">{deviceVsServer(day.inPunch?.driftSeconds ?? null)}</dd>
        <dt className="text-fg-muted">Method</dt>
        <dd className="m-0">{methodText(day.inPunch?.source ?? null)}</dd>
        {moved ? null : (
          <>
            <dt className="text-fg-muted">Status</dt>
            <dd className="m-0">
              <Status tone={STATUS_TONE[day.status]}>{LINE_STATUS_TEXT[day.status]}</Status>
              {day.lastDecision && !open ? (
                <span className="block text-[13px] text-fg-muted">
                  {labelInWords(DECISION_TEXT[day.lastDecision], say)}
                </span>
              ) : null}
            </dd>
          </>
        )}
      </dl>
      {canSeeSelfie && day.inPunch?.hasSelfie ? <SelfieButton punchId={day.inPunch.id} /> : null}

      {moved ? (
        <p className="m-0 text-sm text-fg-muted" data-testid="detail-moved">
          This day is no longer in the days shown. Show more days or change the filters to open it
          again.
        </p>
      ) : null}

      {decide ? (
        <div className="flex flex-col gap-3">
          <div className="flex flex-wrap gap-2">
            <form action={approve} onReset={keepForm(approveState)}>
              <input type="hidden" name="lineId" value={day.id} />
              <Button
                type="submit"
                className="h-11 rounded-lg"
                disabled={day.running}
                data-testid="approve-day"
              >
                Approve
              </Button>
            </form>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              aria-expanded={panel === "adjust"}
              onClick={() => setPanel(panel === "adjust" ? "none" : "adjust")}
            >
              Adjust hours
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              aria-expanded={panel === "reject"}
              onClick={() => setPanel(panel === "reject" ? "none" : "reject")}
            >
              Reject
            </Button>
          </div>
          {day.running ? (
            <p className="m-0 text-[13px] text-fg-muted">
              This shift hasn&apos;t finished. Approve it once it ends.
            </p>
          ) : null}
          {panel === "adjust" ? (
            <>
              <CorrectionExplainer
                {...adjustDayExplainer({
                  workerName: day.workerName,
                  dateLabel: formatShortDay(day.workDate),
                  workedMinutes: day.workedMinutes,
                  otMinutes: day.otMinutes,
                  clockIn: day.inPunch ? timeIn(day.inPunch.recordedAt, zone) : null,
                  clockOut: day.outPunch ? timeIn(day.outPunch.recordedAt, zone) : null,
                })}
              />
              <AdjustForm day={day} zone={zone} />
            </>
          ) : null}
          {panel === "reject" ? (
            <ReasonForm
              action={rejectTimesheetLineAction}
              lineId={day.id}
              label="Why is this day rejected?"
              submit="Reject day"
              note={say("The {worker} is told by inbox and email.")}
            />
          ) : null}
          <p className="m-0 text-[13px] text-fg-muted">
            Adjusting adds a correction with your reason. The original clock-ins and clock-outs stay
            on record.
          </p>
        </div>
      ) : !moved && open && !day.canDecide ? (
        <p className="m-0 text-[13px] text-fg-muted">
          {canCorrect
            ? "You can't decide this day: it is your own, or the person doesn't report to you."
            : "You can read timesheets but not decide them."}
        </p>
      ) : null}

      {/* Outside the decide block: the day is decided once this shows. */}
      <ResultLine state={approveState} />

      {reopen ? (
        <div className="flex flex-col gap-3">
          <Button
            type="button"
            variant="outline"
            className="h-11 self-start rounded-lg border-foreground"
            aria-expanded={panel === "reopen"}
            onClick={() => setPanel(panel === "reopen" ? "none" : "reopen")}
            data-testid="reopen-day"
          >
            Reopen
          </Button>
          {panel === "reopen" ? (
            <CorrectionExplainer
              {...reopenDayExplainer({
                workerName: day.workerName,
                dateLabel: formatShortDay(day.workDate),
                status: day.status === "rejected" ? "rejected" : "approved",
                workedMinutes: day.workedMinutes,
                otMinutes: day.otMinutes,
                hasWorkUnit: day.workUnitId !== null,
              })}
            />
          ) : null}
          {panel === "reopen" ? (
            <ReasonForm
              action={reopenTimesheetLineAction}
              lineId={day.id}
              label="Why reopen this day?"
              submit="Reopen day"
              note={
                day.workUnitId
                  ? "Its approved work is cancelled; approving again records it anew."
                  : "The day goes back to Needs decision."
              }
            />
          ) : null}
        </div>
      ) : null}
    </>
  );
}

function ResultLine({ state }: { state: CompanyFormState }) {
  if (!state) return null;
  if (!state.ok) return <FormAlert message={state.formError} />;
  return (
    <p className="m-0 text-sm font-medium" role="status" data-testid="decision-result">
      {state.message}
    </p>
  );
}

function ReasonForm({
  action: run,
  lineId,
  label,
  submit,
  note,
}: {
  action: (prev: CompanyFormState, formData: FormData) => Promise<CompanyFormState>;
  lineId: string;
  label: string;
  submit: string;
  note: string;
}) {
  const [state, action, pending] = useActionState<CompanyFormState, FormData>(run, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-3 rounded-xl border border-line p-3"
    >
      <input type="hidden" name="lineId" value={lineId} />
      <label className="flex flex-col gap-1.5 text-[13px] font-medium">
        {label}
        <textarea
          name="reason"
          required
          maxLength={500}
          rows={3}
          defaultValue={state?.values?.reason ?? ""}
          className="rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
        />
      </label>
      <p className="m-0 text-[13px] text-fg-muted">{note}</p>
      <ResultLine state={state} />
      <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
        {pending ? "Saving…" : submit}
      </Button>
    </form>
  );
}

function SelfieButton({ punchId }: { punchId: string }) {
  const [message, setMessage] = useState<string | null>(null);
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        className="h-10 self-start rounded-lg"
        disabled={pending}
        onClick={() =>
          start(async () => {
            const result = await punchSelfieLinkAction({ punchId });
            if (result.ok) {
              window.open(result.url, "_blank", "noopener,noreferrer");
              setMessage(null);
            } else {
              setMessage(
                result.reason === "deleted"
                  ? "The selfie was deleted after 90 days."
                  : "The selfie can't be opened.",
              );
            }
          })
        }
      >
        Open the clock-in selfie
      </Button>
      {message ? <p className="m-0 text-[13px] text-fg-muted">{message}</p> : null}
    </div>
  );
}

type CleanAnswer = NonNullable<NonNullable<CleanActionState>["preview"]>;
type CleanShown =
  | { step: "preview"; preview: Pick<CleanAnswer, "approved" | "refused"> }
  | { step: "done"; message: string }
  | { step: "failed"; message: string };

const NOT_SAVED = "That was not saved. Try again in a minute.";

/** One part of at most 100 days. */
async function sendClean(mode: "preview" | "apply", part: string[], runId: string, more: boolean) {
  const form = new FormData();
  form.set("lineIds", part.join(","));
  form.set("mode", mode);
  form.set("runId", runId);
  if (more) form.set("more", "1");
  // A lost reply throws: cleanInChunks doesn't count those days either way.
  const state = await approveCleanTimesheetLinesAction(null, form);
  return (
    state?.preview ??
    state?.result ?? { error: state?.formError ?? NOT_SAVED, again: state?.again ?? true }
  );
}

function ApproveClean({ lineIds }: { lineIds: string[] }) {
  const router = useRouter();
  const [shown, setShown] = useState<CleanShown | null>(null);
  /** "300 of 5,000", while a run of several parts goes on. */
  const [progress, setProgress] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const run = (mode: "preview" | "apply", ids: readonly string[]) =>
    start(async () => {
      // The same id on every part's row in the activity log.
      const runId = crypto.randomUUID();
      const sent = (days: number) => {
        if (ids.length <= CLEAN_PART) return;
        setProgress(`${days.toLocaleString("en-NG")} of ${ids.length.toLocaleString("en-NG")}`);
      };
      sent(0);
      const result = await cleanInChunks(
        ids,
        (part, last) => sendClean(mode, part, runId, !last),
        sent,
      );
      setProgress(null);
      const { approved, refused, failure } = result;
      const stopped = cleanStoppedText(result, ids.length);
      if (stopped === null) {
        setShown(
          mode === "preview"
            ? { step: "preview", preview: { approved, refused } }
            : {
                step: "done",
                message: cleanRunText({ approved: approved.length, refused: refused.length }),
              },
        );
      } else if (mode === "preview") {
        // Nothing is saved by a preview, however far it got.
        const message =
          failure && !failure.again
            ? failure.error
            : "We couldn't check the clean days. Nothing was approved. Try again in a minute.";
        setShown({ step: "failed", message });
      } else {
        setShown({ step: "failed", message: stopped });
        // What did go through shows, and the button counts what is left.
        router.refresh();
      }
    });
  const preview = shown?.step === "preview" ? shown.preview : null;
  const n = lineIds.length;
  return (
    <>
      <Button
        type="button"
        className="h-11 rounded-lg"
        disabled={n === 0 || pending}
        onClick={() => run("preview", lineIds)}
        data-testid="approve-clean"
      >
        {progress && !preview
          ? `Checking ${progress}`
          : n === 0
            ? "No clean days"
            : `Approve ${n} clean`}
      </Button>
      {shown?.step === "failed" ? <FormAlert message={shown.message} className="w-full" /> : null}
      {shown?.step === "done" ? (
        <p className="m-0 w-full text-sm font-medium" role="status" data-testid="clean-result">
          {shown.message}
        </p>
      ) : null}
      {preview ? (
        <div
          className="flex w-full flex-col gap-3 rounded-xl border border-foreground p-4"
          data-testid="clean-preview"
        >
          <p className="m-0 text-[15px] font-medium">
            Approves {preview.approved.length} {preview.approved.length === 1 ? "day" : "days"}
            {preview.refused.length > 0
              ? `; ${preview.refused.length} left for you to decide one by one.`
              : "."}
          </p>
          {preview.refused.length > 0 ? (
            <ul
              className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm"
              data-testid="clean-refused"
            >
              {preview.refused.map((r) => (
                <li key={r.lineId}>
                  {r.workerName && r.workDate
                    ? `${r.workerName}, ${formatShortDay(r.workDate)}: `
                    : "A day you can't see: "}
                  {CLEAN_REFUSAL_TEXT[r.code]}
                  {r.code === "flagged" && r.exceptions.length > 0
                    ? ` (${exceptionLabels(r.exceptions).join(", ")})`
                    : ""}
                </li>
              ))}
            </ul>
          ) : null}
          <div className="flex flex-wrap gap-2">
            <Button
              type="button"
              className="h-11 rounded-lg"
              disabled={pending || preview.approved.length === 0}
              onClick={() =>
                run(
                  "apply",
                  preview.approved.map((d) => d.lineId),
                )
              }
              data-testid="confirm-clean"
            >
              {pending
                ? progress
                  ? `Approving ${progress}`
                  : "Approving…"
                : `Confirm ${preview.approved.length}`}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => setShown(null)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : null}
    </>
  );
}
