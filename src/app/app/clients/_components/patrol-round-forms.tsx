"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatEvery } from "@/lib/patrols/rounds";
import { cn } from "@/lib/utils";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  savePatrolScheduleAction,
  stopPatrolScheduleAction,
} from "@/server/workforce/patrol-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Slice L2.11: a site's "Patrol rounds" forms on the site (or office) page. Setting rounds adds a
 * new dated version from a day (default tomorrow); rounds that have started are never edited.
 * Stopping ends the rounds in force after a last day. The actions check the role, Shifts and the
 * site's area again, and the database checks the versions.
 */

const DAYS = [
  { value: "1", label: "Mon" },
  { value: "2", label: "Tue" },
  { value: "3", label: "Wed" },
  { value: "4", label: "Thu" },
  { value: "5", label: "Fri" },
  { value: "6", label: "Sat" },
  { value: "7", label: "Sun" },
] as const;

const EVERY_MINUTES = [30, 45, 60, 90, 120, 180, 240, 360, 480, 720];

function everyOptions(current: number) {
  const list = EVERY_MINUTES.includes(current)
    ? EVERY_MINUTES
    : [...EVERY_MINUTES, current].sort((a, b) => a - b);
  return list.map((m) => {
    const words = formatEvery(m);
    return { value: String(m), label: words.charAt(0).toUpperCase() + words.slice(1) };
  });
}

export interface PatrolRoundsInitial {
  days: readonly number[];
  startTime: string;
  endTime: string;
  everyMinutes: number;
  graceMinutes: number;
  checkpointIds: readonly string[] | null;
}

const DEFAULTS: PatrolRoundsInitial = {
  days: [1, 2, 3, 4, 5, 6, 7],
  startTime: "22:00",
  endTime: "06:00",
  everyMinutes: 120,
  graceMinutes: 15,
  checkpointIds: null,
};

const BOX = "flex min-h-11 items-center gap-2 rounded-lg border border-line px-3 text-sm";

