/**
 * Slice 9.1, backup and restore drill, step 3 (docs/OPERATIONS.md): copies every Storage file
 * from production's buckets to the same bucket and path in the restore project, through the
 * Storage API, as Supabase's "Migrating storage objects" guide does. Run by 3-storage-copy.ps1:
 *
 *   tsx scripts/restore-drill/storage-copy.ts copy  <drillDir>   copy, then count both sides
 *   tsx scripts/restore-drill/storage-copy.ts count               count files per bucket, both sides
 *
 * Environment (set by 0-set-variables.ps1, never printed):
 *   PROD_API_URL, PROD_SECRET_KEY, RESTORE_API_URL, RESTORE_SECRET_KEY, and PROD_DB_URL and
 *   RESTORE_DB_URL (no passwords) to tie each project URL to its own database.
 *
 * Two guards before anything is read or written: storageTargetProblem (each URL belongs to its
 * own database string, the databases are two different projects) and markerProblem (the
 * destination shows the restore-drill marker bucket that step 2 made, the source doesn't).
 *
 * Production is only read: the production client is wrapped so that it can list buckets, list
 * files and download, and nothing else. The restore project gets uploads with upsert, so a
 * second run simply copies again. Output is counts per bucket; the paths of any files that
 * failed go to storage-copy-failures.txt in the private drill folder, not to the screen.
 */
import { createHash } from "node:crypto";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

import { createClient } from "@supabase/supabase-js";

import { MARKER_BUCKET, storageTargetProblem } from "./lib";

type Bucket = {
  id: string;
  name: string;
  public: boolean;
  file_size_limit?: number | null;
  allowed_mime_types?: string[] | null;
};
type FileEntry = { path: string; contentType?: string; cacheControl?: string };

/** What the drill may do on production's Storage: read only. */
export interface ReadOnlyStorage {
  listBuckets(): Promise<Bucket[]>;
  hasBucket(id: string): Promise<boolean>;
  listFiles(bucket: string): Promise<FileEntry[]>;
  download(bucket: string, path: string): Promise<Blob>;
}

const PAGE = 1000;
const PARALLEL = 5;

function env(name: string): string {
  const value = process.env[name];
  if (!value) {
    process.stderr.write(`REFUSED: ${name} is not set in this PowerShell window.\n`);
    process.exit(1);
  }
  return value;
}

function client(url: string, key: string) {
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
}

/** A read-only view of one project's Storage (used for production, and for counting). */
export function readOnlyStorage(url: string, key: string): ReadOnlyStorage {
  const storage = client(url, key).storage;
  return {
    async hasBucket(id) {
      const { data, error } = await storage.getBucket(id);
      if (data && !error) return true;
      if (error && /not.?found/i.test(error.message)) return false;
      if (error) throw new Error(`looking for bucket ${id} failed: ${error.message}`);
      return false;
    },
    async listBuckets() {
      const { data, error } = await storage.listBuckets();
      if (error) throw new Error(`listing buckets failed: ${error.message}`);
      return (data ?? []) as Bucket[];
    },
    async listFiles(bucket) {
      const files: FileEntry[] = [];
      const folders = [""];
      while (folders.length > 0) {
        const folder = folders.shift() ?? "";
        for (let offset = 0; ; offset += PAGE) {
          const { data, error } = await storage
            .from(bucket)
            .list(folder, { limit: PAGE, offset, sortBy: { column: "name", order: "asc" } });
          if (error) throw new Error(`listing bucket ${bucket} failed: ${error.message}`);
          const items = data ?? [];
          for (const item of items) {
            const path = folder ? `${folder}/${item.name}` : item.name;
            // Folders come back with no id and no metadata.
            if (item.id === null || !item.metadata) {
              folders.push(path);
            } else {
              const meta = item.metadata as Record<string, unknown>;
              files.push({
                path,
                contentType: typeof meta.mimetype === "string" ? meta.mimetype : undefined,
                cacheControl: typeof meta.cacheControl === "string" ? meta.cacheControl : undefined,
              });
            }
          }
          if (items.length < PAGE) break;
        }
      }
      return files;
    },
    async download(bucket, path) {
      const { data, error } = await storage.from(bucket).download(path);
      if (error || !data) throw new Error(`download failed: ${error?.message ?? "no data"}`);
      return data;
    },
  };
}

