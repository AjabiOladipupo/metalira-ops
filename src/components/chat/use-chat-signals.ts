"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import { listenToChat, type LiveState } from "./chat-live";

/** How often a page on screen reads again by itself: seldom while signals arrive, often without. */
const LIVE_EVERY_MS = 120_000;
const DOWN_EVERY_MS = 15_000;

/**
 * Calls `onSignal` with the chat that changed, or null to read everything again: on a reconnect,
 * when the network or the page comes back, and on a timer. A page out of sight reads nothing.
 */
export function useChatSignals(
  userId: string,
  onSignal: (conversationId: string | null) => void,
): LiveState {
  const latest = useRef(onSignal);
  useEffect(() => {
    latest.current = onSignal;
  });
  const [state, setState] = useState<LiveState>("connecting");
  useEffect(
    () => listenToChat(userId, { onSignal: (id) => latest.current(id), onState: setState }),
    [userId],
  );
  useEffect(() => {
    const timer = setInterval(
      () => {
        if (document.visibilityState === "visible") latest.current(null);
      },
      state === "live" ? LIVE_EVERY_MS : DOWN_EVERY_MS,
    );
    return () => clearInterval(timer);
  }, [state]);
  return state;
}

export function useIsOnline(): boolean {
  return useSyncExternalStore(
    (listener) => {
      window.addEventListener("online", listener);
      window.addEventListener("offline", listener);
      return () => {
        window.removeEventListener("online", listener);
        window.removeEventListener("offline", listener);
      };
    },
    () => navigator.onLine,
    () => true,
  );
}

/** Runs `work` one at a time; calls while it runs become one more run after it. */
export function useOneAtATime(work: () => Promise<void>): () => void {
  const running = useRef(false);
  const again = useRef(false);
  const latest = useRef(work);
  useEffect(() => {
    latest.current = work;
  });
  return useCallback(() => {
    if (running.current) {
      again.current = true;
      return;
    }
    running.current = true;
    void (async () => {
      try {
        do {
          again.current = false;
          await latest.current();
        } while (again.current);
      } finally {
        running.current = false;
      }
    })();
  }, []);
}
