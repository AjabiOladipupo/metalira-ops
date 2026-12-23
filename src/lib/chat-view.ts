import type {
  ChatConversation,
  ChatFile,
  ChatKind,
  ChatMember,
  ChatMessage,
  ChatSummary,
} from "./chat-types";
import { sameExtras } from "./chat-extras";
import { chatFileLabel } from "./chat-files";
import { addDays, formatDate, LAGOS_TIME_ZONE, todayIn } from "./dates";

/**
 * Slice 14.1: how the chat screens put messages together, pure so it is unit tested
 * (tests/unit/chat-view.test.ts). Dates and times are Lagos time, as everywhere in the app.
 */

/** Whether the screens say who has read (docs/PHASE_14.md default 10). The one place to turn it off. */
export const SHOW_READ_MARKS = true;

/** Chats read on the server with the page. */
export const FIRST_CHATS = 30;

/** Messages a page asks for at a time. */
export const CHAT_PAGE = 50;

const CLOCK = new Intl.DateTimeFormat("en-GB", {
  timeZone: LAGOS_TIME_ZONE,
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** "14:05". */
export function chatTime(at: string): string {
  return CLOCK.format(new Date(at));
}

const dayOf = (at: string) => todayIn(LAGOS_TIME_ZONE, new Date(at));

/** "Today", "Yesterday" or "19 Nov 2026". */
export function chatDay(day: string, today: string): string {
  if (day === today) return "Today";
  if (day === addDays(today, -1)) return "Yesterday";
  return formatDate(day);
}

/** When the phone's copy was last checked: "today, 14:05". */
export function chatSavedTime(at: number, today: string): string {
  const day = chatDay(todayIn(LAGOS_TIME_ZONE, new Date(at)), today);
  const words = day === "Today" || day === "Yesterday" ? day.toLowerCase() : day;
  return `${words}, ${CLOCK.format(new Date(at))}`;
}

/** A group the app made is dated before this until someone writes in it (slice 14.3). */
const NEVER_WRITTEN = Date.parse("2001-01-01T00:00:00Z");

/** The time beside a chat in the list: the clock today, then the day. Nothing before a first message. */
export function chatListTime(at: string, today: string): string {
  if (Date.parse(at) < NEVER_WRITTEN) return "";
  const day = dayOf(at);
  return day === today ? chatTime(at) : chatDay(day, today);
}

/**
 * The first page of chats read again over the ones on screen, newest first. A chat that should be
 * in the page and isn't is one the person has left.
 */
export function mergeChats(
  current: readonly ChatSummary[],
  page: readonly ChatSummary[],
  whole: boolean,
): ChatSummary[] {
  const inPage = new Set(page.map((c) => c.id));
  const oldest = page.at(-1);
  const end = whole || !oldest ? -Infinity : Date.parse(oldest.activeAt);
  const older = whole
    ? []
    : current.filter((c) => !inPage.has(c.id) && Date.parse(c.activeAt) < end);
  return [...page, ...older];
}

/** The words under a chat's name in the list. */
export function chatPreview(chat: ChatSummary, me: string): string {
  if (!chat.last) return "No messages yet";
  const { last } = chat;
  const said = (last.body ?? "").replace(/\s+/gu, " ");
  const file = last.file ? (last.file.name ?? chatFileLabel(last.file)) : "";
  const words = last.removed ? "Message removed" : [file, said].filter(Boolean).join(": ");
  if (last.senderId === me) return `You: ${words}`;
  return chat.kind === "direct" ? words : `${last.senderName}: ${words}`;
}

/** Unread messages in all of them, but for the chats this person muted. */
export const sumUnread = (chats: readonly ChatSummary[]): number =>
  chats.reduce((sum, chat) => sum + (chat.muted ? 0 : chat.unread), 0);

/** How many people are in a chat. */
export const peopleIn = (chat: Pick<ChatConversation, "people" | "peopleCount">): number =>
  chat.peopleCount ?? chat.people.length;

/** "3", then "99+". */
export function unreadLabel(count: number): string {
  return count > 99 ? "99+" : String(count);
}

/** Two letters for a person's circle: "Musa Ibrahim" is "MI", "Bola" is "BO". */
export function chatInitials(name: string): string {
  const parts = name.trim().split(/\s+/u).filter(Boolean);
  const first = [...(parts[0] ?? "")];
  const last = [...(parts.at(-1) ?? "")];
  const letters = parts.length > 1 ? [first[0], last[0]] : first.slice(0, 2);
  return letters.join("").toUpperCase();
}

/** The chat's name for the person looking: the group's own, or the other person's. */
export function chatTitle(chat: Pick<ChatConversation, "kind" | "title" | "people">, me: string) {
  if (chat.title) return chat.title;
  return chat.people.find((p) => p.userId !== me)?.name ?? "Chat";
}

/**
 * A page read again over what is on screen: each message once, by number. The page wins, so an
 * edit or a removal shows; an answer that arrives late never brings back older words.
 */
export function mergeMessages(
  current: readonly ChatMessage[],
  page: readonly ChatMessage[],
): ChatMessage[] {
  if (page.length === 0) return current as ChatMessage[];
  const byId = new Map(current.map((m) => [m.id, m]));
  let changed = false;
  for (const next of page) {
    const had = byId.get(next.id);
    if (had && isNewer(had, next)) continue;
    if (had && had.body === next.body && had.editedAt === next.editedAt) {
      const same = had.removedAt === next.removedAt && had.senderName === next.senderName;
      if (same && sameExtras(had, next)) continue;
    }
    byId.set(next.id, next);
    changed = true;
  }
  return changed ? [...byId.values()].sort((a, b) => a.seq - b.seq) : (current as ChatMessage[]);
}

/** True when what is on screen was changed later than `next`. */
function isNewer(had: ChatMessage, next: ChatMessage): boolean {
  if (had.removedAt !== null) return next.removedAt === null;
  if (next.removedAt !== null || had.editedAt === null) return false;
  return next.editedAt === null || Date.parse(next.editedAt) < Date.parse(had.editedAt);
}

/**
 * The number after which messages are missing, or null when they run on without a gap (a chat's
 * messages are numbered one by one, and a removed one keeps its number).
 */
export function gapAfter(messages: readonly ChatMessage[]): number | null {
  for (let i = messages.length - 1; i > 0; i -= 1) {
    const before = messages[i - 1]!.seq;
    if (messages[i]!.seq - before > 1) return before;
  }
  return null;
}

/** The file of a message on its way out, as it was made ready on the device (slice 14.4a). */
export interface OutgoingFile extends Omit<ChatFile, "id" | "bytes" | "smallBytes"> {
  blob: Blob;
  small?: Blob;
}

/** One message on its way out. `key` is made once, so however often it is sent it is saved once. */
export interface Outgoing {
  key: string;
  /** Empty for a file sent without words. */
  body: string;
  file?: OutgoingFile;
  /** How much of the file has gone, 0 to 1. */
  progress?: number;
  /** The phone had no room to keep the file: it can only be deleted. */
  lost?: boolean;
  state: "sending" | "waiting" | "failed";
  /** Why it stopped, for a failed one. */
  error?: string;
  /** The chat's name, to say where it was going once that chat is gone. */
  title?: string;
  /** On the phone itself, so closing the app doesn't lose it (slice 14.2). */
  kept?: boolean;
  /** Slice 14.5: from the manager app only, so the phone's own store never holds one. */
  urgent?: boolean;
  /** Slice 14.4b: the number of the message it answers. Its words aren't kept here. */
  replyTo?: number;
  /** The people it names, by id, and everyone in the chat. */
  mentions?: readonly string[];
  everyone?: boolean;
  /** The newest message on screen when it was written. */
  afterSeq: number;
  at: string;
}

/**
 * The ones to show below the messages. A signal can bring a message back before the answer to its
 * own sending does: then the saved one is on screen and this one steps aside, one for one.
 */
export function stillGoing(
  outgoing: readonly Outgoing[],
  messages: readonly ChatMessage[],
): Outgoing[] {
  if (outgoing.length === 0) return [];
  const claimed = new Set<string>();
  return outgoing.filter((o) => {
    if (o.state === "failed") return true;
    // A file's id is its message's key.
    const saved = messages.find((m) =>
      o.file
        ? m.file?.id === o.key
        : m.mine && !m.file && m.seq > o.afterSeq && m.body === o.body && !claimed.has(m.id),
    );
    if (saved) claimed.add(saved.id);
    return !saved;
  });
}

export type TimelineItem =
  | { type: "day"; key: string; label: string }
  /** `first`: the first of a run by one person, where a group shows the name. */
  | { type: "message"; key: string; message: ChatMessage; first: boolean };

/** Messages with a line for each new day. */
export function timeline(messages: readonly ChatMessage[], today: string): TimelineItem[] {
  const items: TimelineItem[] = [];
  let day = "";
  let sender = "";
  for (const message of messages) {
    const on = dayOf(message.createdAt);
    if (on !== day) {
      day = on;
      sender = "";
      items.push({ type: "day", key: `day-${on}`, label: chatDay(on, today) });
    }
    items.push({ type: "message", key: message.id, message, first: message.senderId !== sender });
    sender = message.senderId;
  }
  return items;
}

/** "Sent", "Read", or "Read by 3 of 11" under one's own newest message. */
export function sentLine(
  kind: ChatKind,
  people: readonly ChatMember[],
  me: string,
  seq: number,
  count = people.length,
): string {
  // In a big group only some of the people are listed, so nothing is said of who has read.
  if (!SHOW_READ_MARKS || count > people.length) return "Sent";
  const others = people.filter((p) => p.userId !== me);
  const read = others.filter((p) => p.readSeq >= seq).length;
  if (read === 0) return "Sent";
  return kind === "direct" ? "Read" : `Read by ${read} of ${others.length}`;
}

/** Whether someone in the chat still hasn't read up to `seq`. */
export function waitingForReaders(
  people: readonly ChatMember[],
  me: string,
  seq: number,
  count = people.length,
): boolean {
  if (count > people.length) return false;
  return SHOW_READ_MARKS && people.some((p) => p.userId !== me && p.active && p.readSeq < seq);
}

/** Still inside the time to edit (the database decides; this only offers the button). */
export function canStillEdit(message: ChatMessage, now: number, minutes: number): boolean {
  return (
    message.mine &&
    message.removedAt === null &&
    // A file sent without words has none to change.
    message.body !== null &&
    now - Date.parse(message.createdAt) < minutes * 60_000
  );
}

/** Seconds before the next try: 2, 4, 8, 16, then every 30. */
export function retryDelayMs(tries: number): number {
  return Math.min(2 ** Math.max(1, tries), 30) * 1000;
}
