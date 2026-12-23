import "server-only";

import { inflateSync } from "node:zlib";

import { refuse, type Room } from "./file-check-room";

/**
 * Slice 14.4a: a PDF that runs, launches, sends or carries something is refused.
 *
 * 1. The words that do it are searched for in the whole file, inside pictures, words and comments too,
 *    so nothing depends on where this and a reader each think an object begins.
 * 2. Objects may also be packed, where that search can't see. The file is read piece by piece; every
 *    stream that packs objects is unpacked, whole, and searched. The two names that say a stream does
 *    (/ObjStm and /First) are refused anywhere a piece-by-piece reading doesn't meet them: in a comment,
 *    in words, or in another stream's bytes. So none is passed over.
 * 3. One that can't be unpacked can't be looked at, and is refused.
 */

const NOT_IT = "That file isn't what its name says it is, so it can't be sent. Choose another.";
const ACTIVE =
  "That PDF holds a script, a form or another file inside, so it can't be sent. Open it, print it to a new PDF, and send that.";
const LOCKED =
  "That PDF is locked with a password, so it can't be checked. Save a copy without the password and send that.";
const BROKEN = "That PDF isn't whole. Save it again and send that.";
const HIDDEN =
  "That PDF is made in a way that can't be checked. Open it, print it to a new PDF, and send that.";

/** A PDF may write any letter of a name as #xx. */
const letters = (name: string) =>
  [...name]
    .map((c) => {
      const hex = c
        .charCodeAt(0)
        .toString(16)
        .replace(/[a-f]/g, (h) => `[${h}${h.toUpperCase()}]`);
      return `(?:${c}|#${hex})`;
    })
    .join("");
/** What ends a name. */
const END = "(?![^\\s\\0()<>[\\]{}/%])";
const named = (...names: string[]) => `/(?:${names.map(letters).join("|")})${END}`;

const NEVER = named(
  "JavaScript",
  "Launch",
  "EmbeddedFile",
  "EmbeddedFiles",
  "RichMedia",
  "Rendition",
  "ImportData",
  "SubmitForm",
  "XFA",
);
/** Too long to turn up by chance in a picture's bytes. */
const NEVER_ANYWHERE = new RegExp(NEVER);
/** /JS is short, so only where objects were packed. In the open, a script needs one of the others too. */
const NEVER_PACKED = new RegExp(`${NEVER}|${named("JS")}`);
const ENCRYPT = new RegExp(named("Encrypt"));
const PACKS = new RegExp(named("ObjStm", "First"));

/** What is said about a stream, and matters here. */
const SAID = [
  "ObjStm",
  "First",
  "N",
  "Filter",
  "FlateDecode",
  "DecodeParms",
  "ASCIIHexDecode",
  "ASCII85Decode",
  "LZWDecode",
  "RunLengthDecode",
  "Crypt",
] as const;
type Said = (typeof SAID)[number];
const UNREADABLE: readonly Said[] = [
  "DecodeParms",
  "ASCIIHexDecode",
  "ASCII85Decode",
  "LZWDecode",
  "RunLengthDecode",
  "Crypt",
];
/** The next thing that matters: a comment, words, a dictionary's ends, a keyword, or a name of the above. */
const NEXT = new RegExp(
  `%|\\(|<<|>>|<|(?<![A-Za-z])stream|(?<![A-Za-z])(?:end)?obj(?![A-Za-z])|/(?:${SAID.map((n) => `(${letters(n)})`).join("|")})${END}`,
  "g",
);
const LINE_END = /[ \t\0\f]*(?:\r\n|\n|\r)/y;
const NULL = /[\s\0]*null(?![A-Za-z])/y;

/** Objects unpacked from one PDF, together. */
const MOST_UNPACKED = 20 * 1024 * 1024;

