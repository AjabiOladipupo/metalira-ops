import { CHAT_LIMITS } from "./chat";
import type { VoiceExt } from "./chat-files";

/**
 * Slice 14.4a: recording a voice note, step by step, apart from the screen so that it is unit tested
 * (tests/unit/voice-note.test.ts). The browser asks for the microphone only when the person presses
 * the button, and the microphone is let go the moment the recording ends, however it ends.
 */

/** 5 minutes: long enough to explain something, about 1.2 MB, and short enough to be listened to. */
export const VOICE_MOST_MS = CHAT_LIMITS.voiceSeconds * 1000;
export const VOICE_LEAST_MS = 1000;
/** About 240 KB a minute: clear speech, little data. */
export const VOICE_BITS = 32_000;

/**
 * What to record as, the first a browser can. MP4 with AAC plays on every phone in use; WebM with
 * Opus doesn't on iPhones before iOS 17.4, so it is only for a browser that can't record the first.
 */
export const VOICE_TYPES = [
  "audio/mp4;codecs=mp4a.40.2",
  "audio/webm;codecs=opus",
  "audio/mp4",
  "audio/webm",
];

export interface VoiceNote {
  blob: Blob;
  ext: VoiceExt;
  ms: number;
}

export type VoiceProblem = "blocked" | "missing" | "busy" | "unsupported" | "short" | "broken";

export const VOICE_PROBLEMS: Record<VoiceProblem, string> = {
  blocked:
    "The microphone is off for this app. Allow it in your browser's or phone's settings for this app, then press the microphone again.",
  missing: "No microphone was found. Connect one, then try again.",
  busy: "The microphone is in use, by a call or another app. Close that, then try again.",
  unsupported: "This browser can't record a voice note. Update it, or use another one.",
  short: "That was too short. Record for at least 1 second.",
  broken: "The recording stopped by itself and couldn't be kept. Try again.",
};

export type VoiceState =
  | { step: "idle"; problem?: VoiceProblem }
  | { step: "asking" }
  | { step: "recording"; ms: number }
  | { step: "review"; note: VoiceNote };

/** The parts of MediaRecorder used here. */
export interface RecorderLike {
  readonly mimeType: string;
  readonly state: string;
  start(slice?: number): void;
  stop(): void;
  ondataavailable: ((event: { data: Blob }) => void) | null;
  onstop: (() => void) | null;
  onerror: (() => void) | null;
}

export interface VoiceDevice {
  /** Undefined where the browser has no way to record. */
  ask?: () => Promise<MediaStream>;
  record?: (stream: MediaStream, type: string) => RecorderLike;
  can: (type: string) => boolean;
  now: () => number;
}

function problemOf(error: unknown): VoiceProblem {
  const name = (error as { name?: string } | null)?.name;
  if (name === "NotFoundError" || name === "OverconstrainedError") return "missing";
  if (name === "NotReadableError" || name === "AbortError") return "busy";
  if (name === "NotSupportedError" || name === "TypeError") return "unsupported";
  return "blocked";
}

export function voiceExt(type: string): VoiceExt | null {
  if (/^audio\/mp4\b/i.test(type)) return "m4a";
  return /^audio\/webm\b/i.test(type) ? "webm" : null;
}

export class VoiceRecorder {
  private state: VoiceState = { step: "idle" };
  private listeners = new Set<() => void>();
  private stream: MediaStream | null = null;
  private recorder: RecorderLike | null = null;
  private timer: ReturnType<typeof setInterval> | undefined;
  private startedAt = 0;
  /** Goes up with each recording begun or given up: a late answer to an earlier one does nothing. */
  private turn = 0;

  constructor(private readonly device: VoiceDevice) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  current = (): VoiceState => this.state;

