"use client";

import { useEffect } from "react";

import { endChat } from "./chat-session";

/**
 * On the pages someone reaches once they are signed out, or have no access: whatever way they came,
 * nothing of a chat stays in the open app or, on a worker's phone, in its saved copy. Messages that
 * were never sent wait there for their writer (chat-store.ts). Draws nothing.
 */
export function EndChat({
  alertsOf = null,
}: {
  /** Signed in here all the same: their own phone alerts stay (slice 14.5). */
  alertsOf?: string | null;
}) {
  useEffect(() => {
    // This can finish after someone has signed in: what is theirs by then stays.
    const begunAt = Date.now();
    endChat();
    // Its own chunk: these are the first pages people see.
    void import("@/lib/offline/chat-store")
      .then((store) => store.dropEverySavedChat(begunAt))
      .catch(() => {});
    // Slice 14.5: nor does an alert of theirs show here again.
    void import("@/components/alerts/this-device")
      .then((device) => device.forgetOthersAlerts(alertsOf))
      .catch(() => {});
  }, [alertsOf]);
  return null;
}
