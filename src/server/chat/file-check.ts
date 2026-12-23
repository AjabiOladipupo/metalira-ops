import "server-only";

import { CHAT_LIMITS } from "@/lib/chat";
import {
  CHAT_FILE_TYPES,
  MOST_SIDE,
  type DocumentExt,
  type PhotoExt,
  type VoiceExt,
} from "@/lib/chat-files";
import type { ChatFileKind } from "@/lib/chat-types";
import { stripJpegMetadata, stripWebpMetadata } from "@/lib/image-metadata";
import { photoSize, sniffPhoto, stripPngMetadata } from "@/lib/profile-photos";

import { checkOffice } from "./file-check-office";
import { checkPdf } from "./file-check-pdf";
import { refuse, Refused, Room } from "./file-check-room";
import { soundOnlyMp4, soundOnlyWebm } from "./file-check-sound";

/**
 * Slice 14.4a: what an uploaded chat file really is, from its own bytes, whatever its name or the
 * sender's browser said. This is NOT a virus scanner, and no such service is bought: it refuses the
 * kinds of file and the parts of a file that can run or load something by themselves, as far as they
 * can be seen, and the screens still tell people to open only what they expected.
 *
 * - Photo: JPEG, PNG or WebP. Only the picture is kept: no place, camera, comment or colour profile.
 * - Voice note: MP4 or WebM with one track of sound and nothing beside it (./file-check-sound.ts).
 * - PDF (./file-check-pdf.ts), and Word, Excel and PowerPoint (./file-check-office.ts): refused when
 *   they hold something that runs, loads, sends or hides.
 * - CSV and text: plain words that don't begin as a page, a script or another format, and no cell
 *   that starts a program.
 *
 * It is made to be answered quickly by a file meant to be slow: one pass, the first thing refused ends
 * it, and there are limits on what is unpacked, read and held. It runs in a thread of its own with a
 * limit on time (./file-check-thread.ts). A refusal never repeats the file's name or anything in it.
 */

export type CheckedFile =
  | { ok: true; bytes: Uint8Array; width: number | null; height: number | null }
  | { ok: false; message: string };

const asItIs = (bytes: Uint8Array): CheckedFile => ({ ok: true, bytes, width: null, height: null });

const NOT_IT = "That file isn't what its name says it is, so it can't be sent. Choose another.";
const NOT_A_PHOTO = "That picture can't be used. Choose another, or send a screenshot of it.";
export const TOO_MUCH =
  "That file is too complicated to check, so it can't be sent. Send a PDF or a picture of it.";

/** Every buffer and long string of one check, the file itself among them. */
const MOST_HELD = 150 * 1024 * 1024;

export async function checkChatFile(
  kind: ChatFileKind,
  ext: string,
  bytes: Uint8Array,
): Promise<CheckedFile> {
  try {
    if (bytes.length === 0) refuse("That file is empty. Choose another.");
    if (bytes.length > CHAT_LIMITS.fileBytes) refuse("A file can be up to 10 MB.");
    if (!Object.hasOwn(CHAT_FILE_TYPES[kind], ext)) refuse(NOT_IT);
    const room = new Room(MOST_HELD, TOO_MUCH);
    room.take(bytes.length);
    if (kind === "photo") return checkPhoto(bytes, ext as PhotoExt, room);
    if (kind === "voice") return checkVoice(bytes, ext as VoiceExt, room);
    const b = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    await checkDocument(b, ext as DocumentExt, room);
    return asItIs(bytes);
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message };
    throw error;
  }
}

