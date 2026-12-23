"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import {
  PROJECT_TOOLS,
  PROJECT_TOOLS_HINTS,
  PROJECT_TOOLS_LABELS,
  type ProjectTools,
} from "@/lib/projects";
import { cn } from "@/lib/utils";
import { setProjectToolsAction } from "@/server/projects/simple-actions";

/**
 * Settings > App and features > Project tools (slice PJ.S): Simple (tasks, stages and billing) or Advanced
 * (everything 8.x built). An owner or a super admin changes it; nothing is deleted either way.
 */
export function ProjectToolsForm({ mode, canSwitch }: { mode: ProjectTools; canSwitch: boolean }) {
  const [current, setCurrent] = useState(mode);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(next: ProjectTools) {
    if (next === current || pending) return;
    setError(undefined);
    setSaved(null);
    const before = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await setProjectToolsAction({ mode: next });
      if (result.ok) setSaved(`Project tools are ${PROJECT_TOOLS_LABELS[next]}.`);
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
        aria-label="Project tools"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3"
      >
        {PROJECT_TOOLS.map((t) => {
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
              data-testid={`project-tools-${t}`}
            >
              <span className="flex items-center gap-2 text-base font-semibold">
                <span
                  aria-hidden
                  className={cn(
                    "inline-block size-3 rounded-full border-[1.5px]",
                    on ? "border-signal bg-signal" : "border-foreground",
                  )}
                />
                {PROJECT_TOOLS_LABELS[t]}
              </span>
              <span className="text-sm text-fg-muted">{PROJECT_TOOLS_HINTS[t]}</span>
            </button>
          );
        })}
      </div>
      {canSwitch ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner or a super admin can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="project-tools-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
