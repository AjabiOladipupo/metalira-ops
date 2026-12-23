import "server-only";

import { after } from "next/server";
import { z } from "zod";

import type {
  ChatConversation,
  ChatFaces,
  ChatFileLinks,
  ChatFileSpace,
  ChatMessage,
  ChatPerson,
  ChatReport,
  ChatReportRow,
  ChatResult,
  ChatState,
  ChatSummary,
  LeftGroup,
  SentMessage,
} from "@/lib/chat-types";
import { readExtras } from "@/lib/chat-extras";
import { readChatFile } from "@/lib/chat-files";
import { errorSummary } from "@/lib/observability/scrub";

import { ChatRefusal, chatContext, chatError, type ChatContext } from "./context";
import { cancelFile, fileSpace, finishFile, openFiles, startFile, type StartedFile } from "./files";
import {
  findPeople,
  listChats,
  loadChatFaces,
  loadChatState,
  openChat,
  readMessages,
} from "./reads";
import { emailReport } from "./report-email";
import { listReports, openReport, openReportFiles } from "./reports";
import {
  actOnReportSchema,
  addPeopleSchema,
  blockSchema,
  chatFacesSchema,
  checkReportSchema,
  createGroupSchema,
  editMessageSchema,
  fileIdSchema,
  findPeopleSchema,
  finishFileSchema,
  leaveChatSchema,
  listChatsSchema,
  listReportsSchema,
  markChatReadSchema,
  muteChatSchema,
  openChatSchema,
  openReportSchema,
  reportFilesSchema,
  openFilesSchema,
  reactSchema,
  readMessagesSchema,
  readNoticeSchema,
  removeMessageSchema,
  removePersonSchema,
  reportLeftSchema,
  reportMessageSchema,
  sendFileSchema,
  sendMessageSchema,
  startDirectSchema,
  startFileSchema,
} from "./schemas";

/**
 * Slice 14.0: what a person does in team chat, for a manager login and a worker-app login alike (so
 * not `mutate()`, which serves managers only). Each checks the session with the Auth server, parses
 * its input with Zod and calls one database function as the person; the function decides who may do
 * what, counts the limits and writes the audit row. A message's words are never logged: errors
 * carry a code only.
 *
 * Slice 14.1: server-only functions, no longer Server Actions: the screens come in through one
 * route (./http.ts), which has already checked the person and passes them on as `me`.
 */

const FAILED = "That didn't work. Try again in a minute.";

async function run<S extends z.ZodType, T>(
  name: string,
  schema: S | null,
  input: unknown,
  me: ChatContext | undefined,
  work: (ctx: ChatContext, data: z.output<S>) => Promise<T>,
): Promise<ChatResult<T>> {
  try {
    const ctx = me ?? (await chatContext());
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

export async function chatStateAction(me?: ChatContext): Promise<ChatResult<ChatState>> {
  return run("state", null, null, me, loadChatState);
}

export async function listChatsAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatSummary[]>> {
  return run("list", listChatsSchema, input, me, listChats);
}

export async function openChatAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatConversation>> {
  return run("open", openChatSchema, input, me, openChat);
}

export async function readMessagesAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatMessage[]>> {
  return run("read_messages", readMessagesSchema, input, me, readMessages);
}

export async function findPeopleAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatPerson[]>> {
  return run("find_people", findPeopleSchema, input, me, findPeople);
}

export async function chatFacesAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatFaces>> {
  return run("faces", chatFacesSchema, input, me, loadChatFaces);
}

/** Opens the one direct chat with a person, starting it if there is none. */
export async function startDirectAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ id: string }>> {
  return run("start_direct", startDirectSchema, input, me, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_start_direct", {
      p_organisation_id: ctx.organisationId,
      p_user_id: data.userId,
    });
    if (error) throw chatError(error, "start the chat");
    return { id };
  });
}

export async function createGroupAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ id: string }>> {
  return run("create_group", createGroupSchema, input, me, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_create_group", {
      p_organisation_id: ctx.organisationId,
      p_title: data.name,
      p_user_ids: data.userIds,
    });
    if (error) throw chatError(error, "make the group");
    return { id };
  });
}

