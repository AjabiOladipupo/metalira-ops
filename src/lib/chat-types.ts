/**
 * Slice 14.1: team chat's shapes as the screens and the server pass them (docs/PHASE_14.md). Types
 * only, free of server imports: `src/server/chat/reads.ts` fills them.
 */

export type ChatKind = "direct" | "group" | "team" | "site" | "department" | "project";

export interface ChatState {
  canRead: boolean;
  canSend: boolean;
  canMakeGroups: boolean;
  /** The version of the notice they last read; null when never (slice 14.6). */
  noticeRead?: string | null;
  /** They were in a group within the last 7 days that they aren't in now. */
  leftGroup?: boolean;
  /** Why not, when they can't: off, paused, held, plan or read_only. */
  state: string;
}

export type ChatFileKind = "photo" | "document" | "voice";

/** Slice 14.4a: what a message says of the file it holds. The file itself is asked for apart. */
export interface ChatFile {
  id: string;
  kind: ChatFileKind;
  ext: string;
  /** A document's own name: other people's text. */
  name: string | null;
  bytes: number;
  /** The small picture's, for a photo; 0 when there is none. */
  smallBytes: number;
  width: number | null;
  height: number | null;
  durationMs: number | null;
}

/** Short-lived links to files, by file. One the asker may not open isn't in it. */
export type ChatFileLinks = Record<string, string>;

/** What a company's chats keep in files, and may keep. */
export interface ChatFileSpace {
  keptBytes: number;
  mostBytes: number;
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
  last: {
    senderId: string;
    senderName: string;
    body: string | null;
    removed: boolean;
    file?: ChatFile | null;
  } | null;
  /** This person muted it for themselves (slice 14.3). */
  muted?: boolean;
}

export type ChatReactionKind = "ok" | "done" | "thanks" | "funny" | "sorry";

/** Slice 14.4b: the message another one answers. Read from it each time, never kept with the answer. */
export type ChatQuote =
  | {
      state: "shown";
      seq: number;
      mine: boolean;
      name: string;
      body: string | null;
      file: ChatFile | null;
    }
  | { state: "removed"; seq: number }
  /** From before the reader joined, or no longer kept. */
  | { state: "earlier" };

/** Someone a message names, chosen from a list and still in the chat. */
export interface ChatMention {
  userId: string;
  name: string;
}

export interface ChatReaction {
  kind: ChatReactionKind;
  count: number;
  mine: boolean;
  /** The others, by name, at most 30. Null in a group too big to list its people. */
  names: string[] | null;
}

export interface ChatExtras {
  /** Slice 14.6: someone who looked at a report removed it, not the person who wrote it. */
  byCompany?: boolean;
  reply?: ChatQuote | null;
  mentions?: ChatMention[];
  everyone?: boolean;
  reactions?: ChatReaction[];
}

export interface ChatMessage extends ChatExtras {
  id: string;
  seq: number;
  senderId: string;
  senderName: string;
  mine: boolean;
  /** Null once removed, and for a file sent without words. Plain text, never HTML. */
  body: string | null;
  /** Missing in a copy a phone kept from before files (14.4a). */
  file?: ChatFile | null;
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
  /** In a group the app made (slice 14.3): someone in it reports to them, or they head it. */
  leads?: boolean;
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
  /**
   * Why this person can't send here: its two people may no longer message, nobody runs the group, or
   * only managers and supervisors write in it.
   */
  closed: "pair" | "no_manager" | "leaders" | null;
  /** The only manager in a group with other people: they add another before leaving. */
  lastManager: boolean;
  /** In a group of over 100, only those who write in it, and this person. */
  people: ChatMember[];
  /** Everyone in it. Not in a copy an older version kept on the phone. */
  peopleCount?: number;
  muted?: boolean;
  /** One to one (slice 14.6): this person blocked the other, and whether they may. */
  blocked?: boolean;
  canBlock?: boolean;
  /** Messages here that this person reported, and whether someone has looked. */
  myReports?: { messageId: string; closed: boolean }[];
}

export interface ChatPerson {
  userId: string;
  name: string;
  jobTitle: string | null;
  isManager: boolean;
}

/** Short-lived links to profile pictures, by login. Someone without one isn't in it. */
export type ChatFaces = Record<string, string>;

export interface SentMessage extends ChatExtras {
  id: string;
  seq: number;
  createdAt: string;
  /** True when this key was already sent: the message is the first one. */
  repeated: boolean;
  file?: ChatFile | null;
}

/** What the chat route sends: `same` when the asker already has the answer marked `have`. */
export type ChatReply<T> =
  | { ok: true; data: T; tag?: string }
  | { ok: true; same: true }
  | { ok: false; code: string; message: string };

export type ChatResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

/** A group this person was in lately, with who wrote among the last messages they could read. */
export interface LeftGroup {
  id: string;
  /** Null for one to one, listed after chat was switched off. */
  title: string | null;
  leftAt: string;
  /** `someone`: whether anyone in the company could look at a report about them. */
  writers: { userId: string; name: string; someone: boolean }[];
}

/** A report in the list: never the words. */
export interface ChatReportRow {
  id: string;
  aboutName: string;
  reason: string;
  kind: ChatKind;
  createdAt: string;
  closedAt: string | null;
  opened: boolean;
}

export interface ChatReport {
  id: string;
  aboutName: string;
  reporterName: string;
  reason: string;
  note: string | null;
  kind: ChatKind;
  createdAt: string;
  closedAt: string | null;
  canClose: boolean;
  messages: {
    id: string;
    /** Still in the chat, and not reported by this person. */
    canRemove: boolean;
    seq: number;
    /** Null for someone else's message whose words the reporter didn't add. */
    senderName: string | null;
    sentAt: string;
    body: string | null;
    versions: { body: string; at: string }[];
    removedAt: string | null;
    reported: boolean;
    file: ChatFile | null;
    /** Deleted before anyone reported it. */
    fileGone: boolean;
  }[];
  events: { actorName: string; action: string; note: string | null; at: string }[];
}
