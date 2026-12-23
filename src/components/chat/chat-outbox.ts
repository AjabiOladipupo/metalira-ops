import type { ChatResult, SentMessage } from "@/lib/chat-types";
import { retryDelayMs, type Outgoing } from "@/lib/chat-view";

import { NO_ANSWER, SIGNED_OUT } from "./chat-client";

export type SendCall = (input: {
  conversationId: string;
  clientKey: string;
  body: string;
  urgent?: boolean;
}) => Promise<ChatResult<SentMessage>>;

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

/**
 * Messages on their way out (slice 14.1). Kept outside the screen, so one written on a bad network
 * still goes after the person moves to another page of the app. With a keeper (the worker's phone) it
 * also outlives closing the app; without one, closing loses it and the screen says so. One at a time
 * and in order for each chat. No answer means try again with the same key, so the message is saved
 * once; a refusal stops it, with the reason.
 */
export class ChatOutbox {
  private queues = new Map<string, readonly Outgoing[]>();
  private busy = new Set<string>();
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
    message: Pick<Outgoing, "key" | "body" | "afterSeq" | "at" | "title" | "urgent">,
  ) {
    const next: Outgoing = { ...message, state: this.online() ? "sending" : "waiting" };
    this.set(conversationId, [...this.of(conversationId), next]);
    this.keep(conversationId, next);
    void this.run(conversationId);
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
      void this.run(conversationId);
    }
  }

  retry(conversationId: string, key: string) {
    this.change(conversationId, key, { state: "sending", error: undefined });
    // The phone forgets the refusal too, or it would come back with it.
    const again = this.of(conversationId).find((o) => o.key === key);
    if (again) this.keep(conversationId, again);
    this.tries.delete(conversationId);
    void this.run(conversationId);
  }

  discard(conversationId: string, key: string) {
    this.set(
      conversationId,
      this.of(conversationId).filter((o) => o.key !== key),
    );
    void this.keeper?.drop(key).catch(() => {});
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
    this.unchecked.clear();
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
          ...(next.urgent ? { urgent: true } : {}),
        });
      }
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
      const refused = this.of(conversationId).find((o) => o.key === next.key);
      // A sign-in that ended refuses nothing: the message goes at their next one.
      if (refused && result.code !== SIGNED_OUT) this.keep(conversationId, refused);
    }
    return this.run(conversationId);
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
    this.everything = null;
    for (const listener of this.listeners) listener();
  }
}
