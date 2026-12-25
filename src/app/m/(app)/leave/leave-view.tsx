import { StatusDot } from "@/components/status";
import { formatDate } from "@/lib/dates";
import { formatDayCount } from "@/lib/leave/days";
import { formatMonths } from "@/lib/leave/entitlements";
import { formatLeaveSpan, serviceMonths, STATUS_LABELS, statusTone } from "@/lib/leave/requests";
import type { MyLeave } from "@/server/people/leave-data";

import {
  CancelOwnLeave,
  LeaveRequestForm,
  type FormType,
  type LeaveFormVariant,
} from "./leave-form";

function addMonths(iso: string, months: number): string {
  const d = new Date(`${iso}T00:00:00Z`);
  d.setUTCMonth(d.getUTCMonth() + months);
  return d.toISOString().slice(0, 10);
}

/**
 * The person's own leave (slice 4.4, WkLeave board): days left, requests waiting (with Cancel
 * request), Ask for leave and past requests. Shared by the worker app's /m/leave and, from slice
 * MC.2, a linked manager's My leave (`variant` picks the forms' actions).
 */
export function MyLeaveView({
  leave,
  today,
  variant = "worker",
}: {
  leave: MyLeave;
  today: string;
  variant?: LeaveFormVariant;
}) {
  const balanceOf = (id: string) => leave.balances.find((b) => b.leaveTypeId === id);
  const types: FormType[] = leave.types.map((t) => {
    const b = balanceOf(t.id);
    const opens =
      t.minServiceMonths > 0 && serviceMonths(leave.startDate, today) < t.minServiceMonths
        ? formatDate(addMonths(leave.startDate, t.minServiceMonths))
        : null;
    return {
      id: t.id,
      name: t.name,
      counting: t.counting,
      needsCertificate: t.needsCertificate,
      available: t.daysPerYear > 0 ? (b?.available ?? 0) : null,
      toCome: b?.toCome ?? 0,
      opensOn: opens ? `on ${opens}, after ${formatMonths(t.minServiceMonths)}' service` : null,
    };
  });
  const tiles = leave.balances.filter((b) => b.limited);
  const isWaiting = (status: string) =>
    status === "pending_line_manager" || status === "pending_hr";
  const waiting = leave.requests.filter((r) => isWaiting(r.status));
  const past = leave.requests.filter((r) => !isWaiting(r.status));

  return (
    <div className="flex flex-col gap-4">
      {tiles.length > 0 ? (
        <section aria-label="Days left" className="grid grid-cols-3 gap-2">
          {tiles.map((b) => (
            <div
              key={b.leaveTypeId}
              data-testid={`balance-${b.name.toLowerCase().replace(/[^a-z0-9]+/g, "-")}`}
              className="flex min-w-0 flex-col gap-0.5 rounded-xl bg-surface p-3"
            >
              <span className="font-display text-[25px] font-bold tabular-nums">
                {Math.max(b.available, 0)}
              </span>
              <span className="text-[13px] text-fg-muted">
                {b.name} left of {b.entitled}
                {b.toCome > 0 ? ` earned so far, ${b.toCome} more to come` : ""}
                {b.available < 0 ? `, ${-b.available} booked ahead` : ""}
              </span>
            </div>
          ))}
        </section>
      ) : null}

      {waiting.length > 0 ? (
        <section aria-labelledby="waiting" className="flex flex-col">
          <h2 id="waiting" className="m-0 mb-1 type-label text-fg-muted">
            Waiting for a decision
          </h2>
          {waiting.map((r) => (
            <div
              key={r.id}
              data-testid="my-leave-request"
              className="flex items-center justify-between gap-3 border-b border-line py-3 text-[15px]"
            >
              <span className="flex min-w-0 flex-col gap-0.5">
                <span>
                  {r.leaveTypeName} · {formatLeaveSpan(r.startDate, r.endDate, r.half, false)}
                </span>
                <span className="inline-flex items-center gap-1.5 text-[13px] text-fg-muted">
                  <StatusDot tone={statusTone(r.status)} />
                  {STATUS_LABELS[r.status]} · {formatDayCount(r.days, r.counting)}
                </span>
              </span>
              <CancelOwnLeave requestId={r.id} variant={variant} />
            </div>
          ))}
        </section>
      ) : null}

      <LeaveRequestForm
        types={types}
        halfDays={leave.halfDays}
        lineManagerName={leave.lineManagerName}
        variant={variant}
        calendar={{
          today,
          yearEnd: `${leave.year}-12-31`,
          workDays: [...leave.calendar.workDays],
          lastRostered: leave.calendar.lastRostered,
          holidays: [...leave.calendar.holidays],
          shifts: [...leave.calendar.shifts],
          attendanceOff: [...(leave.calendar.attendanceOff ?? [])],
          noShift: leave.calendar.noShift ?? null,
        }}
      />

      <section aria-labelledby="past" className="flex flex-col">
        <h2 id="past" className="m-0 mb-1 type-label text-fg-muted">
          Past requests
        </h2>
        {past.length === 0 ? (
          <p className="m-0 py-3 text-[15px] text-fg-muted">No past requests yet.</p>
        ) : (
          past.map((r) => (
            <div
              key={r.id}
              data-testid="my-past-leave"
              className="flex flex-col gap-0.5 border-b border-line py-3 text-[15px]"
            >
              <span className="flex items-center justify-between gap-3">
                <span className="min-w-0">
                  {r.leaveTypeName} · {formatLeaveSpan(r.startDate, r.endDate, r.half, false)}
                </span>
                <span className="inline-flex shrink-0 items-center gap-1.5">
                  <StatusDot tone={statusTone(r.status)} />
                  {STATUS_LABELS[r.status]}
                </span>
              </span>
              {r.status === "declined" && r.note ? (
                <span className="text-[13px] text-fg-muted">Why: {r.note}</span>
              ) : null}
              {r.status === "cancelled" && r.cancelReason ? (
                <span className="text-[13px] text-fg-muted">Why: {r.cancelReason}</span>
              ) : null}
            </div>
          ))
        )}
      </section>
    </div>
  );
}
