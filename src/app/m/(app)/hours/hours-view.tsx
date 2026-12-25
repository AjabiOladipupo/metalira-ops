import Link from "next/link";

import { Status, type StatusTone } from "@/components/status";
import { addDays, formatDate } from "@/lib/dates";
import { formatHoursTotal, formatShortDay, timeIn } from "@/lib/roster";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes } from "@/lib/timesheets/minutes";
import type { MyDay, MyHours } from "@/server/workforce/timesheet-review-data";

import { DisputeForm } from "./dispute-form";

const STATUS: Record<MyDay["status"], { text: string; tone: StatusTone }> = {
  pending: { text: "Waiting for approval", tone: "pending" },
  approved: { text: "Approved", tone: "done" },
  rejected: { text: "Not approved", tone: "action" },
  disputed: { text: "With your manager", tone: "partial" },
};

type Variant = "worker" | "manager";

function DayCard({ day, timeZone, variant }: { day: MyDay; timeZone: string; variant: Variant }) {
  const status = STATUS[day.status];
  const labels = exceptionLabels(day.exceptions.filter((e) => e !== "supervisor"));
  return (
    <li
      className="flex min-w-0 flex-col gap-2 rounded-xl border border-line px-4 py-3"
      data-testid="my-day"
      data-status={day.status}
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <span className="text-sm font-semibold">{formatShortDay(day.workDate)}</span>
        <Status tone={status.tone}>{status.text}</Status>
      </div>
      <span className="font-display text-xl font-bold tabular-nums" data-testid="my-day-minutes">
        {formatMinutes(day.workedMinutes)}
        {day.otMinutes > 0 ? ` + ${formatMinutes(day.otMinutes)} overtime` : ""}
      </span>
      {day.breakMinutes ? (
        <span className="text-sm text-fg-muted" data-testid="my-day-break">
          {formatMinutes(day.breakMinutes)} unpaid break taken off
        </span>
      ) : null}
      <span className="text-[15px] break-words">
        {day.postName || day.siteName
          ? [day.postName, day.siteName].filter(Boolean).join(" at ")
          : "No shift"}
      </span>
      <span className="text-sm text-fg-muted tabular-nums">
        {day.startsAt && day.endsAt
          ? `Shift ${timeIn(day.startsAt, timeZone)}–${timeIn(day.endsAt, timeZone)} · `
          : ""}
        In {day.inAt ? timeIn(day.inAt, timeZone) : "none"} · Out{" "}
        {day.outAt ? timeIn(day.outAt, timeZone) : "none"}
      </span>
      {labels.length > 0 ? (
        <span className="text-sm text-fg-muted">{labels.join(" · ")}</span>
      ) : null}
      {day.lastDecisionReason && (day.status === "rejected" || day.status === "disputed") ? (
        <p className="m-0 rounded-lg bg-surface px-3 py-2 text-sm break-words">
          {day.status === "rejected" ? "Reason: " : "You said: "}
          {day.lastDecisionReason}
        </p>
      ) : null}
      {day.lastCorrectionReason ? (
        <p className="m-0 text-sm break-words text-fg-muted">
          Corrected by your manager: {day.lastCorrectionReason}
        </p>
      ) : null}
      {day.canDispute ? <DisputeForm lineId={day.id} variant={variant} /> : null}
    </li>
  );
}

/**
 * The person's own days in one pay period (slice 4.3): the total, each day's minutes and status,
 * and "This is wrong", which sends the day back to the approver with their reason. Shared by the
 * worker app's /m/hours and, from slice MC.2, a linked manager's My hours (`basePath` is the page
 * the "Earlier period" link opens; `variant` picks the form's action).
 */
export function MyHoursView({
  hours,
  basePath,
  variant = "worker",
}: {
  hours: MyHours;
  basePath: string;
  variant?: Variant;
}) {
  const earlier = addDays(hours.period.start, -1);
  const total = hours.days.reduce((sum, d) => sum + d.workedMinutes + d.otMinutes, 0);
  const approved = hours.days.filter((d) => d.status === "approved").length;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <span className="type-label text-fg-muted">
          {formatDate(hours.period.start)} – {formatDate(hours.period.end)}
        </span>
        <span
          className="font-display text-[25px] leading-tight font-bold tabular-nums"
          data-testid="hours-total"
        >
          {formatHoursTotal(total)} this period
        </span>
        <span className="text-[15px] text-fg-muted">
          {hours.days.length} {hours.days.length === 1 ? "day" : "days"} · {approved} approved
        </span>
      </div>
      {hours.days.length === 0 ? (
        <p
          className="m-0 rounded-xl border border-dashed border-line px-4 py-3 text-[15px] text-fg-muted"
          data-testid="hours-empty"
        >
          No days yet this period. Your days show here once your shifts start.
        </p>
      ) : (
        <ul
          className={`m-0 grid list-none grid-cols-1 gap-3 p-0 ${variant === "manager" ? "lg:grid-cols-2" : ""}`}
          data-testid="my-days"
        >
          {hours.days.map((day) => (
            <DayCard key={day.id} day={day} timeZone={hours.timeZone} variant={variant} />
          ))}
        </ul>
      )}
      <Link
        href={`${basePath}?period=${earlier}`}
        className="text-[15px] font-medium"
        data-testid="hours-earlier"
      >
        Earlier period
      </Link>
      <p className="m-0 text-[13px] text-fg-muted">
        Times come from the server, not your phone. If a day is wrong, tap &quot;This is wrong&quot;
        and say why; your manager decides.
      </p>
    </div>
  );
}
