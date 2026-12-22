/**
 * Strips camera metadata from an incident photo before it is stored (slice L2.17, security review
 * M3; allowlists from security review L-A, FU.1). The phone redraws every photo on a canvas,
 * which already drops EXIF, but the server never trusts that. It keeps only what a picture needs
 * and drops everything else:
 *
 * - JPEG: APP0 (JFIF), APP2 (ICC profile), APP14 (Adobe), the quantisation and Huffman tables,
 *   the frame headers, restart intervals, the scans with their data and restart markers. Every
 *   other APPn segment (EXIF, XMP, IPTC, maker notes, anything) and every comment (COM) is
 *   dropped, wherever it sits, between scans too. The file ends at its first end-of-image marker:
 *   bytes after it are dropped. A JPEG needs a frame header before its first scan and at least
 *   one scan; arithmetic-coding tables (DAC), DNL, DHP and EXP are refused (security review L5).
 * - WebP: the chunks VP8, VP8L, VP8X, ALPH and ICCP (exact case). Every other chunk (EXIF, XMP,
 *   or a look-alike such as `exif`) is dropped, the VP8X flags no longer announce EXIF or XMP,
 *   and the RIFF size is set to what is kept. Bytes after the RIFF are dropped. A WebP needs
 *   exactly one VP8 or VP8L chunk; an animation (ANIM or ANMF) is refused (security review L5).
 *
 * The picture's own data is copied byte for byte. Bytes that don't parse cleanly are refused
 * (null), never stored as they came. Isomorphic: no I/O.
 */

export interface StripOptions {
  /**
   * For a profile picture, which the browser redraws small, so it needs nothing but the picture.
   * Drops the colour profile (ICC, which can name the device) and JPEG's JFIF block (which can
   * hold a thumbnail), cuts JPEG's Adobe block to its own 12 bytes, and refuses a JPEG with a
   * restart marker outside a scan or with two frame headers. Off for incident photos.
   */
  pictureOnly?: boolean;
}

const JPEG_SOI = 0xd8;
const JPEG_EOI = 0xd9;
const JPEG_SOS = 0xda;

/** DAC, DNL, DHP and EXP: never in a photo the phone makes; refused (security review L5). */
const JPEG_REFUSED: ReadonlySet<number> = new Set([0xcc, 0xdc, 0xde, 0xdf]);

/** The Adobe block's own length: how the colours are stored. Anything after it is extra. */
const ADOBE_BODY = 12;

/** The APPn segments kept, each only with its own signature at the start of its body. */
const JPEG_APP_SIGNATURES: ReadonlyMap<number, readonly number[]> = new Map([
  [0xe0, ascii("JFIF\0")],
  [0xe2, ascii("ICC_PROFILE\0")],
  [0xee, ascii("Adobe")],
]);

function ascii(s: string): number[] {
  return Array.from(s, (c) => c.charCodeAt(0));
}

/** A restart marker, RST0 to RST7. */
function restart(marker: number): boolean {
  return marker >= 0xd0 && marker <= 0xd7;
}

/** A frame header SOF0 to SOF15 (not DHT C4, JPG C8 or DAC CC). */
function frameHeader(marker: number): boolean {
  return marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;
}

/** Whether a segment with a length is kept: tables, frame headers, DRI and the signed APPn. */
function keepJpegSegment(marker: number, body: Uint8Array): boolean {
  // DQT, DHT, DRI.
  if (marker === 0xdb || marker === 0xc4 || marker === 0xdd) return true;
  if (frameHeader(marker)) return true;
  const signature = JPEG_APP_SIGNATURES.get(marker);
  if (!signature || body.length < signature.length) return false;
  return signature.every((b, k) => body[k] === b);
}

/**
 * Where a scan's entropy-coded data ends: at the first 0xFF that is not stuffing (0xFF 0x00) and
 * not a restart marker. Null when the file ends first.
 */
function scanEnd(bytes: Uint8Array, from: number): number | null {
  let k = from;
  while (k < bytes.length) {
    if (bytes[k] !== 0xff) {
      k += 1;
      continue;
    }
    const next = bytes[k + 1];
    if (next === undefined) return null;
    if (next === 0x00 || restart(next)) {
      k += 2;
      continue;
    }
    return k;
  }
  return null;
}