export async function addPeopleAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ added: number }>> {
  return run("add_people", addPeopleSchema, input, me, async (ctx, data) => {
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
  me?: ChatContext,
): Promise<ChatResult<{ removed: boolean }>> {
  return run("remove_person", removePersonSchema, input, me, (ctx, data) =>
    removeFrom(ctx, data.conversationId, data.userId),
  );
}

export async function leaveChatAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ removed: boolean }>> {
  return run("leave", leaveChatSchema, input, me, (ctx, data) =>
    removeFrom(ctx, data.conversationId, ctx.userId),
  );
}

/** Slice 14.4b: whom a message names, when it names anyone. */
const named = ({ mentions, everyone }: { mentions?: string[]; everyone?: boolean }) => ({
  ...(mentions?.length ? { p_mentions: mentions } : {}),
  ...(everyone ? { p_everyone: true } : {}),
});

/** Sends once per `clientKey`, however often it is called. */
export async function sendMessageAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<SentMessage>> {
  // Slice 14.4a: with a file, the words may be empty.
  const withFile = (input as { withFile?: unknown } | null)?.withFile === true;
  return run(
    "send",
    withFile ? sendFileSchema : sendMessageSchema,
    input,
    me,
    async (ctx, data) => {
      // Slice 14.5: the same send, marked urgent, for managers and within its own limit.
      const send = data.urgent ? "chat_send_urgent" : "chat_send";
      const { data: sent, error } = await ctx.supabase.rpc(send, {
        p_organisation_id: ctx.organisationId,
        p_conversation_id: data.conversationId,
        p_client_key: data.clientKey,
        p_body: data.body,
        p_with_file: withFile,
        ...(data.replyTo ? { p_reply_to: data.replyTo } : {}),
        ...named(data),
      });
      if (error) throw chatError(error, "send the message");
      const row = sent as {
        id: string;
        seq: number;
        created_at: string;
        repeated: boolean;
        file: unknown;
        extras?: unknown;
      };
      return {
        id: row.id,
        seq: row.seq,
        createdAt: row.created_at,
        repeated: row.repeated,
        file: readChatFile(row.file),
        ...readExtras(row.extras),
      };
    },
  );
}

/** Slice 14.4a: begins, or goes on with, one file of one message (./files.ts). */
export async function startFileAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<StartedFile>> {
  return run("file_start", startFileSchema, input, me, startFile);
}

export async function finishFileAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ ready: true }>> {
  return run("file_done", finishFileSchema, input, me, finishFile);
}

export async function cancelFileAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ cancelled: boolean }>> {
  return run("file_cancel", fileIdSchema, input, me, cancelFile);
}

export async function openFilesAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatFileLinks>> {
  return run("files", openFilesSchema, input, me, openFiles);
}

export async function fileSpaceAction(
  _input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatFileSpace>> {
  return run("file_space", null, null, me, fileSpace);
}

/** Within 15 minutes, one's own. */
export async function editMessageAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ changed: boolean }>> {
  return run("edit", editMessageSchema, input, me, async (ctx, data) => {
    const { data: changed, error } = await ctx.supabase.rpc("chat_edit_message", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
      p_body: data.body,
      ...named(data),
    });
    if (error) throw chatError(error, "edit the message");
    return { changed };
  });
}

/** Slice 14.4b: one of five, one a person for each message. Null takes it back. */
export async function reactAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ changed: boolean }>> {
  return run("react", reactSchema, input, me, async (ctx, data) => {
    const { data: changed, error } = await ctx.supabase.rpc("chat_react", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
      ...(data.kind ? { p_kind: data.kind } : {}),
    });
    if (error) throw chatError(error, "react to the message");
    return { changed };
  });
}

/** One's own, at any time. The words before are kept for a report (14.6), out of everyone's reach. */
export async function removeMessageAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ changed: boolean }>> {
  return run("remove_message", removeMessageSchema, input, me, async (ctx, data) => {
    const { data: changed, error } = await ctx.supabase.rpc("chat_remove_message", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
    });
    if (error) throw chatError(error, "remove the message");
    return { changed };
  });
}

export async function markReadAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ readSeq: number }>> {
  return run("mark_read", markChatReadSchema, input, me, async (ctx, data) => {
    const { data: readSeq, error } = await ctx.supabase.rpc("chat_mark_read", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_seq: data.seq,
    });
    if (error) throw chatError(error, "mark the chat read");
    return { readSeq };
  });
}

/** Slice 14.3: for oneself only. Its messages stop counting as unread in the menu; nobody is told. */
export async function muteChatAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ muted: boolean }>> {
  return run("mute", muteChatSchema, input, me, async (ctx, data) => {
    const { data: muted, error } = await ctx.supabase.rpc("chat_set_muted", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_muted: data.muted,
    });
    if (error) throw chatError(error, "mute the chat");
    return { muted };
  });
}

