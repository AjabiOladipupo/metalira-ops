import "server-only";

import { refuse, type Room } from "./file-check-room";
import { plain, readXml } from "./file-check-xml";
import { readZip } from "./file-check-zip";

/**
 * Slice 14.4a: a Word, Excel or PowerPoint file that runs or loads something by itself is refused:
 * macros, ActiveX, OLE objects, data connections, DDE and INCLUDE fields, web pages and files inside
 * that aren't clean Office files themselves, and a link that isn't one a person clicks.
 */

const NOT_IT = "That file isn't what its name says it is, so it can't be sent. Choose another.";
const ACTIVE =
  "That file holds a macro, a program or a link that loads by itself, so it can't be sent. Save a plain copy, or print it to PDF, and send that.";
const HIDDEN =
  "That file is made in a way that can't be checked. Save a plain copy, or print it to PDF, and send that.";
const LARGE =
  "That file unpacks to far more than its size, so it can't be checked. Send a PDF of it.";

/** What each kind's main part says it is, and the folder it is in. */
const MAIN: Record<string, { type: string; folder: string }> = {
  docx: { type: "wordprocessingml.document.main+xml", folder: "word/" },
  xlsx: { type: "spreadsheetml.sheet.main+xml", folder: "xl/" },
  pptx: { type: "presentationml.presentation.main+xml", folder: "ppt/" },
};
const MOST_PARTS = 5_000;
/** Of the file and every file inside it, together: many small ones could each unpack to a lot. */
const MOST_UNPACKED = 100 * 1024 * 1024;
/** Parts read as words: one, and all of them. A sheet's cells are only unpacked and counted. */
const MOST_PART = 10 * 1024 * 1024;
const MOST_READ = 30 * 1024 * 1024;

const INNER = /\.(docx|xlsx|pptx)$/i;
/** Every part of a Word file: a field can be in any of them. Of the others, what links and names parts. */
const READ_WORD = /(?:\.xml|\.rels)$/i;
const READ_OTHER = /(?:^\[content_types\]\.xml|\.rels|^xl\/externallinks\/[^/]+\.xml)$/i;
const REFUSED_PART =
  /vbaproject|vbadata|macrosheets\/|activex|ctrlprops\/|oleobject|^xl\/connections\.xml$|\.(?:bin|exe|dll|com|scr|bat|cmd|ps1|vbs|js|jse|wsf|hta|msi|jar|lnk|html?|mht|mhtml|xhtml|svgz|rtf|swf|zip|rar|7z|iso|docm|dotm|dotx|xlsm|xltm|xltx|xlam|xlsb|pptm|potm|potx|ppam|ppsm|doc|xls|ppt)$/i;
/** Printer settings are the one .bin an ordinary spreadsheet or document holds. */
const PRINTER = /^(?:xl|word|ppt)\/printersettings\/printersettings\d*\.bin$/i;

interface Limits {
  unpack: { left: number };
  read: { left: number };
}

export function checkOffice(b: Buffer, ext: string, room: Room): Promise<void> {
  return check(b, ext, 0, room, { unpack: { left: MOST_UNPACKED }, read: { left: MOST_READ } });
}

