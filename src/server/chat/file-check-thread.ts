import "server-only";

import { Worker } from "node:worker_threads";

import type { PhotoExt } from "@/lib/chat-files";
import type { ChatFileKind } from "@/lib/chat-types";

import type { CheckedFile } from "./file-check";
import { CHECKER } from "./file-check-worker.generated";

/**
 * Slice 14.4a: runs the check of one file in a thread of its own, so a file made to be slow or large
 * holds up nobody else and is stopped: stopped means refused. Two at once in one copy of the server; a
 * few more wait their turn, and past that the person is asked to try again.
 */

const MOST_MS = 10_000;
const MOST_HEAP_MB = 192;
const AT_ONCE = 2;
const MOST_WAITING = 8;

const TOO_MUCH: CheckedFile = {
  ok: false,
  message:
    "That file is too complicated to check, so it can't be sent. Send a PDF or a picture of it.",
};

export interface Checked {
  checked: CheckedFile;
  /** The small picture sent beside a photo, cleaned, when it is one. */
  small: { bytes: Uint8Array; ext: PhotoExt } | null;
}

let running = 0;
const waiting: (() => void)[] = [];

/** Null when too many are being checked here already. */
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

function run(workerData: unknown, mostMs: number): Promise<Checked> {
  return new Promise((resolve) => {
    const worker = new Worker(CHECKER, {
      eval: true,
      workerData,
      // None of the server's settings go in: the thread needs none.
      env: {},
      resourceLimits: { maxOldGenerationSizeMb: MOST_HEAP_MB, maxYoungGenerationSizeMb: 32 },
    });
    let timer: ReturnType<typeof setTimeout> | undefined;
    const end = (answer: Checked) => {
      clearTimeout(timer);
      resolve(answer);
      void worker.terminate();
    };
    const stopped = () => end({ checked: TOO_MUCH, small: null });
    timer = setTimeout(stopped, mostMs);
    worker.once("message", end);
    // Out of memory, or a file that broke the check: refused either way, and nothing of it is logged.
    worker.once("error", stopped);
    worker.once("exit", stopped);
  });
}
