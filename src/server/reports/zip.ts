import "server-only";

import { deflateRawSync } from "node:zlib";

/**
 * A small ZIP writer for the accountant pack (slice L2.12): a handful of CSV and text files,
 * each deflated, with a fixed date so the same content gives the same bytes. No dependency: the
 * format is the PKWARE APPNOTE's local headers, central directory and end record, without ZIP64
 * (a pack is far below 4 GB and 65,535 files). Names are plain ASCII paths with no folders that
 * climb (`..`) or start at the root, so an unzip tool never writes outside its folder.
 */

export interface ZipEntry {
  name: string;
  content: string | Uint8Array;
}

const SAFE_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

let table: Uint32Array | null = null;

function crcTable(): Uint32Array {
  if (table) return table;
  table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
}

/** CRC-32 (IEEE), as ZIP stores it. */
export function crc32(bytes: Uint8Array): number {
  const t = crcTable();
  let c = 0xffffffff;
  for (const b of bytes) c = t[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** DOS date and time of `iso` (YYYY-MM-DD, at midday so no zone moves the day). */
function dosStamp(iso: string): { time: number; date: number } {
  const [y, m, d] = iso.split("-").map(Number);
  const year = Math.max(1980, y ?? 1980);
  return { time: 12 << 11, date: ((year - 1980) << 9) | ((m ?? 1) << 5) | (d ?? 1) };
}

/** The ZIP's bytes. Throws on an unsafe or repeated name. */
export function zipFiles(entries: readonly ZipEntry[], madeOn: string): Uint8Array {
  const { time, date } = dosStamp(madeOn);
  const seen = new Set<string>();
  const locals: Buffer[] = [];
  const centrals: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    if (!SAFE_NAME.test(entry.name) || seen.has(entry.name)) {
      throw new RangeError(`zipFiles: bad file name ${JSON.stringify(entry.name)}`);
    }
    seen.add(entry.name);
    const raw =
      typeof entry.content === "string" ? Buffer.from(entry.content, "utf8") : entry.content;
    const packed = deflateRawSync(raw);
    const crc = crc32(raw);
    const name = Buffer.from(entry.name, "ascii");

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 names
    local.writeUInt16LE(8, 8); // deflate
    local.writeUInt16LE(time, 10);
    local.writeUInt16LE(date, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(packed.length, 18);
    local.writeUInt32LE(raw.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    locals.push(local, name, packed);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4); // made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(8, 10);
    central.writeUInt16LE(time, 12);
    central.writeUInt16LE(date, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(packed.length, 20);
    central.writeUInt32LE(raw.length, 24);
    central.writeUInt16LE(name.length, 28);
    // extra, comment, disk, internal attributes: 0
    central.writeUInt32LE((0o100644 << 16) >>> 0, 38); // a plain file, rw-r--r--
    central.writeUInt32LE(offset, 42);
    centrals.push(central, name);

    offset += local.length + name.length + packed.length;
  }
  const directory = Buffer.concat(centrals);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(directory.length, 12);
  end.writeUInt32LE(offset, 16);
  return new Uint8Array(Buffer.concat([...locals, directory, end]));
}
