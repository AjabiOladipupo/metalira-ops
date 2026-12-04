/**
 * Strips camera metadata from an incident photo before it is stored (slice L2.17, security review
 * M3). The phone redraws every photo on a canvas, which already drops EXIF, but the server never
 * trusts that: a JPEG loses its APP1 (EXIF, XMP) and APP13 (Photoshop IPTC) segments, a WebP its
 * `EXIF` and `XMP ` chunks (and the VP8X flags that announce them). The picture's own data is
 * copied byte for byte. Bytes that don't parse cleanly are refused (null), never stored as they
 * came. Isomorphic: no I/O.
 */

const JPEG_APP1 = 0xe1;
const JPEG_APP13 = 0xed;
const JPEG_SOS = 0xda;
const JPEG_EOI = 0xd9;

/** Markers that stand alone, with no length after them: TEM and RST0 to RST7. */
function standalone(marker: number): boolean {
  return marker === 0x01 || (marker >= 0xd0 && marker <= 0xd7);
}

/** The JPEG without its APP1 and APP13 segments, or null when the segments don't parse. */
export function stripJpegMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 4 || bytes[0] !== 0xff || bytes[1] !== 0xd8) return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 2)];
  let i = 2;
  while (i < bytes.length) {
    if (bytes[i] !== 0xff) return null;
    // Fill bytes: any number of 0xFF before a marker.
    let j = i;
    while (j < bytes.length && bytes[j] === 0xff) j += 1;
    if (j >= bytes.length) return null;
    const marker = bytes[j]!;
    if (marker === 0x00) return null;
    if (marker === JPEG_EOI) {
      kept.push(bytes.subarray(j - 1, j + 1));
      return join(kept);
    }
    if (standalone(marker)) {
      kept.push(bytes.subarray(j - 1, j + 1));
      i = j + 1;
      continue;
    }
    if (j + 2 >= bytes.length) return null;
    const length = (bytes[j + 1]! << 8) | bytes[j + 2]!;
    if (length < 2 || j + 1 + length > bytes.length) return null;
    const end = j + 1 + length;
    if (marker === JPEG_SOS) {
      // The scan and everything after it is picture data, copied as it is. Inside scan data an
      // 0xFF is always followed by 0x00 or a restart marker, so an APP1 or APP13 marker there is
      // a real segment hidden after the first scan: refused.
      const rest = bytes.subarray(j - 1);
      for (let k = 2 + length; k + 1 < rest.length; k += 1) {
        if (rest[k] === 0xff && (rest[k + 1] === JPEG_APP1 || rest[k + 1] === JPEG_APP13)) {
          return null;
        }
      }
      kept.push(rest);
      return join(kept);
    }
    if (marker !== JPEG_APP1 && marker !== JPEG_APP13) kept.push(bytes.subarray(j - 1, end));
    i = end;
  }
  return null;
}

const fourCC = (bytes: Uint8Array, at: number) =>
  String.fromCharCode(bytes[at]!, bytes[at + 1]!, bytes[at + 2]!, bytes[at + 3]!);

function readU32(bytes: Uint8Array, at: number): number {
  return (bytes[at]! | (bytes[at + 1]! << 8) | (bytes[at + 2]! << 16) | (bytes[at + 3]! << 24)) >>> 0;
}

function writeU32(bytes: Uint8Array, at: number, value: number): void {
  bytes[at] = value & 0xff;
  bytes[at + 1] = (value >>> 8) & 0xff;
  bytes[at + 2] = (value >>> 16) & 0xff;
  bytes[at + 3] = (value >>> 24) & 0xff;
}

/** VP8X flags: bit 3 says an EXIF chunk follows, bit 2 an XMP chunk. */
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

/** The WebP without its EXIF and XMP chunks, or null when the RIFF container doesn't parse. */
export function stripWebpMetadata(bytes: Uint8Array): Uint8Array | null {
  if (bytes.length < 12 || fourCC(bytes, 0) !== "RIFF" || fourCC(bytes, 8) !== "WEBP") {
    return null;
  }
  const riffEnd = 8 + readU32(bytes, 4);
  if (riffEnd > bytes.length || riffEnd < 12) return null;
  const kept: Uint8Array[] = [];
  let i = 12;
  while (i < riffEnd) {
    if (i + 8 > riffEnd) return null;
    const id = fourCC(bytes, i);
    const size = readU32(bytes, i + 4);
    const end = i + 8 + size + (size % 2);
    if (end > riffEnd) return null;
    if (id === "VP8X") {
      if (size < 10) return null;
      const chunk = bytes.slice(i, end);
      chunk[8] = chunk[8]! & ~(VP8X_EXIF | VP8X_XMP);
      kept.push(chunk);
    } else if (id !== "EXIF" && id !== "XMP ") {
      kept.push(bytes.subarray(i, end));
    }
    i = end;
  }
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
