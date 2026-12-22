import "server-only";

import { z } from "zod";

import { chatError, type ChatContext } from "./context";
import type {
  findPeopleSchema,
  listChatsSchema,
  openChatSchema,
  readMessagesSchema,
} from "./schemas";

/**
 * Slice 14.0: team chat's reads, each one database function that returns only chats the signed-in
 * person is in, a page at a time by key. Names only: no phone, no email.
 */

export type ChatKind = "direct" | "group" | "team" | "site" | "department" | "project";

export interface ChatState {
  canRead: boolean;
  canSend: boolean;
  canMakeGroups: boolean;
  /** Why not, when they can't: off, paused, held, plan or read_only. */
  state: string;
}

const stateSchema = z.object({
  can_read: z.boolean(),
  can_send: z.boolean(),
  can_make_groups: z.boolean(),
  state: z.string(),
});

/** What the person can do in team chat now. Never refuses for a switch. */
export async function loadChatState(ctx: ChatContext): Promise<ChatState> {
  const { data, error } = await ctx.supabase.rpc("chat_state", {
    p_organisation_id: ctx.organisationId,
  });
  if (error) throw chatError(error, "read the settings");
  const row = stateSchema.parse(data);
  return {
    canRead: row.can_read,
    canSend: row.can_send,
    canMakeGroups: row.can_make_groups,
    state: row.state,
  };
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

/** The person's chats, newest first. */
export async function listChats(
  ctx: ChatContext,
  input: z.output<typeof listChatsSchema>,
): Promise<ChatSummary[]> {
  const { data, error } = await ctx.supabase.rpc("chat_list", {
    p_organisation_id: ctx.organisationId,
    p_before_at: input.before?.activeAt,
    p_before_id: input.before?.conversationId,
    p_limit: input.limit,
  });
  if (error) throw chatError(error, "read the chats");
  return data.map((r) => ({
    id: r.conversation_id,
    kind: r.kind as ChatKind,
    title: r.title ?? "Chat",
    otherUserId: r.other_user_id,
    activeAt: r.active_at,
    lastSeq: r.last_seq,
    unread: r.unread,
    last: r.last_sender_id
      ? {
          senderId: r.last_sender_id,
          senderName: r.last_sender_name ?? "Someone who left",
          body: r.last_body,
          removed: r.last_removed,
        }
      : null,
  }));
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
}

/** A page of messages, oldest first: the newest, those before `beforeSeq`, or after `afterSeq`. */
export async function readMessages(
  ctx: ChatContext,
  input: z.output<typeof readMessagesSchema>,
): Promise<ChatMessage[]> {
  const { data, error } = await ctx.supabase.rpc("chat_messages_page", {
    p_organisation_id: ctx.organisationId,
    p_conversation_id: input.conversationId,
    p_before_seq: input.beforeSeq,
    p_after_seq: input.afterSeq,
    p_limit: input.limit,
  });
  if (error) throw chatError(error, "read the messages");
  return data.map((r) => ({
    id: r.id,
    seq: r.seq,
    senderId: r.sender_user_id,
    senderName: r.sender_name ?? "Someone who left",
    mine: r.mine,
    body: r.body,
    createdAt: r.created_at,
    editedAt: r.edited_at,
    removedAt: r.removed_at,
  }));
}

const conversationSchema = z
  .object({
    id: z.string(),
    kind: z.enum(["direct", "group", "team", "site", "department", "project"]),
    title: z.string().nullable(),
    last_seq: z.number(),
    from_seq: z.number(),
    can_send: z.boolean(),
    can_manage: z.boolean(),
    closed: z.enum(["pair", "no_manager"]).nullable(),
    last_manager: z.boolean(),
    people: z.array(
      z
        .object({
          user_id: z.string(),
          name: z.string(),
          job_title: z.string().nullable(),
          is_manager: z.boolean(),
          active: z.boolean(),
          read_seq: z.number(),
        })
        .transform((p) => ({
          userId: p.user_id,
          name: p.name,
          jobTitle: p.job_title,
          isManager: p.is_manager,
          /** False once they can no longer use team chat (they left, or it is off for them). */
          active: p.active,
          readSeq: p.read_seq,
        })),
    ),
  })
  .transform((c) => ({
    id: c.id,
    kind: c.kind,
    title: c.title,
    lastSeq: c.last_seq,
    /** The first message this person may read. */
    fromSeq: c.from_seq,
    canSend: c.can_send,
    canManage: c.can_manage,
    /** Why nobody can send here: its two people may no longer message, or nobody runs the group. */
    closed: c.closed,
    /** The only manager in a group with other people: they add another before leaving (MLCHH). */
    lastManager: c.last_manager,
    people: c.people,
  }));
export type ChatConversation = z.output<typeof conversationSchema>;

/** One chat: its people by name, how far each has read, and what the person can do in it. */
export async function openChat(
  ctx: ChatContext,
  input: z.output<typeof openChatSchema>,
): Promise<ChatConversation> {
  const { data, error } = await ctx.supabase.rpc("chat_conversation", {
    p_organisation_id: ctx.organisationId,
    p_conversation_id: input.conversationId,
  });
  if (error) throw chatError(error, "open the chat");
  return conversationSchema.parse(data);
}

export interface ChatPerson {
  userId: string;
  name: string;
  jobTitle: string | null;
  isManager: boolean;
}

/** People the person may message, by name. */
export async function findPeople(
  ctx: ChatContext,
  input: z.output<typeof findPeopleSchema>,
): Promise<ChatPerson[]> {
  const { data, error } = await ctx.supabase.rpc("chat_contacts", {
    p_organisation_id: ctx.organisationId,
    p_search: input.search,
    p_after_name: input.after?.name,
    p_after_user: input.after?.userId,
    p_limit: input.limit,
  });
  if (error) throw chatError(error, "find people");
  return data.map((r) => ({
    userId: r.user_id,
    name: r.name,
    jobTitle: r.job_title,
    isManager: r.is_manager,
  }));
}
