"use client";

import { useEffect, useSyncExternalStore } from "react";

/** Whose brief for which day: a card and a page about the same one share it. */
export interface BriefDay {
  organisationId: string;
  /** YYYY-MM-DD, in the company's time zone. */
  on: string;
}

/** The server's own mark (markBriefSeenAction), handed over by the page. */
export type OnBriefSeen = (day: BriefDay) => Promise<{ ok: boolean }>;

/**
 * The briefs opened or dismissed in this tab, so a Home the browser kept (Back) doesn't offer one
 * again. The database holds the last day; this forgets when the tab closes.
 */
const seen = new Set<string>();
const listeners = new Set<() => void>();
const keyOf = ({ organisationId, on }: BriefDay) => `${organisationId}:${on}`;

function setSeen(day: BriefDay, value: boolean) {
  if (value) seen.add(keyOf(day));
  else seen.delete(keyOf(day));
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useBriefSeen(day: BriefDay): boolean {
  return useSyncExternalStore(
    subscribe,
    () => seen.has(keyOf(day)),
    () => false,
  );
}

/** Says it was seen, here at once and in the database. False when that couldn't be saved. */
export async function markBriefSeen(day: BriefDay, onSeen: OnBriefSeen): Promise<boolean> {
  setSeen(day, true);
  try {
    const { ok } = await onSeen(day);
    return ok;
  } catch {
    return false;
  }
}

export const undoBriefSeen = (day: BriefDay) => setSeen(day, false);

/** On the brief's own page, once it is on screen: a page fetched ahead of a tap isn't opened. */
export function BriefOpened({ organisationId, on, onSeen }: BriefDay & { onSeen: OnBriefSeen }) {
  useEffect(() => {
    void markBriefSeen({ organisationId, on }, onSeen);
  }, [organisationId, on, onSeen]);
  return null;
}