async function inBatches<T>(items: readonly T[], size: number, run: (item: T) => Promise<void>) {
  for (let i = 0; i < items.length; i += size) {
    await Promise.all(items.slice(i, i + size).map(run));
  }
}

function guard(): { prodUrl: string; prodKey: string; restoreUrl: string; restoreKey: string } {
  const prodUrl = env("PROD_API_URL");
  const restoreUrl = env("RESTORE_API_URL");
  const problem = storageTargetProblem({
    prodApiUrl: prodUrl,
    restoreApiUrl: restoreUrl,
    prodDbUrl: env("PROD_DB_URL"),
    restoreDbUrl: env("RESTORE_DB_URL"),
  });
  if (problem) {
    process.stderr.write(`REFUSED: ${problem}\n`);
    process.exit(1);
  }
  const prodKey = env("PROD_SECRET_KEY");
  const restoreKey = env("RESTORE_SECRET_KEY");
  if (prodKey === restoreKey) {
    process.stderr.write("REFUSED: PROD_SECRET_KEY and RESTORE_SECRET_KEY are the same key.\n");
    process.exit(1);
  }
  return { prodUrl, prodKey, restoreUrl, restoreKey };
}

const SAMPLE = 3;

async function sha256(blob: Blob): Promise<string> {
  return createHash("sha256")
    .update(Buffer.from(await blob.arrayBuffer()))
    .digest("hex");
}

/**
 * Files per bucket on both sides, and a byte check of up to 3 files a bucket: each is
 * downloaded from both projects and their SHA-256 compared (the listing alone reads the
 * restored metadata, so it would match even before the files are copied).
 */
/**
 * The structural check behind the URL guard: the destination's Storage API must show the drill's
 * marker bucket (made by step 2 on the copy only) and the source's must not. So even swapped
 * variables can never make production the destination.
 */
export async function markerProblem(
  source: ReadOnlyStorage,
  destination: ReadOnlyStorage,
): Promise<string | null> {
  if (await source.hasBucket(MARKER_BUCKET)) {
    return "The source has the restore-drill marker: it is a copy, not production. Are the variables swapped?";
  }
  if (!(await destination.hasBucket(MARKER_BUCKET))) {
    return "The destination has no restore-drill marker: it is not the restored copy. Run step 2 first, and check the variables are not swapped.";
  }
  return null;
}

async function refuseUnlessMarked(source: ReadOnlyStorage, destination: ReadOnlyStorage) {
  const problem = await markerProblem(source, destination);
  if (problem) {
    process.stderr.write(`REFUSED: ${problem}\n`);
    process.exit(1);
  }
}

async function countBoth(prod: ReadOnlyStorage, restore: ReadOnlyStorage): Promise<boolean> {
  const buckets = await prod.listBuckets();
  const restoreBuckets = new Set((await restore.listBuckets()).map((bucket) => bucket.id));
  let allSame = true;
  process.stdout.write("bucket|production_files|copy_files|sampled_files_identical\n");
  for (const bucket of [...buckets].sort((a, b) => a.id.localeCompare(b.id))) {
    const prodFiles = await prod.listFiles(bucket.id);
    const copyCount = restoreBuckets.has(bucket.id)
      ? (await restore.listFiles(bucket.id)).length
      : -1;
    if (prodFiles.length !== copyCount) allSame = false;
    let identical = 0;
    const sample = prodFiles.slice(0, SAMPLE);
    for (const file of sample) {
      try {
        const [a, b] = await Promise.all([
          prod.download(bucket.id, file.path).then(sha256),
          restore.download(bucket.id, file.path).then(sha256),
        ]);
        if (a === b) identical += 1;
      } catch {
        // Counted as not identical below.
      }
    }
    if (identical !== sample.length) allSame = false;
    process.stdout.write(
      `storage_api.${bucket.id}|${prodFiles.length}|${copyCount < 0 ? "no bucket" : copyCount}|${identical} of ${sample.length}\n`,
    );
  }
  return allSame;
}

