"use server";

import type { z } from "zod";

import { errorSummary } from "@/lib/observability/scrub";

import { ChatRefusal, chatContext, chatError, type ChatContext } from "./context";
import {
  findPeople,
  listChats,
  loadChatState,
  openChat,
  readMessages,
  type ChatConversation,
  type ChatMessage,
  type ChatPerson,
  type ChatState,
  type ChatSummary,
} from "./reads";
import {
  addPeopleSchema,
  createGroupSchema,
  editMessageSchema,
  findPeopleSchema,
  leaveChatSchema,
  listChatsSchema,
  markChatReadSchema,
  openChatSchema,
  readMessagesSchema,
  removeMessageSchema,
  removePersonSchema,
  sendMessageSchema,
  startDirectSchema,
} from "./schemas";

/**
 * Slice 14.0: team chat's Server Actions, for a manager login and a worker-app login alike (so not
 * `mutate()`, which serves managers only). Each checks the session with the Auth server, parses its
 * input with Zod and calls one database function as the person; the function decides who may do
 * what, counts the limits and writes the audit row. A message's words are never logged: errors
 * carry a code only.
 */

export type ChatResult<T> = { ok: true; data: T } | { ok: false; code: string; message: string };

const FAILED = "That didn't work. Try again in a minute.";

async function run<S extends z.ZodType, T>(
  name: string,
  schema: S | null,
  input: unknown,
  work: (ctx: ChatContext, data: z.output<S>) => Promise<T>,
): Promise<ChatResult<T>> {
  try {
    const ctx = await chatContext();
    if (!ctx) return { ok: false, code: "signed_out", message: "Sign in again to use team chat." };
    let data = undefined as z.output<S>;
    if (schema) {
      const parsed = schema.safeParse(input);
      if (!parsed.success) {
        return { ok: false, code: "invalid", message: parsed.error.issues[0]?.message ?? FAILED };
      }
      data = parsed.data;
    }
    return { ok: true, data: await work(ctx, data) };
  } catch (error) {
    if (error instanceof ChatRefusal)
      return { ok: false, code: error.code, message: error.message };
    console.error(`chat.${name}_failed:`, errorSummary(error));
    return { ok: false, code: "failed", message: FAILED };
  }
}

export async function chatStateAction(): Promise<ChatResult<ChatState>> {
  return run("state", null, null, loadChatState);
}

export async function listChatsAction(input: unknown): Promise<ChatResult<ChatSummary[]>> {
  return run("list", listChatsSchema, input, listChats);
}

export async function openChatAction(input: unknown): Promise<ChatResult<ChatConversation>> {
  return run("open", openChatSchema, input, openChat);
}

export async function readMessagesAction(input: unknown): Promise<ChatResult<ChatMessage[]>> {
  return run("read_messages", readMessagesSchema, input, readMessages);
}

export async function findPeopleAction(input: unknown): Promise<ChatResult<ChatPerson[]>> {
  return run("find_people", findPeopleSchema, input, findPeople);
}

/** Opens the one direct chat with a person, starting it if there is none. */
export async function startDirectAction(input: unknown): Promise<ChatResult<{ id: string }>> {
  return run("start_direct", startDirectSchema, input, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_start_direct", {
      p_organisation_id: ctx.organisationId,
      p_user_id: data.userId,
    });
    if (error) throw chatError(error, "start the chat");
    return { id };
  });
}

export async function createGroupAction(input: unknown): Promise<ChatResult<{ id: string }>> {
  return run("create_group", createGroupSchema, input, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_create_group", {
      p_organisation_id: ctx.organisationId,
      p_title: data.name,
      p_user_ids: data.userIds,
    });
    if (error) throw chatError(error, "make the group");
    return { id };
  });
}

export async function addPeopleAction(input: unknown): Promise<ChatResult<{ added: number }>> {
  return run("add_people", addPeopleSchema, input, async (ctx, data) => {
    const { data: added, error } = await ctx.supabase.rpc("chat_add_members", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_user_ids: data.userIds,
    });
    if (error) throw chatError(error, "add people");
    return { added };
  });
}

async function removeFrom(ctx: ChatContext, conversationId: string, userId: string) {
  const { data, error } = await ctx.supabase.rpc("chat_remove_member", {
    p_organisation_id: ctx.organisationId,
    p_conversation_id: conversationId,
    p_user_id: userId,
  });
  if (error) throw chatError(error, "take someone out");
  return { removed: data };
}

export async function removePersonAction(
  input: unknown,
): Promise<ChatResult<{ removed: boolean }>> {
  return run("remove_person", removePersonSchema, input, (ctx, data) =>
    removeFrom(ctx, data.conversationId, data.userId),
  );
}

export async function leaveChatAction(input: unknown): Promise<ChatResult<{ removed: boolean }>> {
  return run("leave", leaveChatSchema, input, (ctx, data) =>
    removeFrom(ctx, data.conversationId, ctx.userId),
  );
}

export interface SentMessage {
  id: string;
  seq: number;
  createdAt: string;
  /** True when this key was already sent: the message is the first one. */
  repeated: boolean;
}

/** Sends once per `clientKey`, however often it is called. */
export async function sendMessageAction(input: unknown): Promise<ChatResult<SentMessage>> {
  return run("send", sendMessageSchema, input, async (ctx, data) => {
    const { data: sent, error } = await ctx.supabase.rpc("chat_send", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_client_key: data.clientKey,
      p_body: data.body,
    });
    if (error) throw chatError(error, "send the message");
    const row = sent as { id: string; seq: number; created_at: string; repeated: boolean };
    return { id: row.id, seq: row.seq, createdAt: row.created_at, repeated: row.repeated };
  });
}

/** Within 15 minutes, one's own. */
export async function editMessageAction(input: unknown): Promise<ChatResult<{ changed: boolean }>> {
  return run("edit", editMessageSchema, input, async (ctx, data) => {
    const { data: changed, error } = await ctx.supabase.rpc("chat_edit_message", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
      p_body: data.body,
    });
    if (error) throw chatError(error, "edit the message");
    return { changed };
  });
}

/** One's own, at any time. The words before are kept for a report (14.6), out of everyone's reach. */
export async function removeMessageAction(
  input: unknown,
): Promise<ChatResult<{ changed: boolean }>> {
  return run("remove_message", removeMessageSchema, input, async (ctx, data) => {
    const { data: changed, error } = await ctx.supabase.rpc("chat_remove_message", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
    });
    if (error) throw chatError(error, "remove the message");
    return { changed };
  });
}

export async function markReadAction(input: unknown): Promise<ChatResult<{ readSeq: number }>> {
  return run("mark_read", markChatReadSchema, input, async (ctx, data) => {
    const { data: readSeq, error } = await ctx.supabase.rpc("chat_mark_read", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_seq: data.seq,
    });
    if (error) throw chatError(error, "mark the chat read");
    return { readSeq };
  });
}
