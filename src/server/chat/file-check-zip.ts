import "server-only";

import { crc32, createInflateRaw } from "node:zlib";

import { isSafeEntryName } from "@/server/people/import/zip-guard";

import { refuse, type Room } from "./file-check-room";

/**
 * Slice 14.4a: the parts of an Office file, which is a zip. As strict as the import's own guard
 * (src/server/people/import/zip-guard.ts): parts back to back from the first byte, exactly as the list at
 * the end says, each of the size and sum it says, no lock, no name that climbs, none twice. Unlike it, a
 * part nobody reads is unpacked a little at a time and let go, so a large one takes no memory.
 */

export interface ZipRules {
  mostParts: number;
  /** Unpacked, of this file and every file inside it: shared with them. */
  unpack: { left: number };
  keep: (name: string) => boolean;
  /** Said of a file that isn't this kind of zip, and of one that is too much. */
  notIt: string;
  tooMuch: string;
}

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const DESCRIPTOR = 0x08074b50;

export async function readZip(
  b: Buffer,
  room: Room,
  { mostParts, unpack, keep, notIt, tooMuch }: ZipRules,
): Promise<{ names: string[]; kept: Map<string, Buffer> }> {
  const list = b.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  if (b.length < 22 || list < 0 || list + 22 > b.length || b.readUInt32LE(list) !== EOCD)
    refuse(notIt);
  // Nothing follows it but its own comment.
  if (list + 22 + b.readUInt16LE(list + 20) !== b.length) refuse(notIt);
  const count = b.readUInt16LE(list + 10);
  const start = b.readUInt32LE(list + 16);
  const size = b.readUInt32LE(list + 12);
  if (count === 0 || start + size > list) refuse(notIt);
  if (count > mostParts) refuse(tooMuch);

  const parts: {
    name: string;
    at: number;
    packed: number;
    size: number;
    sum: number;
    method: number;
    flags: number;
  }[] = [];
  const seen = new Set<string>();
  let at = start;
  for (let i = 0; i < count; i += 1) {
    if (at + 46 > start + size || b.readUInt32LE(at) !== CENTRAL) refuse(notIt);
    const nameLength = b.readUInt16LE(at + 28);
    const next = at + 46 + nameLength + b.readUInt16LE(at + 30) + b.readUInt16LE(at + 32);
    if (next > start + size) refuse(notIt);
    let name = "";
    try {
      name = new TextDecoder("utf-8", { fatal: true }).decode(
        b.subarray(at + 46, at + 46 + nameLength),
      );
    } catch {
      refuse(notIt);
    }
    // Names that differ only in capitals would leave a reader to pick one.
    if (!isSafeEntryName(name) || seen.has(name.toLowerCase())) refuse(notIt);
    seen.add(name.toLowerCase());
    parts.push({
      name,
      flags: b.readUInt16LE(at + 8),
      method: b.readUInt16LE(at + 10),
      sum: b.readUInt32LE(at + 16),
      packed: b.readUInt32LE(at + 20),
      size: b.readUInt32LE(at + 24),
      at: b.readUInt32LE(at + 42),
    });
    at = next;
  }

  // What each says it is, before anything is unpacked.
  for (const part of parts) {
    if (part.flags & 1 || (part.method !== 0 && part.method !== 8)) refuse(notIt);
    unpack.left -= part.size;
    if (unpack.left < 0) refuse(tooMuch);
  }
  parts.sort((a, c) => a.at - c.at);
  const kept = new Map<string, Buffer>();
  let expected = 0;
  for (const part of parts) {
    if (part.at !== expected || expected + 30 > start || b.readUInt32LE(expected) !== LOCAL)
      refuse(notIt);
    const from = expected + 30 + b.readUInt16LE(expected + 26) + b.readUInt16LE(expected + 28);
    // The name beside the part is the name in the list.
    if (
      b.toString("utf8", expected + 30, expected + 30 + b.readUInt16LE(expected + 26)) !== part.name
    )
      refuse(notIt);
    const to = from + part.packed;
    if (to > start) refuse(notIt);
    const packed = b.subarray(from, to);
    let into: Buffer | null = null;
    if (keep(part.name)) {
      room.take(part.size);
      into = Buffer.alloc(part.size);
    }
    if (!(await unpacked(packed, part, into))) refuse(notIt);
    if (into) kept.set(part.name, into);
    expected = to;
    if (part.flags & 8) {
      const signed = expected + 4 <= start && b.readUInt32LE(expected) === DESCRIPTOR;
      expected += signed ? 16 : 12;
    }
  }
  if (expected !== start) refuse(notIt);
  return { names: parts.map((p) => p.name), kept };
}

/** Whether the part is of the size and sum it says. It stops at the first byte too many. */
function unpacked(
  packed: Buffer,
  { method, size, sum }: { method: number; size: number; sum: number },
  into: Buffer | null,
): Promise<boolean> {
  let done = 0;
  let check = 0;
  const take = (chunk: Buffer): boolean => {
    if (done + chunk.length > size) return false;
    if (into) chunk.copy(into, done);
    check = crc32(chunk, check);
    done += chunk.length;
    return true;
  };
  const whole = () => done === size && check === sum;
  if (method === 0) return Promise.resolve(take(packed) && whole());
  return new Promise((resolve) => {
    const inflate = createInflateRaw({ chunkSize: 64 * 1024 });
    const end = (fine: boolean) => {
      inflate.destroy();
      resolve(fine);
    };
    inflate.on("data", (chunk: Buffer) => {
      if (!take(chunk)) end(false);
    });
    inflate.on("error", () => end(false));
    inflate.on("end", () => end(whole()));
    inflate.end(packed);
  });
}
