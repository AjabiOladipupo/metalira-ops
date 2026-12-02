import "server-only";

import { crc32, inflateRawSync } from "node:zlib";

/**
 * Zip-bomb guard for `.xlsx` uploads. An `.xlsx` file is a zip archive; a few kilobytes of
 * deflated XML can expand to gigabytes. Before the spreadsheet parser sees the file, this walks
 * the archive and inflates every entry with Node's own zlib under a hard output cap, so the real
 * (not the declared) expanded size is checked.
 *
 * It also requires the local entries to sit back to back from byte 0 up to the central
 * directory, exactly as the central directory lists them, so a streaming unzipper can't find an
 * entry this check didn't see.
 *
 * `extractZipEntries` (slice 6.4b) runs the same walk and also hands back the inflated entries
 * it checked, read through the central directory. Archives written by streaming writers set
 * general-purpose flag bit 3 and put each entry's sizes in a data descriptor after its data; the
 * spreadsheet parser's streaming unzipper can't read those, so src/server/people/import/xlsx.ts
 * repacks the entries this returns. On top of the size checks it requires every entry's declared
 * size and CRC-32 to match what was inflated, and a plain relative name (no `..`, no leading
 * slash or drive, no backslash, no control characters).
 */

export interface ZipLimits {
  maxEntries: number;
  maxExpandedBytes: number;
}

export type ZipCheck =
  | { ok: true; expandedBytes: number }
  | { ok: false; reason: "not_zip" | "unsupported" | "too_large" };

const EOCD_SIGNATURE = 0x06054b50;
const CENTRAL_SIGNATURE = 0x02014b50;
const LOCAL_SIGNATURE = 0x04034b50;
const DESCRIPTOR_SIGNATURE = 0x08074b50;

export type ZipExtract =
  | { ok: true; expandedBytes: number; entries: Map<string, Uint8Array> }
  | { ok: false; reason: "not_zip" | "unsupported" | "too_large" };

interface Entry {
  name: string;
  method: number;
  flags: number;
  crc: number;
  compressedSize: number;
  uncompressedSize: number;
  localOffset: number;
}

interface WalkOptions {
  /** Keep the inflated bytes of entries whose name passes this test. */
  keep?: (name: string) => boolean;
  /** Also require declared sizes, CRC-32s and safe names (extraction only). */
  strict?: boolean;
}

/** A plain relative entry name: no traversal, no absolute path, no backslash or control. */
export function isSafeEntryName(name: string): boolean {
  if (name === "" || name.length > 512) return false;
  if (/[\u0000-\u001f\u007f\\]/.test(name)) return false;
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name)) return false;
  return name.split("/").every((part) => part !== ".." && part !== ".");
}

function findEndOfCentralDirectory(view: DataView): number {
  // The record is 22 bytes plus a comment of up to 65,535 bytes.
  const earliest = Math.max(0, view.byteLength - 22 - 0xffff);
  for (let offset = view.byteLength - 22; offset >= earliest; offset -= 1) {
    if (view.getUint32(offset, true) === EOCD_SIGNATURE) return offset;
  }
  return -1;
}

export function checkZipArchive(bytes: Uint8Array, limits: ZipLimits): ZipCheck {
  const walked = walkZip(bytes, limits, {});
  return walked.ok ? { ok: true, expandedBytes: walked.expandedBytes } : walked;
}

/**
 * The zip-bomb check, then the inflated entries whose names pass `keep`, read through the
 * central directory (data-descriptor archives included).
 */
export function extractZipEntries(
  bytes: Uint8Array,
  limits: ZipLimits,
  keep: (name: string) => boolean,
): ZipExtract {
  return walkZip(bytes, limits, { keep, strict: true });
}

