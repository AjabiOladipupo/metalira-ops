import "server-only";

import { inflateSync } from "node:zlib";

import { CHAT_LIMITS } from "@/lib/chat";
import {
  CHAT_FILE_TYPES,
  MOST_PIXELS,
  type DocumentExt,
  type PhotoExt,
  type VoiceExt,
} from "@/lib/chat-files";
import type { ChatFileKind } from "@/lib/chat-types";
import { stripJpegMetadata, stripWebpMetadata } from "@/lib/image-metadata";
import { photoSize, sniffPhoto, stripPngMetadata } from "@/lib/profile-photos";
import { extractZipEntries } from "@/server/people/import/zip-guard";

/**
 * Slice 14.4a: what an uploaded chat file really is, from its own bytes, whatever its name or the
 * sender's browser said. This is NOT a virus scanner, and no such service is bought: it refuses the
 * kinds of file and the parts of a file that can run or load something by themselves, as far as they
 * can be seen, and the screens still tell people to open only what they expected.
 *
 * - Photo: JPEG, PNG or WebP. Only the picture is kept: no place, camera, comment or colour profile.
 * - Voice note: MP4 with sound only, or WebM with Opus sound only.
 * - PDF: refused when locked (it can't be looked at), or when it holds JavaScript, something to
 *   launch, another file, rich media or an XFA form, also inside its compressed objects.
 * - Word, Excel, PowerPoint: the new formats only. Unpacked under a size limit; refused with macros,
 *   ActiveX, OLE objects, files inside that aren't clean Office files themselves, data connections,
 *   DDE and INCLUDE fields, web pages inside, or a link that isn't one a person clicks.
 * - CSV and text: plain words that don't begin as a page, a script or another format.
 *
 * A refusal never repeats the file's name or anything in it.
 */

export type CheckedFile =
  | { ok: true; bytes: Uint8Array; width: number | null; height: number | null }
  | { ok: false; message: string };

const refuse = (message: string): CheckedFile => ({ ok: false, message });
const asItIs = (bytes: Uint8Array): CheckedFile => ({ ok: true, bytes, width: null, height: null });

export function checkChatFile(kind: ChatFileKind, ext: string, bytes: Uint8Array): CheckedFile {
  if (bytes.length === 0) return refuse("That file is empty. Choose another.");
  if (bytes.length > CHAT_LIMITS.fileBytes) return refuse("A file can be up to 10 MB.");
  if (!Object.hasOwn(CHAT_FILE_TYPES[kind], ext)) return refuse(NOT_IT);
  if (kind === "photo") return checkPhotoBytes(bytes, ext as PhotoExt);
  if (kind === "voice") return checkVoice(bytes, ext as VoiceExt);
  return checkDocument(bytes, ext as DocumentExt);
}

const NOT_IT = "That file isn't what its name says it is, so it can't be sent. Choose another.";
const NOT_A_PHOTO = "That picture can't be used. Choose another, or send a screenshot of it.";

// ---------------------------------------------------------------------------------------------
// Photos
// ---------------------------------------------------------------------------------------------

/** The picture and nothing else, or why not. `ext` is what it was announced as. */
export function checkPhotoBytes(bytes: Uint8Array, ext: PhotoExt): CheckedFile {
  if (sniffPhoto(bytes) !== ext) return refuse(NOT_A_PHOTO);
  const clean =
    ext === "png"
      ? stripPngMetadata(bytes)
      : ext === "jpg"
        ? stripJpegMetadata(bytes, { pictureOnly: true })
        : stripWebpMetadata(bytes, { pictureOnly: true });
  const size = clean && photoSize(clean, ext);
  if (!clean || !size || size.width < 1 || size.height < 1) return refuse(NOT_A_PHOTO);
  if (Math.max(size.width, size.height) > 20_000 || size.width * size.height > MOST_PIXELS) {
    return refuse("That picture is too large to show on a phone. Choose a smaller one.");
  }
  return { ok: true, bytes: clean, ...size };
}

/** The small picture sent beside a photo: the same checks, at most 640 pixels a side. */
export function checkSmallPhoto(bytes: Uint8Array): { bytes: Uint8Array; ext: PhotoExt } | null {
  if (bytes.length === 0 || bytes.length > CHAT_LIMITS.smallPhotoBytes) return null;
  const ext = sniffPhoto(bytes);
  if (!ext) return null;
  const checked = checkPhotoBytes(bytes, ext);
  if (!checked.ok || Math.max(checked.width!, checked.height!) > 640) return null;
  return { bytes: checked.bytes, ext };
}

