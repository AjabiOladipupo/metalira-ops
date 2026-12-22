import "server-only";

import { createHash, createHmac, timingSafeEqual } from "node:crypto";

import QRCode from "qrcode";

import type { CardCode } from "@/lib/id-cards";
import { derivePiiSubkey, PII_KEY_VERSION } from "@/server/crypto/pii";
import { emailAppUrl } from "@/server/email/config";

/**
 * The code on an ID card (docs/ID_CARDS.md "The code"): 130 bits worked out from the card's id
 * with a key only the server has. The database keeps its SHA-256, so neither a copy of the
 * database nor a card's id gives a working code, and printing again gives the same one.
 */

const PURPOSE = "id-card-code";
const LETTERS = "abcdefghijklmnopqrstuvwxyz234567";
const CODE_LENGTH = 26;

export function cardCode(cardId: string, keyVersion: number = PII_KEY_VERSION): string {
  const mac = createHmac("sha256", derivePiiSubkey(PURPOSE, keyVersion))
    .update(cardId.toLowerCase())
    .digest();
  let code = "";
  let bits = 0;
  let value = 0;
  for (const byte of mac) {
    value = (value << 8) | byte;
    bits += 8;
    while (bits >= 5 && code.length < CODE_LENGTH) {
      bits -= 5;
      code += LETTERS[(value >>> bits) & 31];
    }
    value &= (1 << bits) - 1;
  }
  return code;
}

export function codeHash(code: string): Buffer {
  return createHash("sha256").update(code).digest();
}

export const codeHashHex = (code: string): string => `\\x${codeHash(code).toString("hex")}`;

/**
 * The card's code when it is still the one that was issued, else null: with the server's key
 * changed the card in hand keeps working, but a new print would carry a code nobody issued.
 */
export function issuedCode(card: {
  id: string;
  code_hash: string | null;
  code_key_version: number;
}): string | null {
  if (!card.code_hash || !/^\\x[0-9a-f]{64}$/i.test(card.code_hash)) return null;
  let code: string;
  try {
    code = cardCode(card.id, card.code_key_version);
  } catch {
    return null;
  }
  return timingSafeEqual(codeHash(code), Buffer.from(card.code_hash.slice(2), "hex")) ? code : null;
}

/**
 * Where every card's code points: `ID_CARD_CHECK_URL`, else the app's own address. Never the
 * request's. Printed cards carry it for up to a year, so an old address must keep forwarding
 * (docs/OPERATIONS.md "The address on ID cards").
 */
export function cardCheckUrl(code: string): string {
  const set = process.env.ID_CARD_CHECK_URL?.trim();
  const base = set && /^https:\/\/[^\s/?#]+\/*$/i.test(set) ? set.replace(/\/+$/, "") : emailAppUrl();
  return `${base}/id/${code}`;
}

/** The squares of a card's scan code. Level M: it still reads with 15% of it worn away. */
export function codeSquares(code: string): CardCode {
  const url = cardCheckUrl(code);
  const { modules } = QRCode.create(url, { errorCorrectionLevel: "M" });
  let path = "";
  for (let y = 0; y < modules.size; y += 1) {
    for (let x = 0; x < modules.size; x += 1) {
      if (!modules.get(y, x)) continue;
      let run = 1;
      while (x + run < modules.size && modules.get(y, x + run)) run += 1;
      path += `M${x} ${y}h${run}v1h-${run}z`;
      x += run;
    }
  }
  return { size: modules.size, path, host: new URL(url).host };
}
