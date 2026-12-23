import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { ChatFileStore } from "@/components/chat/chat-file-store";
import { VoicePlayer } from "@/components/chat/voice-player";

/** Slice 14.4a: files looked at are held in the page's memory only, and let go with their message. */

let made = 0;
const gone: string[] = [];
beforeEach(() => {
  vi.useFakeTimers();
  made = 0;
  gone.length = 0;
  vi.stubGlobal("URL", {
    createObjectURL: () => `blob:${(made += 1)}`,
    revokeObjectURL: (url: string) => void gone.push(url),
  });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const all = async (ids: string[]) => Object.fromEntries(ids.map((id) => [id, `https://s/${id}`]));

describe("the files on screen", () => {
  it("asks for small photos together, once each", async () => {
    const ask = vi.fn(all);
    const store = new ChatFileStore(ask, async () => new Blob(["x"]));
    for (const id of ["a", "b", "a"]) store.wantSmall(id);
    await vi.advanceTimersByTimeAsync(50);
    expect(ask.mock.calls).toEqual([[["a", "b"], true]]);
    expect(store.smallOf("a")).toMatch(/^blob:/);
    store.wantSmall("a");
    await vi.advanceTimersByTimeAsync(50);
    expect(ask).toHaveBeenCalledOnce();
  });

  it("says apart what isn't theirs and what didn't load", async () => {
    const store = new ChatFileStore(
      async () => ({}),
      async () => null,
    );
    expect(await store.load("a")).toBe("gone");
    expect(await store.document("a")).toBe("gone");
    const most = new ChatFileStore(async () => "too_much");
    expect(await most.load("a")).toBe("too_much");
    expect(await most.document("a")).toBe("too_much");
    const offline = new ChatFileStore(async () => null);
    expect(await offline.load("a")).toBe("no_answer");
    const broken = new ChatFileStore(all, async () => null);
    expect(await broken.load("a")).toBe("no_answer");
    expect(await broken.document("a")).toBe("no_answer");
  });

  it("hands over a document with no type a browser would open", async () => {
    const page = new Blob(["<script>"], { type: "text/html" });
    const store = new ChatFileStore(all, async () => page);
    const blob = await store.document("a");
    expect(blob).toMatchObject({ type: "application/octet-stream", size: 8 });
    expect(store.fullOf("a")).toBeUndefined();
  });

  it("lets a removed one go at once, and keeps nothing that arrives after the end", async () => {
    let arrive: (blob: Blob) => void = () => {};
    const store = new ChatFileStore(all, () => new Promise((resolve) => (arrive = resolve)));
    const first = store.load("a");
    await vi.advanceTimersByTimeAsync(0);
    arrive(new Blob(["x"]));
    expect(await first).toBe("blob:1");
    store.drop("a");
    expect(gone).toEqual(["blob:1"]);
    expect(store.fullOf("a")).toBeUndefined();

    const late = store.load("b");
    await vi.advanceTimersByTimeAsync(0);
    store.clear();
    arrive(new Blob(["x"]));
    expect(await late).toBe("gone");
    expect(store.fullOf("b")).toBeUndefined();
  });

  it("holds a few whole files at a time, the last used last to go", async () => {
    const store = new ChatFileStore(all, async () => new Blob(["x"]));
    for (let i = 0; i < 12; i += 1) await store.load(`${i}`);
    await store.load("0");
    await store.load("12");
    expect(store.fullOf("0")).toBeDefined();
    expect(store.fullOf("1")).toBeUndefined();
  });
});

describe("playing voice notes", () => {
  class FakeAudio extends EventTarget {
    src = "";
    currentTime = 0;
    playbackRate = 1;
    preload = "";
    ended = false;
    canPlayType = (type: string) => (type.includes("webm") ? "" : "maybe");
    play = vi.fn(async () => void this.dispatchEvent(new Event("play")));
    pause = vi.fn(() => void this.dispatchEvent(new Event("pause")));
  }
  const setUp = () => {
    const audio = new FakeAudio();
    return { audio, player: new VoicePlayer(() => audio as unknown as HTMLAudioElement) };
  };

  it("one at a time: another starts and the first is still", async () => {
    const { player, audio } = setUp();
    await player.play("a", "m4a", async () => "blob:a");
    expect(player.current()).toMatchObject({ id: "a", state: "playing" });
    await player.play("b", "m4a", async () => "blob:b");
    expect(player.current()).toMatchObject({ id: "b", state: "playing" });
    expect(audio.src).toBe("blob:b");
  });

  it("pauses, goes on from there, and can be moved and made faster", async () => {
    const { player, audio } = setUp();
    await player.play("a", "m4a", async () => "blob:a");
    await player.play("a", "m4a", async () => "blob:a");
    expect(player.current()).toMatchObject({ state: "paused" });
    player.seek("a", 2_000);
    expect(audio.currentTime).toBe(2);
    player.faster();
    expect([player.rate(), audio.playbackRate]).toEqual([1.5, 1.5]);
    await player.play("a", "m4a", async () => "blob:a");
    expect(player.current()).toMatchObject({ state: "playing", at: 2_000 });
  });

  it("starts from the tap itself, before the sound has come", () => {
    const { player, audio } = setUp();
    void player.play("a", "m4a", () => new Promise(() => {}));
    expect(audio.play).toHaveBeenCalledOnce();
    expect(player.current()).toMatchObject({ state: "loading" });
  });

  it("says when it can't be played or didn't come", async () => {
    const { player } = setUp();
    await player.play("a", "webm", async () => "blob:a");
    expect(player.problemOf("a")).toBe("format");
    await player.play("b", "m4a", () => Promise.reject({ what: "gone" }));
    expect(player.problemOf("b")).toBe("gone");
    expect(player.current()).toBeNull();
  });
});
