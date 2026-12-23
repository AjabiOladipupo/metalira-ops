"use client";

import { BellOff, SquarePen } from "lucide-react";
import { useSearchParams } from "next/navigation";
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import { clearAlert } from "@/components/alerts/this-device";
import { Button } from "@/components/ui/button";
import { chatTag } from "@/lib/alerts/alert";
import type { ChatState, ChatSummary } from "@/lib/chat-types";
import { CHAT_NOTICE_VERSION } from "@/lib/chat";
import {
  chatListTime,
  chatPreview,
  chatSavedTime,
  FIRST_CHATS,
  mergeChats,
  sumUnread,
} from "@/lib/chat-view";
import type { SavedCopy, SavedThread } from "@/lib/offline/chat-store";
import { LAGOS_TIME_ZONE, todayIn } from "@/lib/dates";
import { cn } from "@/lib/utils";

import { chatCall, type ChatMe } from "./chat-client";
import { NewChat } from "./chat-new";
import { FacesContext, faceStore } from "./chat-faces";
import { FilesContext } from "./chat-file-store";
import { ChatNotice, rememberChatNotice, useChatNoticeRead } from "./chat-notice";
import { ReportLeft } from "./chat-report";
import { ChatFace, ChatPanel, FIELD, PanelNote, PersonRow } from "./chat-parts";
import type { OpenChatPhone } from "./chat-phone";
import { isRefusal, type ThreadMemory } from "./chat-read";
import { chatSession, type ChatSession } from "./chat-session";
import { ChatThread } from "./chat-thread";
import { setChatUnread, UnreadBadge } from "./chat-unread";
import { UnsentMessages } from "./chat-unsent";
import { usePeople } from "./use-people";
import { isCrowd, spread, usePaced, useChatSignals, useRetries } from "./use-chat-signals";

const MOST_CHATS = 100;

/**
 * Team chat's one screen, for the manager app and the worker app (docs/PHASE_14.md "14.1 screens").
 * What is open is in the address (`?c=` a chat, `?new=` a new one, `&people=1` who is in it) and
 * changes without asking the server for a page, so a tap answers at once and Back works.
 */
export function ChatApp(props: ChatAppProps) {
  // The server draws the list's shape only: what a person holds belongs to their own browser.
  const here = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return here ? <OwnChats {...props} /> : <ListSkeleton />;
}

function OwnChats(props: ChatAppProps) {
  const { base, me, openPhone, saved } = props;
  const [session] = useState(() => {
    const own = chatSession(base, me, openPhone);
    for (const [id, thread] of saved?.threads ?? []) own.memory.set(id, withReadTo(thread));
    return own;
  });
  const endedAt = useSyncExternalStore(
    session.subscribe,
    () => session.endedAt,
    () => null,
  );
  // The browser keeps a page to come back to, so Back after signing out can show this one again.
  if (endedAt !== null) return <ChatEnded base={base} at={endedAt} />;
  return (
    <FilesContext value={session.files}>
      <Chats {...props} session={session} />
    </FilesContext>
  );
}

/** How long signing out or changing company may take before this page counts as gone back to. */
const LEAVING_MS = 3_000;

function ChatEnded({ base, at }: { base: string; at: number }) {
  // Runs again when the page is shown again: read it anew, as whoever is signed in now.
  useEffect(() => {
    if (Date.now() - at > LEAVING_MS) window.location.replace(base);
  }, [at, base]);
  return (
    <p className="m-0 text-[15px] text-fg-muted" data-testid="chat-ended">
      This chat is closed. <a href={base}>Open team chat again</a>
    </p>
  );
}

/** A saved chat as the screen holds one. */
const withReadTo = (thread: SavedThread): ThreadMemory => ({
  ...thread,
  readTo: thread.messages.at(-1)?.seq ?? 0,
});

