import "server-only";

import { hkdfSync } from "node:crypto";

import { last4 } from "@/lib/mask";

import {
  CURRENT_PII_KEY_VERSION,
  KEY_BYTES,
  PiiDecryptError,
  PiiKeyError,
  decryptPiiWithKey,
  encryptPiiWithKey,
  parsePiiKey,
  type PiiCiphertext,
  type PiiContext,
} from "./pii-core";

export { PiiDecryptError, PiiKeyError, parsePiiKey, type PiiCiphertext, type PiiContext };

/**
 * Column-level encryption for personal data (CLAUDE.md rule 9): NIN, bank account numbers and
 * RSA PINs, stored as `bytea` in `_enc` columns.
 *
 * Format of one stored value (all lengths in bytes):
 *
 *   [ version: 1 ][ iv: 12 ][ auth tag: 16 ][ ciphertext: n ]
 *
 * - AES-256-GCM with a fresh random 96-bit IV for every value, so equal plaintexts never give
 *   equal ciphertexts.
 * - The version byte names the key. It is bound into the tag as additional authenticated data
 *   (AAD), so it cannot be changed without decryption failing.
 * - The value's place is bound in too. The AAD is the version byte followed by
 *   `<organisation_id>|<table>|<column>|<row_id>`. A ciphertext copied into another column,
 *   row or organisation fails its integrity check, so a user who can write rows but may not
 *   read personal data (admin) cannot splice a NIN into a bank account field that finance may
 *   reveal. What this means for writers:
 *   - The row id must be known before the insert: generate it with `crypto.randomUUID()` and
 *     insert it explicitly instead of relying on the column default.
 *   - Moving a value to another row or table means decrypting under the old context and
 *     encrypting under the new one on the server. Bytes copied in SQL will not decrypt.
 *   - A value that waits elsewhere before reaching its column is encrypted for its destination
 *     from the start: a bank-detail change (slice 1.7) holds the new account number encrypted
 *     for `workers.bank_account_enc` of the worker, so the database copies it into the worker
 *     when the 72-hour hold ends, and a reveal of the request decrypts under that context.
 * - Key version 1 is `PII_ENCRYPTION_KEY`: 32 random bytes, base64-encoded. Rotation adds a new
 *   version byte and a second variable; old values keep decrypting under their own version.
 *
 * The key is read on first use, never at import time, so builds and pages that never touch
 * personal data work without it. A missing or malformed key fails closed with `PiiKeyError` in
 * every environment. Error messages never contain plaintext, ciphertext or key material.
 */

/** The key version new values are written with. */
export const PII_KEY_VERSION = CURRENT_PII_KEY_VERSION;

let cached: { raw: string; key: Buffer } | null = null;

function keyFor(version: number): Buffer {
  if (version !== PII_KEY_VERSION) {
    throw new PiiDecryptError(`Encrypted value uses unknown key version ${version}.`);
  }
  const raw = process.env.PII_ENCRYPTION_KEY ?? "";
  if (cached?.raw !== raw) cached = { raw, key: parsePiiKey(raw) };
  return cached.key;
}

/** Fails fast with `PiiKeyError` when the key is missing or malformed. Call from a health check. */
export function assertPiiKeyConfigured(): void {
  keyFor(PII_KEY_VERSION);
}

const SUBKEY_PURPOSE = /^[a-z][a-z0-9-]{0,62}$/;
const subkeys = new Map<string, { raw: Buffer; key: Buffer }>();

/**
 * A 32-byte key for another server-side secret (for example the PIN pepper in
 * src/server/identity/pin.ts), derived from personal data key `version` with HKDF-SHA256 and
 * the purpose as `info`. Different purposes give unrelated keys, and none reveals the key it
 * came from. Old versions keep deriving the same subkey after a rotation, so values stamped
 * with their version keep verifying.
 */
export function derivePiiSubkey(purpose: string, version: number = PII_KEY_VERSION): Buffer {
  if (!SUBKEY_PURPOSE.test(purpose)) {
    throw new TypeError("derivePiiSubkey needs a lower-case purpose name.");
  }
  const raw = keyFor(version);
  const id = `${version}:${purpose}`;
  const hit = subkeys.get(id);
  if (hit && hit.raw.equals(raw)) return hit.key;
  const key = Buffer.from(
    hkdfSync("sha256", raw, Buffer.alloc(0), `metalira-ops/${purpose}`, KEY_BYTES),
  );
  subkeys.set(id, { raw, key });
  return key;
}

/**
 * Encrypts one personal data value for the place `ctx` names. Store the result in exactly that
 * `bytea` `_enc` column of that row.
 */
export function encryptPii(plaintext: string, ctx: PiiContext): Buffer {
  return encryptPiiWithKey(plaintext, ctx, () => keyFor(PII_KEY_VERSION), PII_KEY_VERSION);
}

/**
 * Decrypts a value written by `encryptPii` with the same `ctx`. Throws `PiiDecryptError` if it
 * was altered or was written for another organisation, table, column or row.
 */
export function decryptPii(value: PiiCiphertext, ctx: PiiContext): string {
  const bytes = decryptPiiBytes(value, ctx);
  try {
    return bytes.toString("utf8");
  } finally {
    bytes.fill(0);
  }
}

/**
 * `decryptPii` as raw UTF-8 bytes, for a caller that holds the value only briefly and zeroes the
 * buffer when done (`bytes.fill(0)`): the invoice PDF and email (slice 6.3).
 */
export function decryptPiiBytes(value: PiiCiphertext, ctx: PiiContext): Buffer {
  return decryptPiiWithKey(value, ctx, keyFor);
}

/** Bytes as PostgREST `bytea` input (`\x` + hex), for writes through supabase-js. */
export function toByteaHex(value: Buffer | Uint8Array): string {
  return `\\x${Buffer.from(value).toString("hex")}`;
}

/** `encryptPii` in the form supabase-js writes to a `bytea` column. */
export function encryptPiiForDb(plaintext: string, ctx: PiiContext): string {
  return toByteaHex(encryptPii(plaintext, ctx));
}

/**
 * The `_enc` value and its `_last4` sibling for one field, so lists show a masked value without
 * decrypting. `last4` is the last four digits, or null when the value has fewer than four.
 */
export function sealPii(plaintext: string, ctx: PiiContext): { enc: string; last4: string | null } {
  return { enc: encryptPiiForDb(plaintext, ctx), last4: last4(plaintext) };
}

export { last4 };
