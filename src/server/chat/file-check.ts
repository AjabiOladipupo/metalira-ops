import "server-only";

import { inflateSync } from "node:zlib";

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
import { extractZipEntries } from "@/server/people/import/zip-guard";

import { soundOnlyMp4, soundOnlyWebm } from "./file-check-sound";

/**
 * Slice 14.4a: what an uploaded chat file really is, from its own bytes, whatever its name or the
 * sender's browser said. This is NOT a virus scanner, and no such service is bought: it refuses the
 * kinds of file and the parts of a file that can run or load something by themselves, as far as they
 * can be seen, and the screens still tell people to open only what they expected.
 *
 * - Photo: JPEG, PNG or WebP. Only the picture is kept: no place, camera, comment or colour profile.
 * - Voice note: MP4 or WebM with one track of sound and nothing beside it (./file-check-sound.ts).
 * - PDF: refused when locked (it can't be looked at), or when it holds JavaScript, something to
 *   launch, another file, rich media, a form that sends itself or an XFA form. The whole file is
 *   searched, and its packed objects too.
 * - Word, Excel, PowerPoint: the new formats only, refused with macros, ActiveX, OLE objects, files
 *   inside that aren't clean Office files themselves, data connections, DDE and INCLUDE fields, web
 *   pages inside, or a link that isn't one a person clicks.
 * - CSV and text: plain words that don't begin as a page, a script or another format, and no cell
 *   that starts a program.
 *
 * It is made to be answered quickly by a file meant to be slow: one thing is looked at at a time, the
 * first refused ends it, and each kind has limits on what is unpacked, read and counted. It runs in a
 * thread of its own with a limit on time and memory (./file-check-thread.ts). A refusal never repeats
 * the file's name or anything in it.
 */

export type CheckedFile =
  | { ok: true; bytes: Uint8Array; width: number | null; height: number | null }
  | { ok: false; message: string };

const asItIs = (bytes: Uint8Array): CheckedFile => ({ ok: true, bytes, width: null, height: null });

/** Ends the check from anywhere inside it. */
class Refused extends Error {}
const refuse = (message: string): never => {
  throw new Refused(message);
};

export function checkChatFile(kind: ChatFileKind, ext: string, bytes: Uint8Array): CheckedFile {
  try {
    if (bytes.length === 0) refuse("That file is empty. Choose another.");
    if (bytes.length > CHAT_LIMITS.fileBytes) refuse("A file can be up to 10 MB.");
    if (!Object.hasOwn(CHAT_FILE_TYPES[kind], ext)) refuse(NOT_IT);
    if (kind === "photo") return checkPhoto(bytes, ext as PhotoExt);
    if (kind === "voice") return checkVoice(bytes, ext as VoiceExt);
    checkDocument(bytes, ext as DocumentExt);
    return asItIs(bytes);
  } catch (error) {
    if (error instanceof Refused) return { ok: false, message: error.message };
    throw error;
  }
}

const NOT_IT = "That file isn't what its name says it is, so it can't be sent. Choose another.";
const NOT_A_PHOTO = "That picture can't be used. Choose another, or send a screenshot of it.";
const latin = (bytes: Uint8Array) => Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);

/** Names in a PDF, or tags in an Office file, looked at in one file. */
const MOST_LOOKED_AT = 200_000;
class Count {
  private left = MOST_LOOKED_AT;
  constructor(private readonly message: string) {}
  one() {
    this.left -= 1;
    if (this.left < 0) refuse(this.message);
  }
}

// ---------------------------------------------------------------------------------------------
// Photos and voice notes
// ---------------------------------------------------------------------------------------------

/** The picture and nothing else. `ext` is what it was announced as. */
function checkPhoto(bytes: Uint8Array, ext: PhotoExt, mostSide = MOST_SIDE): CheckedFile {
  if (sniffPhoto(bytes) !== ext) refuse(NOT_A_PHOTO);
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
    const checked = checkPhoto(bytes, ext, 640);
    return checked.ok ? { bytes: checked.bytes, ext } : null;
  } catch (error) {
    if (error instanceof Refused) return null;
    throw error;
  }
}

