"use client";

import { useId } from "react";

import { normaliseTimeInput } from "@/lib/timesheets/adjust";

const INPUT =
  "h-11 w-full min-w-0 rounded-lg border border-line bg-background px-3 text-[15px] font-normal tabular-nums focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal";

/**
 * A 24-hour time of day (slice TS.1): typed as HH:MM, never a picker with AM and PM. "1900" or
 * "19.00" is tidied to 19:00 when the field loses focus; the server checks it again.
 */
export function TimeField({
  name,
  label,
  value,
  onChange,
  hint,
  error,
}: {
  name: string;
  label: string;
  value: string;
  onChange: (value: string) => void;
  hint?: string;
  error?: string;
}) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <input
        data-kept
        id={id}
        name={name}
        type="text"
        inputMode="numeric"
        autoComplete="off"
        placeholder="HH:MM"
        pattern="([01][0-9]|2[0-3]):[0-5][0-9]"
        title="A 24-hour time, such as 07:00 or 19:30"
        maxLength={5}
        required
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onBlur={(e) => onChange(normaliseTimeInput(e.target.value))}
        aria-invalid={error ? true : undefined}
        aria-describedby={hint || error ? `${id}-hint` : undefined}
        className={INPUT}
      />
      {hint || error ? (
        <span id={`${id}-hint`} className="text-xs text-fg-muted">
          {error ?? hint}
        </span>
      ) : null}
    </div>
  );
}