interface ChatAppProps {
  base: "/app/chat" | "/m/chat";
  me: ChatMe;
  state: ChatState;
  /** Null when the server couldn't read them: the page tries again. */
  initial: ChatSummary[] | null;
  today: string;
  /** The worker app's: recent chats and unsent messages stay on the phone (slice 14.2). */
  openPhone?: OpenChatPhone;
  /** The phone's copy, when the page was opened with no network. */
  saved?: SavedCopy;
  /** ML.1: a line above the chats that isn't one, as the page drew it. */
  pinned?: ReactNode;
}

function Chats({
  base,
  me,
  state,
  initial,
  today: firstToday,
  saved,
  pinned,
  session,
}: ChatAppProps & { session: ChatSession }) {
  const worker = base === "/m/chat";
  const { organisationId, userId } = me;
  const readHere = useChatNoticeRead(userId);
  /** Read on this device or, by the database's record, on another. */
  const read = readHere === null ? null : readHere || state.noticeRead === CHAT_NOTICE_VERSION;
  const query = useSearchParams();
  const openId = query.get("c");
  const making = query.get("new");
  const reportingLeft = query.get("report") === "left";
  const showPeople = query.get("people") === "1";

  const [chats, setChats] = useState(initial);
  const [whole, setWhole] = useState(initial !== null && initial.length < FIRST_CHATS);
  const [error, setError] = useState<string | null>(null);
  const [today, setToday] = useState(firstToday);
  const [search, setSearch] = useState("");
  /** Goes up when every chat was closed to this person, so an open one starts again with nothing. */
  const [closings, setClosings] = useState(0);
  const [faces] = useState(() => (worker ? null : faceStore(base, me)));
  /** When the copy on screen was last checked; null once the server has answered. */
  const [checkedAt, setCheckedAt] = useState(saved?.checkedAt ?? null);
  const now = useRef(chats);
  const { phone } = session;
  const fromPhone = saved !== undefined;
  /**
   * Chats a signal named since the phone was last told, or all when signals were missed: also at
   * first, since those heard on other pages of the app told the phone nothing.
   */
  const changed = useRef<Set<string> | "all">("all");
  /** When the server gave the list on screen, by this phone's clock; null for one it kept. */
  const answeredAt = useRef<number | null>(null);
  const openNow = useRef(openId);
  useEffect(() => {
    openNow.current = openId;
  }, [openId]);

  /** The list as the server gave it, onto the phone; then the chats in it that are behind. */
  const onPhone = usePaced(async () => {
    // Nothing is kept for someone who hasn't read the notice, which says that it is.
    if (!phone || !read || now.current === null || answeredAt.current === null) return;
    const { canSend, canMakeGroups } = state;
    const signalled = changed.current;
    changed.current = new Set();
    await phone.saveList(now.current, { canSend, canMakeGroups }, answeredAt.current, signalled);
    const copy = await phone.read();
    for (const [id, thread] of copy?.threads ?? []) {
      const listed = now.current.some((c) => c.id === id);
      if (listed && !session.memory.has(id)) session.memory.set(id, withReadTo(thread));
    }
    await phone.catchUp({
      reader: (id) => {
        const mark = session.mark(id);
        if (mark === "ended" || document.visibilityState !== "visible" || id === openNow.current) {
          return null;
        }
        return (thread) => {
          if (session.mark(id) === mark) session.memory.set(id, thread);
        };
      },
      onRefused: (id) => session.forget(id),
    });
  });

  const show = useCallback(
    (next: ChatSummary[]) => {
      if (session.endedAt !== null) return;
      now.current = next;
      setChats(next);
      setChatUnread(sumUnread(next));
    },
    [session],
  );
  /** Says how the last read of the list went; one that failed is tried again. */
  const again = useRef<() => void>(() => {});
  const wentWell = useRetries(() => again.current());

  const refresh = usePaced(async () => {
    const askedAt = Date.now();
    const limit = Math.min(MOST_CHATS, Math.max(FIRST_CHATS, now.current?.length ?? 0));
    const result = await chatCall<ChatSummary[]>(base, { organisationId, userId }, "list", {
      limit,
    });
    if (session.endedAt !== null) return;
    wentWell(result.ok || isRefusal(result.code));
    if (!result.ok) {
      // A refusal means chat is closed to this person: nothing stays on screen.
      if (isRefusal(result.code)) {
        session.forgetAll();
        setClosings((n) => n + 1);
        show([]);
      }
      // With the phone's copy on screen, the line above it already says there is no network.
      return checkedAt === null || isRefusal(result.code) ? setError(result.message) : undefined;
    }
    answeredAt.current = askedAt;
    setError(null);
    setCheckedAt(null);
    setToday(todayIn(LAGOS_TIME_ZONE));
    const all = result.data.length < limit;
    if (all) {
      setWhole(true);
      session.keepOnly(result.data);
    }
    const next = mergeChats(now.current ?? [], result.data, all);
    // Also when the list wasn't read whole: one that should be in it and isn't was closed to them.
    const listed = new Set(next.map((c) => c.id));
    for (const chat of now.current ?? []) if (!listed.has(chat.id)) session.forget(chat.id);
    show(next);
    onPhone();
  });
  useEffect(() => {
    again.current = refresh;
  }, [refresh]);
  const crowd = useRef<ReturnType<typeof spread> | null>(null);
  useEffect(() => () => crowd.current?.stop(), []);
  useChatSignals(userId, (id, missed) => {
    if (missed) changed.current = "all";
    else if (id && changed.current !== "all") changed.current.add(id);
    crowd.current ??= spread(() => refresh());
    if (id && isCrowd(now.current?.find((c) => c.id === id)?.kind)) return crowd.current.ask();
    crowd.current.done();
    refresh();
  });
  useEffect(() => {
    if (now.current) setChatUnread(sumUnread(now.current));
    if (phone && !fromPhone && now.current && now.current.length < FIRST_CHATS) {
      phone.keepOnly(now.current.map((c) => c.id));
    }
    // A page the browser kept looks like one just drawn, so what goes on the phone is asked for
    // here: its time is then the server's answer, never the page being looked at again.
    if (phone || !now.current) refresh();
  }, [refresh, phone, fromPhone]);
  useEffect(() => {
    if (read) onPhone();
  }, [read, onPhone]);
  // The reading goes on record, also one made with no network, once there is one.
  const recorded = useRef(state.noticeRead === CHAT_NOTICE_VERSION);
  useEffect(() => {
    if (!readHere || fromPhone || recorded.current) return;
    recorded.current = true;
    void chatCall(base, { organisationId, userId }, "notice", {
      version: CHAT_NOTICE_VERSION,
    }).then((result) => {
      if (!result.ok && !isRefusal(result.code)) recorded.current = false;
    });
  }, [readHere, fromPhone, base, organisationId, userId]);

  const outgoing = useSyncExternalStore(
    session.outbox.subscribe,
    session.outbox.all,
    session.outbox.all,
  );
  const stuck = new Set(
    outgoing.filter((o) => o.message.state === "failed").map((o) => o.conversationId),
  );

  const loadMore = useCallback(async () => {
    const last = now.current?.at(-1);
    if (!last) return;
    const result = await chatCall<ChatSummary[]>(base, { organisationId, userId }, "list", {
      before: { activeAt: last.activeAt, conversationId: last.id },
      limit: MOST_CHATS,
    });
    if (!result.ok) return setError(result.message);
    if (result.data.length < MOST_CHATS) setWhole(true);
    const had = new Set(now.current?.map((c) => c.id));
    show([...(now.current ?? []), ...result.data.filter((c) => !had.has(c.id))]);
  }, [base, organisationId, userId, show]);

  // A search looks through every chat, not only those on screen.
  const term = search.trim().toLowerCase();
  const count = chats?.length ?? 0;
  useEffect(() => {
    if (!term || whole || count === 0 || count >= 500) return;
    const timer = setTimeout(() => void loadMore(), 250);
    return () => clearTimeout(timer);
  }, [term, whole, count, loadMore]);

  /** Screens opened from here, so Back goes to the last one and not out of the app. */
  const depth = useRef(0);
  useEffect(() => {
    const popped = () => {
      depth.current = Math.max(0, depth.current - 1);
    };
    window.addEventListener("popstate", popped);
    return () => window.removeEventListener("popstate", popped);
  }, []);
  const go = useCallback(
    (to: string, replace = false) => {
      if (replace) window.history.replaceState(null, "", `${base}${to}`);
      else {
        depth.current += 1;
        window.history.pushState(null, "", `${base}${to}`);
      }
    },
    [base],
  );
  const back = useCallback(
    (to = "") => {
      if (depth.current > 0) window.history.back();
      else go(to, true);
    },
    [go],
  );

  const onRead = useCallback(
    (id: string) => {
      // Slice 14.5: read here, so its alert goes from the lock screen.
      void clearAlert(worker ? "m" : "app", chatTag(id));
      const list = now.current;
      if (list) show(list.map((c) => (c.id === id && c.unread > 0 ? { ...c, unread: 0 } : c)));
    },
    [show, worker],
  );

  // The page behind a chat that fills a phone's screen doesn't scroll.
  const covered = read === true && (openId !== null || making !== null || reportingLeft);
  useEffect(() => {
    if (!covered) return;
    const root = document.documentElement;
    root.dataset.chatOpen = "";
    return () => {
      delete root.dataset.chatOpen;
    };
  }, [covered]);

  if (read === null) return <ListSkeleton />;
  if (!read) {
    return <ChatNotice onRead={() => rememberChatNotice(userId)} onPhone={phone !== null} />;
  }

  if (reportingLeft) {
    return (
      <ChatPanel label="Report someone" testId="chat-report-left" worker={worker}>
        <ReportLeft base={base} me={me} onBack={() => back()} />
      </ChatPanel>
    );
  }

  const found = term ? chats?.filter((c) => c.title.toLowerCase().includes(term)) : chats;
  const known = new Set(chats?.map((c) => c.otherUserId));

  return (
    <FacesContext value={faces}>
      <div
        className={cn(
          "flex min-h-0 flex-1",
          !worker &&
            "lg:h-[calc(100dvh-12.5rem)] lg:min-h-[28rem] lg:flex-none lg:overflow-hidden lg:rounded-xl lg:border lg:border-line lg:bg-background",
        )}
        data-no-fx
      >
        <section
          aria-label="Chats"
          data-testid="chat-list"
          className={cn(
            "flex min-w-0 flex-1 flex-col",
            worker ? "-mx-4" : "-mx-4 lg:mx-0 lg:w-[340px] lg:flex-none lg:border-r lg:border-line",
          )}
        >
          <div className="flex shrink-0 items-center gap-2 px-4 pb-3 lg:pt-3">
            <input
              data-kept
              type="search"
              value={search}
              onChange={(event) => setSearch(event.target.value)}
              placeholder="Find a chat or a person"
              aria-label="Find a chat or a person"
              autoComplete="off"
              data-testid="chat-search"
              className={FIELD}
            />
            {state.canSend ? (
              <Button className="h-11 px-3" onClick={() => go("?new=chat")} data-testid="chat-new">
                <SquarePen strokeWidth={1.75} aria-hidden />
                New
                <span className="sr-only"> chat</span>
              </Button>
            ) : null}
          </div>
          {checkedAt !== null ? (
            <p
              role="status"
              data-testid="chat-saved"
              className="m-0 border-y border-line px-4 py-3 text-sm text-fg-muted"
            >
              No network. These chats are saved on this phone, last updated{" "}
              {chatSavedTime(checkedAt, today)}.
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="m-0 border-y border-line px-4 py-3 text-sm text-fg-muted">
              {error}
            </p>
          ) : null}
          <UnsentMessages outbox={session.outbox} shown={new Set(chats?.map((c) => c.id))} />
          <div className="min-h-0 flex-1 lg:overflow-y-auto lg:overscroll-contain">
            {term ? null : pinned}
            {found === null || found === undefined ? (
              error ? null : (
                <ListRowsSkeleton />
              )
            ) : found.length === 0 && !term ? (
              <PanelNote>
                {state.canSend
                  ? "No chats yet. Press New to message someone."
                  : "No chats yet. They show here when someone messages you."}
              </PanelNote>
            ) : (
              <ul className="m-0 list-none divide-y divide-line p-0">
                {found.map((chat) => (
                  <li key={chat.id}>
                    <a
                      href={`${base}?c=${chat.id}`}
                      aria-current={chat.id === openId ? "true" : undefined}
                      data-testid="chat-row"
                      onClick={(event) => {
                        if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
                          return;
                        event.preventDefault();
                        if (chat.id !== openId) go(`?c=${chat.id}`);
                      }}
                      className={cn(
                        "flex min-h-[72px] items-center gap-3 px-4 py-2 text-foreground no-underline hover:bg-surface hover:text-foreground",
                        chat.id === openId && "lg:bg-surface",
                      )}
                    >
                      <ChatFace name={chat.title} kind={chat.kind} userId={chat.otherUserId} />
                      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
                        <span className="flex items-baseline gap-2">
                          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">
                            <bdi>{chat.title}</bdi>
                          </span>
                          <span className="shrink-0 text-xs text-fg-muted tabular-nums">
                            {chatListTime(chat.activeAt, today)}
                          </span>
                        </span>
                        <span className="flex h-5 items-center gap-2">
                          <span
                            className={cn(
                              "min-w-0 flex-1 truncate text-sm",
                              chat.unread > 0 && !chat.muted
                                ? "font-medium text-foreground"
                                : "text-fg-muted",
                            )}
                          >
                            <bdi>
                              {stuck.has(chat.id)
                                ? "Your message wasn't sent. Open to see why."
                                : chatPreview(chat, userId)}
                            </bdi>
                          </span>
                          {chat.muted ? (
                            <BellOff
                              strokeWidth={1.75}
                              className="size-4 shrink-0 text-fg-muted"
                              aria-label="Muted"
                            />
                          ) : null}
                          <UnreadBadge count={chat.unread} muted={chat.muted} />
                        </span>
                      </span>
                    </a>
                  </li>
                ))}
              </ul>
            )}
            {!term && !whole && count > 0 ? (
              <div className="p-4">
                <Button variant="outline" className="h-11 w-full" onClick={() => void loadMore()}>
                  Show more
                </Button>
              </div>
            ) : null}
            {!term && found && !fromPhone ? (
              <div className="flex flex-col items-start gap-1 px-2 py-4">
                {state.leftGroup ? (
                  <Button
                    variant="ghost"
                    className="h-11"
                    onClick={() => go("?report=left")}
                    data-testid="chat-left-groups"
                  >
                    Report someone in a group you were in
                  </Button>
                ) : null}
                <Button asChild variant="ghost" className="h-11">
                  <a href={`${base}/my-messages`} data-testid="chat-my-messages">
                    Download the messages you wrote
                  </a>
                </Button>
              </div>
            ) : null}
            {term ? (
              <PeopleFound
                base={base}
                me={me}
                search={search}
                skip={known}
                nothingElse={found?.length === 0}
                canStart={state.canSend}
                onOpen={(id) => {
                  setSearch("");
                  go(`?c=${id}`);
                }}
              />
            ) : null}
          </div>
        </section>

        {making !== null && state.canSend ? (
          <ChatPanel label="New chat" testId="chat-new-panel" worker={worker}>
            <NewChat
              base={base}
              me={me}
              canMakeGroups={state.canMakeGroups}
              group={making === "group" && state.canMakeGroups}
              onGroup={() => go("?new=group")}
              onBack={() => back(making === "group" ? "?new=chat" : "")}
              onOpen={(id) => {
                go(`?c=${id}`, true);
                refresh();
              }}
            />
          </ChatPanel>
        ) : openId ? (
          <ChatThread
            key={`${openId}:${closings}`}
            id={openId}
            base={base}
            me={me}
            worker={worker}
            paused={!state.canSend}
            canUrgent={!worker && state.canMakeGroups}
            today={today}
            session={session}
            savedAt={checkedAt === null ? null : chatSavedTime(checkedAt, today)}
            titleHint={chats?.find((c) => c.id === openId)?.title ?? ""}
            showPeople={showPeople}
            onMuted={(id, muted) => {
              const list = now.current;
              if (list) show(list.map((c) => (c.id === id ? { ...c, muted } : c)));
            }}
            onPeople={(open) => (open ? go(`?c=${openId}&people=1`) : back(`?c=${openId}`))}
            onBack={() => back()}
            onLeft={() => {
              go("", true);
              refresh();
            }}
            onRead={onRead}
          />
        ) : worker ? null : (
          <div className="hidden flex-1 items-center justify-center p-6 lg:flex">
            <p className="m-0 max-w-xs text-center text-[15px] text-fg-muted">
              {state.canSend
                ? "Choose a chat, or press New to start one."
                : "Choose a chat to read."}
            </p>
          </div>
        )}
      </div>
    </FacesContext>
  );
}

