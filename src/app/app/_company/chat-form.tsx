"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { CHAT_MODES, CHAT_MODE_HINTS, CHAT_MODE_LABELS, type ChatMode } from "@/lib/chat";
import { cn } from "@/lib/utils";
import { setCompanyChatAction } from "@/server/chat/settings-actions";

const SAVED: Record<ChatMode, string> = {
  off: "Team chat is off.",
  managers: "Team chat is on for managers.",
  everyone: "Team chat is on for everyone.",
};

/** Settings > Company > Team chat (slice 14.0): off, managers only or everyone. Owners only. */
export function ChatForm({ mode, canSwitch }: { mode: ChatMode; canSwitch: boolean }) {
  const [current, setCurrent] = useState(mode);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function choose(next: ChatMode) {
    if (next === current || pending) return;
    setError(undefined);
    setSaved(null);
    const before = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await setCompanyChatAction({ mode: next });
      if (result.ok) setSaved(SAVED[next]);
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
        aria-label="Team chat"
        className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,240px),1fr))] gap-3"
      >
        {CHAT_MODES.map((m) => {
          const on = current === m;
          return (
            <button
              key={m}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={!canSwitch || pending}
              onClick={() => choose(m)}
              className={cn(
                "flex min-h-11 flex-col gap-1 rounded-xl border p-4 text-left shadow-[var(--shadow-card)] disabled:cursor-default",
                on ? "border-signal ring-1 ring-signal" : "border-line hover:bg-surface",
              )}
              data-testid={`team-chat-${m}`}
            >
              <span className="flex items-center gap-2 text-base font-semibold">
                <span
                  aria-hidden
                  className={cn(
                    "inline-block size-3 rounded-full border-[1.5px]",
                    on ? "border-signal bg-signal" : "border-foreground",
                  )}
                />
                {CHAT_MODE_LABELS[m]}
              </span>
              <span className="text-sm text-fg-muted">{CHAT_MODE_HINTS[m]}</span>
            </button>
          );
        })}
      </div>
      {canSwitch ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="team-chat-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