export function PatrolRoundsForm({
  siteId,
  tomorrow,
  checkpoints,
  initial,
}: {
  siteId: string;
  tomorrow: string;
  checkpoints: readonly { id: string; name: string }[];
  initial: PatrolRoundsInitial | null;
}) {
  const start = initial ?? DEFAULTS;
  const [state, action] = useActionState<CompanyFormState, FormData>(
    savePatrolScheduleAction,
    null,
  );
  const [from, setFrom] = useState(tomorrow);
  const [days, setDays] = useState<Set<string>>(new Set(start.days.map(String)));
  const [startTime, setStartTime] = useState(start.startTime.slice(0, 5));
  const [endTime, setEndTime] = useState(start.endTime.slice(0, 5));
  const [every, setEvery] = useState(String(start.everyMinutes));
  const [grace, setGrace] = useState(String(start.graceMinutes));
  const [which, setWhich] = useState<"all" | "some">(start.checkpointIds ? "some" : "all");
  const [ticked, setTicked] = useState<Set<string>>(new Set(start.checkpointIds ?? []));
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const toggle = (set: Set<string>, value: string) => {
    const next = new Set(set);
    if (next.has(value)) next.delete(value);
    else next.add(value);
    return next;
  };

  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Set patrol rounds"
      className="flex flex-col gap-4 rounded-xl bg-surface p-4 sm:p-5"
      data-testid="patrol-rounds-form"
    >
      <input type="hidden" name="siteId" value={siteId} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] items-start gap-4">
        <Field
          label="From the night of"
          name="effectiveFrom"
          type="date"
          min={tomorrow}
          value={from}
          onChange={(e) => setFrom(e.target.value)}
          error={errors?.effectiveFrom}
          hint="Tomorrow at the earliest: tonight's rounds never change."
        />
        <Field
          label="First round starts"
          name="startTime"
          type="time"
          step={900}
          value={startTime}
          onChange={(e) => setStartTime(e.target.value)}
          error={errors?.startTime}
        />
        <Field
          label="Last round ends"
          name="endTime"
          type="time"
          step={900}
          value={endTime}
          onChange={(e) => setEndTime(e.target.value)}
          error={errors?.endTime}
          hint="Before the start means the next morning."
        />
        <SelectField
          label="A round"
          name="everyMinutes"
          options={everyOptions(start.everyMinutes)}
          value={every}
          onChange={(e) => setEvery(e.target.value)}
          error={errors?.everyMinutes}
        />
        <Field
          label="Grace (minutes)"
          name="graceMinutes"
          type="number"
          inputMode="numeric"
          min={0}
          max={120}
          value={grace}
          onChange={(e) => setGrace(e.target.value)}
          error={errors?.graceMinutes}
          hint="A scan this early or late still counts."
        />
      </div>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1.5 p-0 text-[13px] font-medium">Nights rounds start on</legend>
        <div className="flex flex-wrap gap-2">
          {DAYS.map((d) => (
            <label key={d.value} className={BOX}>
              <input
                data-kept
                type="checkbox"
                name="days"
                value={d.value}
                checked={days.has(d.value)}
                onChange={() => setDays((s) => toggle(s, d.value))}
                className="size-4"
              />
              {d.label}
            </label>
          ))}
        </div>
        {errors?.days ? <p className="m-0 text-xs font-medium">{errors.days}</p> : null}
      </fieldset>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1.5 p-0 text-[13px] font-medium">Checkpoints each round</legend>
        <div className="flex flex-wrap gap-2">
          <label className={BOX}>
            <input
              data-kept
              type="radio"
              name="which"
              value="all"
              checked={which === "all"}
              onChange={() => setWhich("all")}
              className="size-4"
            />
            All active checkpoints ({checkpoints.length})
          </label>
          <label className={BOX}>
            <input
              data-kept
              type="radio"
              name="which"
              value="some"
              checked={which === "some"}
              onChange={() => setWhich("some")}
              className="size-4"
            />
            Only some
          </label>
        </div>
        {which === "some" ? (
          <div className="flex flex-wrap gap-2">
            {checkpoints.map((c) => (
              <label key={c.id} className={cn(BOX, "max-w-full")}>
                <input
                  data-kept
                  type="checkbox"
                  name="checkpointIds"
                  value={c.id}
                  checked={ticked.has(c.id)}
                  onChange={() => setTicked((s) => toggle(s, c.id))}
                  className="size-4 shrink-0"
                />
                <span className="truncate">{c.name}</span>
              </label>
            ))}
          </div>
        ) : null}
        {errors?.checkpointIds ? (
          <p className="m-0 text-xs font-medium">{errors.checkpointIds}</p>
        ) : null}
      </fieldset>

      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Saving…" className="w-full sm:w-auto sm:px-5">
          Save rounds
        </SubmitButton>
        <p role="status" className="m-0 text-sm text-fg-muted">
          {state?.ok ? state.message : null}
        </p>
      </div>
    </form>
  );
}

function StopButton() {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant="outline"
      disabled={pending}
      aria-disabled={pending}
      className="h-11 w-full rounded-lg px-5 text-sm sm:w-auto"
    >
      {pending ? "Stopping…" : "Stop rounds"}
    </Button>
  );
}

export function StopPatrolRoundsForm({ siteId, today }: { siteId: string; today: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    stopPatrolScheduleAction,
    null,
  );
  const [lastDay, setLastDay] = useState(today);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Stop patrol rounds"
      className="flex flex-wrap items-end gap-3"
    >
      <input type="hidden" name="siteId" value={siteId} />
      <Field
        label="Last night of rounds"
        name="lastDay"
        type="date"
        value={lastDay}
        min={today}
        onChange={(e) => setLastDay(e.target.value)}
        hint="Today at the earliest. Rounds after it are removed."
        error={errors?.lastDay}
        className="w-full sm:w-56"
      />
      <StopButton />
      <p role="status" className="m-0 w-full text-sm text-fg-muted">
        {state?.ok ? state.message : state?.formError}
      </p>
    </form>
  );
}
