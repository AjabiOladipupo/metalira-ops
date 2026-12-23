"use client";

import { Mic, Pause, Play, Square, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState, useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { voiceTime } from "@/lib/chat-files";
import {
  browserVoiceDevice,
  VOICE_MOST_MS,
  VOICE_PROBLEMS,
  VoiceRecorder,
  type VoiceNote,
  type VoiceState,
} from "@/lib/voice-note";
import { cn } from "@/lib/utils";

import { useVoice, voicePlayer, type PlayProblem } from "./voice-player";

const PLAY_PROBLEMS: Record<PlayProblem, string> = {
  no_answer: "Couldn't load it. Check your network and press play again.",
  gone: "This voice note isn't there for you any more.",
  too_much: "You've opened 300 MB of chat files today, the most in a day. Try again tomorrow.",
  format:
    "This phone can't play this voice note. Update the phone, or save it and open it elsewhere.",
};

/** Play, how far it is, and how fast (slice 14.4a). `load` fetches it at the first tap only. */
export function VoiceBar({
  id,
  ext,
  durationMs,
  load,
  onSave,
  onInk = false,
}: {
  id: string;
  ext: string;
  durationMs: number;
  /** Throws `{ what }` when there is nothing to play. */
  load: () => Promise<string>;
  onSave?: () => void;
  /** On one's own dark bubble. */
  onInk?: boolean;
}) {
  const { mine, problem, speed } = useVoice(id);
  useEffect(
    () => () => {
      if (voicePlayer.current()?.id === id) voicePlayer.stop();
    },
    [id],
  );
  const at = Math.min(mine?.at ?? 0, durationMs);
  const playing = mine?.state === "playing";
  const loading = mine?.state === "loading";
  return (
    <span
      className="flex w-[min(15.5rem,62vw)] flex-col"
      data-testid="chat-voice"
      data-state={mine?.state ?? "still"}
    >
      <span className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => void voicePlayer.play(id, ext, load)}
          aria-label={
            playing ? "Pause the voice note" : loading ? "Stop loading" : "Play the voice note"
          }
          data-testid="chat-voice-play"
          className={cn(
            "flex size-11 shrink-0 items-center justify-center rounded-full border",
            onInk ? "border-background/40" : "border-foreground/30",
          )}
        >
          {playing ? (
            <Pause strokeWidth={1.75} className="size-5" aria-hidden />
          ) : (
            <Play
              strokeWidth={1.75}
              className={cn("size-5", loading && "animate-pulse")}
              aria-hidden
            />
          )}
        </button>
        <span className="flex min-w-0 flex-1 flex-col">
          <input
            data-kept
            type="range"
            min={0}
            max={Math.max(1, durationMs)}
            step={100}
            value={at}
            disabled={!mine || loading}
            onChange={(event) => voicePlayer.seek(id, Number(event.target.value))}
            aria-label="Where it is"
            aria-valuetext={`${voiceTime(at)} of ${voiceTime(durationMs)}`}
            className="h-6 w-full accent-signal"
          />
          <span className="text-xs tabular-nums" aria-hidden>
            {loading
              ? "Loading…"
              : mine
                ? `${voiceTime(at)} / ${voiceTime(durationMs)}`
                : voiceTime(durationMs)}
          </span>
        </span>
        <button
          type="button"
          onClick={() => voicePlayer.faster()}
          aria-label={`Speed ${speed}. Change it`}
          className="flex h-11 w-10 shrink-0 items-center justify-center text-xs font-semibold tabular-nums"
        >
          {speed}×
        </button>
      </span>
      {problem ? (
        <span role="alert" className="pt-1 text-sm">
          {PLAY_PROBLEMS[problem]}
          {problem === "format" && onSave ? (
            <button type="button" onClick={onSave} className="block min-h-11 underline">
              Save it
            </button>
          ) : null}
        </span>
      ) : null}
    </span>
  );
}

