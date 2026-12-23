/** Slice 14.2, the security re-check: a clock-in never waits on saved chats that won't go. */
import "fake-indexeddb/auto";

import { afterEach, expect, it, vi } from "vitest";

const chats = vi.hoisted(() => ({
  drop: (): Promise<void> => Promise.resolve(),
  dropFiles: vi.fn((): Promise<void> => Promise.resolve()),
}));
vi.mock("@/lib/offline/chat-store", () => ({
  dropChatCopies: () => chats.drop(),
  dropWaitingFiles: () => chats.dropFiles(),
}));

import { deleteQueueDb, queueDb } from "@/lib/offline/db";
import { enqueue } from "@/lib/offline/queue";

const owner = {
  organisationId: "0b6f8a8e-2c4e-4d4f-9a39-0d6a2f2b8a01",
  workerId: "6f1c3a52-9b0e-4c7e-8d0a-4d8f7c6b5a01",
};
afterEach(() => deleteQueueDb(owner));

it.each([
  ["hang", () => new Promise<void>(() => {})],
  ["fail", () => Promise.reject(new Error("blocked"))],
])("saved chats that %s: the clock-in is tried again and saved", async (_how, drop) => {
  chats.drop = drop;
  const db = queueDb(owner);
  vi.spyOn(db, "transaction").mockRejectedValueOnce(new DOMException("full", "QuotaExceededError"));
  const begun = Date.now();
  const item = await enqueue(db, { kind: "test_ping", payload: { note: "a" } });
  expect(Date.now() - begun).toBeLessThan(4_000);
  expect(await db.punchQueue.get(item.client_event_id)).toBeDefined();
});

it("still no room: photos waiting to be sent go too, and only then", async () => {
  chats.drop = () => Promise.resolve();
  const db = queueDb(owner);
  const full = () => new DOMException("full", "QuotaExceededError");
  const save = vi.spyOn(db, "transaction");
  save.mockRejectedValueOnce(full());
  await enqueue(db, { kind: "test_ping", payload: { note: "b" } });
  expect(chats.dropFiles).not.toHaveBeenCalled();
  save.mockRejectedValueOnce(full()).mockRejectedValueOnce(full());
  const item = await enqueue(db, { kind: "test_ping", payload: { note: "c" } });
  expect(chats.dropFiles).toHaveBeenCalledOnce();
  expect(await db.punchQueue.get(item.client_event_id)).toBeDefined();
});
