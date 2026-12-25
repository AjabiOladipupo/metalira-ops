import { ENVELOPE_INFO, type Envelope, type Sealed } from "./shared";

/**
 * Seals the staff ID and PIN on the tablet so that only the server can read them (slice 3.4): a one-use
 * P-256 key, ECDH with the server's public key for this tablet, HKDF-SHA256 and AES-256-GCM. Nothing
 * on the tablet can open it again, so a punch waiting for the network holds no readable PIN.
 */

const b64 = (bytes: ArrayBuffer | Uint8Array): string =>
  btoa(String.fromCharCode(...new Uint8Array(bytes as ArrayBuffer)));

const fromB64 = (value: string): Uint8Array<ArrayBuffer> =>
  Uint8Array.from(atob(value), (c) => c.charCodeAt(0));

export async function sealForServer(
  publicKey: string,
  deviceId: string,
  value: Sealed,
): Promise<Envelope> {
  const subtle = crypto.subtle;
  const server = await subtle.importKey(
    "raw",
    fromB64(publicKey),
    { name: "ECDH", namedCurve: "P-256" },
    false,
    [],
  );
  const own = await subtle.generateKey({ name: "ECDH", namedCurve: "P-256" }, false, [
    "deriveBits",
  ]);
  const shared = await subtle.deriveBits(
    { name: "ECDH", public: server },
    own.privateKey,
    256,
  );
  const hkdf = await subtle.importKey("raw", shared, "HKDF", false, ["deriveKey"]);
  const key = await subtle.deriveKey(
    {
      name: "HKDF",
      hash: "SHA-256",
      salt: new Uint8Array(0),
      info: new TextEncoder().encode(ENVELOPE_INFO + deviceId),
    },
    hkdf,
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt"],
  );
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const cipher = await subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(deviceId) },
    key,
    new TextEncoder().encode(JSON.stringify(value)),
  );
  return {
    e: b64(await subtle.exportKey("raw", own.publicKey)),
    n: b64(iv),
    c: b64(cipher),
  };
}
