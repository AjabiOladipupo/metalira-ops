import { chatFileMime } from "@/lib/chat-files";
import type { ChatResult, SentMessage } from "@/lib/chat-types";

import { chatCall, NO_ANSWER, type ChatMe } from "./chat-client";
import type { SendCall } from "./chat-outbox";

/**
 * Slice 14.4a: sends a message, and its file first. The file goes straight to Storage, to an address
 * good for one file, because the app's own server takes 4.5 MB at most; the server then reads and checks
 * it, and only then is the message sent. Every step may be asked again with the same key: a file that
 * arrived isn't sent twice.
 */

/** Nothing has moved for this long: the network is gone, whatever the phone says. */
const STALLED_MS = 45_000;
/** The server reads all of it, up to 10 MB. */
const CHECK_MS = 60_000;

export type Uploaded = "there" | "refused" | "no_answer";

/** Puts the file at `url`. `there` also when an earlier try had put it there. */
export function uploadFile(
  url: string,
  blob: Blob,
  mime: string,
  onProgress: (part: number) => void,
  signal: AbortSignal | undefined,
): Promise<Uploaded> {
  return new Promise((resolve) => {
    // Not fetch: it can't say how much has gone.
    const request = new XMLHttpRequest();
    let timer: ReturnType<typeof setTimeout>;
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => request.abort(), STALLED_MS);
    };
    const end = (answer: Uploaded) => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", stop);
      resolve(answer);
    };
    const stop = () => request.abort();
    request.open("PUT", url);
    request.setRequestHeader("content-type", mime);
    request.upload.onprogress = (event) => {
      alive();
      if (event.lengthComputable) onProgress(event.loaded / event.total);
    };
    request.onload = () => {
      if (request.status >= 200 && request.status < 300) return end("there");
      let code = "";
      try {
        code = String(
          (JSON.parse(request.responseText) as { statusCode?: string }).statusCode ?? "",
        );
      } catch {
        // Not Storage's own answer.
      }
      if (code === "409") return end("there");
      end(code === "413" || code === "415" ? "refused" : "no_answer");
    };
    request.onerror = request.onabort = () => end("no_answer");
    if (signal?.aborted) return end("no_answer");
    signal?.addEventListener("abort", stop);
    alive();
    // Read out of the phone's store as it goes, with its type set by the header alone.
    request.send(blob);
  });
}

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).replace(/^[^,]*,/, ""));
    reader.onerror = () => reject(reader.error ?? new Error("unreadable"));
    reader.readAsDataURL(blob);
  });
}

/** Refusals that pass by themselves: the message waits and tries again, and says this if it gives up. */
const PASSING = new Set(["MLFI8", "MLFIA", "file_missing", "file_busy"]);
const refusal = (result: Extract<ChatResult<unknown>, { ok: false }>) =>
  PASSING.has(result.code) ? { ...result, code: NO_ANSWER } : result;

const nothing = { ok: false, code: NO_ANSWER, message: "" } as const;

export const sendCall =
  (base: string, me: ChatMe): SendCall =>
  async ({ conversationId, clientKey, body, urgent, file, onProgress, signal }) => {
    const words = { conversationId, clientKey, body, ...(urgent ? { urgent } : {}) };
    if (!file) return chatCall<SentMessage>(base, me, "send", words);
    const mime = chatFileMime(file.kind, file.ext);
    if (!mime)
      return { ok: false, code: "invalid", message: "That kind of file can't be sent in a chat." };
    const started = await chatCall<{ state: string; url?: string }>(base, me, "file-start", {
      conversationId,
      fileId: clientKey,
      kind: file.kind,
      ext: file.ext,
      ...(file.name === null ? {} : { name: file.name }),
      bytes: file.blob.size,
    });
    if (!started.ok) return refusal(started);
    if (started.data.url) {
      const uploaded = await uploadFile(
        started.data.url,
        file.blob,
        mime,
        (p) => onProgress?.(p),
        signal,
      );
      if (uploaded === "no_answer") return nothing;
      if (uploaded === "refused") {
        return {
          ok: false,
          code: "file_refused",
          message: "That file can't be sent. It is too large, or not what its name says.",
        };
      }
    }
    if (signal?.aborted) return nothing;
    if (started.data.state !== "ready") {
      onProgress?.(1);
      const small = file.small ? await toBase64(file.small).catch(() => undefined) : undefined;
      const checked: ChatResult<unknown> = await chatCall(
        base,
        me,
        "file-done",
        { fileId: clientKey, small, durationMs: file.durationMs ?? undefined },
        fetch,
        CHECK_MS,
      );
      if (!checked.ok) return refusal(checked);
    }
    if (signal?.aborted) return nothing;
    return chatCall<SentMessage>(base, me, "send", {
      ...words,
      withFile: true,
    });
  };
