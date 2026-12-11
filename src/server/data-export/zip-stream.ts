import "server-only";

import { constants, deflateRawSync } from "node:zlib";

import { crc32Update } from "./crc32";

/**
 * A streaming ZIP writer for the data exports (slice 9.2). Unlike the accountant pack's writer
 * (src/server/reports/zip.ts), which builds a small ZIP in memory, this one hands out bytes as it
 * goes, so a large company's export never sits whole in memory:
 *
 * - Each entry's local header says "sizes follow" (general purpose bit 3); its CRC-32 and sizes
 *   come in a data descriptor after the data, and again in the central directory at the end.
 * - CSV and text are deflated in pieces: each piece is a raw deflate stream ended with a sync
 *   flush (byte-aligned, no final block), and the entry ends with an empty final block, which
 *   together make one valid deflate stream. Files from Storage (PDFs, photos: already packed)
 *   are stored as they are.
 * - No ZIP64: the export keeps under 3.5 GB and 60,000 entries (see LIMITS in ./plan.ts), well
 *   inside the 4 GB offsets and 65,535 entries of a plain ZIP.
 *
 * Names are plain ASCII paths of safe segments joined by `/`, never `..`, never starting at the
 * root, so an unzip tool never writes outside its folder (`safeZipPath` makes one from any text).
 */

export type ZipSink = (chunk: Uint8Array) => void | Promise<void>;

/** Packed pieces at least this big are deflated at once. */
const PIECE = 256 * 1024;

const SEGMENT = /^[A-Za-z0-9_][A-Za-z0-9._ -]{0,119}$/;

/** True for a name made of safe segments: `data/people/workers.csv`. */
export function isSafeZipPath(name: string): boolean {
  if (name.length === 0 || name.length > 400) return false;
  return name
    .split("/")
    .every((s) => SEGMENT.test(s) && s !== "." && s !== ".." && !s.endsWith(" "));
}

/**
 * A safe path from any text (a Storage object's name): each segment keeps letters, digits, dot,
 * dash, underscore and space, anything else becomes `_`, a leading dot or dash becomes `_`, and
 * long segments are cut. Empty segments are dropped.
 */
export function safeZipPath(name: string): string {
  const segments = name
    .split("/")
    .filter((raw) => raw !== "." && raw !== "..")
    .map((raw) =>
      raw
        .normalize("NFKC")
        .replace(/[^A-Za-z0-9._ -]/g, "_")
        .replace(/^[^A-Za-z0-9]/, "_")
        .slice(0, 120)
        // Review fix L5: trimmed after cutting, so a cut never leaves a trailing space.
        .replace(/ +$/, ""),
    )
    .filter((s) => s.length > 0);
  let path = segments.join("/") || "file";
  // Review fix L5: the whole path stays well inside the ZIP's own limit.
  while (path.length > MAX_SAFE_PATH && path.includes("/")) {
    path = path.slice(path.indexOf("/") + 1);
  }
  return path.length > MAX_SAFE_PATH
    ? path.slice(-MAX_SAFE_PATH).replace(/^[^A-Za-z0-9_]+/, "_")
    : path;
}

/** The longest path `safeZipPath` makes (the caller adds a short folder in front). */
export const MAX_SAFE_PATH = 240;

/** DOS date and time of a moment, in UTC. */
function dosStamp(at: Date): { time: number; date: number } {
  const year = Math.max(1980, at.getUTCFullYear());
  return {
    time: (at.getUTCHours() << 11) | (at.getUTCMinutes() << 5) | Math.floor(at.getUTCSeconds() / 2),
    date: ((year - 1980) << 9) | ((at.getUTCMonth() + 1) << 5) | at.getUTCDate(),
  };
}

interface Central {
  name: Buffer;
  method: number;
  crc: number;
  packed: number;
  size: number;
  offset: number;
}

export class ZipStreamWriter {
  private readonly sink: ZipSink;
  private readonly stamp: { time: number; date: number };
  private readonly entries: Central[] = [];
  private readonly names = new Set<string>();
  private offset = 0;
  private open = false;
  private finished = false;

  constructor(sink: ZipSink, at: Date = new Date()) {
    this.sink = sink;
    this.stamp = dosStamp(at);
  }

  /** Bytes written so far. */
  get bytesWritten(): number {
    return this.offset;
  }

  /** Entries written so far. */
  get entryCount(): number {
    return this.entries.length;
  }

