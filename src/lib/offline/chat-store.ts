import Dexie, { type EntityTable } from "dexie";

import { WAITING_FILES_BYTES } from "../chat-files";
import type { ChatConversation, ChatMessage, ChatSummary } from "../chat-types";
import type { OutgoingFile } from "../chat-view";

/**
 * Slice 14.2: team chat on the worker's phone (docs/PHASE_14.md "14.2 worker app chat"). A copy of
 * the newest chats to read with no network, and the messages written and not yet sent. One database
 * per person and company, apart from the clock-in queue, so chat never holds up a clock-in. Browser
 * only; every rule about how long something stays is here.
 */

export interface ChatOwner {
  organisationId: string;
  userId: string;
}

/** The newest chats kept, and the newest messages of each. */
export const SAVED_CHATS = 20;
export const SAVED_MESSAGES = 50;
const DAY_MS = 24 * 60 * 60_000;
/** A chat, and the list, is readable this long after the server last gave it. */
export const SAVED_FOR_MS = 3 * DAY_MS;
/**
 * A message this old isn't sent by itself any more: the person sends or deletes it. Once someone else
 * uses the phone, it is deleted.
 */
export const UNSENT_FOR_MS = 7 * DAY_MS;
/** A clock put back by more than this ends the copy: its age can't be told any more. */
const CLOCK_SLACK_MS = 10 * 60_000;

export interface SavedThread {
  chat: ChatConversation;
  messages: ChatMessage[];
  /** When the server last gave all of it, so nothing removed since then is older than this. */
  checkedAt: number;
}

/** The server's marks for the two answers a chat is read with (chat-client.ts). */
export interface ThreadTags {
  open?: string;
  messages?: string;
}

interface ChatRow {
  id: string;
  /** Place in the list, newest first. */
  place: number;
  summary: ChatSummary;
  thread: SavedThread | null;
  /** The chat's newest message when the thread was read. */
  threadSeq: number;
  /** When something in it may last have changed: a thread read before that is read again. */
  staleAt: number;
  tags: ThreadTags;
}

interface MetaRow {
  id: "copy";
  /** When the server last let the person read chat. */
  checkedAt: number;
  /** The latest time this phone's clock has shown. */
  seenAt: number;
  canSend: boolean;
  canMakeGroups: boolean;
}

/** A message on its way out. `key` is what the server knows it by, so it is saved there once. */
export interface UnsentRow {
  key: string;
  conversationId: string;
  /** The chat's name, to say where it was going once that chat is gone. */
  title: string;
  body: string;
  /**
   * Slice 14.4a: a small photo or voice note, with its bytes. What a chat holds in files already sent
   * is never kept: only its name and size, inside the message.
   */
  file?: OutgoingFile;
  /** It had a file, and the phone needed the room for clocking in: the person is told. */
  lost?: boolean;
  /** Slice 14.4b: the number of the message it answers, never its words, and whom it names. */
  replyTo?: number;
  mentions?: readonly string[];
  everyone?: boolean;
  afterSeq: number;
  at: string;
  /** Why the server refused it. Sent again only when the person asks. */
  error?: string;
}

export interface SavedCopy {
  checkedAt: number;
  canSend: boolean;
  canMakeGroups: boolean;
  chats: ChatSummary[];
  threads: Map<string, SavedThread>;
}

const PREFIX = "metalira-chat";
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const valid = (owner: Partial<ChatOwner>): owner is ChatOwner =>
  UUID.test(owner.organisationId ?? "") && UUID.test(owner.userId ?? "");

function dbName(owner: ChatOwner): string {
  if (!valid(owner)) throw new Error("Chat owner ids must be UUIDs.");
  return `${PREFIX}:${owner.organisationId.toLowerCase()}:${owner.userId.toLowerCase()}`;
}

function ownerOf(name: string): ChatOwner | null {
  const [prefix, organisationId, userId, ...rest] = name.split(":");
  const owner = { organisationId, userId };
  return prefix === PREFIX && rest.length === 0 && valid(owner) ? owner : null;
}

