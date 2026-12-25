"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { REMINDERS, type ReminderId } from "@/lib/reminders";
import { setReminderAction } from "@/server/identity/reminder-actions";

/** Settings > App and features > Reminders (slice 4.5): each switch saves as it is clicked. */
export function RemindersForm({ on }: { on: readonly ReminderId[] }) {
  const [now, setNow] = useState<ReadonlySet<ReminderId>>(new Set(on));
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function save(id: ReminderId, name: string, value: boolean) {
    setError(undefined);
    setSaved(null);
    startTransition(async () => {
      const result = await setReminderAction({ reminder: id, on: value });
      if (!result.ok) return setError(result.message);
      setNow((current) => {
        const next = new Set(current);
        if (value) next.add(id);
        else next.delete(id);
        return next;
      });
      setSaved(`${name}: ${value ? "on" : "off"}.`);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-3 p-0">
        {REMINDERS.map((r) => (
          <li key={r.id} className="rounded-xl border border-line p-4">
            <label className="flex cursor-pointer items-start gap-3">
              <input
                data-kept
                type="checkbox"
                checked={now.has(r.id)}
                disabled={pending}
                onChange={(e) => save(r.id, r.name, e.target.checked)}
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
                data-testid={`reminder-${r.id}`}
              />
              <span className="flex flex-col gap-0.5">
                <span className="text-base font-semibold">{r.name}</span>
                <span className="text-sm text-fg-muted">{r.body}</span>
              </span>
            </label>
          </li>
        ))}
      </ul>
      <p className="m-0 text-sm text-fg-muted">
        Managers see the first five on Home, under Also needs you in the inbox, and in the morning
        email, each only for screens they can already open.
      </p>
      <p role="status" className="m-0 text-sm font-medium" data-testid="reminders-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
