import "server-only";

import {
  ECDH,
  createCipheriv,
  createECDH,
  createPrivateKey,
  hkdfSync,
  randomBytes,
  sign,
  type KeyObject,
} from "node:crypto";

/**
 * Slice 14.5: the two standards a web push message needs, with Node's own crypto and no package.
 * RFC 8291 (with RFC 8188's aes128gcm): the message is encrypted for the one browser that made the
 * keys, so the push service that carries it can't read it. RFC 8292 (VAPID): each request is signed,
 * so the push service knows it comes from this server. Pure; tests/unit/alerts/web-push.test.ts
 * checks both against the RFCs' own examples.
 */

const CURVE = "prime256v1";
/** One record holds the whole message (RFC 8188); 4,096 is what every push service takes. */
const RECORD_SIZE = 4096;

export interface ServerKey {
  sign: KeyObject;
  /** The uncompressed point, base64url: what the browser is given to subscribe with. */
  publicKey: string;
}

/**
 * The server's key from its secret: 32 random bytes in base64 or base64url. The public half is
 * worked out from it, so there is one setting to keep. Null for anything that isn't such a key.
 */
export function serverKey(secret: string | undefined): ServerKey | null {
  const text = secret?.trim();
  if (!text || !/^[A-Za-z0-9+/_-]{43}=?$/.test(text)) return null;
  try {
    const d = Buffer.from(text, "base64url");
    const ecdh = createECDH(CURVE);
    ecdh.setPrivateKey(d);
    const point = ecdh.getPublicKey();
    return {
      sign: createPrivateKey({
        format: "jwk",
        key: {
          kty: "EC",
          crv: "P-256",
          x: point.subarray(1, 33).toString("base64url"),
          y: point.subarray(33).toString("base64url"),
          d: d.toString("base64url"),
        },
      }),
      publicKey: point.toString("base64url"),
    };
  } catch {
    return null;
  }
}

const hkdf = (secret: Buffer, salt: Buffer, info: string | Buffer, length: number) =>
  Buffer.from(hkdfSync("sha256", secret, salt, info, length));

export interface PushKeys {
  /** The browser's public key and shared secret, base64url, as PushSubscription gives them. */
  p256dh: string;
  auth: string;
}

/** Whether a message can be encrypted for these keys: a point on the curve, and 16 bytes. */
export function pushKeysOk({ p256dh, auth }: PushKeys): boolean {
  const point = Buffer.from(p256dh, "base64url");
  if (point.length !== 65 || point[0] !== 4 || Buffer.from(auth, "base64url").length !== 16) {
    return false;
  }
  try {
    ECDH.convertKey(point, CURVE);
    return true;
  } catch {
    return false;
  }
}

/**
 * The encrypted body. `padTo` hides how long the message is, and so how long a name is. The last
 * argument is for the RFC's example only: otherwise both are new for each message.
 */
export function encryptPush(
  message: string,
  keys: PushKeys,
  padTo = 0,
  fixed?: { salt: Buffer; privateKey: Buffer },
): Buffer {
  const theirs = Buffer.from(keys.p256dh, "base64url");
  const auth = Buffer.from(keys.auth, "base64url");
  const salt = fixed?.salt ?? randomBytes(16);
  const own = createECDH(CURVE);
  if (fixed) own.setPrivateKey(fixed.privateKey);
  else own.generateKeys();
  const ours = own.getPublicKey();

  const shared = own.computeSecret(theirs);
  const ikm = hkdf(shared, auth, Buffer.concat([Buffer.from("WebPush: info\0"), theirs, ours]), 32);
  const key = hkdf(ikm, salt, "Content-Encoding: aes128gcm\0", 16);
  const nonce = hkdf(ikm, salt, "Content-Encoding: nonce\0", 12);

  const plain = Buffer.from(message, "utf8");
  // The end mark of the last record, then zeros.
  const padding = Buffer.alloc(1 + Math.max(0, padTo - plain.length));
  padding[0] = 2;
  if (plain.length + padding.length + 16 > RECORD_SIZE) throw new Error("The alert is too long.");
  const cipher = createCipheriv("aes-128-gcm", key, nonce);
  const sealed = Buffer.concat([
    cipher.update(plain),
    cipher.update(padding),
    cipher.final(),
    cipher.getAuthTag(),
  ]);

  const header = Buffer.alloc(21);
  salt.copy(header);
  header.writeUInt32BE(RECORD_SIZE, 16);
  header.writeUInt8(ours.length, 20);
  return Buffer.concat([header, ours, sealed]);
}

/** The Authorization header for a push service. `now` in milliseconds; good for 12 hours. */
export function vapidHeader(
  key: ServerKey,
  endpoint: string,
  contact: string,
  now = Date.now(),
): string {
  const part = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const claims = {
    aud: new URL(endpoint).origin,
    exp: Math.floor(now / 1000) + 12 * 60 * 60,
    sub: contact,
  };
  const body = `${part({ typ: "JWT", alg: "ES256" })}.${part(claims)}`;
  const signature = sign("sha256", Buffer.from(body), {
    key: key.sign,
    dsaEncoding: "ieee-p1363",
  });
  return `vapid t=${body}.${signature.toString("base64url")}, k=${key.publicKey}`;
}
