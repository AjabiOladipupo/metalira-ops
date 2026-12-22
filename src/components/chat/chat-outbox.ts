import type { ChatResult, SentMessage } from "@/lib/chat-types";
import { retryDelayMs, type Outgoing } from "@/lib/chat-view";

import { chatCall, NO_ANSWER, type ChatMe } from "./chat-client";

export type SendCall = (input: {
  conversationId: string;
  clientKey: string;
  body: string;
}) => Promise<ChatResult<SentMessage>>;

type Sent = (conversationId: string, message: Outgoing, saved: SentMessage) => void;

const NONE: readonly Outgoing[] = [];

/**
 * Messages on their way out (slice 14.1). Kept outside the screen, so one written on a bad network
 * still goes after the person moves to another page of the app; closing the app loses it, and the
 * screen says so. One at a time and in order for each chat. No answer means try again with the same
 * key, so the message is saved once; a refusal stops it, with the reason.
 */
export class ChatOutbox {
  private queues = new Map<string, readonly Outgoing[]>();
  private busy = new Set<string>();
  private tries = new Map<string, number>();
  private timers = new Map<string, ReturnType<typeof setTimeout>>();
  private listeners = new Set<() => void>();
  private sentListeners = new Set<Sent>();
  private closed = false;

  constructor(
    private readonly send: SendCall,
    private readonly online: () => boolean = () => true,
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

  get size(): number {
    let count = 0;
    for (const queue of this.queues.values()) count += queue.length;
    return count;
  }

  add(conversationId: string, message: Pick<Outgoing, "key" | "body" | "afterSeq" | "at">) {
    this.set(conversationId, [
      ...this.of(conversationId),
      { ...message, state: this.online() ? "sending" : "waiting" },
    ]);
    void this.run(conversationId);
  }

  retry(conversationId: string, key: string) {
    this.change(conversationId, key, { state: "sending", error: undefined });
    this.tries.delete(conversationId);
    void this.run(conversationId);
  }

  discard(conversationId: string, key: string) {
    this.set(
      conversationId,
      this.of(conversationId).filter((o) => o.key !== key),
    );
  }

  /** The network is back, or the page is shown again: try now, not when the timer says. */
  wake() {
    for (const id of [...this.queues.keys()]) {
      this.tries.delete(id);
      void this.run(id);
    }
  }

  /** Someone else uses the page now: nothing more is sent, and nothing is kept. */
  close() {
    this.closed = true;
    for (const timer of this.timers.values()) clearTimeout(timer);
    this.timers.clear();
    this.queues.clear();
    this.changed();
  }

  private async run(conversationId: string): Promise<void> {
    if (this.closed || this.busy.has(conversationId)) return;
    clearTimeout(this.timers.get(conversationId));
    const next = this.of(conversationId).find((o) => o.state !== "failed");
    if (!next) return;
    if (!this.online()) {
      this.change(conversationId, next.key, { state: "waiting" });
      return this.later(conversationId);
    }
    this.busy.add(conversationId);
    if (next.state === "waiting") this.change(conversationId, next.key, { state: "sending" });
    let result: ChatResult<SentMessage>;
    try {
      result = await this.send({ conversationId, clientKey: next.key, body: next.body });
    } catch {
      result = { ok: false, code: NO_ANSWER, message: "" };
    } finally {
      this.busy.delete(conversationId);
    }
    if (this.closed) return;
    if (result.ok) {
      this.tries.delete(conversationId);
      for (const listener of this.sentListeners) listener(conversationId, next, result.data);
      this.discard(conversationId, next.key);
    } else if (result.code === NO_ANSWER) {
      this.change(conversationId, next.key, { state: "waiting" });
      return this.later(conversationId);
    } else {
      this.change(conversationId, next.key, { state: "failed", error: result.message });
    }
    return this.run(conversationId);
  }

  private later(conversationId: string) {
    const tries = (this.tries.get(conversationId) ?? 0) + 1;
    this.tries.set(conversationId, tries);
    this.timers.set(
      conversationId,
      setTimeout(() => void this.run(conversationId), retryDelayMs(tries)),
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
    for (const listener of this.listeners) listener();
  }
}

let current: { who: string; outbox: ChatOutbox } | null = null;

/** The page's one outbox for this person in this company; another person's is dropped, unsent. */
export function outboxFor(base: string, me: ChatMe): ChatOutbox {
  const who = `${me.organisationId}:${me.userId}`;
  if (current?.who === who) return current.outbox;
  current?.outbox.close();
  const outbox = new ChatOutbox(
    (input) => chatCall<SentMessage>(base, me, "send", input),
    () => navigator.onLine,
  );
  if (!current) {
    window.addEventListener("online", () => current?.outbox.wake());
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState === "visible") current?.outbox.wake();
    });
    // The browser's own "Leave site?" while a message hasn't gone.
    window.addEventListener("beforeunload", (event) => {
      if (current && current.outbox.size > 0) event.preventDefault();
    });
  }
  current = { who, outbox };
  return outbox;
}