export const sameChatOwner = (a: ChatOwner | null, b: ChatOwner | null) =>
  a !== null &&
  b !== null &&
  a.organisationId.toLowerCase() === b.organisationId.toLowerCase() &&
  a.userId.toLowerCase() === b.userId.toLowerCase();

class ChatDb extends Dexie {
  chats!: EntityTable<ChatRow, "id">;
  meta!: EntityTable<MetaRow, "id">;
  unsent!: EntityTable<UnsentRow, "key">;

  constructor(owner: ChatOwner) {
    super(dbName(owner));
    this.version(1).stores({ chats: "id, place", meta: "id", unsent: "key, at" });
  }
}

const open = new Map<string, ChatDb>();

function chatDb(owner: ChatOwner): ChatDb {
  const name = dbName(owner);
  const had = open.get(name);
  if (had) return had;
  const db = new ChatDb(owner);
  open.set(name, db);
  // Deleted from another tab (a sign-out there): this connection is finished.
  db.on("close", () => {
    if (open.get(name) === db) open.delete(name);
  });
  return db;
}

/**
 * Whose chat this phone holds: the last person signed in. The page with no network has no session
 * to ask, so it reads this; and nothing is written for anyone else, so a tab left open after a
 * sign-out can't bring a copy back.
 */
const OWNER_KEY = "metalira.chatOwner";

export function chatPhoneOwner(): ChatOwner | null {
  const claim = lastClaim();
  return claim && { organisationId: claim.organisationId, userId: claim.userId };
}

/** The owner, with when a page last said so. */
function lastClaim(): (ChatOwner & { at: number }) | null {
  try {
    const value = JSON.parse(localStorage.getItem(OWNER_KEY) ?? "null") as Partial<
      ChatOwner & { at: number }
    > | null;
    if (!value || !valid(value)) return null;
    const { organisationId, userId, at } = value as ChatOwner & { at?: number };
    return { organisationId, userId, at: Number(at) || 0 };
  } catch {
    return null;
  }
}

function setOwner(owner: ChatOwner | null, at = Date.now()) {
  try {
    if (owner) {
      const { organisationId, userId } = owner;
      localStorage.setItem(OWNER_KEY, JSON.stringify({ organisationId, userId, at }));
    } else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage blocked: nothing is kept on the phone.
  }
}

const isOwner = (owner: ChatOwner) => sameChatOwner(chatPhoneOwner(), owner);

/** This person is signed in here now (ids from the verified session). */
export async function claimChatPhone(owner: ChatOwner, now = Date.now()): Promise<void> {
  setOwner(owner, now);
  // Only someone else signing in ends the wait for messages too old to go by themselves.
  await forgetOthers(new Date(now - UNSENT_FOR_MS).toISOString());
  // A copy past its time goes on any page of the app, not only when chat is opened.
  await expire(owner, now);
}

/**
 * Whether this person has a database here. By name only: Dexie.exists opens one that isn't there and
 * then deletes it, and with it one that is being made at that moment.
 */
async function isThere(owner: ChatOwner): Promise<boolean> {
  return (await owners()).some((other) => sameChatOwner(other, owner));
}

async function owners(): Promise<ChatOwner[]> {
  try {
    return (await Dexie.getDatabaseNames()).map(ownerOf).filter((o) => o !== null);
  } catch {
    return [];
  }
}

/** Everyone's copy but the owner's goes, and their messages written before `unsentBefore`, if given. */
async function forgetOthers(unsentBefore?: string): Promise<void> {
  for (const other of await owners()) {
    // Asked each time: someone may have signed in since this began.
    if (!isOwner(other)) await forget(other, unsentBefore).catch(() => {});
  }
}

/** No room left for a clock-in: every saved chat goes. Messages not sent stay. */
export async function dropChatCopies(): Promise<void> {
  for (const owner of await owners()) await clearCopy(chatDb(owner)).catch(() => {});
}

/**
 * Still no room for a clock-in once the saved chats are gone: photos and voice notes waiting to be
 * sent go too. Their words and their place stay, so the person is told and can send them again.
 */
export async function dropWaitingFiles(): Promise<void> {
  for (const owner of await owners()) {
    await chatDb(owner)
      .unsent.filter((row) => row.file !== undefined)
      .modify((row) => {
        delete row.file;
        row.lost = true;
      })
      .catch(() => {});
  }
}

