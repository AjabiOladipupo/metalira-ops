import { useSyncExternalStore } from "react";

/**
 * Slice 14.4a: plays voice notes, one at a time across the whole page. One audio element is kept and
 * reused: an iPhone lets sound start only from a tap, and an element that was started by one may go on
 * to play what is still being fetched.
 */
export interface Playing {
  id: string;
  state: "loading" | "playing" | "paused";
  /** Where it is, in milliseconds. */
  at: number;
}

export type PlayProblem = "no_answer" | "gone" | "too_much" | "format";
export const SPEEDS = [1, 1.5, 2] as const;

/** A moment of silence, to start the element from the tap itself. */
function silence(): string {
  const bytes = new Uint8Array(46);
  const view = new DataView(bytes.buffer);
  const words = (at: number, text: string) =>
    [...text].forEach((c, i) => (bytes[at + i] = c.charCodeAt(0)));
  words(0, "RIFF");
  view.setUint32(4, 38, true);
  words(8, "WAVEfmt ");
  view.setUint32(16, 16, true);
  view.setUint16(20, 1, true);
  view.setUint16(22, 1, true);
  view.setUint32(24, 8000, true);
  view.setUint32(28, 16000, true);
  view.setUint16(32, 2, true);
  view.setUint16(34, 16, true);
  words(36, "data");
  view.setUint32(40, 2, true);
  return URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
}

export class VoicePlayer {
  private audio: HTMLAudioElement | null = null;
  private now: Playing | null = null;
  private problem: { id: string; what: PlayProblem } | null = null;
  private speed = 1;
  private turn = 0;
  private quiet: string | null = null;
  private listeners = new Set<() => void>();

  constructor(private readonly make: () => HTMLAudioElement = () => new Audio()) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };
  current = () => this.now;
  problemOf = (id: string) => (this.problem?.id === id ? this.problem.what : null);
  rate = () => this.speed;

  /** False when this browser knows it can't play that kind. */
  canPlay(ext: string): boolean {
    const type = ext === "webm" ? 'audio/webm; codecs="opus"' : "audio/mp4";
    return this.element().canPlayType(type) !== "";
  }

  private element(): HTMLAudioElement {
    if (this.audio) return this.audio;
    const audio = this.make();
    audio.preload = "auto";
    audio.addEventListener("timeupdate", () => {
      if (this.now && this.now.state !== "loading")
        this.show({ ...this.now, at: audio.currentTime * 1000 });
    });
    audio.addEventListener("ended", () => {
      if (this.now && this.now.state !== "loading")
        this.show({ ...this.now, state: "paused", at: 0 });
    });
    audio.addEventListener("pause", () => {
      // Also from the phone's own controls, or a call.
      if (this.now?.state === "playing" && !audio.ended)
        this.show({ ...this.now, state: "paused" });
    });
    audio.addEventListener("play", () => {
      if (this.now?.state === "paused") this.show({ ...this.now, state: "playing" });
    });
    this.audio = audio;
    return audio;
  }

  /** From a tap. `load` gives the sound's address in this page, or why there is none. */
  async play(id: string, ext: string, load: () => Promise<string>): Promise<void> {
    const audio = this.element();
    if (this.now?.id === id) {
      if (this.now.state === "playing") return audio.pause();
      if (this.now.state === "paused") return this.begin(audio);
      return this.stop();
    }
    this.stop();
    if (!this.canPlay(ext)) return this.fail(id, "format");
    const turn = ++this.turn;
    this.show({ id, state: "loading", at: 0 });
    audio.src = this.quiet ??= silence();
    void audio.play().catch(() => {});
    let url: string;
    try {
      url = await load();
    } catch (error) {
      if (turn === this.turn) this.fail(id, (error as { what?: PlayProblem }).what ?? "no_answer");
      return;
    }
    if (turn !== this.turn) return;
    audio.src = url;
    this.now = { id, state: "paused", at: 0 };
    await this.begin(audio);
  }

  private async begin(audio: HTMLAudioElement) {
    const { turn } = this;
    const id = this.now?.id;
    audio.playbackRate = this.speed;
    try {
      await audio.play();
      if (turn === this.turn && this.now) this.show({ ...this.now, state: "playing" });
    } catch (error) {
      if (turn !== this.turn || !id) return;
      // The tap was too long ago for this browser: it is ready, and the next tap plays it.
      if ((error as { name?: string }).name === "NotAllowedError") this.changed();
      else if ((error as { name?: string }).name !== "AbortError") this.fail(id, "format");
    }
  }

  seek(id: string, ms: number) {
    if (this.now?.id !== id || this.now.state === "loading" || !this.audio) return;
    this.audio.currentTime = ms / 1000;
    this.show({ ...this.now, at: ms });
  }

  /** 1, 1.5, 2, then 1 again; kept for the next ones. */
  faster() {
    const next = SPEEDS.indexOf(this.speed as (typeof SPEEDS)[number]) + 1;
    this.speed = SPEEDS[next % SPEEDS.length]!;
    if (this.audio) this.audio.playbackRate = this.speed;
    this.changed();
  }

  stop() {
    this.turn += 1;
    this.problem = null;
    this.now = null;
    this.audio?.pause();
    this.changed();
  }

  private fail(id: string, what: PlayProblem) {
    this.stop();
    this.problem = { id, what };
    this.changed();
  }

  private show(now: Playing) {
    this.now = now;
    this.changed();
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}

export const voicePlayer = new VoicePlayer();

export function useVoice(id: string) {
  const now = useSyncExternalStore(voicePlayer.subscribe, voicePlayer.current, () => null);
  const problem = useSyncExternalStore(
    voicePlayer.subscribe,
    () => voicePlayer.problemOf(id),
    () => null,
  );
  const speed = useSyncExternalStore(voicePlayer.subscribe, voicePlayer.rate, () => 1);
  return { mine: now?.id === id ? now : null, problem, speed };
}
