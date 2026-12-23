import "server-only";

import { Worker } from "node:worker_threads";

import type { PhotoExt } from "@/lib/chat-files";
import type { ChatFileKind } from "@/lib/chat-types";

import { TOO_MUCH, type CheckedFile } from "./file-check";
import { CHECKER } from "./file-check-worker.generated";

/**
 * Slice 14.4a: runs the check of one file in a thread of its own, so a file made to be slow holds
 * up nobody else and is stopped: stopped means refused. Two at once in one copy of the server; four more
 * wait their turn, and past that the message waits and tries again.
 */

const MOST_MS = 4_000;
const MOST_HEAP_MB = 192;
const AT_ONCE = 2;
const MOST_WAITING = 4;

const STOPPED: CheckedFile = { ok: false, message: TOO_MUCH };

export interface Checked {
  checked: CheckedFile;
  /** The small picture sent beside a photo, cleaned, when it is one. */
  small: { bytes: Uint8Array; ext: PhotoExt } | null;
}

let running = 0;
const waiting: (() => void)[] = [];

/**
 * `bytes` and `small` are handed over, not copied: they are empty here afterwards, and what was checked
 * comes back in the answer. Null when too many are being checked here already.
 */
export async function checkInThread(
  kind: ChatFileKind,
  ext: string,
  bytes: Uint8Array,
  small: Uint8Array | null = null,
  mostMs = MOST_MS,
): Promise<Checked | null> {
  if (running >= AT_ONCE) {
    if (waiting.length >= MOST_WAITING) return null;
    // Whoever finishes hands over their place.
    await new Promise<void>((resolve) => waiting.push(resolve));
  } else running += 1;
  try {
    return await run({ kind, ext, bytes, small }, mostMs);
  } finally {
    const next = waiting.shift();
    if (next) next();
    else running -= 1;
  }
}

interface Work {
  kind: ChatFileKind;
  ext: string;
  bytes: Uint8Array;
  small: Uint8Array | null;
}

/** Only a buffer that is all of one thing can be handed over: a piece of a shared one is copied. */
const owned = ({ bytes, small }: Work) =>
  [bytes, small].flatMap((b) =>
    b && b.byteLength > 0 && b.byteLength === b.buffer.byteLength ? [b.buffer as ArrayBuffer] : [],
  );

let told = false;
/**
 * A server started with --max-old-space-size ignores the thread's own limit on memory. The check keeps
 * count of what it holds in any case; whoever runs the server is told once.
 */
function tellOnce(heapLimit: number) {
  if (told || heapLimit <= MOST_HEAP_MB * 2 * 1024 * 1024) return;
  told = true;
  console.warn("chat.file_check_heap_not_limited:", `${Math.round(heapLimit / 1024 / 1024)} MB`);
}

function run(workerData: Work, mostMs: number): Promise<Checked> {
  return new Promise((resolve) => {
    const worker = new Worker(CHECKER, {
      eval: true,
      workerData,
      transferList: owned(workerData),
      // None of the server's settings go in: the thread needs none.
      env: {},
      execArgv: [],
      resourceLimits: { maxOldGenerationSizeMb: MOST_HEAP_MB, maxYoungGenerationSizeMb: 32 },
    });
    const end = (answer: Checked) => {
      clearTimeout(timer);
      resolve(answer);
      void worker.terminate();
    };
    const stopped = () => end({ checked: STOPPED, small: null });
    const timer = setTimeout(stopped, mostMs);
    worker.once("message", ({ heapLimit, ...answer }: Checked & { heapLimit: number }) => {
      tellOnce(heapLimit);
      end(answer);
    });
    // Out of memory, or a file that broke the check: refused either way, and nothing of it is logged.
    worker.once("error", stopped);
    worker.once("exit", stopped);
  });
}
