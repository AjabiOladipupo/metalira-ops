/**
 * Slice 14.1: team chat's shapes as the screens and the server pass them (docs/PHASE_14.md). Types
 * only, free of server imports: `src/server/chat/reads.ts` fills them.
 */

export type ChatKind = "direct" | "group" | "team" | "site" | "department" | "project";

export interface ChatState {
  canRead: boolean;
  canSend: boolean;
  canMakeGroups: boolean;
  /** Why not, when they can't: off, paused, held, plan or read_only. */
  state: string;
}

export interface ChatSummary {
  id: string;
  kind: ChatKind;
  title: string;
  otherUserId: string | null;
  activeAt: string;
  lastSeq: number;
  unread: number;
  /** The newest message the person may read. `body` is its first 140 characters, null once removed. */
  last: { senderId: string; senderName: string; body: string | null; removed: boolean } | null;
}

export interface ChatMessage {
  id: string;
  seq: number;
  senderId: string;
  senderName: string;
  mine: boolean;
  /** Null once removed. Plain text, never HTML. */
  body: string | null;
  createdAt: string;
  editedAt: string | null;
  removedAt: string | null;
  /** A manager sent it as urgent (slice 14.5). */
  urgent?: boolean;
}

export interface ChatMember {
  userId: string;
  name: string;
  jobTitle: string | null;
  isManager: boolean;
  /** False once they can no longer use team chat (they left, or it is off for them). */
  active: boolean;
  readSeq: number;
}

export interface ChatConversation {
  id: string;
  kind: ChatKind;
  title: string | null;
  lastSeq: number;
  /** The first message this person may read. */
  fromSeq: number;
  canSend: boolean;
  canManage: boolean;
  /** Why nobody can send here: its two people may no longer message, or nobody runs the group. */
  closed: "pair" | "no_manager" | null;
  /** The only manager in a group with other people: they add another before leaving. */
  lastManager: boolean;
  people: ChatMember[];
}

export interface ChatPerson {
  userId: string;
  name: string;
  jobTitle: string | null;
  isManager: boolean;
}

/** Short-lived links to profile pictures, by login. Someone without one isn't in it. */
export type ChatFaces = Record<string, string>;

export interface SentMessage {
  id: string;
  seq: number;
  createdAt: string;
  /** True when this key was already sent: the message is the first one. */
  repeated: boolean;
}

/** What the chat route sends: `same` when the asker already has the answer marked `have`. */
export type ChatReply<T> =
  | { ok: true; data: T; tag?: string }
  | { ok: true; same: true }
  | { ok: false; code: string; message: string };

export type ChatResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };
