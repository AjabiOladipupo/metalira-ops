"use client";

import { ArrowDown, Users } from "lucide-react";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";

import { Button } from "@/components/ui/button";
import { CHAT_LIMITS } from "@/lib/chat";
import type { ChatConversation, ChatMessage } from "@/lib/chat-types";
import {
  canStillEdit,
  CHAT_PAGE,
  chatTitle,
  gapAfter,
  mergeMessages,
  sentLine,
  stillGoing,
  timeline,
  unreadLabel,
  waitingForReaders,
} from "@/lib/chat-view";

import { chatCall, NO_ANSWER, type ChatMe } from "./chat-client";
import { ChatComposer } from "./chat-composer";
import { ChatMembers } from "./chat-members";
import { MessageRow, OutgoingRow, StatusLine } from "./chat-message";
import type { ChatOutbox } from "./chat-outbox";
import { ChatPanel, PanelBar, PanelNote } from "./chat-parts";
import { oneAtATime, useChatSignals, useIsOnline } from "./use-chat-signals";

/** A chat as it was last read, kept while the page is open so it opens again at once. */
export interface ThreadMemory {
  chat: ChatConversation;
  messages: ChatMessage[];
}

/** Pages read back on a refresh before the older ones on screen are let go. */
const MAX_BACK = 4;
/** How long before one's own newest message is checked again for who has read it. */
const READERS_EVERY_MS = 30_000;