async function clearCopy(db: ChatDb): Promise<void> {
  await db.transaction("rw", db.chats, db.meta, async () => {
    await db.chats.clear();
    await db.meta.clear();
  });
}

/** Someone not signed in here now: only messages they may come back for stay. */
async function forget(owner: ChatOwner, unsentBefore?: string): Promise<void> {
  const db = chatDb(owner);
  await clearCopy(db);
  if (unsentBefore) await db.unsent.where("at").below(unsentBefore).delete();
  if ((await db.unsent.count()) === 0) await deleteDb(owner);
}

/** A deleted database's connection can't be used again: the next use opens a new one. */
async function deleteDb(owner: ChatOwner): Promise<void> {
  const db = chatDb(owner);
  open.delete(db.name);
  await db.delete();
}

/** Chat is closed to this person: what they could read goes, what they wrote stays. */
export async function dropSavedChats(owner: ChatOwner): Promise<void> {
  if (await isThere(owner)) await clearCopy(chatDb(owner));
}

/**
 * Nobody is signed in on this phone: no copy stays on it, whoever's it is. `begunAt` is when the page
 * that says so was opened: someone who signed in since keeps theirs. Messages not sent all stay: the
 * same person may be about to sign in again.
 */
export async function dropEverySavedChat(begunAt = Date.now()): Promise<void> {
  const claim = lastClaim();
  if (!claim || claim.at <= begunAt) setOwner(null);
  await forgetOthers();
}

/** Signing out: the copy and every message still waiting. */
export async function deleteChatPhone(owner: ChatOwner): Promise<void> {
  if (isOwner(owner)) setOwner(null);
  await deleteDb(owner);
}

/**
 * The list as the server gave it at `answeredAt`. Chats no longer in it are deleted with their
 * messages.
 */
export async function saveChats(
  owner: ChatOwner,
  chats: readonly ChatSummary[],
  can: { canSend: boolean; canMakeGroups: boolean },
  answeredAt: number,
): Promise<void> {
  if (!isOwner(owner)) return;
  const db = chatDb(owner);
  await db.transaction("rw", db.chats, db.meta, async () => {
    const had = new Map((await db.chats.toArray()).map((row) => [row.id, row]));
    await db.chats.clear();
    await db.chats.bulkAdd(
      chats.slice(0, SAVED_CHATS).map((summary, place) => ({
        id: summary.id,
        place,
        summary,
        thread: had.get(summary.id)?.thread ?? null,
        threadSeq: had.get(summary.id)?.threadSeq ?? 0,
        staleAt: had.get(summary.id)?.staleAt ?? 0,
        tags: had.get(summary.id)?.tags ?? {},
      })),
    );
    await db.meta.put({ id: "copy", checkedAt: answeredAt, seenAt: answeredAt, ...can });
  });
}

/** One chat as it was just read, when it is among the newest. */
export async function saveThread(
  owner: ChatOwner,
  id: string,
  thread: SavedThread,
  tags: ThreadTags = {},
): Promise<void> {
  if (!isOwner(owner)) return;
  const messages = thread.messages.slice(-SAVED_MESSAGES);
  await chatDb(owner).chats.update(id, {
    thread: { chat: thread.chat, messages, checkedAt: thread.checkedAt },
    threadSeq: Math.max(thread.chat.lastSeq, messages.at(-1)?.seq ?? 0),
    tags,
  });
}

/** These chats, or every one, may have changed by now. Remembered until each is read again whole. */
export async function markStale(
  owner: ChatOwner,
  ids: ReadonlySet<string> | "all",
  now = Date.now(),
): Promise<void> {
  if (!isOwner(owner)) return;
  const rows = chatDb(owner).chats;
  if (ids === "all") await rows.toCollection().modify({ staleAt: now });
  else for (const id of ids) await rows.update(id, { staleAt: now });
}

/** A chat that is no longer theirs to read. */
export async function dropSavedChat(owner: ChatOwner, id: string): Promise<void> {
  if (!(await isThere(owner))) return;
  await chatDb(owner).chats.delete(id);
}

