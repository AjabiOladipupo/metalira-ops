"use client";

import { useId, useState } from "react";

import { Button } from "@/components/ui/button";
import { CHAT_GROUP_WHO, type ChatGroupKind } from "@/lib/chat";
import type { ChatConversation, ChatMember, ChatPerson } from "@/lib/chat-types";
import { peopleIn } from "@/lib/chat-view";

import { chatCall, type ChatMe } from "./chat-client";
import { ChatFace, PanelBar, personDetail } from "./chat-parts";
import { PeoplePicker } from "./chat-new";

/**
 * Who is in a group. In one someone made, anyone can leave and a manager in it adds people and takes
 * them out. One the app made says who is in it and why; nobody changes that by hand. Anyone can mute.
 */
export function ChatMembers({
  base,
  me,
  chat,
  onBack,
  onChanged,
  onLeft,
  onMuted,
}: {
  base: string;
  me: ChatMe;
  chat: ChatConversation;
  onBack: () => void;
  onChanged: () => void;
  onLeft: () => void;
  onMuted: (muted: boolean) => void;
}) {
  const muteNote = useId();
  const [adding, setAdding] = useState(false);
  const [asking, setAsking] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function change(op: "add" | "take-out" | "leave", input: object) {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await chatCall<unknown>(base, me, op, { conversationId: chat.id, ...input });
    setBusy(false);
    setAsking(null);
    if (!result.ok) setError(result.message);
    else if (op === "leave") onLeft();
    else onChanged();
  }

  async function block() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const result = await chatCall<unknown>(base, me, "block", {
      conversationId: chat.id,
      blocked: !chat.blocked,
    });
    setBusy(false);
    setAsking(null);
    if (result.ok) onChanged();
    else setError(result.message);
  }

  async function mute() {
    if (busy) return;
    setBusy(true);
    setError(null);
    const muted = !chat.muted;
    const result = await chatCall<unknown>(base, me, "mute", { conversationId: chat.id, muted });
    setBusy(false);
    if (result.ok) onMuted(muted);
    else setError(result.message);
  }

  const kind: ChatGroupKind | null =
    chat.kind === "group" || chat.kind === "direct" ? null : chat.kind;
  const count = peopleIn(chat);

  const alert = error ? (
    <p role="alert" className="m-0 border-b border-line px-4 py-3 text-sm">
      {error}
    </p>
  ) : null;

  if (adding) {
    return (
      <>
        <PanelBar
          title="Add people"
          detail="They read what is sent from now on"
          onBack={() => setAdding(false)}
          backLabel="Back to the group's people"
        />
        {alert}
        <PeoplePicker
          base={base}
          me={me}
          disabled={busy}
          skip={new Set(chat.people.map((p) => p.userId))}
          onChoose={(person: ChatPerson) => void change("add", { userIds: [person.userId] })}
          empty="Everyone you can add is in this group."
        />
      </>
    );
  }

  const confirm = (question: string, yes: string, onYes: () => void) => (
    <div role="group" aria-label="Confirm" className="flex flex-wrap items-center gap-2 px-4 pb-3">
      <span className="basis-full text-sm" dir="auto">
        {question}
      </span>
      <Button variant="outline" className="h-11" disabled={busy} onClick={() => setAsking(null)}>
        Cancel
      </Button>
      <Button className="h-11" disabled={busy} onClick={onYes}>
        {yes}
      </Button>
    </div>
  );

  const row = (person: ChatMember) => (
    <li key={person.userId} data-testid="chat-member">
      <div className="flex min-h-16 items-center gap-3 px-4">
        <ChatFace name={person.name} userId={person.userId} />
        <span className="flex min-w-0 flex-1 flex-col">
          <span className="truncate text-[15px] font-medium">
            <bdi>{person.name}</bdi>
            {person.userId === me.userId ? " (you)" : null}
          </span>
          <span className="truncate type-caption text-fg-muted">
            <bdi>{person.active ? personDetail(person) : "Not using team chat now"}</bdi>
          </span>
        </span>
        {chat.canManage && person.userId !== me.userId ? (
          <Button variant="ghost" className="h-11" onClick={() => setAsking(person.userId)}>
            Take out
            <bdi className="sr-only"> {person.name}</bdi>
          </Button>
        ) : null}
      </div>
      {asking === person.userId
        ? confirm(
            `Take ${person.name} out? They can't read this group any more.`,
            "Take out",
            () => void change("take-out", { userId: person.userId }),
          )
        : null}
    </li>
  );

  return (
    <>
      <PanelBar
        title={chat.kind === "direct" ? "This chat" : "People"}
        detail={chat.kind === "direct" ? undefined : `${count} in ${chat.title ?? "this chat"}`}
        onBack={onBack}
        backLabel="Back to the chat"
      />
      {alert}
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">
        {kind ? (
          <p className="m-0 px-4 pt-3 text-sm text-fg-muted" data-testid="chat-group-who">
            {CHAT_GROUP_WHO[kind]} The app keeps this group up to date.
            {count > chat.people.length ? " Only those who write in it, and you, are listed." : ""}
          </p>
        ) : null}
        <div className="px-4 pt-3">
          <Button
            variant="outline"
            className="h-11 w-full"
            aria-pressed={chat.muted === true}
            aria-describedby={chat.kind === "direct" ? undefined : muteNote}
            disabled={busy}
            onClick={() => void mute()}
            data-testid="chat-mute"
          >
            {chat.muted ? "Unmute" : "Mute"} this {chat.kind === "direct" ? "chat" : "group"}
          </Button>
          {chat.kind === "direct" ? null : (
            <p id={muteNote} className="m-0 pt-2 text-sm text-fg-muted">
              You still get an alert when someone names or quotes you.
            </p>
          )}
        </div>
        {chat.canManage ? (
          <div className="px-4 pt-3">
            <Button variant="outline" className="h-11 w-full" onClick={() => setAdding(true)}>
              Add people
            </Button>
          </div>
        ) : null}
        <ul className="m-0 list-none divide-y divide-line p-0">{chat.people.map(row)}</ul>
        {chat.kind === "direct" && (chat.blocked || chat.canBlock) ? (
          <div className="border-t border-line pt-3 pb-6" data-testid="chat-block">
            {asking === "block" ? (
              confirm(
                "Block this person? Neither of you can write in this chat. We don't tell them, but they'll see that they can't write. Groups you share stay as they are.",
                "Block",
                () => void block(),
              )
            ) : (
              <div className="flex flex-col items-start gap-2 px-4">
                <Button
                  variant="outline"
                  className="h-11"
                  disabled={busy}
                  onClick={() => (chat.blocked ? void block() : setAsking("block"))}
                >
                  {chat.blocked ? "Unblock this person" : "Block this person"}
                </Button>
                <p className="m-0 text-sm text-fg-muted">
                  To report what they wrote, press the three dots beside the message.
                </p>
              </div>
            )}
          </div>
        ) : null}
        {chat.kind === "group" ? (
          <div className="border-t border-line pt-3 pb-6">
            {chat.lastManager ? (
              <p className="m-0 px-4 text-sm text-fg-muted" data-testid="chat-last-manager">
                You run this group. Add another manager before you leave it.
              </p>
            ) : asking === "leave" ? (
              confirm(
                "Leave this group? You can't read any of it any more, your own messages included.",
                "Leave group",
                () => void change("leave", {}),
              )
            ) : (
              <div className="px-4">
                <Button variant="outline" className="h-11" onClick={() => setAsking("leave")}>
                  Leave group
                </Button>
              </div>
            )}
          </div>
        ) : null}
      </div>
    </>
  );
}
