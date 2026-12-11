/**
 * The pure part of the personal data encryption (src/server/crypto/pii.ts): the stored format,
 * the AAD and the AES-256-GCM steps, given a key. It reads no environment variable and holds no
 * key, so the restore drill's key check (src/server/ops/pii-key-check.ts, slice 9.1) runs the
 * same code as the app. Only src/server/ may import it (tests/unit/pii-key-boundary.test.ts);
 * the app imports `pii.ts`, never this file directly. See `pii.ts` for the format notes.
 */
import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

/** The key version new values are written with (`PII_KEY_VERSION` in pii.ts). */
export const CURRENT_PII_KEY_VERSION = 1;

export const ALGORITHM = "aes-256-gcm";
export const KEY_BYTES = 32;
export const IV_BYTES = 12;
export const TAG_BYTES = 16;
export const HEADER_BYTES = 1 + IV_BYTES + TAG_BYTES;

/** The key version new values are written with. */
export const PII_KEY_VERSION = 1;

/** Longest plaintext accepted. Personal data fields are short; this bounds bad input. */
export const MAX_PLAINTEXT_LENGTH = 256;

/** 32 bytes in standard base64 is exactly 43 characters plus one `=` of padding. */
export const BASE64_32_BYTES = /^[A-Za-z0-9+/]{43}=$/;

/** `PII_ENCRYPTION_KEY` is missing or is not 32 bytes of base64. */
export class PiiKeyError extends Error {
  override name = "PiiKeyError";
}

/**
 * A stored value could not be decrypted: tampered, truncated, wrong key, unknown version, or
 * written for a different organisation, table, column or row.
 */
export class PiiDecryptError extends Error {
  override name = "PiiDecryptError";
}

/** Where a value lives. Bound into the authentication tag; see the format notes above. */
export interface PiiContext {
  organisationId: string;
  /** Table name, for example `workers`. */
  table: string;
  /** The `_enc` column, for example `nin_enc`. */
  column: string;
  /** The row's primary key. */
  rowId: string;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const IDENTIFIER = /^[a-z][a-z0-9_]{0,62}$/;

/**
 * The AAD for one value: the version byte, then the canonical context. UUIDs are lower-cased
 * (Postgres returns them that way) and identifiers cannot contain `|`, so the joined form is
 * unambiguous. Throws `TypeError` for a malformed context before any crypto runs.
 */
export function aadFor(version: number, ctx: PiiContext): Buffer {
  if (!ctx || typeof ctx !== "object") {
    throw new TypeError("Personal data needs its context: organisation, table, column and row.");
  }
  const { organisationId, table, column, rowId } = ctx;
  if (typeof organisationId !== "string" || !UUID.test(organisationId)) {
    throw new TypeError("PiiContext.organisationId must be a UUID.");
  }
  if (typeof rowId !== "string" || !UUID.test(rowId)) {
    throw new TypeError("PiiContext.rowId must be a UUID.");
  }
  if (typeof table !== "string" || !IDENTIFIER.test(table)) {
    throw new TypeError("PiiContext.table must be a lower-case table name.");
  }
  if (typeof column !== "string" || !IDENTIFIER.test(column) || !column.endsWith("_enc")) {
    throw new TypeError("PiiContext.column must be an `_enc` column name.");
  }
  const canonical = `${organisationId.toLowerCase()}|${table}|${column}|${rowId.toLowerCase()}`;
  return Buffer.concat([Buffer.from([version]), Buffer.from(canonical, "utf8")]);
}

export const KEY_HELP =
  "Generate one with: node -e \"console.log(require('crypto').randomBytes(32).toString('base64'))\"";

/** Parses and checks a base64 key. The value is never echoed in errors. */
export function parsePiiKey(raw: string | undefined): Buffer {
  const value = raw?.trim();
  if (!value) {
    throw new PiiKeyError(`PII_ENCRYPTION_KEY is not set. ${KEY_HELP}`);
  }
  const key = BASE64_32_BYTES.test(value) ? Buffer.from(value, "base64") : null;
  if (!key || key.length !== KEY_BYTES) {
    throw new PiiKeyError(`PII_ENCRYPTION_KEY must be 32 bytes, base64-encoded. ${KEY_HELP}`);
  }
  return key;
}

/**
 * Encrypts one value as key `version` for the place `ctx` names. `key()` is called only after
 * the input and context are checked, so a bad context is a `TypeError` even with no key set.
 */
export function encryptPiiWithKey(
  plaintext: string,
  ctx: PiiContext,
  key: () => Buffer,
  version: number,
): Buffer {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TypeError("encryptPii needs a non-empty string. Store null for a missing value.");
  }
  if (plaintext.length > MAX_PLAINTEXT_LENGTH) {
    throw new RangeError(`encryptPii accepts at most ${MAX_PLAINTEXT_LENGTH} characters.`);
  }
  const aad = aadFor(version, ctx);
  const iv = randomBytes(IV_BYTES);
  const cipher = createCipheriv(ALGORITHM, key(), iv, { authTagLength: TAG_BYTES });
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  return Buffer.concat([Buffer.from([version]), iv, cipher.getAuthTag(), ciphertext]);
}

/** A stored value as it arrives: a Buffer, raw bytes, or PostgREST's `\x…` hex text. */
export type PiiCiphertext = Buffer | Uint8Array | string;

export function toPiiBuffer(value: PiiCiphertext): Buffer {
  if (typeof value === "string") {
    // PostgREST and supabase-js return bytea as hex text with a `\x` prefix.
    if (!/^\\x(?:[0-9a-fA-F]{2})*$/.test(value)) {
      throw new PiiDecryptError("Encrypted value is not bytea hex text.");
    }
    return Buffer.from(value.slice(2), "hex");
  }
  return Buffer.isBuffer(value) ? value : Buffer.from(value);
}

/**
 * Decrypts one stored value. `keyFor(version)` returns the key for the value's version byte, or
 * throws (`PiiDecryptError` for an unknown version). Throws `PiiDecryptError` when the value was
 * altered, written for another place, or under another key.
 */
export function decryptPiiWithKey(
  value: PiiCiphertext,
  ctx: PiiContext,
  keyFor: (version: number) => Buffer,
): Buffer {
  const data = toPiiBuffer(value);
  if (data.length <= HEADER_BYTES) {
    throw new PiiDecryptError("Encrypted value is too short.");
  }
  const version = data[0] ?? 0;
  const key = keyFor(version);
  const aad = aadFor(version, ctx);
  const iv = data.subarray(1, 1 + IV_BYTES);
  const tag = data.subarray(1 + IV_BYTES, HEADER_BYTES);
  const ciphertext = data.subarray(HEADER_BYTES);
  try {
    const decipher = createDecipheriv(ALGORITHM, key, iv, { authTagLength: TAG_BYTES });
    decipher.setAAD(aad);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  } catch (cause) {
    throw new PiiDecryptError("Encrypted value failed its integrity check.", { cause });
  }
}