function walkZip(bytes: Uint8Array, limits: ZipLimits, options: WalkOptions): ZipExtract {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.byteLength < 22) return { ok: false, reason: "not_zip" };
  const eocd = findEndOfCentralDirectory(view);
  if (eocd < 0) return { ok: false, reason: "not_zip" };

  const entryCount = view.getUint16(eocd + 10, true);
  const centralSize = view.getUint32(eocd + 12, true);
  const centralOffset = view.getUint32(eocd + 16, true);
  // Zip64 markers: an import file never needs them.
  if (entryCount === 0xffff || centralSize === 0xffffffff || centralOffset === 0xffffffff) {
    return { ok: false, reason: "unsupported" };
  }
  if (entryCount === 0 || entryCount > limits.maxEntries) {
    return { ok: false, reason: entryCount === 0 ? "not_zip" : "too_large" };
  }
  if (centralOffset + centralSize > eocd) return { ok: false, reason: "not_zip" };

  const entries: Entry[] = [];
  const seen = new Set<string>();
  let declaredTotal = 0;
  let cursor = centralOffset;
  for (let n = 0; n < entryCount; n += 1) {
    if (cursor + 46 > eocd || view.getUint32(cursor, true) !== CENTRAL_SIGNATURE) {
      return { ok: false, reason: "not_zip" };
    }
    const flags = view.getUint16(cursor + 8, true);
    const method = view.getUint16(cursor + 10, true);
    const crc = view.getUint32(cursor + 16, true);
    const compressedSize = view.getUint32(cursor + 20, true);
    const uncompressedSize = view.getUint32(cursor + 24, true);
    const nameLength = view.getUint16(cursor + 28, true);
    const extraLength = view.getUint16(cursor + 30, true);
    const commentLength = view.getUint16(cursor + 32, true);
    const localOffset = view.getUint32(cursor + 42, true);
    if (flags & 0x1) return { ok: false, reason: "unsupported" }; // encrypted
    if (
      compressedSize === 0xffffffff ||
      uncompressedSize === 0xffffffff ||
      localOffset === 0xffffffff
    ) {
      return { ok: false, reason: "unsupported" };
    }
    if (cursor + 46 + nameLength > centralOffset + centralSize) {
      return { ok: false, reason: "not_zip" };
    }
    let name: string;
    try {
      name = new TextDecoder("utf-8", { fatal: options.strict === true }).decode(
        bytes.subarray(cursor + 46, cursor + 46 + nameLength),
      );
    } catch {
      return { ok: false, reason: "unsupported" }; // a name that isn't UTF-8
    }
    if (options.strict) {
      if (!isSafeEntryName(name)) return { ok: false, reason: "unsupported" };
      // Declared sizes are checked before anything is inflated or allocated.
      declaredTotal += uncompressedSize;
      if (declaredTotal > limits.maxExpandedBytes) return { ok: false, reason: "too_large" };
      // Names differing only in case would leave the parser to pick one: refused too.
      const key = name.toLowerCase();
      if (seen.has(key)) return { ok: false, reason: "not_zip" };
      seen.add(key);
    }
    entries.push({
      name,
      method,
      flags,
      crc,
      compressedSize,
      uncompressedSize,
      localOffset,
    });
    cursor += 46 + nameLength + extraLength + commentLength;
  }

  entries.sort((a, b) => a.localOffset - b.localOffset);
  let expected = 0;
  let expandedBytes = 0;
  const kept = new Map<string, Uint8Array>();
  for (const entry of entries) {
    if (entry.localOffset !== expected) return { ok: false, reason: "not_zip" };
    const local = entry.localOffset;
    if (local + 30 > centralOffset || view.getUint32(local, true) !== LOCAL_SIGNATURE) {
      return { ok: false, reason: "not_zip" };
    }
    const dataStart =
      local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const dataEnd = dataStart + entry.compressedSize;
    if (dataEnd > centralOffset) return { ok: false, reason: "not_zip" };

    const remaining = limits.maxExpandedBytes - expandedBytes;
    let content: Uint8Array;
    if (entry.method === 0) {
      content = bytes.subarray(dataStart, dataEnd);
      expandedBytes += entry.compressedSize;
    } else if (entry.method === 8) {
      try {
        content = inflateRawSync(bytes.subarray(dataStart, dataEnd), {
          // Extraction caps each entry at its declared size, so an entry that lies about its
          // size stops one byte past it instead of filling the whole budget first.
          maxOutputLength:
            Math.max(1, options.strict ? Math.min(remaining, entry.uncompressedSize) : remaining) +
            1,
        });
        expandedBytes += content.byteLength;
      } catch (error) {
        const code = (error as { code?: string }).code;
        if (code === "ERR_BUFFER_TOO_LARGE") {
          // Past its own declared size (extraction) or past the whole budget.
          return {
            ok: false,
            reason: options.strict && entry.uncompressedSize < remaining ? "not_zip" : "too_large",
          };
        }
        return { ok: false, reason: "not_zip" };
      }
    } else {
      return { ok: false, reason: "unsupported" };
    }
    if (expandedBytes > limits.maxExpandedBytes) return { ok: false, reason: "too_large" };
    if (options.strict) {
      if (content.byteLength !== entry.uncompressedSize || crc32(content) !== entry.crc) {
        return { ok: false, reason: "not_zip" };
      }
      if (options.keep?.(entry.name)) kept.set(entry.name, content);
    }

    expected = dataEnd;
    if (entry.flags & 0x8) {
      // Optional data descriptor: [signature] crc32, compressed size, uncompressed size.
      const hasSignature =
        expected + 4 <= centralOffset && view.getUint32(expected, true) === DESCRIPTOR_SIGNATURE;
      expected += hasSignature ? 16 : 12;
    }
  }
  if (expected !== centralOffset) return { ok: false, reason: "not_zip" };
  return { ok: true, expandedBytes, entries: kept };
}