function checkVoice(bytes: Uint8Array, ext: VoiceExt): CheckedFile {
  const clean = ext === "m4a" ? soundOnlyMp4(bytes) : soundOnlyWebm(bytes);
  return clean ? asItIs(clean) : refuse("That recording can't be used. Record it again.");
}

function checkDocument(bytes: Uint8Array, ext: DocumentExt): void {
  if (ext === "pdf") checkPdf(latin(bytes));
  else if (ext === "csv" || ext === "txt") checkText(latin(bytes), ext);
  else checkOffice(bytes, ext, 0, { unpack: OFFICE_MOST_UNPACKED, read: OFFICE_MOST_READ });
}

// ---------------------------------------------------------------------------------------------
// PDF
// ---------------------------------------------------------------------------------------------

const PDF_ACTIVE =
  "That PDF holds a script, a form or another file inside, so it can't be sent. Open it, print it to a new PDF, and send that.";
const PDF_LOCKED =
  "That PDF is locked with a password, so it can't be checked. Save a copy without the password and send that.";
const PDF_BROKEN = "That PDF isn't whole. Save it again and send that.";
const PDF_LARGE =
  "That PDF is too complicated to check. Open it, print it to a new PDF, and send that.";

/** A PDF may write any letter of a name as #xx. */
const pdfName = (name: string) =>
  [...name]
    .map(
      (c) =>
        `(?:${c}|#${c
          .charCodeAt(0)
          .toString(16)
          .replace(/[a-f]/g, (h) => `[${h}${h.toUpperCase()}]`)})`,
    )
    .join("");
const anyOf = (names: readonly string[]) => names.map((n) => `(${pdfName(n)})`).join("|");
/** What ends a name. */
const PDF_END = "(?![^\\s\\0()<>[\\]{}/%])";

/**
 * Searched for in the whole file, inside pictures and comments too, so nothing depends on where this
 * and a reader each think an object begins. Too long to turn up by chance.
 */
const PDF_NEVER = new RegExp(
  `/(?:${anyOf(["JavaScript", "Launch", "EmbeddedFile", "EmbeddedFiles", "RichMedia", "Rendition", "ImportData", "SubmitForm", "XFA"])})${PDF_END}`,
);
/** Short, so only in objects that were packed. In the open, a script also needs one of the names above. */
const PDF_NEVER_PACKED = new RegExp(`${PDF_NEVER.source}|/${pdfName("JS")}${PDF_END}`);
const PDF_ENCRYPT = new RegExp(`/${pdfName("Encrypt")}${PDF_END}`);

const STREAM_NAMES = [
  "First",
  "N",
  "ObjStm",
  "Filter",
  "FlateDecode",
  "DecodeParms",
  "ASCIIHexDecode",
  "ASCII85Decode",
  "LZWDecode",
  "RunLengthDecode",
  "Crypt",
] as const;
const PDF_STREAM_NAME = new RegExp(`/(?:${anyOf(STREAM_NAMES)})${PDF_END}`, "g");
/** The word that begins a stream's bytes, however it is spaced. */
const PDF_STREAM = /stream[ \t\0\f]*(?:\r\n|\n|\r)/g;
/** Objects unpacked from one PDF, together. */
const PDF_MOST_UNPACKED = 20 * 1024 * 1024;

