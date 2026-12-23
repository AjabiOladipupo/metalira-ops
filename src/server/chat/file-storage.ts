import "server-only";

import { randomUUID } from "node:crypto";

import { CHAT_FILES_BUCKET, chatFileMime } from "@/lib/chat-files";
import type { ChatFileKind } from "@/lib/chat-types";
import { errorSummary } from "@/lib/observability/scrub";
import { PHOTO_MIME, type PhotoExt } from "@/lib/profile-photos";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice 14.4a: the part of chat files done with the server's key, and nothing else is: addresses, bytes,
 * and four functions that only the server may call. It never reads a chat and never decides who may do
 * something: ./files.ts asks the database that first, as the person. Names come from there. Logs and
 * errors carry codes only: never a name, a path or an address.
 */

/** How long an address to open a file works. The page fetches it at once. */
const OPEN_SECONDS = 60;

const bucket = () => createAdminSupabase().storage.from(CHAT_FILES_BUCKET);

/** One file as the database knows it, for its uploader. */
export interface StoredFile {
  organisationId: string;
  userId: string;
  fileId: string;
  kind: ChatFileKind;
  ext: string;
  key: string;
  smallKey: string | null;
}

/** The names `private.chat_file_names` makes: where it is uploaded, then what people open. */
const names = (organisationId: string, key: string, smallKey: string | null) => ({
  holding: `${organisationId}/in/${key}`,
  file: `${organisationId}/${key}`,
  small: smallKey && `${organisationId}/${key}-${smallKey}`,
});
const namesOf = (file: StoredFile) => names(file.organisationId, file.key, file.smallKey);

/** The one address a file is uploaded to, or null when it is there already. */
export async function uploadAddress(organisationId: string, key: string): Promise<string | null> {
  const { holding } = names(organisationId, key, null);
  const signed = await bucket().createSignedUploadUrl(holding);
  if (signed.data) return signed.data.signedUrl;
  // Uploaded on an earlier try whose answer was lost: it only needs checking.
  if ((await bucket().exists(holding)).data) return null;
  throw new Error(`Team chat: could not sign an upload (${errorSummary(signed.error)})`);
}

/** What arrived; null when nothing did, or another try has already taken it. */
export async function readUpload(file: StoredFile): Promise<Uint8Array | null> {
  const { data } = await bucket().download(namesOf(file).holding);
  const bytes = data ? new Uint8Array(await data.arrayBuffer()) : null;
  return bytes && bytes.length > 0 ? bytes : null;
}

/** Emptied, not deleted: while something has the name, its upload address can't be used again. */
async function emptyHolding(file: StoredFile): Promise<void> {
  const { error } = await bucket().upload(namesOf(file).holding, new Uint8Array(0), {
    upsert: true,
    contentType: chatFileMime(file.kind, file.ext)!,
  });
  if (error) throw error;
}

export interface CheckedBytes {
  bytes: Uint8Array;
  width: number | null;
  height: number | null;
  small: { bytes: Uint8Array; ext: PhotoExt } | null;
  durationMs: number | null;
}

/**
 * Keeps what was checked, under the name people open, and says so. Returns a refusal's error. Two tries at
 * once write the same bytes under the one name; each has a name of its own for the small photo, which is
 * the sender's to choose each time, and the one that comes second deletes its own.
 */