// ---------------------------------------------------------------------------------------------
// Voice notes
// ---------------------------------------------------------------------------------------------

const NOT_A_VOICE = "That recording can't be used. Record it again.";
const latin = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

function checkVoice(bytes: Uint8Array, ext: VoiceExt): CheckedFile {
  const ok = ext === "m4a" ? isSoundOnlyMp4(bytes) : isSoundOnlyWebm(bytes);
  return ok ? asItIs(bytes) : refuse(NOT_A_VOICE);
}

/** The boxes directly inside bytes[from, to), or null when they don't fit it exactly. */
function mp4Boxes(
  b: Buffer,
  from: number,
  to: number,
): { type: string; at: number; end: number }[] | null {
  const boxes: { type: string; at: number; end: number }[] = [];
  let at = from;
  while (at < to) {
    if (at + 8 > to || boxes.length > 20_000) return null;
    let size = b.readUInt32BE(at);
    let head = 8;
    if (size === 1) {
      if (at + 16 > to) return null;
      size = Number(b.readBigUInt64BE(at + 8));
      head = 16;
    } else if (size === 0) size = to - at;
    if (size < head || at + size > to) return null;
    boxes.push({ type: b.toString("latin1", at + 4, at + 8), at: at + head, end: at + size });
    at += size;
  }
  return boxes;
}

const MP4_TOP = new Set([
  "ftyp",
  "styp",
  "moov",
  "moof",
  "mdat",
  "free",
  "skip",
  "sidx",
  "mfra",
  "wide",
  "prft",
  "emsg",
]);

/** Every track is sound, there is at least one, and nothing sits beside the parts of an MP4. */
function isSoundOnlyMp4(bytes: Uint8Array): boolean {
  const b = latin(bytes);
  const top = mp4Boxes(b, 0, b.length);
  if (!top || top[0]?.type !== "ftyp" || !top.every((box) => MP4_TOP.has(box.type))) return false;
  const movies = top.filter((box) => box.type === "moov");
  if (movies.length !== 1 || !top.some((box) => box.type === "mdat")) return false;
  const inside = mp4Boxes(b, movies[0]!.at, movies[0]!.end);
  const tracks = inside?.filter((box) => box.type === "trak") ?? [];
  // A place, or anything else about the recorder, has no business in a voice note.
  if (
    !inside ||
    inside.some((box) => box.type === "uuid") ||
    b.includes("\u00a9xyz", 0, "latin1")
  ) {
    return false;
  }
  return (
    tracks.length > 0 &&
    tracks.every((track) => {
      const media = mp4Boxes(b, track.at, track.end)?.find((box) => box.type === "mdia");
      const handler = media && mp4Boxes(b, media.at, media.end)?.find((box) => box.type === "hdlr");
      return (
        !!handler &&
        handler.end - handler.at >= 12 &&
        b.toString("latin1", handler.at + 8, handler.at + 12) === "soun"
      );
    })
  );
}

/** An EBML element's id and size at `at`, or null. A size of -1 is "unknown" (a live recording). */
function ebml(b: Buffer, at: number): { id: number; size: number; body: number } | null {
  const first = b[at];
  if (first === undefined || first === 0) return null;
  const idLength = Math.clz32(first) - 23;
  if (idLength > 4 || at + idLength >= b.length) return null;
  const id = b.readUIntBE(at, idLength);
  const lead = b[at + idLength]!;
  if (lead === 0) return null;
  const sizeLength = Math.clz32(lead) - 23;
  if (at + idLength + sizeLength > b.length) return null;
  let size = lead & ((1 << (8 - sizeLength)) - 1);
  let unknown = size === (1 << (8 - sizeLength)) - 1;
  for (let i = 1; i < sizeLength; i += 1) {
    const byte = b[at + idLength + i]!;
    if (byte !== 0xff) unknown = false;
    size = size * 256 + byte;
  }
  return { id, size: unknown ? -1 : size, body: at + idLength + sizeLength };
}

const EBML_HEAD = 0x1a45dfa3;
const SEGMENT = 0x18538067;
const TRACKS = 0x1654ae6b;
const CLUSTER = 0x1f43b675;
const ATTACHMENTS = 0x1941a469;

