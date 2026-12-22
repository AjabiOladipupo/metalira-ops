"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { ListSkeleton } from "@/components/chat/chat-app";
import { chatCall } from "@/components/chat/chat-client";
import { isRefusal } from "@/components/chat/chat-read";
import { Button } from "@/components/ui/button";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import {
  chatPhoneOwner,
  dropSavedChats,
  readSavedChats,
  type ChatOwner,
  type SavedCopy,
} from "@/lib/offline/chat-store";

import { WorkerChat } from "./worker-chat";

/** How long a phone that says it has a network gets to prove it, before the copy shows. */
const WAIT_MS = 6_000;

type Phase =
  { name: "reading" } | { name: "none" } | { name: "saved"; me: ChatOwner; copy: SavedCopy };

/**
 * Team chat with no network (slice 14.2): the page the service worker shows for /m/chat. It has
 * nobody's data in it; the chats come from the phone's own store, for the last person signed in.
 */
export function SavedChat() {
  const [phase, setPhase] = useState<Phase>({ name: "reading" });

  useEffect(() => {
    let stopped = false;
    const read = async () => {
      const me = chatPhoneOwner();
      if (me && navigator.onLine) {
        // There may be a network after all: then the server says who may read, not the phone.
        const answer = await Promise.race([
          chatCall<unknown>("/m/chat", me, "list", { limit: 1 }),
          new Promise<null>((resolve) => setTimeout(() => resolve(null), WAIT_MS)),
        ]);
        if (stopped) return;
        if (answer && (answer.ok || isRefusal(answer.code))) {
          if (!answer.ok) await dropSavedChats(me).catch(() => {});
          return window.location.replace(`/m/chat${window.location.search}`);
        }
      }
      const copy = me ? await readSavedChats(me).catch(() => null) : null;
      if (!stopped) setPhase(me && copy ? { name: "saved", me, copy } : { name: "none" });
    };
    void read();
    // Left open for days, the copy's time can be up when the page is looked at again.
    const again = async () => {
      const me = chatPhoneOwner();
      if (document.visibilityState !== "visible") return;
      const copy = me ? await readSavedChats(me).catch(() => null) : null;
      if (!stopped && !copy) setPhase({ name: "none" });
    };
    document.addEventListener("visibilitychange", again);
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", again);
    };
  }, []);

  if (phase.name === "reading") return <ListSkeleton />;
  if (phase.name === "none") {
    return (
      <div className="flex flex-col gap-4" data-testid="chat-none-saved">
        <p className="m-0 text-[15px] text-fg-muted">
          No network, and no chats are saved on this phone. They are kept for 3 days after you last
          opened the app with a network.
        </p>
        <Button className="h-12 w-full text-base" onClick={() => window.location.reload()}>
          Try again
        </Button>
        <Button asChild variant="outline" className="h-12 w-full text-base">
          <Link href="/m" prefetch={false}>
            Go to home
          </Link>
        </Button>
      </div>
    );
  }
  const { me, copy } = phase;
  return (
    <WorkerChat
      me={me}
      state={{
        canRead: true,
        canSend: copy.canSend,
        canMakeGroups: copy.canMakeGroups,
        state: "on",
      }}
      initial={copy.chats}
      saved={copy}
      today={todayIn(LAGOS_TIME_ZONE)}
    />
  );
}

/** On the "No network" screen: the way to the saved chats, when there are any. */
export function SavedChatsLink() {
  const [there, setThere] = useState(false);
  useEffect(() => {
    const me = chatPhoneOwner();
    if (me)
      void readSavedChats(me).then(
        (copy) => setThere(copy !== null),
        () => {},
      );
  }, []);
  if (!there) return null;
  return (
    <Button asChild variant="outline" className="h-11 rounded-lg">
      {/* A page load, which the service worker answers with the saved chats. */}
      <a href="/m/chat">Read your chats</a>
    </Button>
  );
}
