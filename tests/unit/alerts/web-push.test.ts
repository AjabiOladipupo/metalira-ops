import {
  createDecipheriv,
  createECDH,
  createPublicKey,
  hkdfSync,
  randomBytes,
  verify,
} from "node:crypto";

import { describe, expect, it } from "vitest";

import { encryptPush, serverKey, vapidHeader } from "@/server/alerts/web-push";

/** RFC 8291, section 5 and appendix A. */
const RFC = {
  plaintext: "When I grow up, I want to be a watermelon",
  serverPrivate: "yfWPiYE-n46HLnH0KqZOF1fJJU3MYrct3AELtAQ-oRw",
  receiverPrivate: "q1dXpw3UpT5VOmu_cf_v6ih07Aems3njxI-JWgLcM94",
  receiverPublic:
    "BCVxsr7N_eNgVRqvHtD0zTZsEc6-VV-JvLexhqUzORcxaOzi6-AYWXvTBHm4bjyPjs7Vd8pZGH6SRpkNtoIAiw4",
  auth: "BTBZMqHH6r4Tts7J_aSIgg",
  salt: "DGv6ra1nlYgDCS1FRnbzlw",
  body: "DGv6ra1nlYgDCS1FRnbzlwAAEABBBP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A_yl95bQpu6cVPTpK4Mqgkf1CXztLVBSt2Ks3oZwbuwXPXLWyouBWLVWGNWQexSgSxsj_Qulcy4a-fN",
};
const bytes = (text: string) => Buffer.from(text, "base64url");

/** What a browser does with a body, written apart from the code that makes one. */
function open(body: Buffer, privateKey: Buffer, auth: Buffer): string {
  const salt = body.subarray(0, 16);
  const theirs = body.subarray(21, 21 + body[20]!);
  const own = createECDH("prime256v1");
  own.setPrivateKey(privateKey);
  const derive = (secret: Buffer, by: Buffer, info: Buffer, length: number) =>
    Buffer.from(hkdfSync("sha256", secret, by, info, length));
  const ikm = derive(
    own.computeSecret(theirs),
    auth,
    Buffer.concat([Buffer.from("WebPush: info\0"), own.getPublicKey(), theirs]),
    32,
  );
  const key = derive(ikm, salt, Buffer.from("Content-Encoding: aes128gcm\0"), 16);
  const nonce = derive(ikm, salt, Buffer.from("Content-Encoding: nonce\0"), 12);
  const sealed = body.subarray(21 + body[20]!);
  const decipher = createDecipheriv("aes-128-gcm", key, nonce);
  decipher.setAuthTag(sealed.subarray(-16));
  const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  const end = plain.lastIndexOf(2);
  expect(plain.subarray(end + 1).every((b) => b === 0)).toBe(true);
  return plain.subarray(0, end).toString();
}

describe("RFC 8291: the message is encrypted for one browser", () => {
  it("gives the RFC's own bytes for the RFC's own example", () => {
    const body = encryptPush(RFC.plaintext, { p256dh: RFC.receiverPublic, auth: RFC.auth }, 0, {
      salt: bytes(RFC.salt),
      privateKey: bytes(RFC.serverPrivate),
    });
    expect(body.toString("base64url")).toBe(RFC.body);
    expect(open(bytes(RFC.body), bytes(RFC.receiverPrivate), bytes(RFC.auth))).toBe(RFC.plaintext);
  });

  it("is new each time, opens only with that browser's keys, and hides its length", () => {
    const keys = { p256dh: RFC.receiverPublic, auth: RFC.auth };
    const one = encryptPush("Ngozi sent you a message", keys, 500);
    const two = encryptPush("Chukwuemeka Obi-Okonkwo sent you a message", keys, 500);
    expect(one.length).toBe(two.length);
    expect(one.subarray(0, 86)).not.toEqual(encryptPush("x", keys, 500).subarray(0, 86));
    expect(open(two, bytes(RFC.receiverPrivate), bytes(RFC.auth))).toBe(
      "Chukwuemeka Obi-Okonkwo sent you a message",
    );
    expect(() => open(one, bytes(RFC.receiverPrivate), randomBytes(16))).toThrow();
  });

  it("refuses more than one record holds, and a key that isn't on the curve", () => {
    const keys = { p256dh: RFC.receiverPublic, auth: RFC.auth };
    expect(() => encryptPush("x".repeat(5_000), keys)).toThrow("too long");
    const wrong = Buffer.alloc(65, 1);
    wrong[0] = 4;
    expect(() => encryptPush("x", { ...keys, p256dh: wrong.toString("base64url") })).toThrow();
  });
});