  private async write(chunk: Uint8Array): Promise<void> {
    if (chunk.length === 0) return;
    this.offset += chunk.length;
    await this.sink(chunk);
  }

  /**
   * Writes one entry from its pieces. `compress` deflates it (text); otherwise it is stored.
   * Throws on an unsafe or repeated name, or while another entry is being written.
   */
  async addEntry(
    name: string,
    source: Iterable<Uint8Array | string> | AsyncIterable<Uint8Array | string>,
    options: { compress: boolean },
  ): Promise<{ size: number }> {
    if (this.finished || this.open) throw new Error("ZipStreamWriter: not ready for an entry");
    if (!isSafeZipPath(name) || this.names.has(name)) {
      throw new RangeError(`ZipStreamWriter: bad file name ${JSON.stringify(name)}`);
    }
    this.open = true;
    this.names.add(name);
    const nameBytes = Buffer.from(name, "ascii");
    const method = options.compress ? 8 : 0;
    const offset = this.offset;

    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0808, 6); // UTF-8 names, sizes in the data descriptor
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(this.stamp.time, 10);
    local.writeUInt16LE(this.stamp.date, 12);
    // CRC and sizes are 0 here: they follow the data.
    local.writeUInt16LE(nameBytes.length, 26);
    await this.write(local);
    await this.write(nameBytes);

    let crc = 0;
    let size = 0;
    let packed = 0;
    let pending: Buffer[] = [];
    let pendingBytes = 0;

    const flush = async (final: boolean) => {
      if (method === 8) {
        if (pendingBytes > 0 || final) {
          const raw = Buffer.concat(pending);
          if (raw.length > 0) {
            const out = deflateRawSync(raw, { finishFlush: constants.Z_SYNC_FLUSH });
            packed += out.length;
            await this.write(out);
          }
          if (final) {
            // An empty final block closes the deflate stream.
            const end = deflateRawSync(Buffer.alloc(0));
            packed += end.length;
            await this.write(end);
          }
        }
      } else if (pendingBytes > 0) {
        const raw = Buffer.concat(pending);
        packed += raw.length;
        await this.write(raw);
      }
      pending = [];
      pendingBytes = 0;
    };

    try {
      for await (const piece of source as AsyncIterable<Uint8Array | string>) {
        const bytes = typeof piece === "string" ? Buffer.from(piece, "utf8") : Buffer.from(piece);
        if (bytes.length === 0) continue;
        crc = crc32Update(crc, bytes);
        size += bytes.length;
        pending.push(bytes);
        pendingBytes += bytes.length;
        if (pendingBytes >= PIECE) await flush(false);
      }
      await flush(true);
    } finally {
      this.open = false;
    }

    const descriptor = Buffer.alloc(16);
    descriptor.writeUInt32LE(0x08074b50, 0);
    descriptor.writeUInt32LE(crc >>> 0, 4);
    descriptor.writeUInt32LE(packed, 8);
    descriptor.writeUInt32LE(size, 12);
    await this.write(descriptor);
    this.entries.push({ name: nameBytes, method, crc: crc >>> 0, packed, size, offset });
    return { size };
  }

  /** Writes the central directory and the end record. */
  async finish(): Promise<void> {
    if (this.finished || this.open) throw new Error("ZipStreamWriter: can't finish now");
    this.finished = true;
    const start = this.offset;
    for (const e of this.entries) {
      const central = Buffer.alloc(46);
      central.writeUInt32LE(0x02014b50, 0);
      central.writeUInt16LE(20, 4);
      central.writeUInt16LE(20, 6);
      central.writeUInt16LE(0x0808, 8);
      central.writeUInt16LE(e.method, 10);
      central.writeUInt16LE(this.stamp.time, 12);
      central.writeUInt16LE(this.stamp.date, 14);
      central.writeUInt32LE(e.crc, 16);
      central.writeUInt32LE(e.packed, 20);
      central.writeUInt32LE(e.size, 24);
      central.writeUInt16LE(e.name.length, 28);
      central.writeUInt32LE((0o100644 << 16) >>> 0, 38);
      central.writeUInt32LE(e.offset, 42);
      await this.write(central);
      await this.write(e.name);
    }
    const end = Buffer.alloc(22);
    end.writeUInt32LE(0x06054b50, 0);
    end.writeUInt16LE(this.entries.length, 8);
    end.writeUInt16LE(this.entries.length, 10);
    end.writeUInt32LE(this.offset - start, 12);
    end.writeUInt32LE(start, 16);
    await this.write(end);
  }
}