/** One recorder for one box. The microphone goes with the screen, and when the phone is put away. */
export function useVoiceRecorder(): { voice: VoiceRecorder; state: VoiceState } {
  const [voice] = useState(() => new VoiceRecorder(browserVoiceDevice()));
  const state = useSyncExternalStore(voice.subscribe, voice.current, voice.current);
  useEffect(() => {
    // Out of sight, a phone stops the sound anyway: what was said so far is kept.
    const hidden = () => {
      if (document.visibilityState === "hidden") voice.stop();
    };
    document.addEventListener("visibilitychange", hidden);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      voice.cancel();
    };
  }, [voice]);
  return { voice, state };
}

export function VoiceButton({ onPress, disabled }: { onPress: () => void; disabled?: boolean }) {
  return (
    <Button
      type="button"
      size="icon"
      variant="outline"
      className="size-11"
      onClick={onPress}
      disabled={disabled}
      aria-label="Record a voice note"
      data-testid="chat-voice-record"
    >
      <Mic strokeWidth={1.75} className="size-5" aria-hidden />
    </Button>
  );
}

/** In the box's place while recording, then to listen before it goes. */
export function VoicePanel({
  voice,
  state,
  onSend,
}: {
  voice: VoiceRecorder;
  state: Exclude<VoiceState, { step: "idle" }>;
  onSend: (note: VoiceNote) => void;
}) {
  if (state.step === "review")
    return <VoiceReview voice={voice} note={state.note} onSend={onSend} />;
  const recording = state.step === "recording";
  const ms = recording ? state.ms : 0;
  const left = VOICE_MOST_MS - ms;
  return (
    <div className="flex min-h-11 items-center gap-2" data-testid="chat-voice-panel">
      <Button
        variant="ghost"
        className="h-11"
        onClick={() => voice.cancel()}
        data-testid="chat-voice-cancel"
      >
        <X strokeWidth={1.75} className="size-5" aria-hidden />
        Cancel
      </Button>
      <span className="flex min-w-0 flex-1 items-center justify-center gap-2 text-sm">
        {recording ? (
          <>
            <span
              aria-hidden
              className="size-2.5 shrink-0 rounded-full bg-signal motion-safe:animate-pulse"
            />
            <span className="tabular-nums" data-testid="chat-voice-time">
              {voiceTime(ms)}
            </span>
            <span className="text-fg-muted">
              {left < 30_000 ? `${Math.ceil(left / 1000)} seconds left` : "of 5:00"}
            </span>
          </>
        ) : (
          <span className="text-fg-muted">Allow the microphone to record.</span>
        )}
        <span role="status" className="sr-only">
          {recording ? "Recording" : ""}
        </span>
      </span>
      {recording ? (
        <Button className="h-11" onClick={() => voice.stop()} data-testid="chat-voice-stop">
          <Square strokeWidth={1.75} className="size-4" aria-hidden />
          Stop
        </Button>
      ) : null}
    </div>
  );
}

const REVIEW = "voice-review";

function VoiceReview({
  voice,
  note,
  onSend,
}: {
  voice: VoiceRecorder;
  note: VoiceNote;
  onSend: (note: VoiceNote) => void;
}) {
  const url = useRef<string | null>(null);
  useEffect(
    () => () => {
      if (url.current) URL.revokeObjectURL(url.current);
      url.current = null;
    },
    [],
  );
  return (
    <div
      className="flex flex-wrap items-center justify-between gap-2"
      data-testid="chat-voice-review"
    >
      <VoiceBar
        id={REVIEW}
        ext={note.ext}
        durationMs={note.ms}
        load={async () => (url.current ??= URL.createObjectURL(note.blob))}
      />
      <span className="flex gap-2">
        <Button variant="outline" className="h-11" onClick={() => voice.cancel()}>
          <Trash2 strokeWidth={1.75} className="size-4" aria-hidden />
          Delete
        </Button>
        <Button
          className="h-11"
          onClick={() => {
            voicePlayer.stop();
            onSend(note);
            voice.cancel();
          }}
          data-testid="chat-voice-send"
        >
          Send
        </Button>
      </span>
    </div>
  );
}

/** Why there is no recording, until the next try. */
export function VoiceProblemNote({ state }: { state: VoiceState }) {
  if (state.step !== "idle" || !state.problem) return null;
  return (
    <p role="alert" className="m-0 text-sm" data-testid="chat-voice-problem">
      {VOICE_PROBLEMS[state.problem]}
    </p>
  );
}
