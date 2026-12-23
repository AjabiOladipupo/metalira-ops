import "server-only";

import type { z } from "zod";

import { cleanFileName, type DocumentExt } from "@/lib/chat-files";
import type { ChatFileKind, ChatFileLinks, ChatFileSpace } from "@/lib/chat-types";
import { errorSummary } from "@/lib/observability/scrub";

import { chatError, ChatRefusal, type ChatContext } from "./context";
import { checkChatFile, checkSmallPhoto } from "./file-check";
import {
  dropFile,
  keepChecked,
  openAddresses,
  readUpload,
  uploadAddress,
  type StoredFile,
} from "./file-storage";
import type { fileIdSchema, finishFileSchema, openFilesSchema, startFileSchema } from "./schemas";

/**
 * Slice 14.4a: files in team chat (docs/PHASE_14.md). The database decides who may send and open one,
 * asked as the person each time; ./file-storage.ts then handles the bytes with the server's key. An
 * upload goes to a holding name; what people open is under another name, written by the server, so
 * nothing can be put in its place after the check.
 */

export type StartedFile =
  { state: "ready" } | { state: "uploaded" } | { state: "started"; url: string };

/** Records the file and gives the one address it is uploaded to, unless it is there already. */
export async function startFile(
  ctx: ChatContext,
  input: z.output<typeof startFileSchema>,
): Promise<StartedFile> {
  const { data, error } = await ctx.supabase.rpc("chat_file_start", {
    p_organisation_id: ctx.organisationId,
    p_conversation_id: input.conversationId,
    p_file_id: input.fileId,
    p_kind: input.kind,
    p_ext: input.ext,
    p_bytes: input.bytes,
    p_name:
      input.kind === "document"
        ? cleanFileName(input.name ?? "", input.ext as DocumentExt)
        : undefined,
  });
  if (error) throw chatError(error, "start the file");
  const { state, key } = data as { state: string; key: string };
  if (state === "ready") return { state: "ready" };
  const url = await uploadAddress(ctx.organisationId, key);
  return url ? { state: "started", url } : { state: "uploaded" };
}

type OwnFile = StoredFile & { state: "started" | "ready" | "sent" };

/** One's own file, asked for as the person: they may still send in its chat, or it refuses. */
async function ownFile(ctx: ChatContext, fileId: string): Promise<OwnFile> {
  const { data, error } = await ctx.supabase.rpc("chat_file_mine", {
    p_organisation_id: ctx.organisationId,
    p_file_id: fileId,
  });
  if (error) throw chatError(error, "read the file");
  const own = data as unknown as {
    kind: ChatFileKind;
    ext: string;
    key: string;
    state: OwnFile["state"];
  };
  return { organisationId: ctx.organisationId, userId: ctx.userId, fileId, ...own };
}

/** Reads what arrived, checks and cleans it, and keeps what it checked. Asked again, it is the same. */
export async function finishFile(
  ctx: ChatContext,
  input: z.output<typeof finishFileSchema>,
): Promise<{ ready: true }> {
  const own = await ownFile(ctx, input.fileId);
  if (own.state !== "started") return { ready: true };
  const bytes = await readUpload(own);
  if (!bytes) {
    // Another try finished it a moment ago, and emptied what it read.
    if ((await ownFile(ctx, input.fileId)).state !== "started") return { ready: true };
    throw new ChatRefusal("file_missing", "The file didn't arrive whole. Send it again.");
  }
  const checked =
    own.kind === "voice" && !input.durationMs
      ? { ok: false as const, message: "That recording can't be used. Record it again." }
      : checkChatFile(own.kind, own.ext, bytes);
  if (!checked.ok) {
    await dropFile(own).catch((error) =>
      // The daily job deletes it, and it opens for nobody meanwhile.
      console.error("chat.file_drop_failed:", errorSummary(error)),
    );
    throw new ChatRefusal("file_refused", checked.message);
  }
  const error = await keepChecked(own, {
    bytes: checked.bytes,
    width: checked.width,
    height: checked.height,
    small:
      own.kind === "photo" && input.small
        ? checkSmallPhoto(new Uint8Array(Buffer.from(input.small, "base64")))
        : null,
    durationMs: own.kind === "voice" ? input.durationMs! : null,
  });
  if (error) throw chatError(error, "keep the file");
  return { ready: true };
}

/** Given up before it was sent. One already in a message is removed with the message, not here. */
export async function cancelFile(
  ctx: ChatContext,
  input: z.output<typeof fileIdSchema>,
): Promise<{ cancelled: boolean }> {
  const own = await ownFile(ctx, input.fileId);
  if (own.state === "sent") return { cancelled: false };
  await dropFile(own);
  return { cancelled: true };
}

/**
 * Addresses for these files, or a photo's small one, for the ones the person may open now. A document
 * always downloads, under its own name, from Storage's own address: it never opens inside the app.
 */
export async function openFiles(
  ctx: ChatContext,
  input: z.output<typeof openFilesSchema>,
): Promise<ChatFileLinks> {
  const { data, error } = await ctx.supabase.rpc("chat_files_open", {
    p_organisation_id: ctx.organisationId,
    p_file_ids: input.fileIds,
  });
  if (error) throw chatError(error, "open the files");
  const found = data.filter((f) => !input.small || f.small);
  if (found.length === 0) return {};
  // The generated types say never null: only a document has a name.
  const urls = await openAddresses(
    ctx.organisationId,
    found.map((f) => ({ key: f.key, name: f.name as string | null })),
    input.small,
  );
  return Object.fromEntries(found.flatMap((f, i) => (urls[i] ? [[f.id, urls[i]]] : [])));
}

/** How much the company's chat files take, for its managers. */
export async function fileSpace(
  ctx: Pick<ChatContext, "supabase" | "organisationId">,
): Promise<ChatFileSpace> {
  const { data, error } = await ctx.supabase.rpc("chat_file_space", {
    p_organisation_id: ctx.organisationId,
  });
  if (error) throw chatError(error, "read the space");
  const row = data as { kept_bytes: number; most_bytes: number };
  return { keptBytes: row.kept_bytes, mostBytes: row.most_bytes };
}
