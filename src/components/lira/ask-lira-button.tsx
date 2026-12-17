"use client";

import { Button } from "@/components/ui/button";

/** The event the Lira panel listens for (src/app/app/_shell/lira-panel.tsx). */
export const ASK_LIRA_EVENT = "metalira:ask-lira";

/**
 * Opens the Lira panel with a question typed in for the person to send or change (slice PJ.S:
 * "Ask Lira to set it up"). Nothing is sent until they press Ask.
 */
export function AskLiraButton({ question, label }: { question: string; label: string }) {
  return (
    <Button
      type="button"
      variant="outline"
      className="h-11 rounded-lg px-4"
      onClick={() =>
        window.dispatchEvent(new CustomEvent(ASK_LIRA_EVENT, { detail: { question } }))
      }
      data-testid="ask-lira-setup"
    >
      {label}
    </Button>
  );
}
