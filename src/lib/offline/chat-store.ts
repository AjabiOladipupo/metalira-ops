import Dexie, { type EntityTable } from "dexie";

import type { ChatConversation, ChatMessage, ChatSummary } from "../chat-types";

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
/** The copy is readable this long after the server last said the person may read chat. */
export const SAVED_FOR_MS = 3 * DAY_MS;
/** A message this old isn't sent by itself any more: the person sends or deletes it. */
export const UNSENT_FOR_MS = 7 * DAY_MS;
/** And one whose writer never came back is deleted. */
export const UNSENT_KEPT_MS = 14 * DAY_MS;
/** A clock put back by more than this ends the copy: its age can't be told any more. */
const CLOCK_SLACK_MS = 10 * 60_000;

export interface SavedThread {
  chat: ChatConversation;
  messages: ChatMessage[];
}

interface ChatRow {
  id: string;
  /** Place in the list, newest first. */
  place: number;
  summary: ChatSummary;
  thread: SavedThread | null;
  /** The chat's newest message when the thread was read, and when that was. */
  threadSeq: number;
  threadAt: number;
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
  try {
    const value = JSON.parse(localStorage.getItem(OWNER_KEY) ?? "null") as Partial<ChatOwner>;
    return value && valid(value)
      ? { organisationId: value.organisationId, userId: value.userId }
      : null;
  } catch {
    return null;
  }
}

function setOwner(owner: ChatOwner | null) {
  try {
    if (owner) localStorage.setItem(OWNER_KEY, JSON.stringify(owner));
    else localStorage.removeItem(OWNER_KEY);
  } catch {
    // Storage blocked: nothing is kept on the phone.
  }
}

const isOwner = (owner: ChatOwner) => sameChatOwner(chatPhoneOwner(), owner);

/** This person is signed in here now (ids from the verified session). */
export async function claimChatPhone(owner: ChatOwner, now = Date.now()): Promise<void> {
  setOwner(owner);
  await forgetOthers(owner, now);
}

async function owners(): Promise<ChatOwner[]> {
  try {
    return (await Dexie.getDatabaseNames()).map(ownerOf).filter((o) => o !== null);
  } catch {
    return [];
  }
}

/** Everyone else's copy goes, and their messages once too old to wait for them. */
async function forgetOthers(owner: ChatOwner | null, now: number): Promise<void> {
  for (const other of await owners()) {
    if (owner && sameChatOwner(other, owner)) continue;
    await forget(other, now).catch(() => {});
  }
}

async function clearCopy(db: ChatDb): Promise<void> {
  await db.transaction("rw", db.chats, db.meta, async () => {
    await db.chats.clear();
    await db.meta.clear();
  });
}

/** Someone not signed in here now: only messages they may come back for stay. */
async function forget(owner: ChatOwner, now: number): Promise<void> {
  const db = chatDb(owner);
  await clearCopy(db);
  await db.unsent.where("at").below(new Date(now - UNSENT_KEPT_MS).toISOString()).delete();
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
  if (await Dexie.exists(dbName(owner))) await clearCopy(chatDb(owner));
}

/** Nobody is signed in on this phone: no copy stays on it, whoever's it is. */
export async function dropEverySavedChat(now = Date.now()): Promise<void> {
  setOwner(null);
  await forgetOthers(null, now);
}

/** Signing out: the copy and every message still waiting. */
export async function deleteChatPhone(owner: ChatOwner): Promise<void> {
  if (isOwner(owner)) setOwner(null);
  await deleteDb(owner);
}

/** The list as the server just gave it. Chats no longer in it are deleted with their messages. */
export async function saveChats(
  owner: ChatOwner,
  chats: readonly ChatSummary[],
  can: { canSend: boolean; canMakeGroups: boolean },
  now = Date.now(),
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
        threadAt: had.get(summary.id)?.threadAt ?? 0,
      })),
    );
    await db.meta.put({ id: "copy", checkedAt: now, seenAt: now, ...can });
  });
}

/** One chat as it was just read, when it is among the newest. */
export async function saveThread(
  owner: ChatOwner,
  id: string,
  thread: SavedThread,
  now = Date.now(),
): Promise<void> {
  if (!isOwner(owner)) return;
  const messages = thread.messages.slice(-SAVED_MESSAGES);
  await chatDb(owner).chats.update(id, {
    thread: { chat: thread.chat, messages },
    threadSeq: Math.max(thread.chat.lastSeq, messages.at(-1)?.seq ?? 0),
    threadAt: now,
  });
}

/** A chat that is no longer theirs to read. */
export async function dropSavedChat(owner: ChatOwner, id: string): Promise<void> {
  if (!(await Dexie.exists(dbName(owner)))) return;
  await chatDb(owner).chats.delete(id);
}

/** Chats whose saved messages are missing, behind the list, changed, or older than `staleMs`. */
export async function chatsToRead(
  owner: ChatOwner,
  changed: ReadonlySet<string>,
  staleMs: number,
  now = Date.now(),
): Promise<string[]> {
  const rows = await chatDb(owner).chats.orderBy("place").toArray();
  return rows
    .filter(
      (r) =>
        !r.thread ||
        changed.has(r.id) ||
        r.threadSeq < r.summary.lastSeq ||
        Math.abs(now - r.threadAt) > staleMs,
    )
    .map((r) => r.id);
}

/** The copy, or null when there is none or its time is up (then it is deleted). */
export async function readSavedChats(
  owner: ChatOwner,
  now = Date.now(),
): Promise<SavedCopy | null> {
  if (!(await Dexie.exists(dbName(owner)))) return null;
  const db = chatDb(owner);
  const meta = await db.meta.get("copy");
  if (!meta) return null;
  if (now - meta.checkedAt > SAVED_FOR_MS || now < meta.seenAt - CLOCK_SLACK_MS) {
    await clearCopy(db);
    return null;
  }
  if (now > meta.seenAt) await db.meta.update("copy", { seenAt: now });
  const rows = await db.chats.orderBy("place").toArray();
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
  await chatDb(owner).unsent.put(row);
}

export async function dropUnsent(owner: ChatOwner, key: string): Promise<void> {
  // Nothing to delete for someone whose phone it no longer is: their messages wait for them.
  if (isOwner(owner)) await chatDb(owner).unsent.delete(key);
}

/** In the order they were written. */
export async function readUnsent(owner: ChatOwner): Promise<UnsentRow[]> {
  // Asked on every page of the worker app: most people have no database to open.
  if (!(await Dexie.exists(dbName(owner)))) return [];
  return chatDb(owner).unsent.orderBy("at").toArray();
}
