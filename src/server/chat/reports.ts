import "server-only";

import { z } from "zod";

import { readChatFile } from "@/lib/chat-files";
import type { ChatFileLinks, ChatKind, ChatReport, ChatReportRow } from "@/lib/chat-types";

import { chatError, type ChatContext } from "./context";
import { fileLinks } from "./files";
import type { listReportsSchema, openReportSchema, reportFilesSchema } from "./schemas";

/**
 * Slice 14.6: chat reports, for owners, super admins and HR (docs/PHASE_14.md "14.6"). Each read is one
 * database function as the signed-in person, which leaves out any report that is about them. Nothing
 * here is logged: a report holds people's words.
 */

export async function listReports(
  ctx: ChatContext,
  input: z.output<typeof listReportsSchema>,
): Promise<ChatReportRow[]> {
  const { data, error } = await ctx.supabase.rpc("chat_reports_list", {
    p_organisation_id: ctx.organisationId,
    p_closed: input.closed,
  });
  if (error) throw chatError(error, "read the reports");
  return data.map((r) => ({
    id: r.id,
    aboutName: r.about_name ?? "Someone who left",
    reason: r.reason,
    kind: r.chat_kind as ChatKind,
    createdAt: r.created_at,
    closedAt: r.closed_at,
    opened: r.opened,
  }));
}

const reportSchema = z
  .object({
    id: z.string(),
    about_name: z.string().nullable(),
    reporter_name: z.string().nullable(),
    reason: z.string(),
    note: z.string().nullable(),
    chat_kind: z.string(),
    created_at: z.string(),
    closed_at: z.string().nullable(),
    can_close: z.boolean(),
    messages: z.array(
      z.object({
        seq: z.number(),
        sender_name: z.string().nullable(),
        sent_at: z.string(),
        body: z.string().nullable(),
        versions: z.array(z.object({ body: z.string(), at: z.string() })),
        removed_at: z.string().nullable(),
        reported: z.boolean(),
        id: z.string(),
        can_remove: z.boolean(),
        file: z.unknown(),
        file_gone: z.boolean(),
      }),
    ),
    events: z.array(
      z.object({
        actor_name: z.string().nullable(),
        action: z.string(),
        note: z.string().nullable(),
        at: z.string(),
      }),
    ),
  })
  .transform((r): ChatReport => ({
    id: r.id,
    aboutName: r.about_name ?? "Someone who left",
    reporterName: r.reporter_name ?? "Someone who left",
    reason: r.reason,
    note: r.note,
    kind: r.chat_kind as ChatKind,
    createdAt: r.created_at,
    closedAt: r.closed_at,
    canClose: r.can_close,
    messages: r.messages.map((m) => ({
      id: m.id,
      canRemove: m.can_remove,
      seq: m.seq,
      senderName: m.sender_name,
      sentAt: m.sent_at,
      body: m.body,
      versions: m.versions,
      removedAt: m.removed_at,
      reported: m.reported,
      file: readChatFile(m.file),
      fileGone: m.file_gone,
    })),
    events: r.events.map((e) => ({
      actorName: e.actor_name ?? "Someone who left",
      action: e.action,
      note: e.note,
      at: e.at,
    })),
  }));

/** The whole report. The database records that this person opened it. */
export async function openReport(
  ctx: ChatContext,
  input: z.output<typeof openReportSchema>,
): Promise<ChatReport> {
  const { data, error } = await ctx.supabase.rpc("chat_report_open", {
    p_organisation_id: ctx.organisationId,
    p_report_id: input.reportId,
  });
  if (error) throw chatError(error, "open the report");
  return reportSchema.parse(data);
}

/** Addresses for files in a report, as `openFiles` gives for those in a chat. */
export async function openReportFiles(
  ctx: ChatContext,
  input: z.output<typeof reportFilesSchema>,
): Promise<ChatFileLinks> {
  const { data, error } = await ctx.supabase.rpc("chat_report_files", {
    p_organisation_id: ctx.organisationId,
    p_report_id: input.reportId,
    p_file_ids: input.fileIds,
  });
  if (error) throw chatError(error, "open the files");
  return fileLinks(ctx, data, input.small);
}