/** A WebM whose tracks are all Opus sound, with nothing attached. */
function isSoundOnlyWebm(bytes: Uint8Array): boolean {
  const b = latin(bytes);
  const head = ebml(b, 0);
  if (head?.id !== EBML_HEAD || head.size < 0 || head.body + head.size > b.length) return false;
  if (!b.subarray(head.body, head.body + head.size).includes("\x42\x82\x84webm", 0, "latin1"))
    return false;
  const segment = ebml(b, head.body + head.size);
  if (segment?.id !== SEGMENT) return false;
  let tracks: Buffer | null = null;
  let at = segment.body;
  while (at < b.length) {
    const element = ebml(b, at);
    if (!element) return false;
    if (element.id === ATTACHMENTS) return false;
    // The sound itself follows; the tracks are described before it.
    if (element.id === CLUSTER) break;
    if (element.size < 0 || element.body + element.size > b.length) return false;
    if (element.id === TRACKS) {
      if (tracks) return false;
      tracks = b.subarray(element.body, element.body + element.size);
    }
    at = element.body + element.size;
  }
  if (!tracks || at >= b.length) return false;
  let count = 0;
  for (let i = 0; i < tracks.length;) {
    const entry = ebml(tracks, i);
    if (!entry || entry.size < 0 || entry.body + entry.size > tracks.length) return false;
    if (entry.id === 0xae) {
      let type = 0;
      let codec = "";
      for (let j = entry.body; j < entry.body + entry.size;) {
        const field = ebml(tracks, j);
        if (!field || field.size < 0 || field.body + field.size > entry.body + entry.size)
          return false;
        if (field.id === 0x83 && field.size === 1) type = tracks[field.body]!;
        if (field.id === 0x86)
          codec = tracks.toString("latin1", field.body, field.body + field.size);
        j = field.body + field.size;
      }
      if (type !== 2 || codec !== "A_OPUS") return false;
      count += 1;
    }
    i = entry.body + entry.size;
  }
  return count > 0;
}

// ---------------------------------------------------------------------------------------------
// Documents
// ---------------------------------------------------------------------------------------------

function checkDocument(bytes: Uint8Array, ext: DocumentExt): CheckedFile {
  if (ext === "pdf") return checkPdf(bytes);
  if (ext === "csv" || ext === "txt") return checkText(bytes);
  return checkOffice(bytes, ext, 0, { left: OFFICE_MOST_UNPACKED });
}

const PDF_ACTIVE =
  "That PDF holds a script, a form or another file inside, so it can't be sent. Open it, print it to a new PDF, and send that.";
const PDF_LOCKED =
  "That PDF is locked with a password, so it can't be checked. Save a copy without the password and send that.";

/** Names in a PDF that run, launch or carry something. A name may write its letters as #xx. */
const PDF_REFUSED = new Set([
  "JavaScript",
  "JS",
  "Launch",
  "EmbeddedFile",
  "EmbeddedFiles",
  "RichMedia",
  "XFA",
  "ImportData",
  "SubmitForm",
]);
/** Unpacked objects of one PDF, together. */
const PDF_MOST_UNPACKED = 60 * 1024 * 1024;