/** The whole list is these chats: any other is no longer theirs to read. */
export async function keepSavedChats(owner: ChatOwner, ids: readonly string[]): Promise<void> {
  if (!(await isThere(owner))) return;
  await chatDb(owner).chats.where("id").noneOf(ids).delete();
}

/** Chats whose saved messages are missing, behind the list, stale, or older than `staleMs`. */
export async function chatsToRead(
  owner: ChatOwner,
  staleMs: number,
  now = Date.now(),
): Promise<{ id: string; thread: SavedThread | null; tags: ThreadTags }[]> {
  const rows = await chatDb(owner).chats.orderBy("place").toArray();
  return rows
    .filter(
      (r) =>
        !r.thread ||
        r.thread.checkedAt < r.staleAt ||
        r.threadSeq < r.summary.lastSeq ||
        Math.abs(now - r.thread.checkedAt) > staleMs,
    )
    .map(({ id, thread, tags }) => ({ id, thread, tags }));
}

const pastItsTime = (checkedAt: number, now: number) =>
  now - checkedAt > SAVED_FOR_MS || checkedAt > now + CLOCK_SLACK_MS;

/**
 * Deletes what is past its time: the whole copy by the list's, and each chat's messages by their own,
 * since the list says nothing of an edit or a removal. Returns what is known of the copy left.
 */
async function expire(owner: ChatOwner, now: number): Promise<MetaRow | null> {
  if (!(await isThere(owner))) return null;
  const db = chatDb(owner);
  const meta = await db.meta.get("copy");
  if (!meta) return null;
  if (pastItsTime(meta.checkedAt, now) || now < meta.seenAt - CLOCK_SLACK_MS) {
    await clearCopy(db);
    return null;
  }
  await db.chats
    .filter((r) => r.thread !== null && pastItsTime(r.thread.checkedAt, now))
    .modify({ thread: null, threadSeq: 0, tags: {} });
  if (now > meta.seenAt) await db.meta.update("copy", { seenAt: now });
  return meta;
}

/** The app is looked at again: what is past its time goes. True while a copy is left. */
export async function stillSaved(owner: ChatOwner, now = Date.now()): Promise<boolean> {
  return isOwner(owner) && (await expire(owner, now)) !== null;
}

/** The copy, or null when there is none or its time is up (then it is deleted). */
export async function readSavedChats(
  owner: ChatOwner,
  now = Date.now(),
): Promise<SavedCopy | null> {
  const meta = await expire(owner, now);
  if (!meta) return null;
  const rows = await chatDb(owner).chats.orderBy("place").toArray();
  return {
    checkedAt: meta.checkedAt,
    canSend: meta.canSend,
    canMakeGroups: meta.canMakeGroups,
    chats: rows.map((r) => r.summary),
    threads: new Map(rows.flatMap((r) => (r.thread ? [[r.id, r.thread]] : []))),
  };
}

/** Resolves once the message is safely on the phone; throws when it can't be. */
export async function saveUnsent(owner: ChatOwner, row: UnsentRow): Promise<void> {
  if (!isOwner(owner)) throw new Error("Not this person's phone now.");
  const { unsent } = chatDb(owner);
  if (!row.file) return void (await unsent.put(row));
  const file = row.file;
  await chatDb(owner).transaction("rw", unsent, async () => {
    const others = (await unsent.toArray()).filter((r) => r.key !== row.key);
    const bytes = [file, ...others.map((r) => r.file)].reduce(
      (sum, f) => sum + (f?.blob.size ?? 0) + (f?.small?.size ?? 0),
      0,
    );
    if (bytes > WAITING_FILES_BYTES) throw new Error("Enough files wait on this phone.");
    await unsent.put(row);
  });
}

export async function dropUnsent(owner: ChatOwner, key: string): Promise<void> {
  // Nothing to delete for someone whose phone it no longer is: their messages wait for them.
  if (isOwner(owner)) await chatDb(owner).unsent.delete(key);
}

/** In the order they were written. */
export async function readUnsent(owner: ChatOwner): Promise<UnsentRow[]> {
  // Asked on every page of the worker app: most people have no database to open.
  if (!(await isThere(owner))) return [];
  return chatDb(owner).unsent.orderBy("at").toArray();
}
