import type { AnyQueueItem } from "@/lib/offline/types";

/**
 * What the break panel knows from this phone. A sent record leaves the queue (sync-engine.ts) while
 * the page still holds the server's answer from before it, so what was pressed is remembered until
 * the page is left. Without that the buttons would flip back and the next press would be wrong.
 */
export interface PressedBreak {
  action: "start" | "end" | "answer";
  at: number;
}

/** The database's allowance between a break and its clock-in (private.record_break). */
const CLOCK_IN_SLACK_MS = 5 * 60_000;

/** Adds the queue's break rows to what is remembered; a refused one is forgotten. */
export function rememberBreaks(
  known: Map<string, PressedBreak>,
  rows: readonly AnyQueueItem[],
): Map<string, PressedBreak> {
  for (const row of rows) {
    if (row.kind !== "break") continue;
    if (row.status === "failed_permanent") known.delete(row.client_event_id);
    else known.set(row.client_event_id, { action: row.payload.action, at: row.created_at });
  }
  return known;
}

/** `inAt` is the server's latest clock-in: presses from before it belong to an earlier shift. */
export function breakView(
  known: ReadonlyMap<string, PressedBreak>,
  inAt: string | null,
): { onBreak: boolean | null; answered: boolean } {
  const from = inAt ? Date.parse(inAt) - CLOCK_IN_SLACK_MS : -Infinity;
  let onBreak: boolean | null = null;
  let answered = false;
  for (const press of [...known.values()].sort((a, b) => a.at - b.at)) {
    if (press.at < from) continue;
    if (press.action === "answer") answered = true;
    else onBreak = press.action === "start";
  }
  return { onBreak, answered };
}