/** Slice 14.6: whether anyone in the company could look at a report of this message. Never who. */
export async function checkReportAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ someone: boolean }>> {
  return run("report_check", checkReportSchema, input, me, async (ctx, data) => {
    const { data: someone, error } = await ctx.supabase.rpc("chat_report_check", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
    });
    if (error) throw chatError(error, "check the report");
    return { someone };
  });
}

/** Reports someone's message. The people who handle reports are emailed after the answer has gone. */
export async function reportMessageAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ reported: true }>> {
  return run("report", reportMessageSchema, input, me, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_report", {
      p_organisation_id: ctx.organisationId,
      p_message_id: data.messageId,
      p_reason: data.reason,
      p_note: data.note || undefined,
      p_around: data.around,
    });
    if (error) throw chatError(error, "send the report");
    after(() => emailReport(id));
    return { reported: true };
  });
}

/** Groups the person was in within 7 days, to report someone in one. None of the words. */
export async function leftGroupsAction(
  _input: unknown,
  me?: ChatContext,
): Promise<ChatResult<LeftGroup[]>> {
  return run("left_groups", null, null, me, async (ctx) => {
    const { data, error } = await ctx.supabase.rpc("chat_left_groups", {
      p_organisation_id: ctx.organisationId,
    });
    if (error) throw chatError(error, "read the groups you left");
    return data.map((r) => ({
      id: r.conversation_id,
      // The generated types say never null: one to one has none.
      title: r.title as string | null,
      leftAt: r.left_at,
      writers: writersSchema.parse(r.writers).map((w) => ({
        userId: w.user_id,
        name: w.name,
        someone: w.someone,
      })),
    }));
  });
}
const writersSchema = z.array(
  z.object({ user_id: z.string(), name: z.string(), someone: z.boolean() }),
);

export async function reportLeftAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ reported: true }>> {
  return run("report_left", reportLeftSchema, input, me, async (ctx, data) => {
    const { data: id, error } = await ctx.supabase.rpc("chat_report_left", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_about: data.aboutUserId,
      p_reason: data.reason,
      p_note: data.note || undefined,
      p_around: data.around,
    });
    if (error) throw chatError(error, "send the report");
    after(() => emailReport(id));
    return { reported: true };
  });
}

/** One to one only. The other person is never told. */
export async function blockAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ blocked: boolean }>> {
  return run("block", blockSchema, input, me, async (ctx, data) => {
    const { data: blocked, error } = await ctx.supabase.rpc("chat_set_blocked", {
      p_organisation_id: ctx.organisationId,
      p_conversation_id: data.conversationId,
      p_blocked: data.blocked,
    });
    if (error) throw chatError(error, "change the block");
    return { blocked };
  });
}

/** Records that the person read this version of the notice. A reading, never consent. */
export async function readNoticeAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ read: true }>> {
  return run("read_notice", readNoticeSchema, input, me, async (ctx, data) => {
    const { error } = await ctx.supabase.rpc("chat_read_notice", {
      p_organisation_id: ctx.organisationId,
      p_version: data.version,
    });
    if (error) throw chatError(error, "record the notice");
    return { read: true };
  });
}

/** For owners, super admins and HR; the database leaves out any that is about them. */
export async function listReportsAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatReportRow[]>> {
  return run("reports", listReportsSchema, input, me, listReports);
}

/** Each opening is recorded, so nothing calls this but the person pressing Open. */
export async function openReportFilesAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatFileLinks>> {
  return run("report_files", reportFilesSchema, input, me, openReportFiles);
}

export async function openReportAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<ChatReport>> {
  return run("report_open", openReportSchema, input, me, openReport);
}

export async function actOnReportAction(
  input: unknown,
  me?: ChatContext,
): Promise<ChatResult<{ done: boolean }>> {
  return run("report_act", actOnReportSchema, input, me, async (ctx, data) => {
    const { data: done, error } = await ctx.supabase.rpc("chat_report_act", {
      p_organisation_id: ctx.organisationId,
      p_report_id: data.reportId,
      p_action: data.action,
      ...(data.action === "remove" ? { p_message_id: data.messageId } : { p_note: data.note }),
    });
    if (error) throw chatError(error, "act on the report");
    return { done };
  });
}