/**
 * A plain zip of `entries`, stored (not compressed), every size in the local header and no data
 * descriptors, so any unzipper reads it. Only used on entries `extractZipEntries` checked, so
 * the total is under the expanded-size cap.
 */
export function packStoredZip(entries: ReadonlyMap<string, Uint8Array>): Uint8Array {
  const encoder = new TextEncoder();
  const parts: Uint8Array[] = [];
  const central: Uint8Array[] = [];
  let offset = 0;
  for (const [name, content] of entries) {
    const nameBytes = encoder.encode(name);
    const crc = crc32(content);
    const local = new Uint8Array(30 + nameBytes.length);
    const lv = new DataView(local.buffer);
    lv.setUint32(0, LOCAL_SIGNATURE, true);
    lv.setUint16(4, 20, true); // version needed
    lv.setUint16(6, 0x0800, true); // UTF-8 names
    lv.setUint16(8, 0, true); // stored
    lv.setUint32(14, crc, true);
    lv.setUint32(18, content.byteLength, true);
    lv.setUint32(22, content.byteLength, true);
    lv.setUint16(26, nameBytes.length, true);
    local.set(nameBytes, 30);

    const record = new Uint8Array(46 + nameBytes.length);
    const cv = new DataView(record.buffer);
    cv.setUint32(0, CENTRAL_SIGNATURE, true);
    cv.setUint16(4, 20, true);
    cv.setUint16(6, 20, true);
    cv.setUint16(8, 0x0800, true);
    cv.setUint16(10, 0, true);
    cv.setUint32(16, crc, true);
    cv.setUint32(20, content.byteLength, true);
    cv.setUint32(24, content.byteLength, true);
    cv.setUint16(28, nameBytes.length, true);
    cv.setUint32(42, offset, true);
    record.set(nameBytes, 46);

    parts.push(local, content);
    central.push(record);
    offset += local.byteLength + content.byteLength;
  }
  const centralSize = central.reduce((sum, r) => sum + r.byteLength, 0);
  const eocd = new Uint8Array(22);
  const ev = new DataView(eocd.buffer);
  ev.setUint32(0, EOCD_SIGNATURE, true);
  ev.setUint16(8, entries.size, true);
  ev.setUint16(10, entries.size, true);
  ev.setUint32(12, centralSize, true);
  ev.setUint32(16, offset, true);

  const out = new Uint8Array(offset + centralSize + eocd.byteLength);
  let at = 0;
  for (const part of [...parts, ...central, eocd]) {
    out.set(part, at);
    at += part.byteLength;
  }
  return out;
}