/** The JPEG with only the allowlisted segments, cut at its end-of-image marker, or null. */
export function stripJpegMetadata(
  bytes: Uint8Array,
  { pictureOnly = false }: StripOptions = {},
): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== JPEG_SOI) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let sawFrame = false;
  let sawScan = false;
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    // Fill bytes: any number of 0xFF before a marker (dropped).
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j += 1;
    if (j >= bytes.length) return null;
    const marker = bytes[j]!;
    if (marker === 0x00 || marker === JPEG_SOI || JPEG_REFUSED.has(marker)) return null;
    if (marker === JPEG_EOI) {
      if (!sawFrame || !sawScan) return null;
      kept.push(bytes.subarray(j - 1, j + 1));
      return join(kept);
    }
    if (restart(marker)) {
      // Inside a scan these were read with its data (scanEnd).
      if (pictureOnly) return null;
      kept.push(bytes.subarray(j - 1, j + 1));
      i = j + 1;
      continue;
    }
    if (marker === 0x01) {
      // TEM: stands alone, carries nothing; dropped.
      i = j + 1;
      continue;
    }
    if (j + 2 >= bytes.length) return null;
    const length = (bytes[j + 1]! << 8) | bytes[j + 2]!;
    if (length < 2 || j + 1 + length > bytes.length) return null;
    const end = j + 1 + length;
    if (marker === JPEG_SOS) {
      if (!sawFrame) return null;
      sawScan = true;
      const dataEnd = scanEnd(bytes, end);
      if (dataEnd === null) return null;
      kept.push(bytes.subarray(j - 1, dataEnd));
      i = dataEnd;
      continue;
    }
    if (frameHeader(marker)) {
      if (pictureOnly && sawFrame) return null;
      sawFrame = true;
    }
    const body = bytes.subarray(j + 3, end);
    if (keepJpegSegment(marker, body)) {
      if (!pictureOnly || marker < 0xe0) {
        kept.push(bytes.subarray(j - 1, end));
      } else if (marker === 0xee && body.length >= ADOBE_BODY) {
        kept.push(new Uint8Array([0xff, 0xee, 0, ADOBE_BODY + 2, ...body.subarray(0, ADOBE_BODY)]));
      }
    }
    i = end;
  }
  return null;
}

const fourCC = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);

function readU32(bytes: Uint8Array, at: number): number {
  return (
    (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0
  );
}

function writeU32(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = value & 0xff;
  bytes[at + 1] = (value >>> 8) & 0xff;
  bytes[at + 2] = (value >>> 16) & 0xff;
  bytes[at + 3] = (value >>> 24) & 0xff;
}

/** The WebP chunks kept, by their exact four-character code. */
const WEBP_KEPT_CHUNKS: ReadonlySet<string> = new Set(["VP8 ", "VP8L", "VP8X", "ALPH", "ICCP"]);

/** Animation chunks: an incident photo is one still picture (security review L5). */
const WEBP_REFUSED_CHUNKS: ReadonlySet<string> = new Set(["ANIM", "ANMF"]);

/** VP8X flags: bit 3 says an EXIF chunk follows, bit 2 an XMP chunk. */
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;
/** Bit 5: a colour profile chunk follows. */
const VP8X_ICC = 0x20;

/** The WebP with only the allowlisted chunks, or null when the RIFF container doesn't parse. */
export function stripWebpMetadata(
  bytes: Uint8Array,
  { pictureOnly = false }: StripOptions = {},
): Uint8Array | null {
  if (bytes.length < 12 || fourCC(bytes, 0) !== "RIFF" || fourCC(bytes, 8) !== "WEBP") {
    return null;
  }
  const riffEnd = 8 + readU32(bytes, 4);
  if (riffEnd > bytes.length || riffEnd < 12) return null;
  const kept: Uint8Array[] = [];
  let pictures = 0;
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) return null;
    const id = fourCC(bytes, i);
    const size = readU32(bytes, i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > riffEnd) return null;
    if (WEBP_REFUSED_CHUNKS.has(id)) return null;
    if (id === "VP8 " || id === "VP8L") pictures += 1;
    if (id === "VP8X") {
      if (size < 10) return null;
      const chunk = bytes.slice(i, end);
      chunk[8] = chunk[8]! & ~(VP8X_EXIF | VP8X_XMP | (pictureOnly ? VP8X_ICC : 0));
      kept.push(chunk);
    } else if (WEBP_KEPT_CHUNKS.has(id) && !(pictureOnly && id === "ICCP")) {
      kept.push(bytes.subarray(i, end));
    }
    i = end;
  }
  if (pictures !== 1) return null;
  const body = join(kept);
  const out = new Uint8Array(12 + body.length);
  out.set(bytes.subarray(0, 12), 0);
  writeU32(out, 4, 4 + body.length);
  out.set(body, 12);
  return out;
}

/** The photo without camera metadata, by its sniffed type, or null when it can't be cleaned. */
export function stripImageMetadata(bytes: Uint8Array, ext: "jpg" | "webp"): Uint8Array | null {
  return ext === "jpg" ? stripJpegMetadata(bytes) : stripWebpMetadata(bytes);
}

function join(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}
