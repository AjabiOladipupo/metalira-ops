"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import {
  BRIEF_MODES,
  BRIEF_MODE_HINTS,
  BRIEF_MODE_LABELS,
  BRIEF_TIMES,
  type BriefMode,
} from "@/lib/brief";
import { cn } from "@/lib/utils";
import { setCompanyBriefAction } from "@/server/brief/actions";

const SAVED: Record<BriefMode, string> = {
  off: "The morning brief is off.",
  managers: "The morning brief is on for managers.",
  everyone: "The morning brief is on for everyone.",
};

/** Settings > App and features > Morning brief (slice ML.1): who gets it, and when. Owners only. */
export function BriefForm({
  mode,
  time,
  canSwitch,
}: {
  mode: BriefMode;
  time: string;
  canSwitch: boolean;
}) {
  const [current, setCurrent] = useState({ mode, time });
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();

  function save(next: { mode: BriefMode; time: string }, done: string) {
    const before = current;
    if (pending || (next.mode === before.mode && next.time === before.time)) return;
    setError(undefined);
    setSaved(null);
    setCurrent(next);
    start(async () => {
      const result = await setCompanyBriefAction(next).catch(() => ({
        ok: false as const,
        message: "That was not saved. Try again in a minute.",
      }));
      if (result.ok) setSaved(done);
      else {
        setCurrent(before);
        setError(result.message);
      }
    });
  }

  return (
    <div className="flex flex-col gap-4">
      <div
        role="radiogroup"
        aria-label="Morning brief"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3"
      >
        {BRIEF_MODES.map((m) => {
          const on = current.mode === m;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!canSwitch || pending}
              onClick={() => save({ ...current, mode: m }, SAVED[m])}
              className={cn(
                "flex min-h-11 flex-col gap-1 rounded-xl border p-4 text-left shadow-[var(--shadow-card)] disabled:cursor-default",
                on ? "border-signal ring-1 ring-signal" : "border-line hover:bg-surface",
              )}
              data-testid={`brief-mode-${m}`}
            >
              <span className="flex items-center gap-2 text-base font-semibold">
                <span
                  aria-hidden
                  className={cn(
                    "inline-block size-3 rounded-full border-[1.5px]",
                    on ? "border-signal bg-signal" : "border-foreground",
                  )}
                />
                {BRIEF_MODE_LABELS[m]}
              </span>
              <span className="text-sm text-fg-muted">{BRIEF_MODE_HINTS[m]}</span>
            </button>
          );
        })}
      </div>
      {current.mode === "off" ? null : (
        <label className="flex flex-wrap items-center gap-3 text-[15px] font-medium">
          Ready at
          <select
            data-kept
            value={current.time}
            disabled={!canSwitch || pending}
            onChange={(event) =>
              save(
                { ...current, time: event.target.value },
                `Ready at ${event.target.value} on the days each person works.`,
              )
            }
            data-testid="brief-time"
            className="h-11 rounded-lg border border-line bg-background px-3 text-base tabular-nums"
          >
            {BRIEF_TIMES.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
        </label>
      )}
      {canSwitch ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="brief-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
