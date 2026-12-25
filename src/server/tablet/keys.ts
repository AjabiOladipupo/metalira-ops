import "server-only";

import {
  createDecipheriv,
  createECDH,
  createHash,
  createHmac,
  hkdfSync,
  randomBytes,
  randomInt,
} from "node:crypto";

import { CODE_ALPHABET, CODE_LENGTH, ENVELOPE_INFO, normaliseCode } from "@/lib/tablet/shared";
import type { Envelope } from "@/lib/tablet/shared";
import { derivePiiSubkey } from "@/server/crypto/pii";

/**
 * Slice 3.4: a tablet's secrets. The secret is 32 random bytes made once and stored as a SHA-256 hash.
 * The one-time code is stored as an HMAC (its 40 bits would not survive a plain hash). The key the
 * tablet seals PINs to is not stored at all: it is derived from the server's key and the tablet's id.
 */

export function newCode(): string {
  return Array.from(
    { length: CODE_LENGTH },
    () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)],
  ).join("");
}

export function codeHash(code: string): string {
  return createHmac("sha256", derivePiiSubkey("tablet-code"))
    .update(normaliseCode(code))
    .digest("hex");
}

export function newSecret(): string {
  return randomBytes(32).toString("base64url");
}

export function secretHash(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

function deviceKeys(deviceId: string) {
  const ecdh = createECDH("prime256v1");
  // A 32-byte value outside the curve's range is refused (about 1 in 2^32): take the next one.
  for (let round = 0; ; round += 1) {
    const scalar = createHmac("sha256", derivePiiSubkey("tablet-envelope"))
      .update(`${deviceId}:${round}`)
      .digest();
    try {
      ecdh.setPrivateKey(scalar);
      return ecdh;
    } catch (error) {
      if (round >= 3) throw error;
    }
  }
}

export function devicePublicKey(deviceId: string): string {
  return deviceKeys(deviceId).getPublicKey().toString("base64");
}

/** The sealed text, or null when it was not sealed for this tablet or was changed. */
export function openEnvelope(deviceId: string, envelope: Envelope): string | null {
  try {
    const shared = deviceKeys(deviceId).computeSecret(Buffer.from(envelope.e, "base64"));
    const key = Buffer.from(
      hkdfSync("sha256", shared, Buffer.alloc(0), ENVELOPE_INFO + deviceId, 32),
    );
    const data = Buffer.from(envelope.c, "base64");
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(envelope.n, "base64"));
    decipher.setAAD(Buffer.from(deviceId));
    decipher.setAuthTag(data.subarray(data.length - 16));
    return Buffer.concat([
      decipher.update(data.subarray(0, data.length - 16)),
      decipher.final(),
    ]).toString("utf8");
  } catch {
    return null;
  }
}
