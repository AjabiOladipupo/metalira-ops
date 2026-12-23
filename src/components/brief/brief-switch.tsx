"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { BRIEF_SWITCH_NOTE, type BriefActionResult } from "@/lib/brief";

/** A person's own "Stop my morning brief", or start it again (slice ML.1). */
export function BriefSwitch({
  stopped,
  action,
}: {
  stopped: boolean;
  action: (input: { on: boolean }) => Promise<BriefActionResult>;
}) {
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  return (
    <div className="flex flex-col items-start gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-11"
        disabled={pending}
        data-testid="brief-switch"
        onClick={() =>
          start(async () => {
            setError(undefined);
            try {
              const result = await action({ on: stopped });
              if (!result.ok) setError(result.message);
            } catch {
              setError("That wasn't saved. Check your network and try again.");
            }
          })
        }
      >
        {stopped ? "Start my morning brief" : "Stop my morning brief"}
      </Button>
      <p className="m-0 text-sm text-fg-muted">{BRIEF_SWITCH_NOTE}</p>
      <FormAlert message={error} />
    </div>
  );
}
