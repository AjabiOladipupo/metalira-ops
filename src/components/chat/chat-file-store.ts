import { createContext } from "react";

import type { ChatFileLinks } from "@/lib/chat-types";

import { chatCall, type ChatMe } from "./chat-client";

/** The most files the server answers for at once. */
const MOST = 50;
/** Full photos and voice notes held at one time; the small photos are a few KB each. */
const MOST_FULL = 12;

type Ask = (fileIds: string[], small: boolean) => Promise<ChatFileLinks | "too_much" | null>;

/**
 * Why a file isn't there: `gone` when the server says it isn't this person's to open now, `too_much` when
 * they have opened the most for a day (slice 14.7).
 */
export type FileProblem = "gone" | "too_much" | "no_answer";

/**
 * Slice 14.4a: the photos and voice notes a person looks at. Each is asked for as they look, by an
 * address that works for a minute, and held in this page's memory only: never on the phone, and gone
 * with the chat, on signing out, or when its message is removed.
 */
export class ChatFileStore {
  private small = new Map<string, string | null>();
  private full = new Map<string, string>();
  private loading = new Map<string, Promise<string | FileProblem>>();
  private wanted = new Set<string>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** Goes up when all is let go: a file that arrives after that isn't kept. */
  private turn = 0;

  constructor(
    private readonly ask: Ask,
    private readonly get: (url: string) => Promise<Blob | null> = fetchBlob,
  ) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  /** The small photo's place in memory; null when it can't be had; undefined until it is asked for. */
  smallOf = (id: string): string | null | undefined => this.small.get(id);
  fullOf = (id: string): string | undefined => this.full.get(id);

  /** Asks for small photos together, a moment after the first. One that failed is asked for again. */
  wantSmall(id: string) {
    if (this.small.get(id)) return;
    this.wanted.add(id);
    this.timer ??= setTimeout(() => void this.fetchSmall(), 50);
  }

  private async fetchSmall() {
    this.timer = undefined;
    const ids = [...this.wanted];
    this.wanted.clear();
    const { turn } = this;
    for (let i = 0; i < ids.length; i += MOST) {
      const some = ids.slice(i, i + MOST);
      const answer = await this.ask(some, true);
      const links = answer === "too_much" ? null : answer;
      await Promise.all(
        some.map(async (id) => {
          const blob = links?.[id] ? await this.get(links[id]) : null;
          if (turn !== this.turn || this.small.get(id)) return;
          this.small.set(id, blob ? URL.createObjectURL(blob) : null);
          this.changed();
        }),
      );
    }
  }

  /** The whole file, once, however many ask. */
  load(id: string): Promise<string | FileProblem> {
    const had = this.full.get(id);
    if (had) {
      // The one used last is the last to go.
      this.full.delete(id);
      this.full.set(id, had);
      return Promise.resolve(had);
    }
    const going = this.loading.get(id);
    if (going) return going;
    const { turn } = this;
    const work = (async () => {
      const links = await this.ask([id], false);
      if (!links) return "no_answer" as const;
      if (links === "too_much") return links;
      if (!links[id]) return "gone" as const;
      const blob = await this.get(links[id]);
      if (!blob) return "no_answer" as const;
      if (turn !== this.turn) return "gone" as const;
      const url = URL.createObjectURL(blob);
      this.full.set(id, url);
      if (this.full.size > MOST_FULL) this.dropFull(this.full.keys().next().value!);
      this.changed();
      return url;
    })().finally(() => this.loading.delete(id));
    this.loading.set(id, work);
    return work;
  }

  /** A document's bytes, to save. Never held here, and with no type a browser would open it as. */
  async document(id: string): Promise<Blob | FileProblem> {
    const links = await this.ask([id], false);
    if (!links) return "no_answer";
    if (links === "too_much") return links;
    if (!links[id]) return "gone";
    const blob = await this.get(links[id]);
    return blob ? new Blob([blob], { type: "application/octet-stream" }) : "no_answer";
  }

  private dropFull(id: string) {
    const url = this.full.get(id);
    if (url) URL.revokeObjectURL(url);
    this.full.delete(id);
  }

  /** Its message was removed. */
  drop(id: string) {
    const url = this.small.get(id);
    if (url) URL.revokeObjectURL(url);
    this.small.delete(id);
    this.dropFull(id);
    this.changed();
  }

  clear() {
    this.turn += 1;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.wanted.clear();
    this.loading.clear();
    for (const url of [...this.small.values(), ...this.full.values()]) {
      if (url) URL.revokeObjectURL(url);
    }
    this.small.clear();
    this.full.clear();
    this.changed();
  }

  private changed() {
    for (const listener of this.listeners) listener();
  }
}

async function fetchBlob(url: string): Promise<Blob | null> {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      referrerPolicy: "no-referrer",
    });
    return response.ok ? await response.blob() : null;
  } catch {
    return null;
  }
}

/** With a report's id: the files in that report, for someone who may read it (slice 14.6). */
export const chatFileStore = (base: string, me: ChatMe, reportId?: string) =>
  new ChatFileStore(async (fileIds, small) => {
    const result = await (reportId
      ? chatCall<ChatFileLinks>(base, me, "report-files", { reportId, fileIds, small })
      : chatCall<ChatFileLinks>(base, me, "files", { fileIds, small }));
    if (result.ok) return result.data;
    // Chat, or this company, is closed to the person now: nothing of it opens.
    if (result.code === "MLFIB") return "too_much";
    return result.code.startsWith("ML") ? {} : null;
  });

export const FilesContext = createContext<ChatFileStore | null>(null);
