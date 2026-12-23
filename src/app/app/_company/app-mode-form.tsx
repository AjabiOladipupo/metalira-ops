"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { APP_MODES, APP_MODE_HINTS, APP_MODE_LABELS, type AppMode } from "@/lib/app-mode";
import { cn } from "@/lib/utils";
import { setAppModeAction } from "@/server/identity/app-mode-actions";

/**
 * Settings > App and features > How much of the app to show (slice 11.8): Keep it simple (a shorter menu)
 * or Show everything. An owner or a super admin changes it; others read it. It hides screens from
 * the menu only: nothing is deleted, locked or switched off, and every page still opens by its link.
 */
export function AppModeForm({ mode, canSwitch }: { mode: AppMode; canSwitch: boolean }) {
  const [current, setCurrent] = useState(mode);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(next: AppMode) {
    if (next === current || pending) return;
    setError(undefined);
    setSaved(null);
    const before = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await setAppModeAction({ mode: next });
      if (result.ok)
        setSaved(
          next === "simple" ? "The menu is now kept simple." : "The menu now shows everything.",
        );
      else {
        setCurrent(before);
        setError(result.message);
      }
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <div
        role="radiogroup"
        aria-label="How much of the app to show"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3"
      >
        {APP_MODES.map((t) => {
          const on = current === t;
          return (
            <button
              key={t}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!canSwitch || pending}
              onClick={() => choose(t)}
              className={cn(
                "flex min-h-11 flex-col gap-1 rounded-xl border p-4 text-left shadow-[var(--shadow-card)] disabled:cursor-default",
                on ? "border-signal ring-1 ring-signal" : "border-line hover:bg-surface",
              )}
              data-testid={`app-mode-${t}`}
            >
              <span className="flex items-center gap-2 text-base font-semibold">
                <span
                  aria-hidden
                  className={cn(
                    "inline-block size-3 rounded-full border-[1.5px]",
                    on ? "border-signal bg-signal" : "border-foreground",
                  )}
                />
                {APP_MODE_LABELS[t]}
              </span>
              <span className="text-sm text-fg-muted">{APP_MODE_HINTS[t]}</span>
            </button>
          );
        })}
      </div>
      {canSwitch ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner or a super admin can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="app-mode-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
