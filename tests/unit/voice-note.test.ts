import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  VOICE_MOST_MS,
  VoiceRecorder,
  type RecorderLike,
  type VoiceDevice,
} from "@/lib/voice-note";

/** Slice 14.4a: the recorder keeps what was said, and never holds the microphone a moment longer. */

class FakeRecorder implements RecorderLike {
  state = "inactive";
  ondataavailable: RecorderLike["ondataavailable"] = null;
  onstop: RecorderLike["onstop"] = null;
  onerror: RecorderLike["onerror"] = null;
  constructor(readonly mimeType: string) {}
  start() {
    this.state = "recording";
  }
  stop() {
    this.state = "inactive";
    // The browser hands over the last piece, then says it stopped, a moment later.
    queueMicrotask(() => {
      this.ondataavailable?.({ data: new Blob(["sound"]) });
      this.onstop?.();
    });
  }
}

function setUp(over: Partial<VoiceDevice> = {}) {
  const track = { stop: vi.fn(), onended: null as null | (() => void) };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  let made: FakeRecorder | undefined;
  const device: VoiceDevice = {
    ask: vi.fn(async () => stream),
    record: (_, type) => (made = new FakeRecorder(type)),
    can: (type) => type.startsWith("audio/webm"),
    now: () => Date.now(),
    ...over,
  };
  const voice = new VoiceRecorder(device);
  return { voice, device, track, recorder: () => made! };
}

describe("recording a voice note", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());
  const after = (ms: number) => vi.advanceTimersByTimeAsync(ms);

  it("asks only when pressed, counts the time, and lets the microphone go at once", async () => {
    const { voice, device, track } = setUp();
    expect(device.ask).not.toHaveBeenCalled();
    void voice.start();
    expect(voice.current()).toEqual({ step: "asking" });
    await after(3_000);
    expect(voice.current()).toMatchObject({ step: "recording", ms: 3_000 });
    voice.stop();
    expect(track.stop).toHaveBeenCalledOnce();
    await after(0);
    expect(voice.current()).toMatchObject({ step: "review", note: { ext: "webm", ms: 3_000 } });
  });

  it("prefers MP4 where the browser can record it", async () => {
    const { voice, recorder } = setUp({ can: () => true });
    void voice.start();
    await after(0);
    expect(recorder().mimeType).toBe("audio/mp4;codecs=mp4a.40.2");
  });

  it("stops by itself after 5 minutes and keeps it", async () => {
    const { voice } = setUp();
    void voice.start();
    await after(VOICE_MOST_MS + 1_000);
    expect(voice.current()).toMatchObject({ step: "review", note: { ms: VOICE_MOST_MS } });
  });

  it("cancel throws it away, also while the phone still asks", async () => {
    const { voice, track } = setUp();
    void voice.start();
    await after(2_000);
    voice.cancel();
    await after(0);
    expect(voice.current()).toEqual({ step: "idle" });
    expect(track.stop).toHaveBeenCalledOnce();

    let allow = () => {};
    const slow = setUp({});
    slow.device.ask = () =>
      new Promise(
        (resolve) =>
          (allow = () => resolve({ getTracks: () => [slow.track] } as unknown as MediaStream)),
      );
    void slow.voice.start();
    slow.voice.cancel();
    allow();
    await after(0);
    expect(slow.voice.current()).toEqual({ step: "idle" });
    expect(slow.track.stop).toHaveBeenCalledOnce();
  });

  it("a call in the middle keeps what was said", async () => {
    const { voice, track } = setUp();
    void voice.start();
    await after(4_000);
    track.onended?.();
    await after(0);
    expect(voice.current()).toMatchObject({ step: "review", note: { ms: 4_000 } });
  });

  it("a recorder that stops by itself keeps it too", async () => {
    const { voice, recorder, track } = setUp();
    void voice.start();
    await after(2_000);
    recorder().stop();
    await after(0);
    expect(voice.current()).toMatchObject({ step: "review", note: { ms: 2_000 } });
    expect(track.stop).toHaveBeenCalledOnce();
  });

  it("too short is said, not kept", async () => {
    const { voice } = setUp();
    void voice.start();
    await after(400);
    voice.stop();
    await after(0);
    expect(voice.current()).toEqual({ step: "idle", problem: "short" });
  });

  it.each([
    ["NotAllowedError", "blocked"],
    ["NotFoundError", "missing"],
    ["NotReadableError", "busy"],
  ])("%s is explained as %s, and it can be tried again", async (name, problem) => {
    const { voice, device } = setUp({
      ask: vi.fn(async () => Promise.reject(Object.assign(new Error(), { name }))),
    });
    void voice.start();
    await after(0);
    expect(voice.current()).toEqual({ step: "idle", problem });
    void voice.start();
    expect(device.ask).toHaveBeenCalledTimes(2);
  });

  it("a browser that can't record says so without asking", async () => {
    const { voice, device } = setUp({ can: () => false });
    await voice.start();
    expect(voice.current()).toEqual({ step: "idle", problem: "unsupported" });
    expect(device.ask).not.toHaveBeenCalled();
  });
});
