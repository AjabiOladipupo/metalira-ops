import { CHAT_LIMITS } from "./chat";
import type { ChatFile, ChatFileKind } from "./chat-types";
import { formatFileSize } from "./contract-documents";

/**
 * Slice 14.4a: photos, documents and voice notes in team chat (docs/PHASE_14.md): what may be sent,
 * how it is named and what a message says of it. Pure and free of server imports: the browser
 * checks first to save a wasted upload, and the server decides from the file's own bytes
 * (src/server/chat/file-check.ts).
 */

export const CHAT_FILES_BUCKET = "chat-files";

/** What each kind may be, as `private.chat_file_mime` says it (tests/rls/chat-files.test.ts). */
export const CHAT_FILE_TYPES = {
  photo: { jpg: "image/jpeg", png: "image/png", webp: "image/webp" },
  document: {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
    pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
    csv: "text/csv",
    txt: "text/plain",
  },
  voice: { m4a: "audio/mp4", webm: "audio/webm" },
} as const satisfies Record<ChatFileKind, Record<string, string>>;

export type DocumentExt = keyof (typeof CHAT_FILE_TYPES)["document"];
export type PhotoExt = keyof (typeof CHAT_FILE_TYPES)["photo"];
export type VoiceExt = keyof (typeof CHAT_FILE_TYPES)["voice"];

export function chatFileMime(kind: ChatFileKind, ext: string): string | null {
  const types: Record<string, string> = CHAT_FILE_TYPES[kind];
  return Object.hasOwn(types, ext) ? types[ext]! : null;
}

/** A phone hands over its own format as JPEG for this; what can't be drawn is refused in words. */
export const PHOTO_ACCEPT = "image/*";
export const DOCUMENT_ACCEPT = Object.entries(CHAT_FILE_TYPES.document)
  .flatMap(([ext, mime]) => [`.${ext}`, mime])
  .join(",");

/** Photos chosen at one time, each its own message. */
export const PHOTOS_AT_ONCE = 5;
/** The sides of a sent photo and of its small one, in pixels. */
export const PHOTO_SIDE = 1600;
export const SMALL_PHOTO_SIDE = 320;
/** What the browser makes a photo smaller than. */
export const PHOTO_BYTES = 600 * 1024;
export const SMALL_PHOTO_BYTES = 30 * 1024;
/** More pixels than this isn't a photo anyone's phone should be asked to draw. */
export const MOST_PIXELS = 50_000_000;

/** With no network, a photo or voice note this small waits on the phone; and this much in all. */
export const WAITING_FILE_BYTES = 1.5 * 1024 * 1024;
export const WAITING_FILES_BYTES = 10 * 1024 * 1024;

const MAX_NAME = 120;
const OLD_OFFICE: Record<string, string> = { doc: "docx", xls: "xlsx", ppt: "pptx" };

/** The last extension of a name, in small letters, or "". */
export function nameExt(name: string): string {
  return /\.([A-Za-z0-9]{1,8})$/.exec(name.trim())?.[1]?.toLowerCase() ?? "";
}

export type ChosenDocument =
  { ok: true; ext: DocumentExt; name: string } | { ok: false; message: string };

/** A document as it was chosen, by its name and size only. */
export function checkChosenDocument(file: { name: string; size: number }): ChosenDocument {
  const ext = nameExt(file.name);
  const newer = OLD_OFFICE[ext];
  if (newer) {
    return {
      ok: false,
      message: `That is an old kind of Office file (.${ext}). Open it, save it as .${newer}, and send that.`,
    };
  }
  if (!Object.hasOwn(CHAT_FILE_TYPES.document, ext)) {
    return {
      ok: false,
      message: "Send a PDF, Word (.docx), Excel (.xlsx), PowerPoint (.pptx), CSV or text file.",
    };
  }
  if (file.size <= 0) return { ok: false, message: "That file is empty. Choose another." };
  if (file.size > CHAT_LIMITS.fileBytes) {
    return {
      ok: false,
      message: "That file is over 10 MB. Send a smaller copy, or split it in parts.",
    };
  }
  return { ok: true, ext: ext as DocumentExt, name: cleanFileName(file.name, ext) };
}

/**
 * A name safe to keep, show and download under: no path, no control, invisible or direction marks, no
 * characters a computer refuses, and the one real extension at its end.
 */
export function cleanFileName(raw: string, ext: string): string {
  const suffix = `.${ext}`;
  let name = (raw.toWellFormed().split(/[\\/]/).pop() ?? "")
    .normalize("NFC")
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Co}\p{Cn}<>"\\/:*?|]/gu, "")
    .replace(/\s+/gu, " ")
    .trim();
  if (name.toLowerCase().endsWith(suffix)) name = name.slice(0, -suffix.length);
  name = name
    .replace(/^[.\s]+/, "")
    .replace(/[.\s]+$/, "")
    .trim();
  const letters = [...(name || "Document")].slice(0, MAX_NAME - suffix.length);
  return `${letters.join("").trim()}${suffix}`;
}

/** "240 KB", "1.2 MB", "100 MB". */
export const fileSize = (bytes: number) => formatFileSize(bytes).replace(".0 ", " ");

/** "0:42", "4:05". */
export function voiceTime(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

const DOCUMENT_WORDS: Record<string, string> = {
  pdf: "PDF document",
  docx: "Word document",
  xlsx: "Excel file",
  pptx: "PowerPoint file",
  csv: "CSV file",
  txt: "Text file",
};

/**
 * What a file is in a few words, without its name: "Photo", "Voice note 0:42", "PDF document". For the
 * list, a quote of the message (14.4b) and screen readers.
 */
export function chatFileLabel(file: Pick<ChatFile, "kind" | "ext" | "durationMs">): string {
  if (file.kind === "photo") return "Photo";
  if (file.kind === "voice") return `Voice note ${voiceTime(file.durationMs ?? 0)}`;
  return DOCUMENT_WORDS[file.ext] ?? "Document";
}

/** A file as the database tells it (`private.chat_file_json`). */
export function readChatFile(value: unknown): ChatFile | null {
  if (!value || typeof value !== "object") return null;
  const f = value as Record<string, unknown>;
  const number = (v: unknown) => (typeof v === "number" ? v : null);
  if (typeof f.id !== "string" || typeof f.kind !== "string" || typeof f.ext !== "string")
    return null;
  return {
    id: f.id,
    kind: f.kind as ChatFileKind,
    ext: f.ext,
    name: typeof f.name === "string" ? f.name : null,
    bytes: number(f.bytes) ?? 0,
    smallBytes: number(f.small_bytes) ?? 0,
    width: number(f.width),
    height: number(f.height),
    durationMs: number(f.duration_ms),
  };
}
