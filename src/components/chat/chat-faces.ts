"use client";

import { createContext, useContext, useEffect, useSyncExternalStore } from "react";

import type { ChatFaces } from "@/lib/chat-types";

import { chatCall, type ChatMe } from "./chat-client";

/** A link lasts 10 minutes; a new one is asked for a little before. */
const LINK_MS = 9 * 60_000;
/** The most people the server answers for at once. */
const MOST = 100;

/**
 * Slice 14.1: profile pictures for the people on screen, asked for together after the initials are
 * drawn, so nothing waits for them. Manager app only: a worker may not see team mates' pictures.
 */
export class FaceStore {
  private known = new Map<string, { url: string | null; at: number }>();
  private wanted = new Set<string>();
  private listeners = new Set<() => void>();
  private timer: ReturnType<typeof setTimeout> | undefined;

  constructor(private readonly ask: (userIds: string[]) => Promise<ChatFaces | null>) {}

  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  of = (userId: string | null | undefined): string | null =>
    userId ? (this.known.get(userId)?.url ?? null) : null;

  want(userId: string, now = Date.now()) {
    const had = this.known.get(userId);
    if (had && now - had.at < LINK_MS) return;
    this.wanted.add(userId);
    this.timer ??= setTimeout(() => void this.fetch(), 50);
  }

  private async fetch() {
    this.timer = undefined;
    const ids = [...this.wanted];
    this.wanted.clear();
    for (let i = 0; i < ids.length; i += MOST) {
      const some = ids.slice(i, i + MOST);
      const found = await this.ask(some);
      // Not answered: the initials stay, and the next one drawn asks again.
      if (!found) continue;
      const at = Date.now();
      for (const id of some) this.known.set(id, { url: found[id] ?? null, at });
      for (const listener of this.listeners) listener();
    }
  }
}

export function faceStore(base: string, me: ChatMe): FaceStore {
  return new FaceStore(async (userIds) => {
    const result = await chatCall<ChatFaces>(base, me, "faces", { userIds });
    return result.ok ? result.data : null;
  });
}

/** Null in the worker app: initials only. */
export const FacesContext = createContext<FaceStore | null>(null);

const never = () => () => {};

export function useFace(userId: string | null | undefined): string | null {
  const store = useContext(FacesContext);
  useEffect(() => {
    if (userId) store?.want(userId);
  }, [store, userId]);
  return useSyncExternalStore(
    store?.subscribe ?? never,
    () => store?.of(userId) ?? null,
    () => null,
  );
}
