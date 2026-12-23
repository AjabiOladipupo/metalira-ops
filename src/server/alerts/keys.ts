import "server-only";

import { createHash } from "node:crypto";

import { serverKey, type ServerKey } from "./web-push";

/**
 * Slice 14.5: the server's one key for phone alerts, from PHONE_ALERTS_PRIVATE_KEY (server only;
 * docs/PHASE_14.md "Phone alerts: the owner's steps"). Without it, or with something that isn't a
 * key, no alert control shows and nothing is sent.
 */
export interface AlertKey extends ServerKey {
  /** Names the key without giving it away, kept with each device: another key can't send to it. */
  id: string;
}

let read: { secret: string | undefined; key: AlertKey | null } | undefined;

export function alertKey(): AlertKey | null {
  const secret = process.env.PHONE_ALERTS_PRIVATE_KEY;
  if (read && read.secret === secret) return read.key;
  const key = serverKey(secret);
  if (secret && !key) console.error("phone_alerts.key_unusable");
  read = {
    secret,
    key: key && {
      ...key,
      id: createHash("sha256").update(key.publicKey).digest("base64url").slice(0, 16),
    },
  };
  return read.key;
}