export function ChatThread({
  id,
  base,
  me,
  worker,
  paused,
  today,
  outbox,
  memory,
  drafts,
  titleHint,
  showPeople,
  onPeople,
  onBack,
  onLeft,
  onRead,
}: {
  id: string;
  base: string;
  me: ChatMe;
  worker: boolean;
  /** The company is read-only: every chat reads and none sends. */
  paused: boolean;
  today: string;
  outbox: ChatOutbox;
  memory: Map<string, ThreadMemory>;
  drafts: Map<string, string>;
  /** The name from the list, shown until the chat itself is read. */
  titleHint: string;
  showPeople: boolean;
  onPeople: (open: boolean) => void;
  onBack: () => void;
  onLeft: () => void;
  onRead: (id: string) => void;
}) {
  const { organisationId, userId } = me;
  const [data, setData] = useState<ThreadMemory | null>(() => memory.get(id) ?? null);
  const [refused, setRefused] = useState<string | null>(null);
  const [unreachable, setUnreachable] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [draft, setDraft] = useState(() => drafts.get(id) ?? "");
  const [editing, setEditing] = useState<ChatMessage | null>(null);
  const [saving, setSaving] = useState(false);
  const [options, setOptions] = useState<{ id: string; canEdit: boolean; removing: boolean }>();
  /** The newest message seen before scrolling up, or null at the bottom. */
  const [away, setAway] = useState<number | null>(null);
  const [loadingOlder, setLoadingOlder] = useState(false);

  const scroller = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const shown = useRef({ first: 0, height: 0 });
  const now = useRef<ThreadMemory | null>(data);
  const alive = useRef(true);

  const call = useCallback(
    <T,>(op: string, input: unknown) => chatCall<T>(base, { organisationId, userId }, op, input),
    [base, organisationId, userId],
  );

  const keep = useCallback(
    (next: ThreadMemory) => {
      now.current = next;
      memory.set(id, next);
      if (alive.current) setData(next);
    },
    [id, memory],
  );

  /** No longer theirs to read: nothing of it stays on the device. */
  const letGo = useCallback(
    (message: string) => {
      now.current = null;
      memory.delete(id);
      if (!alive.current) return;
      setData(null);
      setRefused(message);
    },
    [id, memory],
  );

  const refresh = useMemo(
    () =>
      oneAtATime(async () => {
        const [chat, page] = await Promise.all([
          call<ChatConversation>("open", { conversationId: id }),
          call<ChatMessage[]>("messages", { conversationId: id, limit: CHAT_PAGE }),
        ]);
        const failed = !chat.ok ? chat : !page.ok ? page : null;
        if (failed || !chat.ok || !page.ok) {
          if (failed!.code !== NO_ANSWER && failed!.code !== "failed") letGo(failed!.message);
          else if (alive.current) setUnreachable(true);
          return;
        }
        // Back to the oldest one on screen: an edit or a removal there has no new number.
        let messages = page.data;
        const oldest = now.current?.messages[0]?.seq;
        for (let i = 0; i < MAX_BACK; i += 1) {
          const first = messages[0]?.seq;
          if (oldest === undefined || first === undefined || first <= oldest) break;
          const back = await call<ChatMessage[]>("messages", {
            conversationId: id,
            beforeSeq: first,
            limit: CHAT_PAGE,
          });
          if (!back.ok || back.data.length === 0) break;
          messages = [...back.data, ...messages];
        }
        let merged = mergeMessages(now.current?.messages ?? [], messages);
        const gap = gapAfter(merged);
        // Too far behind: what is older comes again on scrolling up.
        if (gap !== null) merged = merged.filter((m) => m.seq > gap);
        keep({ chat: chat.data, messages: merged });
        if (alive.current) {
          setUnreachable(false);
          setRefused(null);
        }
      }),
    [call, id, keep, letGo],
  );

  const live = useChatSignals(userId, (changed) => {
    if (changed === null || changed === id) refresh();
  });
  const online = useIsOnline();

  useEffect(() => {
    alive.current = true;
    refresh();
    return () => {
      alive.current = false;
    };
  }, [refresh]);

  const queue = useSyncExternalStore(
    outbox.subscribe,
    () => outbox.of(id),
    () => outbox.of(id),
  );
  useEffect(
    () =>
      outbox.onSent((conversationId, sent, saved) => {
        const current = now.current;
        if (conversationId !== id || !current) return;
        keep({
          ...current,
          messages: mergeMessages(current.messages, [
            {
              id: saved.id,
              seq: saved.seq,
              senderId: userId,
              senderName: "",
              mine: true,
              body: sent.body,
              createdAt: saved.createdAt,
              editedAt: null,
              removedAt: null,
            },
          ]),
        });
      }),
    [id, keep, outbox, userId],
  );

  const chat = data?.chat ?? null;
  const messages = useMemo(() => data?.messages ?? [], [data]);
  const going = useMemo(() => stillGoing(queue, messages), [queue, messages]);
  const items = useMemo(() => timeline(messages, today), [messages, today]);
  const newest = messages.at(-1);
  const newestSeq = newest?.seq ?? 0;
  const hasOlder = chat !== null && (messages[0]?.seq ?? 0) > Math.max(1, chat.fromSeq);

  const readSeq = chat?.people.find((p) => p.userId === userId)?.readSeq ?? 0;
  const marked = useRef(0);
  const markRead = useCallback(() => {
    if (!stick.current || document.visibilityState !== "visible" || newestSeq === 0) return;
    if (newestSeq <= Math.max(readSeq, marked.current)) return;
    marked.current = newestSeq;
    void call("read", { conversationId: id, seq: newestSeq }).then((result) => {
      if (result.ok) onRead(id);
      // Tried again at the next message or refresh.
      else if (marked.current === newestSeq) marked.current = 0;
    });
  }, [call, id, newestSeq, onRead, readSeq]);

  useEffect(() => {
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [markRead, away]);

  // A read brings no signal, so one's own newest message asks now and then who has read it.
  const wait = newest?.mine === true && !!chat && waitingForReaders(chat.people, userId, newestSeq);
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") refresh();
    }, READERS_EVERY_MS);
    return () => clearInterval(timer);
  }, [wait, refresh]);

  // The newest message stays in view at the bottom; older ones arrive without a jump.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const first = messages[0]?.seq ?? 0;
    const before = shown.current;
    if (stick.current) element.scrollTop = element.scrollHeight;
    else if (before.first > 0 && first < before.first) {
      element.scrollTop += element.scrollHeight - before.height;
    }
    shown.current = { first, height: element.scrollHeight };
  }, [messages, going, options, showPeople]);

  // The keyboard, or a longer box, makes the list shorter.
  const ready = data !== null && !showPeople;
  useEffect(() => {
    const element = scroller.current;
    if (!element || !ready) return;
    const observer = new ResizeObserver(() => {
      if (stick.current) element.scrollTop = element.scrollHeight;
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [ready]);

  const loadOlder = useCallback(async () => {
    const current = now.current;
    const first = current?.messages[0]?.seq;
    if (!current || first === undefined) return;
    setLoadingOlder(true);
    const result = await call<ChatMessage[]>("messages", {
      conversationId: id,
      beforeSeq: first,
      limit: CHAT_PAGE,
    });
    if (!alive.current) return;
    setLoadingOlder(false);
    const latest = now.current;
    if (result.ok && latest) {
      keep({ ...latest, messages: mergeMessages(latest.messages, result.data) });
    } else if (!result.ok) setNotice(result.message);
  }, [call, id, keep]);

  useEffect(() => {
    const element = top.current;
    if (!element || !hasOlder || loadingOlder || !ready) return;
    const observer = new IntersectionObserver(
      ([entry]) => {
        // Only once someone scrolls up: opening a chat reads one page.
        if (entry?.isIntersecting && !stick.current) void loadOlder();
      },
      { root: scroller.current, rootMargin: "300px 0px 0px 0px" },
    );
    observer.observe(element);
    return () => observer.disconnect();
  }, [hasOlder, loadingOlder, loadOlder, ready, away]);

  function onScroll() {
    const element = scroller.current;
    if (!element) return;
    const atBottom = element.scrollHeight - element.scrollTop - element.clientHeight < 60;
    if (atBottom === stick.current) return;
    stick.current = atBottom;
    setAway(atBottom ? null : newestSeq);
  }

  function toBottom() {
    stick.current = true;
    setAway(null);
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }

  function changeDraft(text: string) {
    setDraft(text);
    if (editing) return;
    if (text) drafts.set(id, text);
    else drafts.delete(id);
  }

  function stopEditing() {
    setEditing(null);
    setDraft(drafts.get(id) ?? "");
  }

  async function submit(text: string) {
    setNotice(null);
    if (!editing) {
      stick.current = true;
      setAway(null);
      changeDraft("");
      outbox.add(id, {
        key: crypto.randomUUID(),
        body: text,
        afterSeq: newestSeq,
        at: new Date().toISOString(),
      });
      return;
    }
    setSaving(true);
    const result = await call("edit", { messageId: editing.id, body: text });
    if (!alive.current) return;
    setSaving(false);
    if (!result.ok) return setNotice(result.message);
    stopEditing();
    refresh();
  }

  async function removeMessage(messageId: string) {
    setOptions(undefined);
    setNotice(null);
    const result = await call("remove", { messageId });
    if (!alive.current) return;
    if (!result.ok) setNotice(result.message);
    refresh();
  }

  const openOptions = useCallback((message: ChatMessage) => {
    const canEdit = canStillEdit(message, Date.now(), CHAT_LIMITS.editMinutes);
    setOptions((before) =>
      before?.id === message.id ? undefined : { id: message.id, canEdit, removing: false },
    );
  }, []);

  const title = chat ? chatTitle(chat, userId) : titleHint;
  const detail = !online
    ? "No network"
    : live === "down" || unreachable
      ? "Reconnecting…"
      : chat === null
        ? ""
        : chat.kind === "direct"
          ? (chat.people.find((p) => p.userId !== userId)?.jobTitle ?? "")
          : `${chat.people.length} people`;
  const fresh = away === null ? 0 : messages.filter((m) => !m.mine && m.seq > away).length;
  const canSend = chat?.canSend === true && !paused;

  if (showPeople && chat) {
    return (
      <ChatPanel label="People in this chat" testId="chat-members" worker={worker}>
        <ChatMembers
          base={base}
          me={me}
          chat={chat}
          onBack={() => onPeople(false)}
          onChanged={refresh}
          onLeft={() => {
            memory.delete(id);
            drafts.delete(id);
            onLeft();
          }}
        />
      </ChatPanel>
    );
  }

  return (
    <ChatPanel label={title || "Chat"} testId="chat-thread" worker={worker}>
      <PanelBar
        title={title}
        detail={detail}
        onBack={onBack}
        backLabel="Back to chats"
        hideBackOnDesktop={!worker}
      >
        {chat && chat.kind !== "direct" ? (
          <button
            type="button"
            onClick={() => onPeople(true)}
            aria-label="People in this group"
            data-testid="chat-open-people"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface"
          >
            <Users strokeWidth={1.75} className="size-5" aria-hidden />
          </button>
        ) : null}
      </PanelBar>

      {refused ? (
        <PanelNote alert>{refused}</PanelNote>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroller}
            onScroll={onScroll}
            tabIndex={0}
            role="log"
            aria-label={`Messages with ${title}`}
            data-testid="chat-messages"
            className="flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain px-3 pb-2 outline-none [overflow-anchor:none] focus-visible:ring-2 focus-visible:ring-signal focus-visible:ring-inset"
          >
            <div ref={top} className="h-px shrink-0" />
            {hasOlder ? (
              <button
                type="button"
                onClick={() => void loadOlder()}
                disabled={loadingOlder}
                className="mx-auto min-h-11 shrink-0 px-4 text-sm text-fg-muted"
              >
                {loadingOlder ? "Reading earlier messages…" : "Earlier messages"}
              </button>
            ) : null}
            <div className="mt-auto flex flex-col">
              {data === null ? (
                <p className="m-0 py-6 text-center text-sm text-fg-muted">
                  {unreachable ? "Can't read this chat yet. It tries again by itself." : "Reading…"}
                </p>
              ) : messages.length === 0 && going.length === 0 ? (
                <p className="m-0 py-6 text-center text-[15px] text-fg-muted">
                  {canSend ? "No messages yet. Write the first one." : "No messages yet."}
                </p>
              ) : null}
              {items.map((item) =>
                item.type === "day" ? (
                  <div
                    key={item.key}
                    className="mt-4 mb-1 self-center type-caption font-medium text-fg-muted"
                  >
                    {item.label}
                  </div>
                ) : (
                  <div key={item.key} className="flex flex-col">
                    <MessageRow
                      message={item.message}
                      first={item.first}
                      showName={chat?.kind !== "direct"}
                      onOptions={canSend ? openOptions : undefined}
                    />
                    {options?.id === item.message.id && item.message.removedAt === null ? (
                      <MessageOptions
                        {...options}
                        onEdit={() => {
                          setOptions(undefined);
                          setNotice(null);
                          setEditing(item.message);
                          setDraft(item.message.body ?? "");
                        }}
                        onRemove={() => {
                          if (options.removing) void removeMessage(item.message.id);
                          else setOptions({ ...options, removing: true });
                        }}
                        onClose={() => setOptions(undefined)}
                      />
                    ) : null}
                  </div>
                ),
              )}
              {going.map((message, i) => (
                <OutgoingRow
                  key={message.key}
                  message={message}
                  first={i === 0 && newest?.mine !== true}
                  last={i === going.length - 1}
                  onRetry={() => outbox.retry(id, message.key)}
                  onDiscard={() => outbox.discard(id, message.key)}
                />
              ))}
              {going.length === 0 && newest?.mine && newest.removedAt === null && chat ? (
                <StatusLine>{sentLine(chat.kind, chat.people, userId, newest.seq)}</StatusLine>
              ) : null}
            </div>
          </div>
          {away !== null ? (
            <Button
              variant="outline"
              className="absolute right-3 bottom-3 h-11 rounded-full shadow-[var(--shadow-card)]"
              onClick={toBottom}
              data-testid="chat-to-newest"
            >
              {fresh > 0 ? `${unreadLabel(fresh)} new` : <span className="sr-only">Newest</span>}
              <ArrowDown strokeWidth={1.75} className="size-4" aria-hidden />
            </Button>
          ) : null}
        </div>
      )}

      {notice ? (
        <p role="alert" className="m-0 shrink-0 border-t border-line px-4 py-3 text-sm">
          {notice}
        </p>
      ) : null}
      {refused ? null : chat && !canSend ? (
        <p
          className="m-0 shrink-0 border-t border-line px-4 py-4 text-sm text-fg-muted"
          data-testid="chat-closed"
        >
          {paused
            ? "You can read your chats. Sending is paused until the subscription is paid."
            : chat.closed === "no_manager"
              ? "This group has no manager now, so it can only be read. Ask a manager to make a new group."
              : "You can read this chat, but not send in it now."}
        </p>
      ) : (
        <ChatComposer
          draft={draft}
          onDraft={changeDraft}
          onSend={(text) => void submit(text)}
          editing={editing !== null}
          onCancelEdit={stopEditing}
          busy={saving}
        />
      )}
    </ChatPanel>
  );
}

function MessageOptions({
  canEdit,
  removing,
  onEdit,
  onRemove,
  onClose,
}: {
  canEdit: boolean;
  removing: boolean;
  onEdit: () => void;
  onRemove: () => void;
  onClose: () => void;
}) {
  return (
    <div
      role="group"
      aria-label="Your message"
      className="flex flex-wrap items-center justify-end gap-2 self-end py-2"
    >
      {removing ? (
        <span className="basis-full text-right text-sm">
          Remove this message? Everyone sees “Message removed” in its place.
        </span>
      ) : null}
      <Button variant="outline" className="h-11" onClick={onClose}>
        Cancel
      </Button>
      {canEdit && !removing ? (
        <Button variant="outline" className="h-11" onClick={onEdit}>
          Edit
        </Button>
      ) : null}
      <Button variant={removing ? "default" : "outline"} className="h-11" onClick={onRemove}>
        Remove
      </Button>
    </div>
  );
}
