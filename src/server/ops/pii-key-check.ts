/**
 * Slice 9.1, backup and restore drill, step 5 (docs/OPERATIONS.md "Step: check the saved key"):
 * does the personal data key the owner saved decrypt the data restored on the copy?
 *
 * Runs the app's own decryption (src/server/crypto/pii-core.ts, the code `pii.ts` uses) on one
 * stored value with a key given as text, and answers yes or no with a reason. It never returns
 * the plaintext, and the decrypted bytes are zeroed at once. No environment variable is read:
 * the key is passed in by scripts/restore-drill/verify-key.ts, which takes it from the owner's
 * hidden input.
 */
import {
  CURRENT_PII_KEY_VERSION,
  PiiDecryptError,
  PiiKeyError,
  decryptPiiWithKey,
  parsePiiKey,
  toPiiBuffer,
  type PiiCiphertext,
  type PiiContext,
} from "../crypto/pii-core";

/** One encrypted value and the place it was written for. */
export interface EncryptedSample {
  value: PiiCiphertext;
  ctx: PiiContext;
}

export type KeyCheckReason =
  | "wrong key"
  | "unknown version"
  | "not a valid key: it must be 44 characters of base64 ending with ="
  | "no encrypted values found"
  | "the stored value is damaged";

export type KeyCheck = { works: true } | { works: false; reason: KeyCheckReason };

/** Tries `rawKey` on `sample` with the app's decryption. Never returns or keeps the plaintext. */
export function checkPiiKey(rawKey: string, sample: EncryptedSample | null): KeyCheck {
  let key: Buffer;
  try {
    key = parsePiiKey(rawKey);
  } catch (error) {
    if (error instanceof PiiKeyError) {
      return {
        works: false,
        reason: "not a valid key: it must be 44 characters of base64 ending with =",
      };
    }
    throw error;
  }
  try {
    if (!sample) return { works: false, reason: "no encrypted values found" };
    let bytes: Buffer;
    try {
      const data = toPiiBuffer(sample.value);
      if (data.length > 0 && data[0] !== CURRENT_PII_KEY_VERSION) {
        return { works: false, reason: "unknown version" };
      }
      bytes = decryptPiiWithKey(data, sample.ctx, (version) => {
        if (version !== CURRENT_PII_KEY_VERSION) throw new PiiDecryptError("unknown version");
        return key;
      });
    } catch (error) {
      if (error instanceof PiiDecryptError) {
        return {
          works: false,
          reason: /too short|not bytea/.test(error.message)
            ? "the stored value is damaged"
            : "wrong key",
        };
      }
      if (error instanceof TypeError)
        return { works: false, reason: "the stored value is damaged" };
      throw error;
    }
    bytes.fill(0);
    return { works: true };
  } finally {
    key.fill(0);
  }
}

/** The one line the drill prints. */
export function formatKeyCheck(result: KeyCheck): string {
  return result.works ? "Key works: yes" : `Key works: no (${result.reason})`;
}
