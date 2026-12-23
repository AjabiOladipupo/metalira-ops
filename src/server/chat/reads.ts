import "server-only";

import { z } from "zod";

import type {
  ChatConversation,
  ChatFaces,
  ChatKind,
  ChatMessage,
  ChatPerson,
  ChatState,
  ChatSummary,
} from "@/lib/chat-types";

import { readExtras } from "@/lib/chat-extras";
import { readChatFile } from "@/lib/chat-files";
import { loadPeoplePhotos } from "@/server/people/profile-photos";

import { chatError, type ChatContext } from "./context";
import type {
  chatFacesSchema,
  findPeopleSchema,
  listChatsSchema,
  openChatSchema,
  readMessagesSchema,
} from "./schemas";

/**
 * Slice 14.0: team chat's reads, each one database function that returns only chats the signed-in
 * person is in, a page at a time by key. Names only: no phone, no email.
 */

const stateSchema = z.object({
  can_read: z.boolean(),
  can_send: z.boolean(),
  can_make_groups: z.boolean(),
  state: z.string(),
  // Slice 14.6. Not there between a deploy and its migration.
  notice_read: z.string().nullish(),
  left_group: z.boolean().default(false),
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
    noticeRead: row.notice_read ?? null,
    leftGroup: row.left_group,
  };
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
          file: readChatFile(r.last_file),
        }
      : null,
    muted: r.muted ?? false,
  }));
}

/** A page of messages, oldest first: the newest, those before `beforeSeq`, or after `afterSeq`. */
export async function readMessages(
  ctx: ChatContext,
  input: z.output<typeof readMessagesSchema>,
): Promise<ChatMessage[]> {
  const chat = { p_organisation_id: ctx.organisationId, p_conversation_id: input.conversationId };
  const between = { p_before_seq: input.beforeSeq, p_after_seq: input.afterSeq };
  const [{ data, error }, urgent] = await Promise.all([
    ctx.supabase.rpc("chat_messages_page", { ...chat, ...between, p_limit: input.limit }),
    // Slice 14.5. Which are urgent is a label: when it can't be read, the messages still show.
    ctx.supabase.rpc("chat_urgent_seqs", { ...chat, ...between }),
  ]);
  if (error) throw chatError(error, "read the messages");
  const urgentSeqs = new Set(urgent.data ?? []);
  return data.map((r) => ({
    id: r.id,
    seq: r.seq,
    senderId: r.sender_user_id,
    senderName: r.sender_name ?? "Someone who left",
    mine: r.mine,
    body: r.body,
    file: readChatFile(r.file),
    createdAt: r.created_at,
    editedAt: r.edited_at,
    removedAt: r.removed_at,
    ...(urgentSeqs.has(r.seq) ? { urgent: true } : {}),
    ...readExtras(r.extras),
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
    closed: z.enum(["pair", "no_manager", "leaders"]).nullable(),
    last_manager: z.boolean(),
    // Slice 14.3. Not there between a deploy and its migration.
    people_count: z.number().optional(),
    muted: z.boolean().default(false),
    // Slice 14.6.
    blocked: z.boolean().default(false),
    can_block: z.boolean().default(false),
    my_reports: z.array(z.object({ message_id: z.string(), closed: z.boolean() })).default([]),
    people: z.array(
      z
        .object({
          user_id: z.string(),
          name: z.string(),
          job_title: z.string().nullable(),
          is_manager: z.boolean(),
          leads: z.boolean().default(false),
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
    peopleCount: c.people_count ?? c.people.length,
    muted: c.muted,
    blocked: c.blocked,
    canBlock: c.can_block,
    myReports: c.my_reports.map((r) => ({ messageId: r.message_id, closed: r.closed })),
  }));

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

/**
 * Profile pictures of these people, as the reader may see them (docs/PROFILE_PICTURES.md): a
 * manager who reads the person on other screens. Anyone else gets none, and the initials stay.
 */
export async function loadChatFaces(
  ctx: ChatContext,
  input: z.output<typeof chatFacesSchema>,
): Promise<ChatFaces> {
  const { data, error } = await ctx.supabase
    .from("memberships")
    .select("id, user_id")
    .eq("organisation_id", ctx.organisationId)
    .in("user_id", input.userIds);
  if (error) throw chatError(error, "read the pictures");
  const { members } = await loadPeoplePhotos(ctx.supabase, ctx.organisationId, {
    membershipIds: data.map((m) => m.id),
  });
  return Object.fromEntries(
    data.flatMap((m) => {
      const link = members.get(m.id);
      return link ? [[m.user_id, link]] : [];
    }),
  );
}
