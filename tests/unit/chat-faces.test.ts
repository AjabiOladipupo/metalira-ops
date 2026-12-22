import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { FaceStore } from "@/components/chat/chat-faces";
import type { ChatFaces } from "@/lib/chat-types";

/** Slice 14.1: pictures are asked for together, and again only once a link is about to end. */
describe("the picture store", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("asks once for everyone drawn together, and remembers who has none", async () => {
    const ask = vi.fn(async (ids: string[]): Promise<ChatFaces> =>
      ids.includes("a") ? { a: "link" } : {},
    );
    const store = new FaceStore(ask);
    store.want("a");
    store.want("b");
    store.want("a");
    await vi.advanceTimersByTimeAsync(60);
    expect(ask.mock.calls).toEqual([[["a", "b"]]]);
    expect([store.of("a"), store.of("b"), store.of(null)]).toEqual(["link", null, null]);
    store.want("b");
    await vi.advanceTimersByTimeAsync(60);
    expect(ask).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(9 * 60_000);
    store.want("a");
    await vi.advanceTimersByTimeAsync(60);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("asks at most 100 at a time, and again after no answer", async () => {
    const ask = vi.fn<(ids: string[]) => Promise<null>>(async () => null);
    const store = new FaceStore(ask);
    for (let i = 0; i < 130; i += 1) store.want(`p${i}`);
    await vi.advanceTimersByTimeAsync(60);
    expect(ask.mock.calls.map(([ids]) => ids.length)).toEqual([100, 30]);
    store.want("p1");
    await vi.advanceTimersByTimeAsync(60);
    expect(ask).toHaveBeenCalledTimes(3);
  });
});