export async function keepChecked(
  file: StoredFile,
  checked: CheckedBytes,
): Promise<{ code?: string } | null> {
  const at = names(file.organisationId, file.key, checked.small ? randomUUID() : null);
  const smallKey = at.small?.slice(-36);
  const put = async (name: string, body: Uint8Array, contentType: string) => {
    const { error } = await bucket().upload(name, body, {
      upsert: true,
      contentType,
      // No longer than its address: a removed file must not live on in a browser or a cache.
      cacheControl: String(OPEN_SECONDS),
    });
    if (error) throw new Error(`Team chat: could not store a file (${errorSummary(error)})`);
  };
  await Promise.all([
    put(at.file, checked.bytes, chatFileMime(file.kind, file.ext)!),
    checked.small && at.small
      ? put(at.small, checked.small.bytes, PHOTO_MIME[checked.small.ext])
      : null,
  ]);
  const { data: first, error } = await createAdminSupabase().rpc("chat_file_ready", {
    p_actor: file.userId,
    p_organisation_id: file.organisationId,
    p_file_id: file.fileId,
    p_bytes: checked.bytes.length,
    p_small_bytes: checked.small?.bytes.length ?? 0,
    p_small_key: smallKey,
    p_width: checked.width ?? undefined,
    p_height: checked.height ?? undefined,
    p_duration_ms: checked.durationMs ?? undefined,
  });
  if (at.small && (error || !first)) await bucket().remove([at.small]);
  if (error) return error;
  // Tried twice. Should both fail, what is left there is counted as kept until the hourly job clears it.
  await emptyHolding(file)
    .catch(() => emptyHolding(file))
    .catch((cause) => console.error("chat.file_empty_failed:", errorSummary(cause)));
  return null;
}

/**
 * Closed for good: its record says so first, and only then do its bytes go. False when a message took it a
 * moment before, or it was closed already. Bytes that couldn't be deleted now go with the hourly job.
 */
export async function dropFile(file: StoredFile): Promise<boolean> {
  const at = namesOf(file);
  const { data: dropped, error } = await createAdminSupabase().rpc("chat_file_dropped", {
    p_actor: file.userId,
    p_organisation_id: file.organisationId,
    p_file_id: file.fileId,
  });
  if (error) throw error;
  if (!dropped) return false;
  await emptyHolding(file);
  const removed = await bucket().remove([at.file, at.small].filter((name) => name !== null));
  if (removed.error) throw removed.error;
  return true;
}

/**
 * An address for each of these files, or of its small photo, good for a minute. Opened by itself it is
 * saved, never shown. The file's name isn't in it: addresses end up in logs.
 */
export async function openAddresses(
  organisationId: string,
  files: readonly { key: string; smallKey: string | null }[],
  small: boolean,
): Promise<(string | null)[]> {
  const paths = files.map((f) => {
    const at = names(organisationId, f.key, f.smallKey);
    return (small ? at.small : null) ?? at.file;
  });
  const signed = await bucket().createSignedUrls(paths, OPEN_SECONDS, { download: true });
  if (signed.error) {
    throw new Error(`Team chat: could not sign files (${errorSummary(signed.error)})`);
  }
  return files.map((_, i) => signed.data[i]?.signedUrl || null);
}

const PASS = 300;
/** Files, of at most three names each. */
const GROUP = 33;
const MAX_PASSES = 20;

/**
 * The hourly job: files begun 3 hours ago and not sent; those of messages removed 7 days ago; and the
 * empty objects left where files were uploaded. Counts only.
 */
export async function runChatFileSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("chat_files_to_sweep", { p_limit: PASS });
    if (error) throw new Error(`Could not list chat files to delete (${error.code})`);
    if (data.length === 0) break;
    let done = 0;
    for (const what of new Set(data.map((f) => f.what))) {
      const due = data.filter((f) => f.what === what);
      // About 100 names at a time, each group marked before the next: a stop half way loses nothing.
      for (let i = 0; i < due.length; i += GROUP) {
        const some = due.slice(i, i + GROUP);
        const removed = await bucket().remove(some.flatMap((f) => f.names));
        if (removed.error) throw new Error(`Could not delete chat files (${removed.error.name})`);
        const swept = await admin.rpc("chat_files_swept", {
          p_file_ids: some.map((f) => f.file_id),
          p_what: what,
        });
        if (swept.error) throw new Error(`Could not mark chat files deleted (${swept.error.code})`);
        // Those let go were marked before they were listed.
        done += what === "expire" ? some.length : swept.data;
      }
    }
    deleted += done;
    // Nothing moved on: the same ones would come again.
    if (done === 0 || data.length < PASS) break;
  }
  return { deleted };
}
