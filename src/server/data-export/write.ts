import "server-only";

import { once } from "node:events";
import { PassThrough, Readable } from "node:stream";

import type { SupabaseClient } from "@supabase/supabase-js";

import type { Database } from "@/types/db";

import { csvPieces } from "./csv";
import type { ReadmeFile } from "./readme";
import {
  TableReadError,
  tablePages,
  type OffTables,
  type ExportTable,
  type PageFilter,
  type RowStats,
} from "./tables";
import type { ZipStreamWriter, ZipSink } from "./zip-stream";

/**
 * Shared plumbing of the two exports (slice 9.2): a byte stream the route returns while the ZIP
 * is still being written (with backpressure, so memory stays flat), and one table written as a
 * CSV entry.
 */

/** How long an export may take before it stops and says what was left out (Vercel allows 300 s). */
export const EXPORT_SECONDS = 240;

/** The ZIP stops growing past this (no ZIP64 needed below 4 GB). */
export const EXPORT_ZIP_BYTES_CAP = 3.5 * 1024 ** 3;

/**
 * A Web stream for the response and the sink that feeds it. `run` writes through the sink; the
 * stream ends when it resolves and errors when it throws. Each write waits while the reader is
 * behind, and stops when the reader has gone (a closed download).
 */
export function streamFrom(run: (sink: ZipSink) => Promise<void>): ReadableStream<Uint8Array> {
  const pass = new PassThrough({ highWaterMark: 1024 * 1024 });
  const sink: ZipSink = async (chunk) => {
    if (pass.destroyed || pass.writableEnded) throw new Error("download closed");
    if (!pass.write(chunk)) {
      await Promise.race([
        once(pass, "drain"),
        once(pass, "close").then(() => {
          throw new Error("download closed");
        }),
      ]);
    }
  };
  void run(sink).then(
    () => pass.end(),
    (error: unknown) => {
      console.error(
        "data_export.stream_failed:",
        error instanceof TableReadError
          ? `${error.name} ${error.code}`
          : error instanceof Error
            ? error.name
            : "unknown",
      );
      pass.destroy(error instanceof Error ? error : new Error("export failed"));
    },
  );
  return Readable.toWeb(pass) as unknown as ReadableStream<Uint8Array>;
}

export interface TableEntry {
  zip: ZipStreamWriter;
  supabase: SupabaseClient<Database>;
  path: string;
  about: string;
  table: ExportTable;
  filters: readonly PageFilter[];
  /** Header names (the column names when left out). */
  labels?: readonly string[];
  cell?: (row: Record<string, unknown>, column: string) => unknown;
  /** Rows to leave out (FU.1's withheld reports). */
  keep?: (row: Record<string, unknown>) => boolean;
  shouldStop: () => boolean;
  /** Tables of switched-off parts, read through the export's own definer (slice 12.0). */
  off?: OffTables;
}

/**
 * Writes one table as `path`. The first page is read before the entry starts: an empty table
 * writes nothing (the README lists it as checked), and a table the role can't read is noted
 * instead of failing the export. A read that fails part way ends the file there, noted.
 */
export async function writeTableEntry(entry: TableEntry): Promise<ReadmeFile> {
  const stats: RowStats = { rows: 0, first: null, last: null };
  const keep = entry.keep ?? (() => true);
  const iterator = tablePages(
    entry.supabase,
    entry.table,
    entry.filters,
    stats,
    entry.shouldStop,
    entry.off,
  )[Symbol.asyncIterator]();
  let first: IteratorResult<Record<string, unknown>[]>;
  try {
    first = await iterator.next();
  } catch (error) {
    const code = error instanceof TableReadError ? error.code : "error";
    return {
      path: entry.path,
      about: entry.about,
      rows: null,
      first: null,
      last: null,
      note: `Couldn't be read (${code})`,
    };
  }
  let written = 0;
  const firstRows = first.done ? [] : first.value.filter(keep);
  if (firstRows.length === 0 && first.done) {
    return { path: entry.path, about: entry.about, rows: 0, first: null, last: null };
  }
  let note: string | undefined;
  async function* pages(): AsyncGenerator<Record<string, unknown>[]> {
    written += firstRows.length;
    yield firstRows;
    for (;;) {
      let next: IteratorResult<Record<string, unknown>[]>;
      try {
        next = await iterator.next();
      } catch (error) {
        note = `Cut short: a read failed (${error instanceof TableReadError ? error.code : "error"})`;
        return;
      }
      if (next.done) return;
      const rows = next.value.filter(keep);
      written += rows.length;
      yield rows;
    }
  }
  const columns = entry.table.columns.map((c) => c.name);
  await entry.zip.addEntry(
    entry.path,
    csvPieces(columns, pages(), { labels: entry.labels, cell: entry.cell }),
    { compress: true },
  );
  if (!note && entry.shouldStop()) note = "Cut short by the export's time or size limit";
  return {
    path: entry.path,
    about: entry.about,
    rows: written,
    first: stats.first,
    last: stats.last,
    ...(note ? { note } : {}),
  };
}

/** One Storage object's bytes, read on the server with the secret key (the caller checked access). */
export async function readObject(
  admin: SupabaseClient<Database>,
  bucket: string,
  name: string,
  organisationId: string,
): Promise<Uint8Array | null> {
  // Review fix L4: the same name check the database made, again before the secret key reads.
  if (!storageNameOk(organisationId, name)) return null;
  try {
    const { data, error } = await admin.storage.from(bucket).download(name);
    if (error || !data) return null;
    return new Uint8Array(await data.arrayBuffer());
  } catch {
    return null;
  }
}

/**
 * A Storage name an export may read (as private.data_export_name_ok): in the company's folder,
 * plain characters, no empty, `.` or `..` segment, at most 400 characters.
 */
export function storageNameOk(organisationId: string, name: string): boolean {
  if (!name.startsWith(`${organisationId}/`) || name.length > 400) return false;
  if (!/^[A-Za-z0-9_][A-Za-z0-9_./ -]*$/.test(name) || name.includes("//")) return false;
  return name.split("/").every((s) => s !== "." && s !== ".." && s.length > 0);
}

/** A path inside the ZIP not yet taken: `name`, else `name-2.ext`, `name-3.ext`, … */
export function uniquePath(taken: Set<string>, path: string): string {
  let candidate = path;
  let n = 2;
  while (taken.has(candidate)) {
    const dot = path.lastIndexOf(".");
    const slash = path.lastIndexOf("/");
    candidate = dot > slash + 1 ? `${path.slice(0, dot)}-${n}${path.slice(dot)}` : `${path}-${n}`;
    n += 1;
  }
  taken.add(candidate);
  return candidate;
}
