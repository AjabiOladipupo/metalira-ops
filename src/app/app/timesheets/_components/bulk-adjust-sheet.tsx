"use client";

import { labelInWords } from "@/lib/label-words";
import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import { useState, useTransition } from "react";

import { ItemList, type BulkItem } from "@/components/bulk-preview-sheet";
import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { bulkSummary } from "@/lib/bulk-approve";
import { formatShortDay } from "@/lib/roster";
import { ADJUST_APPROVE_TEXT, ADJUST_SKIP_TEXT, timeOfDayMinutes } from "@/lib/timesheets/adjust";
import { exceptionLabels } from "@/lib/timesheets/approval";
import { formatMinutes } from "@/lib/timesheets/minutes";
import type { BulkAdjustResult } from "@/server/workforce/timesheet-adjust";
import {
  bulkAdjustTimesheetAction,
  previewBulkAdjustTimesheetAction,
} from "@/server/workforce/timesheet-adjust-actions";

import { TimeField } from "./time-field";

const NUMBER =
  "h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] font-normal tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

type Mode = "times" | "minutes";

interface Values {
  mode: Mode;
  clockIn: string;
  clockOut: string;
  workedHours: string;
  workedMins: string;
  otHours: string;
  otMins: string;
  reason: string;
  approve: boolean;
}

const START: Values = {
  mode: "times",
  clockIn: "",
  clockOut: "",
  workedHours: "",
  workedMins: "0",
  otHours: "0",
  otMins: "0",
  reason: "",
  approve: false,
};

function hours(worked: number, ot: number): string {
  return ot > 0
    ? `${formatMinutes(worked)} + ${formatMinutes(ot)} overtime`
    : formatMinutes(worked);
}

interface Plan {
  passing: BulkItem[];
  skipped: BulkItem[];
  summary: string;
  digest: string;
  act: string[];
  /** Days in a period whose regular payroll run is in review, when approving. */
  inReview: number;
}

/** The day's flags after the change, in words ("Late clock-in, Overtime"), or "". */
function flagsAfter(exceptions: readonly string[]): string {
  const words = exceptionLabels(exceptions.filter((e) => e !== "corrected"));
  return words.length > 0 ? ` · ${words.join(", ")}` : "";
}

function plan(value: BulkAdjustResult, approve: boolean, say: Say): Plan {
  return {
    passing: value.done.map((d) => ({
      id: d.lineId,
      title: d.workerName ?? "Unnamed",
      detail: `${formatShortDay(d.workDate)} · now ${hours(d.before.workedMinutes, d.before.otMinutes)} · after ${hours(d.after.workedMinutes, d.after.otMinutes)}${flagsAfter(d.after.exceptions)}`,
      reason: approve
        ? d.approved
          ? "Will be approved"
          : d.approveCode
            ? labelInWords(ADJUST_APPROVE_TEXT[d.approveCode], say)
            : undefined
        : undefined,
    })),
    skipped: value.skipped.map((s) => ({
      id: s.lineId,
      title: s.workerName ?? "A day you can't see",
      detail: s.workDate ? formatShortDay(s.workDate) : undefined,
      reason: ADJUST_SKIP_TEXT[s.code],
    })),
    summary: bulkSummary(
      value.done.length,
      value.skipped.map((s) => ADJUST_SKIP_TEXT[s.code]),
      { verb: "adjusted" },
    ),
    digest: value.selection.digest,
    act: value.selection.act,
    inReview: approve ? value.done.filter((d) => d.approved && d.runInReview).length : 0,
  };
}

/**
 * "Adjust hours" for the ticked days (slice TS.1): one reason for all, and either clock-in and
 * clock-out as 24-hour times on each day's own date (a clock-out earlier than the clock-in is the
 * next day) or hours worked and overtime. "Check the new hours" previews every day's hours now
 * and after, and the days skipped with why; Confirm adjusts only the days the preview showed.
 * "Also approve these days" is off by default.
 */