  async start(): Promise<void> {
    if (this.state.step !== "idle") return;
    const { ask, record, can, now } = this.device;
    const type = VOICE_TYPES.find((t) => can(t));
    if (!ask || !record || !type) return this.set({ step: "idle", problem: "unsupported" });
    const turn = ++this.turn;
    this.set({ step: "asking" });
    let stream: MediaStream;
    try {
      stream = await ask();
    } catch (error) {
      if (turn === this.turn) this.set({ step: "idle", problem: problemOf(error) });
      return;
    }
    if (turn !== this.turn) return letGo(stream);
    this.stream = stream;
    const parts: Blob[] = [];
    try {
      const recorder = record(stream, type);
      this.recorder = recorder;
      recorder.ondataavailable = ({ data }) => {
        if (data.size > 0) parts.push(data);
      };
      recorder.onstop = () => this.finish(turn, parts, recorder.mimeType || type);
      recorder.onerror = () => this.giveUp(turn, "broken");
      // A call, or unplugging it, ends the sound: what was said so far is kept.
      for (const track of stream.getTracks())
        track.onended = () => turn === this.turn && this.stop();
      // In pieces, so that an interruption loses a second at most.
      recorder.start(1000);
    } catch (error) {
      return this.giveUp(turn, problemOf(error) === "blocked" ? "broken" : problemOf(error));
    }
    this.startedAt = now();
    this.set({ step: "recording", ms: 0 });
    this.timer = setInterval(() => {
      const ms = now() - this.startedAt;
      if (ms >= VOICE_MOST_MS) this.stop();
      else this.set({ step: "recording", ms });
    }, 200);
  }

  /** Ends it and keeps it, to listen to. */
  stop() {
    if (this.state.step !== "recording") return;
    this.elapsed = Math.min(VOICE_MOST_MS, this.device.now() - this.startedAt);
    clearInterval(this.timer);
    try {
      if (this.recorder?.state !== "inactive") this.recorder?.stop();
      else this.recorder.onstop?.();
    } catch {
      this.giveUp(this.turn, "broken");
    }
    this.release();
  }
  private elapsed = 0;

  /** Back to nothing: a recording is thrown away, a question to the person is answered with no. */
  cancel() {
    this.turn += 1;
    clearInterval(this.timer);
    const recorder = this.recorder;
    if (recorder) {
      recorder.onstop = recorder.ondataavailable = recorder.onerror = null;
      try {
        if (recorder.state !== "inactive") recorder.stop();
      } catch {
        // Already over.
      }
    }
    this.release();
    if (this.state.step !== "idle" || this.state.problem) this.set({ step: "idle" });
  }

  private finish(turn: number, parts: Blob[], type: string) {
    if (turn !== this.turn) return;
    // It ended without being asked to: a phone call on some phones.
    if (this.state.step === "recording" && this.stream) {
      this.elapsed = Math.min(VOICE_MOST_MS, this.device.now() - this.startedAt);
    }
    clearInterval(this.timer);
    this.release();
    const ext = voiceExt(type);
    const blob = new Blob(parts, { type: ext === "webm" ? "audio/webm" : "audio/mp4" });
    if (!ext || blob.size === 0)
      return this.set({ step: "idle", problem: ext ? "broken" : "unsupported" });
    if (this.elapsed < VOICE_LEAST_MS) return this.set({ step: "idle", problem: "short" });
    this.set({ step: "review", note: { blob, ext, ms: Math.round(this.elapsed) } });
  }

  private giveUp(turn: number, problem: VoiceProblem) {
    if (turn !== this.turn) return;
    this.cancel();
    this.set({ step: "idle", problem });
  }

  private release() {
    if (this.stream) letGo(this.stream);
    this.stream = null;
    this.recorder = null;
  }

  private set(state: VoiceState) {
    this.state = state;
    for (const listener of this.listeners) listener();
  }
}

function letGo(stream: MediaStream) {
  for (const track of stream.getTracks()) {
    track.onended = null;
    track.stop();
  }
}

/** This browser's own microphone. */
export function browserVoiceDevice(): VoiceDevice {
  const media = typeof navigator === "undefined" ? undefined : navigator.mediaDevices;
  const there = typeof MediaRecorder !== "undefined";
  return {
    ask: media?.getUserMedia
      ? () =>
          media.getUserMedia({
            audio: {
              channelCount: 1,
              echoCancellation: true,
              noiseSuppression: true,
              autoGainControl: true,
            },
          })
      : undefined,
    record: there
      ? (stream, mimeType) =>
          new MediaRecorder(stream, {
            mimeType,
            audioBitsPerSecond: VOICE_BITS,
          }) as unknown as RecorderLike
      : undefined,
    can: (type) => there && MediaRecorder.isTypeSupported(type),
    now: () => performance.now(),
  };
}
