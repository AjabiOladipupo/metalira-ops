/**
 * A tiny `.xlsx` writer that writes its zip the way streaming writers do (slice 6.4b): every
 * entry has general-purpose flag bit 3 set and a data descriptor (with its signature) after the
 * deflated data; the central directory holds the real values. By default the local header also
 * carries the sizes and CRC (as the bank's export does): the parser's streaming unzipper then
 * trusts those sizes, never reads the descriptor and stops at it with "invalid signature".
 * `localSizes: false` writes zeros there instead, as most streaming writers do.
 *
 * Cells: a string is a shared-string text cell, `{ n: "46325.5" }` a number cell whose stored
 * digits are exactly the given text, `null` an empty cell. Used by the unit tests and by
 * scripts/generate-statement-fixtures.ts. Test and script code only.
 */
import { crc32, deflateRawSync } from "node:zlib";

export type StreamingCell = string | { n: string } | null;

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function columnName(index: number): string {
  let n = index + 1;
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

function sheetParts(rows: readonly (readonly StreamingCell[])[], merges: readonly string[]) {
  const strings: string[] = [];
  const index = new Map<string, number>();
  const stringId = (text: string) => {
    let id = index.get(text);
    if (id === undefined) {
      id = strings.length;
      strings.push(text);
      index.set(text, id);
    }
    return id;
  };
  const rowXml = rows
    .map((row, r) => {
      const cells = row
        .map((cell, c) => {
          if (cell === null) return "";
          const ref = `${columnName(c)}${r + 1}`;
          if (typeof cell === "string") return `<c r="${ref}" t="s"><v>${stringId(cell)}</v></c>`;
          return `<c r="${ref}"><v>${cell.n}</v></c>`;
        })
        .join("");
      return `<row r="${r + 1}">${cells}</row>`;
    })
    .join("");
  const mergeXml =
    merges.length === 0
      ? ""
      : `<mergeCells count="${merges.length}">${merges.map((m) => `<mergeCell ref="${m}"/>`).join("")}</mergeCells>`;
  const sheet = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rowXml}</sheetData>${mergeXml}</worksheet>`;
  const shared = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="${strings.length}" uniqueCount="${strings.length}">${strings
    .map((s) => `<si><t xml:space="preserve">${escapeXml(s)}</t></si>`)
    .join("")}</sst>`;
  return { sheet, shared };
}

const CONTENT_TYPES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/><Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/></Types>`;
const ROOT_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`;
const WORKBOOK = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Sheet1" sheetId="1" r:id="rId1"/></sheets></workbook>`;
const WORKBOOK_RELS = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/><Relationship Id="rId3" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`;
const STYLES = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="1"><font/></fonts><fills count="1"><fill/></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="1"><xf/></cellXfs></styleSheet>`;

/** Zips `files` with a data descriptor after every entry (flag bit 3). */
export function zipWithDataDescriptors(
  files: readonly [string, Uint8Array][],
  options: { localSizes?: boolean } = {},
): Uint8Array {
  const localSizes = options.localSizes ?? true;
  const encoder = new TextEncoder();
  const chunks: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of files) {
    const nameBytes = encoder.encode(name);
    const data = deflateRawSync(content);
    const crc = crc32(content);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, 0x04034b50, true);
    lv.setUint16(4, 20, true);
    lv.setUint16(6, 0x0808, true); // data descriptor + UTF-8
    lv.setUint16(8, 8, true);
    if (localSizes) {
      lv.setUint32(14, crc, true);
      lv.setUint32(18, data.length, true);
      lv.setUint32(22, content.length, true);
    }
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);
    const descriptor = new Uint8Array(16);
    const dv = new DataView(descriptor.buffer);
    dv.setUint32(0, 0x08074b50, true);
    dv.setUint32(4, crc, true);
    dv.setUint32(8, data.length, true);
    dv.setUint32(12, content.length, true);

    const record = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(record.buffer);
    cv.setUint32(0, 0x02014b50, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0808, true);
    cv.setUint16(10, 8, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, data.length, true);
    cv.setUint32(24, content.length, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    record.set(nameBytes, 46);

    chunks.push(local, data, descriptor);
    central.push(record);
    offset += local.length + data.length + descriptor.length;
  }
  const centralSize = central.reduce((sum, r) => sum + r.length, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, 0x06054b50, true);
  ev.setUint16(8, files.length, true);
  ev.setUint16(10, files.length, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);
  const out = new Uint8Array(offset + centralSize + 22);
  let at = 0;
  for (const part of [...chunks, ...central, eocd]) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** A one-sheet `.xlsx` whose zip uses data descriptors. */
export function streamingXlsx(
  rows: readonly (readonly StreamingCell[])[],
  options: { merges?: readonly string[]; localSizes?: boolean } = {},
): Uint8Array {
  const merges = options.merges ?? [];
  const { sheet, shared } = sheetParts(rows, merges);
  const enc = new TextEncoder();
  return zipWithDataDescriptors(
    [
      ["[Content_Types].xml", enc.encode(CONTENT_TYPES)],
      ["_rels/.rels", enc.encode(ROOT_RELS)],
      ["xl/workbook.xml", enc.encode(WORKBOOK)],
      ["xl/_rels/workbook.xml.rels", enc.encode(WORKBOOK_RELS)],
      ["xl/styles.xml", enc.encode(STYLES)],
      ["xl/sharedStrings.xml", enc.encode(shared)],
      ["xl/worksheets/sheet1.xml", enc.encode(sheet)],
    ],
    { localSizes: options.localSizes },
  );
}