/** People who match the search and have no chat yet, under the chats that do. */
function PeopleFound({
  base,
  me,
  search,
  skip,
  nothingElse,
  canStart,
  onOpen,
}: {
  base: string;
  me: ChatMe;
  search: string;
  skip: ReadonlySet<string | null>;
  nothingElse: boolean;
  canStart: boolean;
  onOpen: (conversationId: string) => void;
}) {
  const { people, error } = usePeople(base, me, search, canStart);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const others = people?.filter((p) => !skip.has(p.userId)) ?? [];
  if (error || problem) return <PanelNote alert>{problem ?? error}</PanelNote>;
  if (others.length === 0) {
    return nothingElse && (people !== null || !canStart) ? (
      <PanelNote>No chat or person by that name.</PanelNote>
    ) : null;
  }
  return (
    <>
      <h3 className="m-0 border-t border-line px-4 pt-4 pb-1 type-label text-fg-muted">People</h3>
      <ul className="m-0 list-none divide-y divide-line p-0">
        {others.map((person) => (
          <li key={person.userId}>
            <PersonRow
              person={person}
              disabled={busy}
              onChoose={async () => {
                setBusy(true);
                const result = await chatCall<{ id: string }>(base, me, "start", {
                  userId: person.userId,
                });
                setBusy(false);
                if (result.ok) onOpen(result.data.id);
                else setProblem(result.message);
              }}
            />
          </li>
        ))}
      </ul>
    </>
  );
}

function ListRowsSkeleton() {
  return (
    <div aria-hidden className="flex flex-col divide-y divide-line">
      {[0, 1, 2, 3, 4].map((i) => (
        <span key={i} className="flex h-[72px] items-center gap-3 px-4">
          <span className="size-11 rounded-full bg-surface" />
          <span className="flex flex-1 flex-col gap-2">
            <span className="h-4 w-32 rounded bg-surface" />
            <span className="h-3 w-48 rounded bg-surface" />
          </span>
        </span>
      ))}
    </div>
  );
}

/** The list's shape while the page or the device's memory is read. */
export function ListSkeleton() {
  return (
    <div className="-mx-4 lg:mx-0">
      <div aria-hidden className="px-4 pb-3">
        <span className="block h-11 rounded-lg bg-surface" />
      </div>
      <ListRowsSkeleton />
    </div>
  );
}