const pdfName = (raw: string) =>
  raw.replace(/#([0-9A-Fa-f]{2})/g, (_, hex: string) => String.fromCharCode(parseInt(hex, 16)));
const pdfNames = (text: string) =>
  (text.match(/\/[^\s()<>[\]{}/%]{1,100}/g) ?? []).map((n) => pdfName(n.slice(1)));

function checkPdf(bytes: Uint8Array): CheckedFile {
  const b = latin(bytes);
  if (!b.subarray(0, 5).equals(Buffer.from("%PDF-"))) return refuse(NOT_IT);
  if (!b.includes("%%EOF", Math.max(0, b.length - 4096)))
    return refuse("That PDF isn't whole. Save it again and send that.");
  let left = PDF_MOST_UNPACKED;
  let at = 0;
  const active = (names: string[]) => names.some((n) => PDF_REFUSED.has(n));
  while (at < b.length) {
    // What a stream holds is a picture, a font or a page's drawing: only its description is read,
    // except for a stream of objects, which is unpacked.
    const start = b.indexOf("stream", at);
    const text = b.toString("latin1", at, start < 0 ? b.length : start);
    const names = pdfNames(text);
    if (names.includes("Encrypt")) return refuse(PDF_LOCKED);
    if (active(names)) return refuse(PDF_ACTIVE);
    if (start < 0) break;
    const open = b[start + 6];
    if (open !== 0x0d && open !== 0x0a) {
      at = start + 6;
      continue;
    }
    const body = start + (open === 0x0d && b[start + 7] === 0x0a ? 8 : 7);
    const end = b.indexOf("endstream", body);
    if (end < 0) return refuse("That PDF isn't whole. Save it again and send that.");
    const about = pdfNames(text.slice(text.lastIndexOf(" obj") + 1));
    if (about.includes("ObjStm")) {
      if (!about.includes("FlateDecode") && about.includes("Filter")) return refuse(PDF_ACTIVE);
      let objects: Buffer;
      try {
        objects = about.includes("FlateDecode")
          ? inflateSync(b.subarray(body, end), { maxOutputLength: left, finishFlush: 2 })
          : b.subarray(body, end);
      } catch {
        return refuse(PDF_ACTIVE);
      }
      left -= objects.length;
      if (left <= 0 || active(pdfNames(objects.toString("latin1")))) return refuse(PDF_ACTIVE);
    }
    at = end + 9;
  }
  return asItIs(bytes);
}

const TEXT_REFUSED =
  /^(?:<|#!|\{\\rtf|%PDF-|%!PS|MZ|PK|\u007fELF|@echo|mime-version:|content-type:)/i;

function checkText(bytes: Uint8Array): CheckedFile {
  const b = latin(bytes);
  // Words saved by Windows or by Excel aren't always UTF-8: the bytes are looked at, not the words.
  for (const byte of b) {
    if (byte < 0x20 && byte !== 0x09 && byte !== 0x0a && byte !== 0x0c && byte !== 0x0d)
      return refuse(NOT_IT);
  }
  const start = b
    .toString("utf8", 0, 2048)
    .replace(/^\uFEFF/, "")
    .trimStart();
  if (TEXT_REFUSED.test(start) || /<(?:!doctype|html|script|svg|iframe|body)\b/i.test(start))
    return refuse(NOT_IT);
  return asItIs(bytes);
}

const OFFICE_ACTIVE =
  "That file holds a macro, a program or a link that loads by itself, so it can't be sent. Save a plain copy, or print it to PDF, and send that.";
const OFFICE_LARGE =
  "That file unpacks to far more than its size, so it can't be checked. Send a PDF of it.";

/** What each kind's main part says it is. */
const OFFICE_MAIN: Record<string, string> = {
  docx: "wordprocessingml.document.main+xml",
  xlsx: "spreadsheetml.sheet.main+xml",
  pptx: "presentationml.presentation.main+xml",
};
const OFFICE_MOST_PARTS = 10_000;
/** Of the file and every file inside it, together: many small ones could each unpack to a lot. */
const OFFICE_MOST_UNPACKED = 200 * 1024 * 1024;
/** A part read as words, on its own. */
const OFFICE_MOST_READ = 60 * 1024 * 1024;
/** Parts read as words. Pictures and sheets are only unpacked and counted. */
const READ_PART =
  /(?:^\[content_types\]\.xml|\.rels|^word\/[^/]+\.xml|^xl\/(?:workbook|connections)\.xml|^xl\/externallinks\/[^/]+\.xml)$/i;
const REFUSED_PART =
  /vbaproject|vbadata|macrosheets\/|activex|ctrlprops\/|oleobject|^xl\/connections\.xml$|\.(?:bin|exe|dll|com|scr|bat|cmd|ps1|vbs|js|jse|wsf|hta|msi|jar|lnk|html?|mht|mhtml|xhtml|svgz|rtf|swf|zip|rar|7z|iso|docm|dotm|xlsm|xltm|xlam|xlsb|pptm|potm|ppam|ppsm|doc|xls|ppt)$/i;
/** Printer settings are the one .bin an ordinary spreadsheet or document holds. */
const PRINTER = /^(?:xl|word|ppt)\/printersettings\/printersettings\d*\.bin$/i;

const entities = (value: string) =>
  value.replace(
    /&(?:#x([0-9a-f]{1,6})|#(\d{1,7})|(amp|lt|gt|quot|apos));/gi,
    (all, hex?: string, dec?: string, name?: string) => {
      const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : 0;
      if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
      return (
        ({ amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" } as Record<string, string>)[
          name?.toLowerCase() ?? ""
        ] ?? all
      );
    },
  );

/** The attributes of every element called `name`, whatever its prefix. */
function elements(xml: string, name: string): Record<string, string>[] {
  const found =
    xml.match(
      new RegExp(`<(?:[\\w.-]{1,40}:)?${name}(?=[\\s/>])(?:"[^"]*"|'[^']*'|[^"'<>])*>`, "g"),
    ) ?? [];
  return found.map((tag) => {
    const attributes: Record<string, string> = {};
    for (const m of tag.matchAll(/([\w.:-]{1,60})\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      attributes[m[1]!.replace(/^.*:/, "").toLowerCase()] = entities(m[2] ?? m[3] ?? "");
    }
    return attributes;
  });
}

function checkOffice(
  bytes: Uint8Array,
  ext: string,
  depth: number,
  room: { left: number },
): CheckedFile {
  const b = latin(bytes);
  if (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50) return refuse(NOT_IT);
  const names: string[] = [];
  const zip = extractZipEntries(
    bytes,
    { maxEntries: OFFICE_MOST_PARTS, maxExpandedBytes: room.left },
    (name) => {
      names.push(name);
      return READ_PART.test(name) || /(?:^|\/)embeddings\/[^/]+\.(?:docx|xlsx|pptx)$/i.test(name);
    },
  );
  if (!zip.ok) return refuse(zip.reason === "too_large" ? OFFICE_LARGE : NOT_IT);
  if (names.some((n) => REFUSED_PART.test(n) && !PRINTER.test(n))) return refuse(OFFICE_ACTIVE);
  if (
    names.some(
      (n) => /embeddings\//i.test(n) && !/\.(?:docx|xlsx|pptx|rels)$/i.test(n) && !n.endsWith("/"),
    )
  ) {
    return refuse(OFFICE_ACTIVE);
  }
  room.left -= zip.expandedBytes;
  let main = false;
  for (const [name, content] of zip.entries) {
    const inner = /\.(docx|xlsx|pptx)$/i.exec(name)?.[1]?.toLowerCase();
    if (inner) {
      // A chart's own table, or a file put in on purpose: as clean as the one it is in.
      if (depth >= 2 || !checkOffice(content, inner, depth + 1, room).ok)
        return refuse(OFFICE_ACTIVE);
      continue;
    }
    if (content.length > OFFICE_MOST_READ) return refuse(OFFICE_LARGE);
    const xml = latin(content).toString("utf8");
    // Another way of writing letters, or entities of its own, could hide what is looked for.
    if (content.includes(0) || /<!(?:DOCTYPE|ENTITY)/i.test(xml)) return refuse(OFFICE_ACTIVE);
    if (/^\[content_types\]\.xml$/i.test(name)) {
      const types = [...elements(xml, "Override"), ...elements(xml, "Default")].map(
        (e) => e.contenttype ?? "",
      );
      if (types.some((t) => /macroenabled|vba|activex|oleobject|\.macrosheet/i.test(t)))
        return refuse(OFFICE_ACTIVE);
      main = types.some((t) => t.toLowerCase().endsWith(OFFICE_MAIN[ext]!));
    } else if (/\.rels$/i.test(name)) {
      for (const link of elements(xml, "Relationship")) {
        const outside = link.targetmode?.trim().toLowerCase() === "external";
        const type = (link.type ?? "").toLowerCase();
        // A web address a person clicks, or another workbook, which Excel asks about first.
        if (outside && !/\/(?:hyperlink|externallinkpath)$/.test(type))
          return refuse(OFFICE_ACTIVE);
        if (
          outside &&
          /^\s*(?:javascript:|vbscript:|data:|ms-|mhtml:)/i.test(link.target ?? "") &&
          !type.endsWith("externallinkpath")
        ) {
          return refuse(OFFICE_ACTIVE);
        }
        if (
          /\/(?:vbaproject|oleobject|afchunk|control|attachedtemplate|frame|activexcontrol\w*)$/.test(
            type,
          )
        )
          return refuse(OFFICE_ACTIVE);
      }
    } else if (/^xl\/externallinks\//i.test(name)) {
      if (/<(?:[\w.-]{1,40}:)?(?:ddeLink|oleLink)\b/.test(xml)) return refuse(OFFICE_ACTIVE);
    } else if (/^word\//i.test(name)) {
      const fields =
        (xml.match(/<(?:[\w.-]{1,40}:)?instrText\b[^<>]*>[^<]*/g) ?? [])
          .map((t) => t.replace(/^<[^>]*>/, ""))
          .join("") +
        elements(xml, "fldSimple")
          .map((e) => ` ${e.instr ?? ""} `)
          .join("");
      // The address of an ordinary link may hold any of these words.
      const kinds = entities(fields).replace(/HYPERLINK\s+"[^"\s]*"/gi, " ");
      if (/\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK|DATABASE)\b/i.test(kinds)) {
        return refuse(OFFICE_ACTIVE);
      }
    }
  }
  return main ? asItIs(bytes) : refuse(NOT_IT);
}
