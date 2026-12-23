import "server-only";

import type { z } from "zod";

import { cleanFileName, type DocumentExt } from "@/lib/chat-files";
import type { ChatFileKind, ChatFileLinks, ChatFileSpace } from "@/lib/chat-types";
import { errorSummary } from "@/lib/observability/scrub";

import { chatError, ChatRefusal, type ChatContext } from "./context";
import { checkInThread, type Checked } from "./file-check-thread";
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

type OwnFile = StoredFile & {
  state: "started" | "ready" | "sent";
  /** What its sender said it would be. */
  bytes: number;
};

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
    bytes: number;
    small_key: string | null;
    state: OwnFile["state"];
  };
  const { small_key: smallKey, ...rest } = own;
  return {
    organisationId: ctx.organisationId,
    userId: ctx.userId,
    fileId,
    smallKey,
    ...rest,
  };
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
  const { checked, small } = await check(own, bytes, input);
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
    small,
    durationMs: own.kind === "voice" ? input.durationMs! : null,
  });
  if (error) throw chatError(error, "keep the file");
  return { ready: true };
}

const refused = (message: string) => ({ checked: { ok: false as const, message }, small: null });

async function check(
  own: OwnFile,
  bytes: Uint8Array,
  input: z.output<typeof finishFileSchema>,
): Promise<Checked> {
  if (own.kind === "voice" && !input.durationMs) {
    return refused("That recording can't be used. Record it again.");
  }
  // The room for it was found by what its sender said.
  if (bytes.length > own.bytes)
    return refused("That file isn't the one that was chosen. Choose it again.");
  const small =
    own.kind === "photo" && input.small ? new Uint8Array(Buffer.from(input.small, "base64")) : null;
  const result = await checkInThread(own.kind, own.ext, bytes, small);
  if (!result)
    throw new ChatRefusal("file_busy", "Many files are being checked. Try again in a minute.");
  return result;
}

/** Given up before it was sent. One already in a message is removed with the message, not here. */
export async function cancelFile(
  ctx: ChatContext,
  input: z.output<typeof fileIdSchema>,
): Promise<{ cancelled: boolean }> {
  const own = await ownFile(ctx, input.fileId);
  if (own.state === "sent") return { cancelled: false };
  return { cancelled: await dropFile(own) };
}

/**
 * Addresses for these files, or a photo's small one, for the ones the person may open now. A document
 * is saved by the page under its own name: it never opens inside the app.
 */
export async function openFiles(
  ctx: ChatContext,
  input: z.output<typeof openFilesSchema>,
): Promise<ChatFileLinks> {
  const { data, error } = await ctx.supabase.rpc("chat_files_open", {
    p_organisation_id: ctx.organisationId,
    p_file_ids: input.fileIds,
    // What is opened is counted by its size (slice 14.7).
    ...(input.small ? { p_small: true } : {}),
  });
  if (error) throw chatError(error, "open the files");
  return fileLinks(ctx, data, input.small);
}

/** An address for each, or for its small photo. */
export async function fileLinks(
  ctx: ChatContext,
  data: readonly { id: string; key: string; small_key: string | null }[],
  small: boolean,
): Promise<ChatFileLinks> {
  const found = data.filter((f) => !small || f.small_key);
  if (found.length === 0) return {};
  // The generated types say never null: only a photo has a small one.
  const urls = await openAddresses(
    ctx.organisationId,
    found.map((f) => ({ key: f.key, smallKey: f.small_key as string | null })),
    small,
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