function checkPdf(b: Buffer): void {
  if (!b.subarray(0, 5).equals(Buffer.from("%PDF-"))) refuse(NOT_IT);
  if (!b.includes("%%EOF", Math.max(0, b.length - 4096))) refuse(PDF_BROKEN);
  const text = b.toString("latin1");
  if (PDF_NEVER.test(text)) refuse(PDF_ACTIVE);
  if (PDF_ENCRYPT.test(text)) refuse(PDF_LOCKED);

  // Every stream that may hold objects is unpacked. What is said about a stream is gathered from the
  // end of the one before, so a comment or padding between can't hide any of it.
  const count = new Count(PDF_LARGE);
  let said = new Set<string>();
  let from = 0;
  let left = PDF_MOST_UNPACKED;
  PDF_STREAM.lastIndex = 0;
  for (let m = PDF_STREAM.exec(text); m; m = PDF_STREAM.exec(text)) {
    if (text.startsWith("end", m.index - 3)) continue;
    count.one();
    gatherNames(text, from, m.index, said, count);
    from = m.index + m[0].length;
    if (said.has("ObjStm") || (said.has("First") && said.has("N"))) {
      left -= checkPackedObjects(b.subarray(from), said, left);
    } else if (said.has("FirstElsewhere") && said.has("N")) {
      // Most likely an outline and then a colour profile: looked at if it can be, and not refused if not.
      lookInside(b.subarray(from));
    }
    // `stream` in a comment begins nothing, and what was said before it still counts.
    if (
      />>[\s\0]*$/.test(text.slice(Math.max(0, m.index - 64), m.index)) &&
      !inComment(text, m.index)
    ) {
      said = new Set();
    }
  }
}

function gatherNames(text: string, from: number, to: number, said: Set<string>, count: Count) {
  const part = text.slice(from, to);
  PDF_STREAM_NAME.lastIndex = 0;
  for (let m = PDF_STREAM_NAME.exec(part); m; m = PDF_STREAM_NAME.exec(part)) {
    count.one();
    const name = STREAM_NAMES[m.slice(1).findIndex((g) => g !== undefined)]!;
    const after = part.slice(PDF_STREAM_NAME.lastIndex, PDF_STREAM_NAME.lastIndex + 40);
    // An outline's /First is another object; a packed stream's is a number.
    if (name === "First" && /^[\s\0]*\d+[\s\0]+\d+[\s\0]+R/.test(after)) said.add("FirstElsewhere");
    else if (name !== "DecodeParms" || !/^[\s\0]*null/.test(after)) said.add(name);
  }
}

/** A `%` on the same line before it, or no line's beginning close by to say. */
function inComment(text: string, at: number): boolean {
  const line = text.slice(Math.max(0, at - 1_000), at);
  const begin = Math.max(line.lastIndexOf("\n"), line.lastIndexOf("\r"));
  return (begin < 0 && at > 1_000) || line.includes("%", begin + 1);
}

function lookInside(packed: Buffer): void {
  let objects: Buffer;
  try {
    objects = inflateSync(packed, { maxOutputLength: 4 * 1024 * 1024 });
  } catch {
    return;
  }
  if (PDF_NEVER.test(objects.toString("latin1"))) refuse(PDF_ACTIVE);
}

/** The bytes unpacked. Anything but plain Flate, whole, can't be looked at and is refused. */
function checkPackedObjects(packed: Buffer, said: ReadonlySet<string>, left: number): number {
  const other = [
    "DecodeParms",
    "ASCIIHexDecode",
    "ASCII85Decode",
    "LZWDecode",
    "RunLengthDecode",
    "Crypt",
  ];
  if (other.some((name) => said.has(name))) refuse(PDF_LARGE);
  if (!said.has("FlateDecode")) {
    // Not packed: the search of the whole file has read it, but for the short name.
    if (said.has("Filter")) refuse(PDF_LARGE);
    const end = packed.indexOf("endstream");
    if (PDF_NEVER_PACKED.test(packed.toString("latin1", 0, end < 0 ? packed.length : end)))
      refuse(PDF_ACTIVE);
    return 0;
  }
  let objects: Buffer;
  try {
    // To its own end, wherever the word `endstream` stands. One that has no end is refused.
    objects = inflateSync(packed, { maxOutputLength: Math.max(1, left) });
  } catch {
    return refuse(PDF_LARGE);
  }
  if (PDF_NEVER_PACKED.test(objects.toString("latin1"))) refuse(PDF_ACTIVE);
  return objects.length;
}