export function BulkAdjustSheet({
  period,
  ids,
  onDone,
}: {
  period: string;
  ids: readonly string[];
  /** `partly`: it stopped part way, so the days stay ticked for another press. */
  onDone: (message: string, partly: boolean) => void;
}) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [values, setValues] = useState<Values>(START);
  const [current, setCurrent] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [fieldErrors, setFieldErrors] = useState<Partial<Record<string, string>>>({});
  const [pending, start] = useTransition();

  const set = <K extends keyof Values>(key: K, value: Values[K]) => {
    setValues((v) => ({ ...v, [key]: value }));
    // Any change makes the preview stale.
    setCurrent(null);
  };

  const input = () => ({
    period,
    lineIds: [...ids],
    mode: values.mode,
    reason: values.reason,
    approve: values.approve,
    ...(values.mode === "times"
      ? { clockIn: values.clockIn, clockOut: values.clockOut }
      : {
          workedHours: values.workedHours,
          workedMins: values.workedMins,
          otHours: values.otHours,
          otMins: values.otMins,
        }),
  });

  const preview = () =>
    start(async () => {
      setError(null);
      setFieldErrors({});
      const result = await previewBulkAdjustTimesheetAction(input());
      if (!result.ok) {
        setCurrent(null);
        setError(result.message);
        setFieldErrors(result.fieldErrors ?? {});
        return;
      }
      setCurrent(plan(result.value, values.approve, say));
    });

  const close = () => {
    setOpen(false);
    setCurrent(null);
    setError(null);
    setFieldErrors({});
  };

  const inMin = timeOfDayMinutes(values.clockIn);
  const outMin = timeOfDayMinutes(values.clockOut);
  const outHint =
    inMin !== null && outMin !== null
      ? outMin === inMin
        ? "The clock-out must be after the clock-in"
        : outMin < inMin
          ? "Earlier than the clock-in: on the next day (night shift)"
          : "On each day's own date"
      : undefined;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg lg:h-9"
        onClick={() => setOpen(true)}
      >
        Adjust hours
      </Button>
      <Sheet open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader className="pr-12">
            <SheetTitle className="type-h3">
              Adjust hours on {ids.length.toLocaleString("en-NG")}{" "}
              {ids.length === 1 ? "day" : "days"}
            </SheetTitle>
            <SheetDescription>
              Each day gets the same checks as adjusting it on its own. Your own days, days that
              aren&apos;t yours to correct, decided days and days in a paid period are skipped and
              listed. Each day gets a correction with your reason; the clock-ins and clock-outs stay
              on record.
            </SheetDescription>
          </SheetHeader>
          <form
            className="flex flex-col gap-4 px-4 pb-6"
            aria-label="Adjust hours on the selected days"
            onSubmit={(e) => {
              e.preventDefault();
              preview();
            }}
          >
            <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
              <legend className="mb-1 text-[13px] font-medium">What to set</legend>
              {(
                [
                  ["times", "Clock-in and clock-out"],
                  ["minutes", "Hours worked and overtime"],
                ] as const
              ).map(([mode, label]) => (
                <label key={mode} className="flex min-h-11 items-center gap-2 text-[15px]">
                  <input
                    data-kept
                    type="radio"
                    name="mode"
                    value={mode}
                    checked={values.mode === mode}
                    onChange={() => set("mode", mode)}
                    className="size-4 accent-signal"
                  />
                  {label}
                </label>
              ))}
            </fieldset>

            {values.mode === "times" ? (
              <div className="grid grid-cols-1 gap-3 min-[360px]:grid-cols-2">
                <TimeField
                  name="clockIn"
                  label="Clock-in (24-hour)"
                  value={values.clockIn}
                  onChange={(v) => set("clockIn", v)}
                  hint="On each day's own date"
                  error={fieldErrors.clockIn}
                />
                <TimeField
                  name="clockOut"
                  label="Clock-out (24-hour)"
                  value={values.clockOut}
                  onChange={(v) => set("clockOut", v)}
                  hint={outHint}
                  error={fieldErrors.clockOut}
                />
              </div>
            ) : (
              <div className="grid grid-cols-2 gap-3">
                <NumberField
                  label="Hours worked"
                  value={values.workedHours}
                  max={24}
                  onChange={(v) => set("workedHours", v)}
                  error={fieldErrors.workedHours}
                  required
                />
                <NumberField
                  label="Minutes"
                  value={values.workedMins}
                  max={59}
                  onChange={(v) => set("workedMins", v)}
                />
                <NumberField
                  label="Overtime hours"
                  value={values.otHours}
                  max={24}
                  onChange={(v) => set("otHours", v)}
                  error={fieldErrors.otHours}
                />
                <NumberField
                  label="Minutes"
                  value={values.otMins}
                  max={59}
                  onChange={(v) => set("otMins", v)}
                />
                <p className="col-span-2 m-0 text-xs text-fg-muted">
                  Hours worked and overtime together are 24 hours at most.
                </p>
              </div>
            )}

            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Reason, for every day
              <textarea
                data-kept
                name="reason"
                required
                maxLength={500}
                rows={2}
                value={values.reason}
                onChange={(e) => set("reason", e.target.value)}
                aria-invalid={fieldErrors.reason ? true : undefined}
                className="rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
              />
              {fieldErrors.reason ? (
                <span className="text-xs font-normal">{fieldErrors.reason}</span>
              ) : null}
            </label>

            <label className="flex min-h-11 items-start gap-2 text-[15px]">
              <input
                data-kept
                type="checkbox"
                name="approve"
                checked={values.approve}
                onChange={(e) => set("approve", e.target.checked)}
                className="mt-1 size-4 accent-signal"
              />
              <span className="flex flex-col gap-0.5">
                Also approve these days
                <span className="text-[13px] text-fg-muted">
                  Each corrected day gets the same checks as approving it on its own. A day that
                  can&apos;t be approved stays corrected and is listed with why.
                </span>
              </span>
            </label>

            <p className="m-0 text-[13px] text-fg-muted">
              {say("Each {worker} is told their hours were corrected, by inbox and email.")}
            </p>

            <FormAlert message={error ?? undefined} />

            {current ? (
              <>
                <p className="m-0 text-sm font-medium" data-testid="bulk-summary" role="status">
                  {current.summary}
                </p>
                {current.inReview > 0 ? (
                  <p className="m-0 text-sm" data-testid="bulk-adjust-recalculate">
                    {current.inReview.toLocaleString("en-NG")}{" "}
                    {current.inReview === 1 ? "day is" : "days are"} in a pay period whose payroll
                    run is in review. Recalculate the run after this.
                  </p>
                ) : null}
                {current.passing.length > 0 ? (
                  <ItemList label="Goes ahead" items={current.passing} />
                ) : null}
                {current.skipped.length > 0 ? (
                  <ItemList label="Skipped" items={current.skipped} />
                ) : null}
              </>
            ) : (
              <p className="m-0 text-sm text-fg-muted" role="status">
                {pending ? "Checking each one…" : ""}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-lg"
                disabled={pending}
                onClick={close}
              >
                Cancel
              </Button>
              {current ? (
                <Button
                  type="button"
                  className="h-11 rounded-lg"
                  data-testid="bulk-confirm"
                  disabled={pending || current.passing.length === 0}
                  onClick={() =>
                    start(async () => {
                      setError(null);
                      const result = await bulkAdjustTimesheetAction({
                        ...input(),
                        expectedDigest: current.digest,
                        actIds: current.act,
                      });
                      if (!result.ok) {
                        setError(result.message);
                        if (result.changed) {
                          const again = await previewBulkAdjustTimesheetAction(input());
                          setCurrent(again.ok ? plan(again.value, values.approve, say) : null);
                          if (!again.ok) setError(again.message);
                        }
                        return;
                      }
                      close();
                      setValues(START);
                      onDone(result.message ?? "Done.", result.value.notDone.length > 0);
                    })
                  }
                >
                  {pending
                    ? "Adjusting…"
                    : `Adjust ${current.passing.length.toLocaleString("en-NG")} ${current.passing.length === 1 ? "day" : "days"}`}
                </Button>
              ) : (
                <Button
                  type="submit"
                  className="h-11 rounded-lg"
                  data-testid="bulk-adjust-check"
                  disabled={pending}
                >
                  {pending ? "Checking…" : "Check the new hours"}
                </Button>
              )}
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}

function NumberField({
  label,
  value,
  max,
  onChange,
  error,
  required = false,
}: {
  label: string;
  value: string;
  max: number;
  onChange: (value: string) => void;
  error?: string;
  required?: boolean;
}) {
  return (
    <label className="flex min-w-0 flex-col gap-1.5 text-[13px] font-medium">
      {label}
      <input
        data-kept
        type="number"
        inputMode="numeric"
        min={0}
        max={max}
        step={1}
        required={required}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        aria-invalid={error ? true : undefined}
        className={NUMBER}
      />
      {error ? <span className="text-xs font-normal">{error}</span> : null}
    </label>
  );
}
