import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { derivePiiSubkey } from "@/server/crypto/pii";

/**
 * The link to one staff document (slice 2.1): an HMAC over the company, the login, the paper, whether it
 * is the person's own, and the expiry, as the data exports' links (src/server/data-export/links.ts). It
 * works for 60 seconds, for the login it was made for, on our own address. It is never a permission: the
 * database checks the person again when the file is asked for.
 */
export const DOCUMENT_LINK_SECONDS = 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export interface DocumentLinkFor {
  organisationId: string;
  userId: string;
  documentId: string;
  /** Opened as the person it is about, not as a manager. */
  own: boolean;
}

export function documentFilePath(own: boolean): string {
  return own ? "/m/me/documents/file" : "/app/people/documents/file";
}

function sign(f: DocumentLinkFor, exp: number): string {
  return createHmac("sha256", derivePiiSubkey("staff-document-link"))
    .update(
      `v1|${f.organisationId}|${f.userId}|${f.documentId}|${f.own ? "own" : "manager"}|${exp}`,
    )
    .digest("base64url");
}

export function signedDocumentLink(f: DocumentLinkFor, now: Date = new Date()): string {
  const exp = Math.floor(now.getTime() / 1000) + DOCUMENT_LINK_SECONDS;
  const params = new URLSearchParams({
    org: f.organisationId,
    d: f.documentId,
    exp: String(exp),
    sig: sign(f, exp),
  });
  return `${documentFilePath(f.own)}?${params}`;
}

export type DocumentLinkCheck =
  { ok: true; organisationId: string; documentId: string } | { ok: false; expired: boolean };

export function checkDocumentLink(
  params: URLSearchParams,
  userId: string,
  own: boolean,
  now: Date = new Date(),
): DocumentLinkCheck {
  const organisationId = params.get("org") ?? "";
  const documentId = params.get("d") ?? "";
  const expText = params.get("exp") ?? "";
  const refused = { ok: false, expired: false } as const;
  if (!UUID.test(organisationId) || !UUID.test(documentId) || !/^\d{10}$/.test(expText)) {
    return refused;
  }
  const exp = Number(expText);
  const expected = Buffer.from(sign({ organisationId, userId, documentId, own }, exp));
  const given = Buffer.from(params.get("sig") ?? "");
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return refused;
  const seconds = Math.floor(now.getTime() / 1000);
  if (exp > seconds + DOCUMENT_LINK_SECONDS + 5) return refused;
  return exp < seconds ? { ok: false, expired: true } : { ok: true, organisationId, documentId };
}
