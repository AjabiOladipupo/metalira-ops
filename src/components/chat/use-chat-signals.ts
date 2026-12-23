"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";

import type { ChatKind } from "@/lib/chat-types";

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
  onSignal: (conversationId: string | null, missed?: boolean) => void,
): LiveState {
  const latest = useRef(onSignal);
  useEffect(() => {
    latest.current = onSignal;
  });
  const [state, setState] = useState<LiveState>("connecting");
  useEffect(
    () =>
      listenToChat(userId, {
        onSignal: (id, missed) => latest.current(id, missed),
        onState: setState,
      }),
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

/** The least time between two reads, however fast the signals come. */
export const PAUSE_MS = 1_000;

/**
 * Runs `work` one at a time and at most once in `pauseMs`: the first call at once, and all the
 * calls made meanwhile as one more run.
 */
export function paced(work: () => Promise<void>, pauseMs = PAUSE_MS): () => void {
  let running = false;
  let again = false;
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const run = async () => {
    timer = undefined;
    running = true;
    again = false;
    last = Date.now();
    try {
      await work();
    } finally {
      running = false;
      if (again) next();
    }
  };
  const next = () => {
    if (running) again = true;
    else timer ??= setTimeout(() => void run(), Math.max(0, last + pauseMs - Date.now()));
  };
  return next;
}

/** Between two reads of the list for messages in a group the app made, and how far they are spread. */
export const CROWD_PAUSE_MS = 10_000;
const CROWD_SPREAD_MS = 5_000;

/** A group the app fills (slice 14.3): it can hold everyone in the company. */
export const isCrowd = (kind: ChatKind | undefined) =>
  kind !== undefined && kind !== "direct" && kind !== "group";

/**
 * Slice 14.7: a message in a group of 1,000 reaches 1,000 screens in the same second. The open chat reads
 * it at once; the list, for a group the app made, a random moment later and at most once in 10
 * seconds. `done` when the list was read for something else: that read had it too.
 */
export function spread(run: () => void, random: () => number = Math.random) {
  let last = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const done = () => {
    clearTimeout(timer);
    timer = undefined;
    last = Date.now();
  };
  return {
    ask() {
      timer ??= setTimeout(
        () => {
          done();
          run();
        },
        Math.max(0, last + CROWD_PAUSE_MS - Date.now()) + random() * CROWD_SPREAD_MS,
      );
    },
    done,
    /** The page goes out of sight, and may come back: the next signal must ask again. */
    stop() {
      clearTimeout(timer);
      timer = undefined;
    },
  };
}

/**
 * After a read that failed: `failed` asks for another one soon, then less and less often, until one
 * has `worked`.
 */
export function retries(run: () => void, firstMs = 3_000, mostMs = 60_000) {
  let wait = firstMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stop = () => {
    clearTimeout(timer);
    timer = undefined;
  };
  return {
    stop,
    worked() {
      stop();
      wait = firstMs;
    },
    failed() {
      if (timer !== undefined) return;
      timer = setTimeout(() => {
        timer = undefined;
        run();
      }, wait);
      wait = Math.min(mostMs, wait * 2);
    },
  };
}

/**
 * `retries` for a component's read, which says after each whether it `worked`. Out of sight or with
 * no network nothing is asked: coming back reads anyway (useChatSignals).
 */
export function useRetries(run: () => void): (worked: boolean) => void {
  const latest = useRef(run);
  const own = useRef<ReturnType<typeof retries> | null>(null);
  useEffect(() => {
    latest.current = run;
  });
  useEffect(() => () => own.current?.stop(), []);
  return useCallback((worked: boolean) => {
    own.current ??= retries(() => {
      if (document.visibilityState === "visible" && navigator.onLine) latest.current();
    });
    if (worked) own.current.worked();
    else own.current.failed();
  }, []);
}

/** `paced`, for a component's newest `work`. */
export function usePaced(work: () => Promise<void>): () => void {
  const latest = useRef(work);
  useEffect(() => {
    latest.current = work;
  });
  const trigger = useRef<(() => void) | null>(null);
  return useCallback(() => {
    trigger.current ??= paced(() => latest.current());
    trigger.current();
  }, []);
}
