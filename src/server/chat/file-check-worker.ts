import { parentPort, workerData } from "node:worker_threads";

import type { ChatFileKind } from "@/lib/chat-types";

import { checkChatFile, checkSmallPhoto } from "./file-check";

/**
 * Slice 14.4a: the check, as it runs in a thread of its own (./file-check-thread.ts). Bundled into one
 * string by scripts/build-chat-checker.mjs, because the app's build can't be told where a thread's
 * files are. It does nothing but this: no network, no database, no secret.
 */
const { kind, ext, bytes, small } = workerData as {
  kind: ChatFileKind;
  ext: string;
  bytes: Uint8Array;
  small: Uint8Array | null;
};
const checked = checkChatFile(kind, ext, bytes);
parentPort?.postMessage({ checked, small: checked.ok && small ? checkSmallPhoto(small) : null });