export function checkPdf(b: Buffer, room: Room): void {
  if (!b.subarray(0, 5).equals(Buffer.from("%PDF-"))) refuse(NOT_IT);
  if (!b.includes("%%EOF", Math.max(0, b.length - 4096))) refuse(BROKEN);
  room.take(b.length);
  const text = b.toString("latin1");
  if (NEVER_ANYWHERE.test(text)) refuse(ACTIVE);
  if (ENCRYPT.test(text)) refuse(LOCKED);
  if (PACKS.test(text)) checkPacked(b, text, room);
}

function checkPacked(b: Buffer, text: string, room: Room): void {
  let said = new Set<Said>();
  let depth = 0;
  let left = MOST_UNPACKED;
  const apart = (from: number, to: number) => {
    if (PACKS.test(text.slice(from, to))) refuse(HIDDEN);
  };
  NEXT.lastIndex = 0;
  for (let m = NEXT.exec(text); m; m = NEXT.exec(text)) {
    const what = m[0];
    if (what === "%") {
      const end = lineEnd(text, m.index);
      apart(m.index, end);
      NEXT.lastIndex = end;
    } else if (what === "(") {
      const end = wordsEnd(text, m.index);
      apart(m.index, end);
      NEXT.lastIndex = end;
    } else if (what === "<") {
      const close = text.indexOf(">", m.index);
      const end = close < 0 ? text.length : close + 1;
      apart(m.index, end);
      NEXT.lastIndex = end;
    } else if (what === "<<") depth += 1;
    else if (what === ">>") depth = Math.max(0, depth - 1);
    else if (what === "obj" || what === "endobj") {
      // What is said inside a dictionary is still being said.
      if (depth === 0) said = new Set();
    } else if (what === "stream") {
      LINE_END.lastIndex = NEXT.lastIndex;
      const line = LINE_END.exec(text);
      const from = line ? LINE_END.lastIndex : NEXT.lastIndex;
      const end = text.indexOf("endstream", from);
      if (end < 0) refuse(HIDDEN);
      apart(from, end);
      if (said.has("ObjStm") || (said.has("First") && said.has("N"))) {
        // A reader may begin somewhere else when the line isn't ended.
        if (!line) refuse(HIDDEN);
        left -= checkObjects(b.subarray(from), end - from, said, left, room);
      }
      said = new Set();
      depth = 0;
      NEXT.lastIndex = end + 9;
    } else {
      const name = SAID[m.slice(1).findIndex((g) => g !== undefined)]!;
      NULL.lastIndex = NEXT.lastIndex;
      if (name !== "DecodeParms" || !NULL.test(text)) said.add(name);
    }
  }
}

function lineEnd(text: string, from: number): number {
  for (let i = from; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 0x0a || c === 0x0d) return i;
  }
  return text.length;
}

/** Where words in brackets end: brackets inside them pair up, and a backslash takes the next letter. */
function wordsEnd(text: string, from: number): number {
  let depth = 0;
  for (let i = from; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    if (c === 0x5c) i += 1;
    else if (c === 0x28) depth += 1;
    else if (c === 0x29) {
      depth -= 1;
      if (depth === 0) return i + 1;
    }
  }
  return text.length;
}

/** The bytes unpacked. */
function checkObjects(
  packed: Buffer,
  length: number,
  said: ReadonlySet<Said>,
  left: number,
  room: Room,
): number {
  if (UNREADABLE.some((name) => said.has(name))) refuse(HIDDEN);
  let objects: Buffer;
  if (said.has("FlateDecode")) {
    try {
      // To its own end, wherever the word `endstream` stands. One that has no end is refused.
      objects = inflateSync(packed, { maxOutputLength: Math.max(1, left) });
    } catch {
      return refuse(HIDDEN);
    }
  } else {
    if (said.has("Filter")) refuse(HIDDEN);
    objects = packed.subarray(0, length);
  }
  room.take(objects.length * 2);
  const text = objects.toString("latin1");
  // Packed objects begin with where each is. Anything else was read wrongly here.
  if (!/^[\s\0]*(?:$|\d+[\s\0]+\d+(?:[\s\0]|$))/.test(text.slice(0, 200))) refuse(HIDDEN);
  if (NEVER_PACKED.test(text)) refuse(ACTIVE);
  return objects.length;
}