// ---------------------------------------------------------------------------------------------
// CSV and text
// ---------------------------------------------------------------------------------------------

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
  if (TEXT_REFUSED.test(start) || /<(?:!doctype|html|script|svg|iframe|body)\b/i.test(start))
    refuse(NOT_IT);
  if (ext === "csv") checkCells(b);
}

/**
 * A formula of the shape =program|'what'!cell, which Excel offers to run. One pass: a cell that begins
 * as a formula, a bar in it, then a mark anywhere later on its line.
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
    } else if (formula && c === BAR) armed = true;
    else if (ends.has(c)) {
      begins = true;
      formula = false;
    } else if (begins && !skipped.has(c)) {
      begins = false;
      const next = b[i + 1] ?? 0;
      const number = (next >= 0x30 && next <= 0x39) || next === 0x2e;
      formula = c === EQUALS || c === AT || ((c === PLUS || c === MINUS) && !number);
    }
  }
}

// ---------------------------------------------------------------------------------------------
// Word, Excel and PowerPoint
// ---------------------------------------------------------------------------------------------

const OFFICE_ACTIVE =
  "That file holds a macro, a program or a link that loads by itself, so it can't be sent. Save a plain copy, or print it to PDF, and send that.";
const OFFICE_LARGE =
  "That file unpacks to far more than its size, so it can't be checked. Send a PDF of it.";

/** What each kind's main part says it is, and the folder it is in. */
const OFFICE_MAIN: Record<string, { type: string; folder: string }> = {
  docx: { type: "wordprocessingml.document.main+xml", folder: "word/" },
  xlsx: { type: "spreadsheetml.sheet.main+xml", folder: "xl/" },
  pptx: { type: "presentationml.presentation.main+xml", folder: "ppt/" },
};
const OFFICE_MOST_PARTS = 5_000;
/** Of the file and every file inside it, together: many small ones could each unpack to a lot. */
const OFFICE_MOST_UNPACKED = 100 * 1024 * 1024;
/** Parts read as words: one, and all of them. A sheet's cells are only unpacked and counted. */
const OFFICE_MOST_PART = 10 * 1024 * 1024;
const OFFICE_MOST_READ = 30 * 1024 * 1024;

const INNER = /\.(docx|xlsx|pptx)$/i;
/** Every part of a Word file: a field can be in any of them. Of the others, what links and names parts. */
const READ_WORD = /(?:\.xml|\.rels)$/i;
const READ_OTHER = /(?:^\[content_types\]\.xml|\.rels|^xl\/externallinks\/[^/]+\.xml)$/i;
const REFUSED_PART =
  /vbaproject|vbadata|macrosheets\/|activex|ctrlprops\/|oleobject|^xl\/connections\.xml$|\.(?:bin|exe|dll|com|scr|bat|cmd|ps1|vbs|js|jse|wsf|hta|msi|jar|lnk|html?|mht|mhtml|xhtml|svgz|rtf|swf|zip|rar|7z|iso|docm|dotm|dotx|xlsm|xltm|xltx|xlam|xlsb|pptm|potm|potx|ppam|ppsm|doc|xls|ppt)$/i;
/** Printer settings are the one .bin an ordinary spreadsheet or document holds. */
const PRINTER = /^(?:xl|word|ppt)\/printersettings\/printersettings\d*\.bin$/i;

