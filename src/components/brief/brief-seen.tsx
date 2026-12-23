"use client";

import { useEffect, useSyncExternalStore } from "react";

import { clearAlert } from "@/components/alerts/this-device";

/** Whose brief for which day: a card and a page about the same one share it. */
export interface BriefDay {
  userId: string;
  organisationId: string;
  /** YYYY-MM-DD, in the company's time zone. */
  on: string;
}

/** The server's own mark (markBriefSeenAction), handed over by the page. */
export type OnBriefSeen = (day: Omit<BriefDay, "userId">) => Promise<{ ok: boolean }>;

/**
 * The briefs opened or dismissed in this tab, so a Home the browser kept (Back) doesn't offer one
 * again. The database holds the last day; this goes when the tab closes or the person signs out.
 */
const seen = new Set<string>();
const listeners = new Set<() => void>();
const keyOf = ({ userId, organisationId, on }: BriefDay) => `${userId}:${organisationId}:${on}`;

function setSeen(day: BriefDay, value: boolean) {
  if (value) seen.add(keyOf(day));
  else seen.delete(keyOf(day));
  for (const listener of listeners) listener();
}

/** Before a sign-out or a change of company (endChat). */
export function forgetSeenBriefs() {
  seen.clear();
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
    const { ok } = await onSeen({ organisationId: day.organisationId, on: day.on });
    return ok;
  } catch {
    return false;
  }
}

export const undoBriefSeen = (day: BriefDay) => setSeen(day, false);

/** On the brief's own page, once it is on screen: a page fetched ahead of a tap isn't opened. */
export function BriefOpened({ day, onSeen }: { day: BriefDay; onSeen: OnBriefSeen }) {
  const { userId, organisationId, on } = day;
  useEffect(() => {
    void markBriefSeen({ userId, organisationId, on }, onSeen);
    // Slice ML.2: read here, so its alert goes from the lock screen.
    for (const app of ["m", "app"] as const) void clearAlert(app, "morning_brief");
  }, [userId, organisationId, on, onSeen]);
  return null;
}
