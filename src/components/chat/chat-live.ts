import type { RealtimeChannel, SupabaseClient } from "@supabase/supabase-js";

import { retryDelayMs } from "@/lib/chat-view";
import type { Database } from "@/types/db";

/**
 * Slice 14.1: the one live channel of the signed-in person, `chat:<user id>`, shared by the menu's
 * number and the chat screen. A signal says only which chat changed; every reader fetches under the
 * person's own access. The realtime client is loaded on first use, after the page is drawn, and the
 * channel is private always: the app never listens to a public one.
 */

export type LiveState = "connecting" | "live" | "down";

interface Listener {
  /**
   * The chat that changed, or null when signals may have been missed: read everything again.
   * `missed` once the channel is back after it was down, or up for the first time.
   */
  onSignal: (conversationId: string | null, missed?: boolean) => void;
  onState?: (state: LiveState) => void;
}

/** A page out of sight for this long gives its connection back. */
const HIDDEN_MS = 60_000;

class LiveChannel {
  private listeners = new Set<Listener>();
  private client: SupabaseClient<Database> | null = null;
  private channel: RealtimeChannel | null = null;
  private state: LiveState = "connecting";
  /** Counts channels, so a late word from one already dropped is ignored. */
  private turn = 0;
  private tries = 0;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private hidden: ReturnType<typeof setTimeout> | undefined;
  private linger: ReturnType<typeof setTimeout> | undefined;

  constructor(readonly userId: string) {
    document.addEventListener("visibilitychange", this.onVisibility);
    window.addEventListener("online", this.onOnline);
  }

  add(listener: Listener) {
    clearTimeout(this.linger);
    this.listeners.add(listener);
    listener.onState?.(this.state);
    if (!this.channel && document.visibilityState === "visible") void this.open();
    return () => {
      this.listeners.delete(listener);
      // Moving between two pages that both listen keeps the channel.
      if (this.listeners.size === 0) this.linger = setTimeout(() => this.drop(), 3_000);
    };
  }

  end() {
    this.listeners.clear();
    clearTimeout(this.linger);
    this.drop();
    document.removeEventListener("visibilitychange", this.onVisibility);
    window.removeEventListener("online", this.onOnline);
  }

  private onVisibility = () => {
    clearTimeout(this.hidden);
    if (document.visibilityState === "hidden") {
      this.hidden = setTimeout(() => this.drop(), HIDDEN_MS);
    } else if (this.listeners.size > 0) {
      // A phone may have cut the connection without saying: read again either way.
      this.tell(null);
      if (this.state !== "live") void this.open();
    }
  };

  private onOnline = () => {
    if (this.listeners.size === 0 || document.visibilityState === "hidden") return;
    this.tries = 0;
    this.tell(null);
    if (this.state !== "live") void this.open();
  };

  private async open() {
    clearTimeout(this.retry);
    const turn = (this.turn += 1);
    this.close();
    try {
      this.client ??= (await import("@/lib/supabase/client")).createBrowserSupabase();
      await this.client.realtime.setAuth();
    } catch {
      if (turn === this.turn) this.failed(turn);
      return;
    }
    if (turn !== this.turn || this.listeners.size === 0) return;
    this.channel = this.client
      .channel(`chat:${this.userId}`, { config: { private: true } })
      .on("broadcast", { event: "chat" }, ({ payload }) => {
        const id = (payload as { conversation_id?: unknown } | undefined)?.conversation_id;
        this.tell(typeof id === "string" ? id : null);
      })
      .subscribe((status) => {
        if (turn !== this.turn) return;
        if (status === "SUBSCRIBED") {
          this.tries = 0;
          this.become("live");
          // Whatever was sent while it was down brought no signal.
          this.tell(null, true);
        } else {
          this.failed(turn);
        }
      });
  }

  private failed(turn: number) {
    if (turn !== this.turn) return;
    this.become("down");
    this.turn += 1;
    this.close();
    this.tries += 1;
    this.retry = setTimeout(() => {
      if (this.listeners.size > 0 && document.visibilityState === "visible") void this.open();
    }, retryDelayMs(this.tries));
  }

  /** Lets the connection go until someone listens or looks again. */
  private drop() {
    this.turn += 1;
    clearTimeout(this.retry);
    this.close();
    this.become("connecting");
  }

  private close() {
    const channel = this.channel;
    this.channel = null;
    if (channel) void this.client?.removeChannel(channel).catch(() => {});
  }

  private become(state: LiveState) {
    if (this.state === state) return;
    this.state = state;
    for (const l of this.listeners) l.onState?.(state);
  }

  private tell(conversationId: string | null, missed = false) {
    for (const l of this.listeners) l.onSignal(conversationId, missed);
  }
}

let current: LiveChannel | null = null;

/** Signing out: the connection closes now, whoever still listens. */
export function endLiveChat() {
  current?.end();
  current = null;
}

/** Listens until the returned function is called. One channel a person, however many listen. */
export function listenToChat(userId: string, listener: Listener): () => void {
  if (current?.userId !== userId) {
    current?.end();
    current = new LiveChannel(userId);
  }
  return current.add(listener);
}
