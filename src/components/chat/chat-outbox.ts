import type { ChatResult, SentMessage } from "@/lib/chat-types";
import { retryDelayMs, type Outgoing, type OutgoingFile } from "@/lib/chat-view";

import { NO_ANSWER, SIGNED_OUT } from "./chat-client";

export type SendCall = (input: {
  conversationId: string;
  clientKey: string;
  body: string;
  urgent?: boolean;
  /** Slice 14.4b. */
  replyTo?: number;
  mentions?: readonly string[];
  everyone?: boolean;
  /** Slice 14.4a: uploaded and checked first, under the same key (chat-send-file.ts). */
  file?: OutgoingFile;
  onProgress?: (part: number) => void;
  /** The person gave it up, or the session ended. */
  signal?: AbortSignal;
}) => Promise<ChatResult<SentMessage>>;

/** Tries of one file that got no answer before the person is asked: each sends it all again. */
const FILE_TRIES = 5;
const WEAK_NETWORK = "The network is too weak to send this now. Try again when it is better.";

/**
 * Files go beside the words of the same chat, one file at a time, so a slow photo never holds up a
 * message.
 */
type Lane = "words" | "files";
const laneOf = (message: Outgoing): Lane => (message.file ? "files" : "words");
const LANES: readonly Lane[] = ["words", "files"];

/** Where messages wait when the app is closed: the worker's phone (slice 14.2, chat-phone.ts). */
export interface OutboxKeeper {
  /** Resolves once the message is safe; rejects when the phone can't keep it. */
  put(conversationId: string, message: Outgoing): Promise<void>;
  drop(key: string): Promise<void>;
  /** Asks the server whether the person is still in that chat, before a message from last time. */
  mayStillSend(conversationId: string): Promise<ChatResult<unknown>>;
}

type Sent = (conversationId: string, message: Outgoing, saved: SentMessage) => void;

const NONE: readonly Outgoing[] = [];

/** What it answers and whom it names, when it does (slice 14.4b). */
export const besideWords = ({
  replyTo,
  mentions,
  everyone,
}: Pick<Outgoing, "replyTo" | "mentions" | "everyone">) => ({
  ...(replyTo ? { replyTo } : {}),
  ...(mentions?.length ? { mentions } : {}),
  ...(everyone ? { everyone } : {}),
});

/**
 * Messages on their way out (slice 14.1). Kept outside the screen, so one written on a bad network
 * still goes after the person moves to another page of the app. With a keeper (the worker's phone) it
 * also outlives closing the app; without one, closing loses it and the screen says so. One at a time
 * and in order for each chat, its files beside its words. No answer means try again with the same key, so the message is saved
 * once; a refusal stops it, with the reason.
 */
export class ChatOutbox {
  private queues = new Map<string, readonly Outgoing[]>();
  private busy = new Set<string>();
  /** Files being sent, and those the server may know of already. */
  private sending = new Map<string, AbortController>();
  private fileTries = new Map<string, number>();
  private tries = new Map<string, number>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private sentListeners = new Set<Sent>();
  /** Chats with messages from before the app was closed: checked before anything goes. */
  private unchecked = new Set<string>();
  private closed = false;

  constructor(
    private readonly send: SendCall,
    private readonly online: () => boolean = () => true,
    private readonly keeper: OutboxKeeper | null = null,
    /** Tells the server that a file it knows of isn't coming. */
    private readonly dropFile: (key: string) => void = () => {},
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  onSent(listener: Sent) {
    this.sentListeners.add(listener);
    return () => void this.sentListeners.delete(listener);
  }

  of(conversationId: string): readonly Outgoing[] {
    return this.queues.get(conversationId) ?? NONE;
  }

  /** Every message still here; the same array until something changes. */
  all = (): readonly { conversationId: string; message: Outgoing }[] => {
    this.everything ??= [...this.queues].flatMap(([conversationId, queue]) =>
      queue.map((message) => ({ conversationId, message })),
    );
    return this.everything;
  };
  private everything: readonly { conversationId: string; message: Outgoing }[] | null = null;

  /** Messages closing the page would lose. */
  get atRisk(): number {
    return this.all().filter(({ message }) => !message.kept).length;
  }

  get size(): number {
    return this.all().length;
  }

  add(
    conversationId: string,
    message: Omit<Outgoing, "state" | "error" | "kept" | "lost" | "progress">,
  ) {
    const next: Outgoing = { ...message, state: this.online() ? "sending" : "waiting" };
    this.set(conversationId, [...this.of(conversationId), next]);
    this.keep(conversationId, next);
    void this.run(conversationId, laneOf(next));
  }

  /** Messages the phone kept while the app was closed, before any written since. */
  restore(rows: readonly { conversationId: string; message: Outgoing }[]) {
    if (this.closed) return;
    for (const conversationId of new Set(rows.map((row) => row.conversationId))) {
      const here = this.of(conversationId);
      const older = rows
        .filter((row) => row.conversationId === conversationId)
        .map((row) => row.message)
        .filter((message) => !here.some((o) => o.key === message.key));
      if (older.length === 0) continue;
      this.unchecked.add(conversationId);
      this.set(conversationId, [...older, ...here]);
      this.runBoth(conversationId);
    }
  }

  retry(conversationId: string, key: string) {
    this.change(conversationId, key, { state: "sending", error: undefined });
    // The phone forgets the refusal too, or it would come back with it.
    const again = this.of(conversationId).find((o) => o.key === key);
    if (!again) return;
    this.keep(conversationId, again);
    this.fileTries.delete(key);
    this.tries.delete(`${conversationId} ${laneOf(again)}`);
    void this.run(conversationId, laneOf(again));
  }

  /** The person gives it up: one half sent stops, and the server lets go of its file. */
  discard(conversationId: string, key: string) {
    const known = this.fileTries.has(key);
    this.sending.get(key)?.abort();
    this.take(conversationId, key);
    if (known) this.dropFile(key);
  }

  private take(conversationId: string, key: string) {
    this.fileTries.delete(key);
    this.set(
      conversationId,
      this.of(conversationId).filter((o) => o.key !== key),
    );
    void this.keeper?.drop(key).catch(() => {});
  }

  /** The network is back, or the page is shown again: try now, not when the timer says. */
  wake() {
    this.tries.clear();
    for (const id of [...this.queues.keys()]) this.runBoth(id);
  }

  private runBoth(conversationId: string) {
    for (const lane of LANES) void this.run(conversationId, lane);
  }

  /** Someone else uses the page now: nothing more is sent, and nothing is kept. */
  close() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    for (const one of this.sending.values()) one.abort();
    this.sending.clear();
    this.fileTries.clear();
    this.queues.clear();
    this.unchecked.clear();
    this.changed();
  }