async function copy(drillDir: string): Promise<void> {
  const { prodUrl, prodKey, restoreUrl, restoreKey } = guard();
  const prod = readOnlyStorage(prodUrl, prodKey);
  const restoreClient = client(restoreUrl, restoreKey).storage;
  const restoreRead = readOnlyStorage(restoreUrl, restoreKey);
  await refuseUnlessMarked(prod, restoreRead);

  const buckets = await prod.listBuckets();
  const existing = new Set((await restoreRead.listBuckets()).map((bucket) => bucket.id));
  process.stdout.write(`Production has ${buckets.length} buckets.\n`);

  const failures: string[] = [];
  let totalCopied = 0;
  for (const bucket of [...buckets].sort((a, b) => a.id.localeCompare(b.id))) {
    if (!existing.has(bucket.id)) {
      const { error } = await restoreClient.createBucket(bucket.id, {
        public: bucket.public,
        fileSizeLimit: bucket.file_size_limit ?? undefined,
        allowedMimeTypes: bucket.allowed_mime_types ?? undefined,
      });
      if (error)
        throw new Error(`creating bucket ${bucket.id} on the copy failed: ${error.message}`);
    }
    const files = await prod.listFiles(bucket.id);
    let copied = 0;
    let failed = 0;
    await inBatches(files, PARALLEL, async (file) => {
      try {
        const body = await prod.download(bucket.id, file.path);
        const { error } = await restoreClient.from(bucket.id).upload(file.path, body, {
          upsert: true,
          contentType: file.contentType,
          cacheControl: file.cacheControl,
        });
        if (error) throw new Error(`upload failed: ${error.message}`);
        copied += 1;
      } catch (error) {
        failed += 1;
        failures.push(
          `${bucket.id}/${file.path}\t${error instanceof Error ? error.message : String(error)}`,
        );
      }
    });
    totalCopied += copied;
    process.stdout.write(
      `  ${bucket.id}: ${files.length} on production, ${copied} copied, ${failed} failed\n`,
    );
  }

  if (failures.length > 0) {
    const file = join(drillDir, "storage-copy-failures.txt");
    writeFileSync(file, `${failures.join("\n")}\n`, "utf8");
    process.stdout.write(
      `${failures.length} file(s) failed. Their paths are in storage-copy-failures.txt in the drill folder (private).\n`,
    );
  }
  process.stdout.write(`Copied ${totalCopied} file(s).\n\nCounting both sides again:\n`);
  const same = await countBoth(prod, restoreRead);
  if (failures.length > 0 || !same) process.exitCode = 2;
}

async function main(argv: string[]): Promise<void> {
  const [command, drillDir] = argv;
  if (command === "copy") {
    if (!drillDir) throw new Error("usage: copy <drillDir>");
    await copy(drillDir);
  } else if (command === "count") {
    const { prodUrl, prodKey, restoreUrl, restoreKey } = guard();
    const prod = readOnlyStorage(prodUrl, prodKey);
    const restore = readOnlyStorage(restoreUrl, restoreKey);
    await refuseUnlessMarked(prod, restore);
    const same = await countBoth(prod, restore);
    if (!same) process.exitCode = 2;
  } else {
    throw new Error("usage: storage-copy.ts copy <drillDir> | count");
  }
}

if (process.argv[1]?.endsWith("storage-copy.ts")) {
  main(process.argv.slice(2)).catch((error: unknown) => {
    process.stderr.write(`FAILED: ${error instanceof Error ? error.message : String(error)}\n`);
    process.exit(1);
  });
}