async function check(
  b: Buffer,
  ext: string,
  depth: number,
  room: Room,
  limits: Limits,
): Promise<void> {
  if (b.length < 4 || b.readUInt32LE(0) !== 0x04034b50) refuse(NOT_IT);
  const read = ext === "docx" ? READ_WORD : READ_OTHER;
  const { names, kept } = await readZip(b, room, {
    mostParts: MOST_PARTS,
    unpack: limits.unpack,
    keep: (name) => read.test(name) || INNER.test(name),
    notIt: NOT_IT,
    tooMuch: LARGE,
  });
  const bad = (name: string) =>
    (REFUSED_PART.test(name) && !PRINTER.test(name)) ||
    (/embeddings\//i.test(name) && !/(?:\.(?:docx|xlsx|pptx|rels)|\/)$/i.test(name));
  if (names.some(bad)) refuse(ACTIVE);

  const inside = new Set<string>();
  for (const [name, content] of kept) {
    const inner = INNER.exec(name)?.[1]?.toLowerCase();
    if (!inner) continue;
    // A chart's own table, or a file put in on purpose: as clean as the one it is in.
    if (depth >= 2) refuse(ACTIVE);
    await check(content, inner, depth + 1, room, limits);
    inside.add(name.toLowerCase());
  }

  let main = false;
  const outside = new Map<string, Outside>();
  const templates: { rels: string; id: string }[] = [];
  for (const [name, content] of kept) {
    if (INNER.test(name)) continue;
    limits.read.left -= content.length;
    if (content.length > MOST_PART || limits.read.left < 0) refuse(LARGE);
    // Letters written two bytes each would hide every word looked for.
    if (content.includes(0)) refuse(HIDDEN);
    // Two bytes a letter, where any isn't plain.
    room.take(content.length * 2);
    const xml = content.toString("utf8");
    if (/^\[content_types\]\.xml$/i.test(name)) main = checkTypes(xml, MAIN[ext]!);
    else if (/\.rels$/i.test(name)) {
      outside.set(name.toLowerCase(), checkLinks(name, xml, inside));
    } else {
      const rels = `${name.replace(/([^/]*)$/, "_rels/$1")}.rels`.toLowerCase();
      for (const id of checkPart(xml, ext === "docx")) templates.push({ rels, id });
    }
  }
  // It is a template because the part says so, whatever its relationship is called.
  for (const { rels, id } of templates) {
    const target = outside.get(rels)?.get(id);
    if (target === undefined || !localPath(target)) refuse(ACTIVE);
  }
  if (!main) refuse(NOT_IT);
}

/** What the parts say they are: nothing that runs, and the main part once, where its kind keeps it. */
function checkTypes(xml: string, main: { type: string; folder: string }): boolean {
  let found = false;
  for (const piece of readXml(xml, HIDDEN)) {
    if (piece.type !== "open" || (piece.name !== "Override" && piece.name !== "Default")) continue;
    const said = piece.said();
    const type = (said.contenttype ?? "").trim().toLowerCase();
    if (/macroenabled|vba|activex|oleobject|macrosheet|template/.test(type)) refuse(ACTIVE);
    const part =
      (piece.name === "Override" ? said.partname : `.${said.extension}`)?.toLowerCase() ?? "";
    // Words under another ending would be passed over. A drawing in SVG is a picture.
    if (
      /xml$/.test(type) &&
      !/\.(?:xml|rels)$/.test(part) &&
      !(type === "image/svg+xml" && part.endsWith(".svg"))
    ) {
      refuse(HIDDEN);
    }
    if (!/\.main\+xml$/.test(type)) continue;
    if (piece.name !== "Override" || found || !type.endsWith(main.type)) refuse(NOT_IT);
    if (!part.replace(/^\//, "").startsWith(main.folder)) refuse(NOT_IT);
    found = true;
  }
  return found;
}

/** Where a relationship in this .rels part leads inside the file, in small letters. */
function targetOf(rels: string, target: string): string {
  const base = rels.replace(/(^|\/)_rels\/[^/]*$/i, "$1");
  let path = target;
  try {
    path = decodeURIComponent(target);
  } catch {
    // As it is written.
  }
  const steps: string[] = [];
  for (const step of (path.startsWith("/") ? path : `${base}${path}`).split("/")) {
    if (step === "..") steps.pop();
    else if (step && step !== ".") steps.push(step);
  }
  return steps.join("/").toLowerCase();
}

/**
 * A letter made from the company's own template says where that template was kept. A place on this
 * computer is no harm; one that could be fetched is refused, and so is any address not plainly local.
 */
function localPath(target: string): boolean {
  let path: string;
  try {
    // A slash, a colon or a percent sign written as a code isn't something Word writes.
    if (/%(?:2f|5c|3a|25|[01][0-9a-f]|7f)/i.test(target)) return false;
    path = decodeURIComponent(target).normalize("NFKC");
  } catch {
    return false;
  }
  if (/[\p{Cc}<>"|?*]/u.test(path)) return false;
  // A Mac's own folders, and no way out of them: /Volumes is often another computer.
  if (/^file:\/\/\/Users(?:\/(?!\.\.?(?:\/|$))[^\\/:]+)+$/i.test(path)) return true;
  // C:\Letters\Head.dotx, file:///C:/Letters/Head.dotx, or Head.dotx.
  return /^(?:(?:file:\/\/\/)?[a-z]:[\\/][^:]*|[^\\/:]+)$/i.test(path);
}

/** Where a part's relationships lead outside the file, by id in small letters. */
type Outside = Map<string, string>;

function checkLinks(rels: string, xml: string, inside: ReadonlySet<string>): Outside {
  const outside: Outside = new Map();
  const ids = new Set<string>();
  for (const piece of readXml(xml, HIDDEN)) {
    if (piece.type !== "open" || piece.name !== "Relationship") continue;
    const said = piece.said();
    const mode = said.targetmode?.trim().toLowerCase() ?? "internal";
    const type = (said.type ?? "").trim().toLowerCase();
    const target = said.target ?? "";
    const id = (said.id ?? "").trim().toLowerCase();
    if (ids.has(id)) refuse(HIDDEN);
    ids.add(id);
    if (mode === "external") {
      outside.set(id, target);
      if (type.endsWith("/attachedtemplate")) {
        if (!localPath(target)) refuse(ACTIVE);
        continue;
      }
      // A web address a person clicks, or another workbook, which Excel asks about first.
      if (!/\/(?:hyperlink|externallinkpath)$/.test(type)) refuse(ACTIVE);
      if (/^\s*(?:javascript|vbscript|data|ms-[a-z-]*|mhtml|res|shell|search-ms)\s*:/i.test(target))
        refuse(ACTIVE);
      continue;
    }
    if (mode !== "internal") refuse(HIDDEN);
    if (
      /\/(?:vbaproject|oleobject|afchunk|control|attachedtemplate|frame|activexcontrol\w*|connections|xlmacrosheet)$/.test(
        type,
      )
    ) {
      refuse(ACTIVE);
    }
    const part = targetOf(rels, target);
    // A file inside is one that was checked, and links to other workbooks are where they are read.
    if (type.endsWith("/package") && !inside.has(part)) refuse(ACTIVE);
    if (type.endsWith("/externallink") && !/^xl\/externallinks\/[^/]+\.xml$/.test(part))
      refuse(ACTIVE);
  }
  return outside;
}

const FIELD = /^(?:del)?instrText$/i;

/**
 * Fields that run or load something, in a Word part; links to programs, in Excel's. A field's words may be
 * cut into pieces anywhere, by a tag or a comment: they are put together again. Gives the ids of the
 * templates the part names.
 */
function checkPart(xml: string, word: boolean): string[] {
  const templates: string[] = [];
  const words: string[] = [];
  let field = false;
  for (const piece of readXml(xml, HIDDEN)) {
    if (piece.type === "text") {
      if (field) words.push(plain(xml.slice(piece.from, piece.to), HIDDEN));
    } else if (piece.type === "close") {
      if (FIELD.test(piece.name)) field = false;
    } else if (!word) {
      if (/^(?:ddeLink|oleLink)$/i.test(piece.name)) refuse(ACTIVE);
    } else if (/^attachedTemplate$/i.test(piece.name)) {
      templates.push((piece.said().id ?? "").trim().toLowerCase());
    } else if (FIELD.test(piece.name)) field = !piece.closed;
    else if (/^fldSimple$/i.test(piece.name)) words.push(` ${piece.said().instr ?? ""} `);
  }
  if (words.length === 0) return templates;
  // The address of an ordinary link may hold any of these words.
  const kinds = words.join("").replace(/HYPERLINK\s+"[^"\s]*"/gi, " ");
  if (/\b(?:DDE|DDEAUTO|INCLUDETEXT|INCLUDEPICTURE|IMPORT|LINK|DATABASE)\b/i.test(kinds))
    refuse(ACTIVE);
  return templates;
}
