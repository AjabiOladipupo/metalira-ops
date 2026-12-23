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
import type { ChatFileSpace, ChatMessage } from "@/lib/chat-types";
import {
  canStillEdit,
  CHAT_PAGE,
  chatTitle,
  mergeMessages,
  peopleIn,
  sentLine,
  stillGoing,
  timeline,
  unreadLabel,
  waitingForReaders,
  type OutgoingFile,
} from "@/lib/chat-view";

import { chatCall, type ChatMe } from "./chat-client";
import { ChatComposer } from "./chat-composer";
import { ChatMembers } from "./chat-members";
import { ReportMessage } from "./chat-report";
import { UnsentMessages } from "./chat-unsent";
import { MessageRow, OutgoingRow, StatusLine } from "./chat-message";
import { ChatPanel, PanelBar, PanelNote, personDetail } from "./chat-parts";
import { isRefusal, readThread, type ReadWhat, type ThreadMemory } from "./chat-read";
import type { ChatSession } from "./chat-session";
import { usePaced, useChatSignals, useIsOnline, useRetries } from "./use-chat-signals";

/** How long before one's own newest message is checked again for who has read it. */
const READERS_EVERY_MS = 30_000;
const NOBODY = { isManager: false, jobTitle: null };

export function ChatThread({
  id,
  base,
  me,
  worker,
  paused,
  canUrgent,
  today,
  session,
  titleHint,
  savedAt,
  showPeople,
  onPeople,
  onBack,
  onLeft,
  onRead,
  onMuted,
}: {
  id: string;
  base: string;
  me: ChatMe;
  worker: boolean;
  /** The company is read-only: every chat reads and none sends. */
  paused: boolean;
  /** A manager, who may mark a message urgent (slice 14.5). */
  canUrgent: boolean;
  today: string;
  session: ChatSession;
  /** The name from the list, shown until the chat itself is read. */
  titleHint: string;
  /** When the phone's copy on screen was last checked, or null once the server has answered. */
  savedAt: string | null;
  showPeople: boolean;
  onPeople: (open: boolean) => void;
  onBack: () => void;
  onLeft: () => void;
  onRead: (id: string) => void;
  onMuted: (id: string, muted: boolean) => void;
}) {
  const { organisationId, userId } = me;
  const { memory, drafts, outbox } = session;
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

  /** The session's mark for what is held here (chat-session.ts). */
  const held = useRef(session.mark(id));

  /** Keeps what was read since `mark`, unless the chat was let go meanwhile. */
  const keep = useCallback(
    (next: ThreadMemory, mark: string) => {
      if (mark === "ended" || session.mark(id) !== mark) return;
      held.current = mark;
      // A removed message's photo or voice note goes from this page with it (slice 14.4a).
      const gone = new Set(next.messages.filter((m) => m.removedAt !== null).map((m) => m.id));
      for (const m of now.current?.messages ?? []) {
        if (m.file && gone.has(m.id)) session.files.drop(m.file.id);
      }
      now.current = next;
      memory.set(id, next);
      session.phone?.saveThread(id, next);
      if (alive.current) setData(next);
    },
    [id, memory, session],
  );

  /** No longer theirs to read: nothing of it stays on the device. */
  const letGo = useCallback(
    (message: string) => {
      now.current = null;
      session.forget(id);
      if (!alive.current) return;
      setData(null);
      setDraft("");
      setEditing(null);
      setRefused(message);
    },
    [id, session],
  );

  /** What to read at the next turn: everything, or only what this many signals brought. */
  const todo = useRef({ all: true, signals: 0 });
  /** Goes up with each read of the messages, for a page of older ones asked for meanwhile. */
  const reads = useRef(0);
  const again = useRef<() => void>(() => {});
  const wentWell = useRetries(() => again.current());
  const trigger = usePaced(async () => {
    const { all, signals } = todo.current;
    todo.current = { all: false, signals: 0 };
    const what: ReadWhat = all
      ? { type: "all" }
      : signals > 0
        ? { type: "new", signals }
        : { type: "people" };
    const mark = session.mark(id);
    if (mark !== held.current) now.current = null;
    const result = await readThread(call, id, () => now.current, what);
    if (session.endedAt !== null) return;
    if (session.mark(id) !== mark) {
      // Let go while this was on its way: asked again, and the server says whether it is theirs.
      todo.current.all = true;
      now.current = null;
      return again.current();
    }
    wentWell(result.ok || isRefusal(result.code));
    if (!result.ok) {
      if (isRefusal(result.code)) return letGo(result.message);
      // Not read: the next turn makes up for it.
      todo.current.all = true;
      if (alive.current) setUnreachable(true);
      return;
    }
    if (what.type !== "people") reads.current += 1;
    keep(result.data, mark);
    if (alive.current) {
      setUnreachable(false);
      setRefused(null);
    }
  });
  const refresh = useCallback(() => {
    todo.current.all = true;
    trigger();
  }, [trigger]);
  useEffect(() => {
    again.current = trigger;
  }, [trigger]);

  const live = useChatSignals(userId, (changed) => {
    if (changed === null) refresh();
    else if (changed === id) {
      todo.current.signals += 1;
      trigger();
    }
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
        const next = {
          ...current,
          messages: mergeMessages(current.messages, [
            {
              id: saved.id,
              seq: saved.seq,
              senderId: userId,
              senderName: "",
              mine: true,
              body: sent.body || null,
              file: saved.file ?? null,
              createdAt: saved.createdAt,
              editedAt: null,
              removedAt: null,
              ...(sent.urgent ? { urgent: true } : {}),
            },
          ]),
        };
        keep(next, held.current);
      }),
    [id, keep, outbox, userId],
  );

  const chat = data?.chat ?? null;
  const title = chat ? chatTitle(chat, userId) : titleHint;
  const messages = useMemo(() => data?.messages ?? [], [data]);
  const going = useMemo(() => stillGoing(queue, messages), [queue, messages]);
  const items = useMemo(() => timeline(messages, today), [messages, today]);
  const newest = messages.at(-1);
  const newestSeq = newest?.seq ?? 0;
  const hasOlder = chat !== null && (messages[0]?.seq ?? 0) > Math.max(1, chat.fromSeq);

  const readSeq = chat?.people.find((p) => p.userId === userId)?.readSeq ?? 0;
  const marked = useRef(0);
  useEffect(() => {
    const markRead = () => {
      if (away !== null || document.visibilityState !== "visible" || newestSeq === 0) return;
      if (newestSeq <= Math.max(readSeq, marked.current)) return;
      marked.current = newestSeq;
      void call("read", { conversationId: id, seq: newestSeq }).then((result) => {
        if (result.ok) onRead(id);
        // Tried again at the next message or refresh.
        else if (marked.current === newestSeq) marked.current = 0;
      });
    };
    markRead();
    document.addEventListener("visibilitychange", markRead);
    return () => document.removeEventListener("visibilitychange", markRead);
  }, [away, call, id, newestSeq, onRead, readSeq]);

  // A read brings no signal, so one's own newest message asks now and then who has read it.
  const wait =
    newest?.mine === true &&
    !!chat &&
    waitingForReaders(chat.people, userId, newestSeq, peopleIn(chat));
  useEffect(() => {
    if (!wait) return;
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") trigger();
    }, READERS_EVERY_MS);
    return () => clearInterval(timer);
  }, [wait, trigger]);

  // The newest message stays in view at the bottom; older ones come and go without a jump.
  useLayoutEffect(() => {
    const element = scroller.current;
    if (!element) return;
    const first = messages[0]?.seq ?? 0;
    const before = shown.current;
    if (stick.current) element.scrollTop = element.scrollHeight;
    else if (before.first > 0 && first !== before.first) {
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
    const begun = reads.current;
    setLoadingOlder(true);
    const result = await call<ChatMessage[]>("messages", {
      conversationId: id,
      beforeSeq: first,
      limit: CHAT_PAGE,
    });
    if (!alive.current) return;
    setLoadingOlder(false);
    if (!result.ok) return setNotice(result.message);
    // What is on screen was read again meanwhile: this page may be older than that, or leave a gap
    // before it. Scrolling asks again.
    const latest = now.current;
    if (!latest || reads.current !== begun || latest.messages[0]?.seq !== first) return;
    keep({ ...latest, messages: mergeMessages(latest.messages, result.data) }, held.current);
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

  async function submit(text: string, files: readonly OutgoingFile[], urgent: boolean) {
    setNotice(null);
    if (!editing) {
      stick.current = true;
      setAway(null);
      // A voice note leaves what is written in the box.
      if (text || files[0]?.kind !== "voice") changeDraft("");
      const parts = files.length === 0 ? [undefined] : files;
      // One message a file; the words go with the first, and so does Urgent: one alert is enough.
      for (const [i, file] of parts.entries()) {
        outbox.add(id, {
          key: crypto.randomUUID(),
          title,
          body: i === 0 ? text : "",
          ...(file ? { file } : {}),
          afterSeq: newestSeq,
          at: new Date().toISOString(),
          ...(urgent && i === 0 ? { urgent } : {}),
        });
      }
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

  const loadSpace = useCallback(async () => {
    const result = await call<ChatFileSpace>("file-space", null);
    return result.ok ? result.data : null;
  }, [call]);

  const openOptions = useCallback((message: ChatMessage) => {
    const canEdit = canStillEdit(message, Date.now(), CHAT_LIMITS.editMinutes);
    setOptions((before) =>
      before?.id === message.id ? undefined : { id: message.id, canEdit, removing: false },
    );
  }, []);

  const detail = !online
    ? savedAt
      ? `No network. Saved ${savedAt}`
      : "No network"
    : live === "down" || unreachable
      ? "Reconnecting…"
      : chat === null
        ? ""
        : chat.kind === "direct"
          ? personDetail(chat.people.find((p) => p.userId !== userId) ?? NOBODY)
          : `${peopleIn(chat)} people`;
  const reports = useMemo(
    () =>
      new Map(
        chat?.myReports?.map((r) => [
          r.messageId,
          r.closed ? ("looked" as const) : ("waiting" as const),
        ]),
      ),
    [chat],
  );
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
          onMuted={(muted) => {
            onMuted(id, muted);
            refresh();
          }}
          onLeft={() => {
            session.forget(id);
            onLeft();
          }}
        />
      </ChatPanel>
    );
  }

  const manager = chat?.people.find((p) => p.userId === userId)?.isManager === true;

  return (
    <ChatPanel label="Chat" testId="chat-thread" worker={worker}>
      <PanelBar
        title={title}
        detail={detail}
        onBack={onBack}
        backLabel="Back to chats"
        hideBackOnDesktop={!worker}
      >
        {chat ? (
          <button
            type="button"
            onClick={() => onPeople(true)}
            aria-label={chat.kind === "direct" ? "About this chat" : "People in this group"}
            data-testid="chat-open-people"
            className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface"
          >
            <Users strokeWidth={1.75} className="size-5" aria-hidden />
          </button>
        ) : null}
      </PanelBar>

      {refused ? (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <PanelNote alert>{refused}</PanelNote>
          <UnsentMessages outbox={outbox} only={id} />
        </div>
      ) : (
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            ref={scroller}
            onScroll={onScroll}
            tabIndex={0}
            role="log"
            aria-label="Messages"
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
                  {!online && worker
                    ? "This chat isn't saved on this phone yet. It opens once you have a network."
                    : unreachable
                      ? "Can't read this chat yet. It tries again by itself."
                      : "Reading…"}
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
                      // Reading is enough to report. Changing one's own takes sending.
                      onOptions={
                        savedAt === null && (canSend || !item.message.mine)
                          ? openOptions
                          : undefined
                      }
                      reported={reports.get(item.message.id)}
                    />
                    {options?.id === item.message.id && !item.message.mine ? (
                      <ReportMessage
                        base={base}
                        me={me}
                        message={item.message}
                        onDone={() => {
                          setOptions(undefined);
                          refresh();
                        }}
                        onClose={() => setOptions(undefined)}
                      />
                    ) : null}
                    {options?.id === item.message.id &&
                    item.message.mine &&
                    item.message.removedAt === null ? (
                      <MessageOptions
                        {...options}
                        hasFile={!!item.message.file}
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
                <StatusLine>
                  {sentLine(chat.kind, chat.people, userId, newest.seq, peopleIn(chat))}
                </StatusLine>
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
              : chat.blocked
                ? "You blocked this person, so neither of you can write here. Unblock them to write."
                : chat.closed === "leaders"
                  ? "Only managers and supervisors write in this group."
                  : "You can read this chat, but not send in it now."}
        </p>
      ) : (
        <ChatComposer
          draft={draft}
          onDraft={changeDraft}
          onSend={(text, files, urgent) => void submit(text, files, urgent)}
          loadSpace={manager ? loadSpace : undefined}
          canUrgent={canUrgent}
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
  hasFile,
  onEdit,
  onRemove,
  onClose,
}: {
  canEdit: boolean;
  hasFile: boolean;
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
          {hasFile ? " Nobody can open the file any more, and it is deleted after 7 days." : ""}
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