const NAMED: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const entities = (value: string) =>
  value.includes("&")
    ? value.replace(
        /&(?:#x([0-9a-f]{1,8})|#(\d{1,8})|(amp|lt|gt|quot|apos));/gi,
        (all, hex?: string, dec?: string, name?: string) => {
          const code = hex ? parseInt(hex, 16) : dec ? Number(dec) : 0;
          if (code > 0 && code <= 0x10ffff) return String.fromCodePoint(code);
          return NAMED[name?.toLowerCase() ?? ""] ?? all;
        },
      )
    : value;

/** Each element of these names, whatever its prefix, one at a time, with where its tag ends. */
function* elements(xml: string, names: string, count: Count) {
  // A prefix may be any letters at all. `<` is in none of these, so each tag is read once.
  const tag = new RegExp(`<(?:[^\\s<>/:"'=]+:)?(${names})(?=[\\s/>])`, "g");
  const attribute = /[\s/]*(?:([^\s=<>"'/]+)(?:\s*=\s*(?:"([^"<]*)"|'([^'<]*)'))?|(>)|(.))/suy;
  for (let m = tag.exec(xml); m; m = tag.exec(xml)) {
    count.one();
    const said: Record<string, string> = {};
    attribute.lastIndex = tag.lastIndex;
    for (let a = attribute.exec(xml); a && !a[4]; a = attribute.exec(xml)) {
      count.one();
      // Not a tag as any reader would take it.
      if (a[5] !== undefined) refuse(NOT_IT);
      const value = a[2] ?? a[3];
      if (value === undefined) refuse(NOT_IT);
      said[a[1]!.replace(/^.*:/s, "").toLowerCase()] = entities(value!);
    }
    if (attribute.lastIndex === 0) refuse(NOT_IT);
    tag.lastIndex = attribute.lastIndex;
    yield { name: m[1]!, said, end: attribute.lastIndex };
  }
}

/** Where a relationship in this .rels part leads inside the file, in small letters. */
function targetOf(rels: string, target: string): string {
  const base = rels.replace(/(^|\/)_rels\/[^/]*$/i, "$1");
  let plain = target;
  try {
    plain = decodeURIComponent(target);
  } catch {
    // As it is written.
  }
  const path: string[] = [];
  for (const step of (plain.startsWith("/") ? plain : `${base}${plain}`).split("/")) {
    if (step === "..") path.pop();
    else if (step && step !== ".") path.push(step);
  }
  return path.join("/").toLowerCase();
}

interface Room {
  unpack: number;
  read: number;
}

function checkOffice(bytes: Uint8Array, ext: string, depth: number, room: Room): void {
  const b = latin(bytes);
  if (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50) refuse(NOT_IT);
  const read = ext === "docx" ? READ_WORD : READ_OTHER;
  const names: string[] = [];
  const zip = extractZipEntries(
    bytes,
    { maxEntries: OFFICE_MOST_PARTS, maxExpandedBytes: Math.max(1, room.unpack) },
    (name) => {
      names.push(name);
      return read.test(name) || INNER.test(name);
    },
  );
  if (!zip.ok) return refuse(zip.reason === "too_large" ? OFFICE_LARGE : NOT_IT);
  room.unpack -= zip.expandedBytes;
  const bad = (name: string) =>
    (REFUSED_PART.test(name) && !PRINTER.test(name)) ||
    (/embeddings\//i.test(name) && !/(?:\.(?:docx|xlsx|pptx|rels)|\/)$/i.test(name));
  if (names.some(bad)) refuse(OFFICE_ACTIVE);

  const inside = new Set<string>();
  for (const [name, content] of zip.entries) {
    const inner = INNER.exec(name)?.[1]?.toLowerCase();
    if (!inner) continue;
    // A chart's own table, or a file put in on purpose: as clean as the one it is in.
    if (depth >= 2) refuse(OFFICE_ACTIVE);
    checkOffice(content, inner, depth + 1, room);
    inside.add(name.toLowerCase());
  }

  const count = new Count(OFFICE_LARGE);
  let main = false;
  for (const [name, content] of zip.entries) {
    if (INNER.test(name)) continue;
    room.read -= content.length;
    if (content.length > OFFICE_MOST_PART || room.read < 0) refuse(OFFICE_LARGE);
    const xml = xmlOf(content);
    if (/^\[content_types\]\.xml$/i.test(name)) main = checkTypes(xml, OFFICE_MAIN[ext]!, count);
    else if (/\.rels$/i.test(name)) checkLinks(name, xml, inside, count);
    else if (ext === "docx") checkFields(xml, count);
    else for (const _ of elements(xml, "ddeLink|oleLink", count)) refuse(OFFICE_ACTIVE);
  }
  if (!main) refuse(NOT_IT);
}

/** A part as words. Another way of writing letters, or entities of its own, could hide what is looked for. */
function xmlOf(content: Uint8Array): string {
  if (content.includes(0)) refuse(OFFICE_ACTIVE);
  const xml = latin(content).toString("utf8");
  if (/<!(?:DOCTYPE|ENTITY)/i.test(xml)) refuse(OFFICE_ACTIVE);
  const written = /^\uFEFF?\s*<\?xml[^>]{0,200}?encoding\s*=\s*["']([^"']{0,40})/i.exec(xml)?.[1];
  if (written && !/^(?:utf-8|us-ascii|ascii)$/i.test(written)) refuse(OFFICE_ACTIVE);
  return xml;
}

/** What the parts say they are: nothing that runs, and the main part once, where its kind keeps it. */
function checkTypes(xml: string, main: { type: string; folder: string }, count: Count): boolean {
  let found = false;
  for (const { name, said } of elements(xml, "Override|Default", count)) {
    const type = (said.contenttype ?? "").toLowerCase();
    if (/macroenabled|vba|activex|oleobject|macrosheet|\+xml-template|template\.main/.test(type))
      refuse(OFFICE_ACTIVE);
    if (!/\.main\+xml$/.test(type)) continue;
    const part = (said.partname ?? "").toLowerCase().replace(/^\//, "");
    if (name !== "Override" || found || !type.endsWith(main.type) || !part.startsWith(main.folder))
      refuse(NOT_IT);
    found = true;
  }
  return found;
}

function checkLinks(rels: string, xml: string, inside: ReadonlySet<string>, count: Count): void {
  for (const { said } of elements(xml, "Relationship", count)) {
    const outside = said.targetmode?.trim().toLowerCase() === "external";
    const type = (said.type ?? "").trim().toLowerCase();
    const target = said.target ?? "";
    if (outside) {
      // A web address a person clicks, or another workbook, which Excel asks about first.
      if (!/\/(?:hyperlink|externallinkpath)$/.test(type)) refuse(OFFICE_ACTIVE);
      if (/^\s*(?:javascript|vbscript|data|ms-[a-z-]*|mhtml|res|shell|search-ms)\s*:/i.test(target))
        refuse(OFFICE_ACTIVE);
      continue;
    }
    if (
      /\/(?:vbaproject|oleobject|afchunk|control|attachedtemplate|frame|activexcontrol\w*|connections|xlmacrosheet)$/.test(
        type,
      )
    ) {
      refuse(OFFICE_ACTIVE);
    }
    const part = targetOf(rels, target);
    // A file inside is one that was checked, and links to other workbooks are where they are read.
    if (type.endsWith("/package") && !inside.has(part)) refuse(OFFICE_ACTIVE);
    if (type.endsWith("/externallink") && !/^xl\/externallinks\/[^/]+\.xml$/.test(part))
      refuse(OFFICE_ACTIVE);
  }
}

/** Fields that run or load something. Their words may be cut into pieces anywhere. */
function checkFields(xml: string, count: Count): void {
  const words: string[] = [];
  // Only a page of a report has thousands of these: few parts have any.
  for (const { name, said, end } of elements(xml, "instrText|delInstrText|fldSimple", count)) {
    if (name === "fldSimple") words.push(` ${said.instr ?? ""} `);
    else {
      const stop = xml.indexOf("<", end);
      words.push(entities(xml.slice(end, stop < 0 ? xml.length : stop)));
    }
  }
  // The address of an ordinary link may hold any of these words.
  const kinds = words.join("").replace(/HYPERLINK\s+"[^"\s]*"/gi, " ");
  if (/\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK|DATABASE)\b/i.test(kinds))
    refuse(OFFICE_ACTIVE);
}
