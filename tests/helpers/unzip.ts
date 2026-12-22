import { inflateRawSync } from "node:zlib";

import { expect } from "vitest";

import { crc32Update } from "@/server/data-export/crc32";

/** Reads a ZIP back through its central directory; checks each CRC and size. */
export function unzip(bytes: Uint8Array): Map<string, Buffer> {
  const buf = Buffer.from(bytes);
  const endAt = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  expect(endAt).toBeGreaterThan(0);
  const count = buf.readUInt16LE(endAt + 10);
  let at = buf.readUInt32LE(endAt + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    expect(buf.readUInt32LE(at)).toBe(0x02014b50);
    const flags = buf.readUInt16LE(at + 8);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const packedSize = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLen = buf.readUInt16LE(at + 28);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString("ascii");
    expect(flags & 0x0008).toBe(0x0008);
    expect(buf.readUInt32LE(local)).toBe(0x04034b50);
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const packed = buf.subarray(start, start + packedSize);
    const raw = method === 8 ? inflateRawSync(packed) : Buffer.from(packed);
    expect(raw.length).toBe(size);
    expect(crc32Update(0, raw)).toBe(crc);
    // The data descriptor follows the data, with the same CRC and sizes.
    const d = start + packedSize;
    expect(buf.readUInt32LE(d)).toBe(0x08074b50);
    expect(buf.readUInt32LE(d + 4)).toBe(crc);
    expect(buf.readUInt32LE(d + 12)).toBe(size);
    out.set(name, raw);
    at += 46 + nameLen;
  }
  return out;
}

/** A sink that keeps what an export writes. */
export function collector() {
  const chunks: Uint8Array[] = [];
  return {
    sink: (chunk: Uint8Array) => {
      chunks.push(chunk);
    },
    bytes: () => new Uint8Array(Buffer.concat(chunks)),
  };
}