/** The picture and nothing else. `ext` is what it was announced as. */
function checkPhoto(
  bytes: Uint8Array,
  ext: PhotoExt,
  room: Room,
  mostSide = MOST_SIDE,
): CheckedFile {
  if (sniffPhoto(bytes) !== ext) refuse(NOT_A_PHOTO);
  room.take(bytes.length);
  const clean =
    ext === "png"
      ? stripPngMetadata(bytes)
      : ext === "jpg"
        ? stripJpegMetadata(bytes, { pictureOnly: true })
        : stripWebpMetadata(bytes, { pictureOnly: true });
  const size = clean && photoSize(clean, ext);
  if (!clean || !size || size.width < 1 || size.height < 1) return refuse(NOT_A_PHOTO);
  if (Math.max(size.width, size.height) > mostSide) {
    refuse("That picture is too large to show on a phone. Choose a smaller one.");
  }
  return { ok: true, bytes: clean, ...size };
}

/** The small picture sent beside a photo: the same checks, at most 640 pixels a side. */
export function checkSmallPhoto(bytes: Uint8Array): { bytes: Uint8Array; ext: PhotoExt } | null {
  if (bytes.length === 0 || bytes.length > CHAT_LIMITS.smallPhotoBytes) return null;
  const ext = sniffPhoto(bytes);
  if (!ext) return null;
  try {
    const checked = checkPhoto(bytes, ext, new Room(MOST_HELD, TOO_MUCH), 640);
    return checked.ok ? { bytes: checked.bytes, ext } : null;
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

function checkVoice(bytes: Uint8Array, ext: VoiceExt, room: Room): CheckedFile {
  room.take(bytes.length);
  const clean = ext === "m4a" ? soundOnlyMp4(bytes) : soundOnlyWebm(bytes);
  return clean ? asItIs(clean) : refuse("That recording can't be used. Record it again.");
}

async function checkDocument(b: Buffer, ext: DocumentExt, room: Room): Promise<void> {
  if (ext === "pdf") checkPdf(b, room);
  else if (ext === "csv" || ext === "txt") checkText(b, ext);
  else await checkOffice(b, ext, room);
}

const TEXT_REFUSED =
  /^(?:<|#!|\{\\rtf|%PDF-|%!PS|MZ|PK|\u007fELF|@echo|mime-version:|content-type:)/i;
const CSV_PROGRAM =
  "That file has a cell that starts a program, so it can't be sent. Take it out, or send a PDF of it.";

function checkText(b: Buffer, ext: "csv" | "txt"): void {
  // Words saved by Windows or by Excel aren't always UTF-8: the bytes are looked at, not the words.
  for (const byte of b) {
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d)
      refuse(NOT_IT);
  }
  const start = b
    .toString("utf8", 0, 2048)
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (TEXT_REFUSED.test(start) || /<(?:!doctype|html|script|svg|iframe|body)\b/i.test(start)) {
    refuse(NOT_IT);
  }
  if (ext === "csv") checkCells(b);
}

/**
 * A formula of the shape =program|'what'!cell, which Excel offers to run. One pass: once a cell begins as
 * a formula it goes on to the end of its line, commas and all, then a bar in it and a mark after that.
 */
function checkCells(b: Buffer): void {
  const code = (c: string) => c.charCodeAt(0);
  const [EQUALS, AT, PLUS, MINUS, BAR, MARK] = ["=", "@", "+", "-", "|", "!"].map(code);
  const ends = new Set([",", ";", "\t", "|"].map(code));
  const skipped = new Set([" ", '"', "'", "\u00ef", "\u00bb", "\u00bf"].map(code));
  let begins = true;
  let formula = false;
  let armed = false;
  for (let i = 0; i < b.length; i += 1) {
    const c = b[i]!;
    if (c === 0x0a || c === 0x0d) {
      begins = true;
      formula = armed = false;
    } else if (armed) {
      if (c === MARK) refuse(CSV_PROGRAM);
    } else if (formula) armed = c === BAR;
    else if (ends.has(c)) begins = true;
    else if (begins && !skipped.has(c)) {
      begins = false;
      const next = b[i + 1] ?? 0;
      const number = (next >= 0x30 && next <= 0x39) || next === 0x2e;
      formula = c === EQUALS || c === AT || ((c === PLUS || c === MINUS) && !number);
    }
  }
}