  private async run(conversationId: string, lane: Lane): Promise<void> {
    const line = `${conversationId} ${lane}`;
    if (this.closed || this.busy.has(line)) return;
    clearTimeout(this.timers.get(line));
    const next = this.of(conversationId).find((o) => o.state !== "failed" && laneOf(o) === lane);
    if (!next) return;
    if (!this.online()) {
      this.change(conversationId, next.key, { state: "waiting" });
      return this.later(conversationId, lane);
    }
    this.busy.add(line);
    if (next.state === "waiting") this.change(conversationId, next.key, { state: "sending" });
    let result: ChatResult<SentMessage>;
    try {
      const may = this.unchecked.has(conversationId)
        ? await this.keeper?.mayStillSend(conversationId)
        : undefined;
      if (this.closed) return;
      if (may && !may.ok) result = may;
      else {
        this.unchecked.delete(conversationId);
        result = await this.send({
          conversationId,
          clientKey: next.key,
          body: next.body,
          ...(next.file ? this.fileParts(conversationId, next.key, next.file) : {}),
          ...(next.urgent ? { urgent: true } : {}),
          ...besideWords(next),
        });
      }
    } catch {
      result = { ok: false, code: NO_ANSWER, message: "" };
    } finally {
      this.busy.delete(line);
      this.sending.delete(next.key);
    }
    if (this.closed) return;
    // Given up while it was on its way: the next one goes at once.
    if (!result.ok && !this.of(conversationId).some((o) => o.key === next.key)) {
      return this.run(conversationId, lane);
    }
    if (
      !result.ok &&
      result.code === NO_ANSWER &&
      next.file &&
      (this.fileTries.get(next.key) ?? 0) >= FILE_TRIES
    ) {
      result = { ok: false, code: "weak_network", message: result.message || WEAK_NETWORK };
    }
    if (result.ok) {
      this.tries.delete(line);
      for (const listener of this.sentListeners) listener(conversationId, next, result.data);
      this.take(conversationId, next.key);
    } else if (result.code === NO_ANSWER) {
      this.change(conversationId, next.key, { state: "waiting", progress: undefined });
      return this.later(conversationId, lane);
    } else {
      this.change(conversationId, next.key, {
        state: "failed",
        error: result.message,
        progress: undefined,
      });
      const refused = this.of(conversationId).find((o) => o.key === next.key);
      // A sign-in that ended refuses nothing: the message goes at their next one.
      if (refused && result.code !== SIGNED_OUT) this.keep(conversationId, refused);
    }
    return this.run(conversationId, lane);
  }

  private fileParts(conversationId: string, key: string, file: OutgoingFile) {
    const stop = new AbortController();
    this.sending.set(key, stop);
    this.fileTries.set(key, (this.fileTries.get(key) ?? 0) + 1);
    let shown = -1;
    return {
      file,
      signal: stop.signal,
      onProgress: (part: number) => {
        // The screen is drawn again at each twentieth, not at each packet.
        if (Math.floor(part * 20) === shown) return;
        shown = Math.floor(part * 20);
        this.change(conversationId, key, { progress: part });
      },
    };
  }

  private keep(conversationId: string, message: Outgoing) {
    this.keeper?.put(conversationId, message).then(
      () => {
        if (!message.kept) this.change(conversationId, message.key, { kept: true });
      },
      // A full phone or a private window: it goes on as without a keeper, and the screen says so.
      () => {},
    );
  }

  private later(conversationId: string, lane: Lane) {
    const line = `${conversationId} ${lane}`;
    const tries = (this.tries.get(line) ?? 0) + 1;
    this.tries.set(line, tries);
    this.timers.set(
      line,
      setTimeout(() => void this.run(conversationId, lane), retryDelayMs(tries)),
    );
  }

  private change(conversationId: string, key: string, change: Partial<Outgoing>) {
    this.set(
      conversationId,
      this.of(conversationId).map((o) => (o.key === key ? { ...o, ...change } : o)),
    );
  }

  private set(conversationId: string, queue: readonly Outgoing[]) {
    if (queue.length === 0) this.queues.delete(conversationId);
    else this.queues.set(conversationId, queue);
    this.changed();
  }

  private changed() {
    this.everything = null;
    for (const listener of this.listeners) listener();
  }
}
