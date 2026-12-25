import "fake-indexeddb/auto";

import { expect, test } from "vitest";

import { queueDb } from "@/lib/offline/db";
import { enqueue } from "@/lib/offline/queue";
import { drainQueue } from "@/lib/offline/sync-engine";
import type { AnyQueueItem } from "@/lib/offline/types";
import { breakView, rememberBreaks, type PressedBreak } from "@/lib/punches/break-view";

const owner = {
  organisationId: "11111111-1111-4111-8111-111111111111",
  workerId: "22222222-2222-4222-8222-222222222222",
};

test("a sent break is still known, and a refused one is not", async () => {
  const db = queueDb(owner);
  const known = new Map<string, PressedBreak>();
  const read = async () => rememberBreaks(known, (await db.punchQueue.toArray()) as AnyQueueItem[]);

  await enqueue(db, { kind: "break", payload: { action: "start", took: null } });
  await read();
  await drainQueue(db, { send: async () => ({ ok: true }) }, { locks: null });
  await read();
  expect(await db.punchQueue.count()).toBe(0);
  // The page's server answer is still the old one, so this is what keeps "End break" on screen.
  expect(breakView(known, null).onBreak).toBe(true);

  await enqueue(db, { kind: "break", payload: { action: "end", took: null } });
  await read();
  expect(breakView(known, null).onBreak).toBe(false);
  await drainQueue(
    db,
    { send: async () => ({ ok: false, retryable: false, error: "rejected" }) },
    { locks: null },
  );
  await read();
  expect(breakView(known, null).onBreak).toBe(true);
  db.close();
});

test("presses from before the latest clock-in are ignored", () => {
  const at = Date.parse("2026-12-25T08:00:00Z");
  const known = new Map<string, PressedBreak>([
    ["a", { action: "start", at }],
    ["b", { action: "answer", at }],
  ]);
  expect(breakView(known, "2026-12-25T07:00:00Z")).toEqual({ onBreak: true, answered: true });
  expect(breakView(known, "2026-12-25T09:00:00Z")).toEqual({ onBreak: null, answered: false });
});