/** Checks a header the way a push service does. */
function check(header: string) {
  const [, token, k] = /^vapid t=([^,]+), k=(.+)$/.exec(header)!;
  const [head, claims, signature] = token!.split(".");
  const point = bytes(k!);
  const key = createPublicKey({
    format: "jwk",
    key: {
      kty: "EC",
      crv: "P-256",
      x: point.subarray(1, 33).toString("base64url"),
      y: point.subarray(33).toString("base64url"),
    },
  });
  return {
    signed: verify(
      "sha256",
      Buffer.from(`${head}.${claims}`),
      { key, dsaEncoding: "ieee-p1363" },
      bytes(signature!),
    ),
    head: JSON.parse(bytes(head!).toString()) as unknown,
    claims: JSON.parse(bytes(claims!).toString()) as Record<string, unknown>,
  };
}

describe("RFC 8292: each request is signed", () => {
  it("our check of a signature accepts the RFC's own header", () => {
    const rfc =
      "vapid t=eyJ0eXAiOiJKV1QiLCJhbGciOiJFUzI1NiJ9.eyJhdWQiOiJodHRwczovL3B1c2guZXhhbXBsZS5uZXQiLCJleHAiOjE0NTM1MjM3NjgsInN1YiI6Im1haWx0bzpwdXNoQGV4YW1wbGUuY29tIn0.i3CYb7t4xfxCDquptFOepC9GAu_HLGkMlMuCGSK2rpiUfnK9ojFwDXb1JrErtmysazNjjvW2L9OkSSHzvoD1oA, k=BA1Hxzyi1RUM1b5wjxsn7nGxAszw2u61m164i3MrAIxHF6YK5h4SDYic-dRuU_RCPCfA5aq9ojSwk5Y2EmClBPs";
    expect(check(rfc).signed).toBe(true);
  });

  it("ours says which push service, until when and who, and is signed with our key", () => {
    const key = serverKey(randomBytes(32).toString("base64"))!;
    const now = Date.UTC(2026, 11, 23, 8);
    const header = vapidHeader(
      key,
      "https://fcm.googleapis.com/fcm/send/abc",
      "https://x.example",
      now,
    );
    expect(check(header)).toEqual({
      signed: true,
      head: { typ: "JWT", alg: "ES256" },
      claims: {
        aud: "https://fcm.googleapis.com",
        exp: now / 1000 + 43_200,
        sub: "https://x.example",
      },
    });
    expect(header).toContain(`k=${key.publicKey}`);
  });
});

describe("the server's key", () => {
  it("is read from base64 or base64url, and gives the same public key", () => {
    const secret = bytes(RFC.serverPrivate);
    const expected =
      "BP4z9KsN6nGRTbVYI_c7VJSPQTBtkgcy27mlmlMoZIIgDll6e3vCYLocInmYWAmS6TlzAC8wEqKK6PBru3jl7A8";
    expect(serverKey(secret.toString("base64url"))?.publicKey).toBe(expected);
    expect(serverKey(` ${secret.toString("base64")}\n`)?.publicKey).toBe(expected);
  });

  it("is nothing without one, or with something that isn't one", () => {
    for (const bad of [undefined, "", "secret", "A".repeat(43), "x".repeat(44), "_".repeat(43)]) {
      expect(serverKey(bad)).toBeNull();
    }
  });
});
