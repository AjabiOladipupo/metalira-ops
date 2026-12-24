import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { derivePiiSubkey } from "@/server/crypto/pii";

/**
 * Short-lived download links for the data exports (slice 9.2), as the reports' links
 * (src/server/reports/links.ts, slice L2.12): an HMAC-SHA256 over the company, the person, what
 * to build and the expiry, keyed by its own subkey of the personal data key
 * (`data-export-link`). The route checks it against the signed-in session before anything is
 * read, then `runMutation()` checks the role and area again and the database checks the limits:
 * a link is never a permission on its own. Links are never logged, stored or emailed.
 */

/** How long a link works: 15 minutes (as the reports' links). */
export const EXPORT_LINK_SECONDS = 15 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIG = /^[A-Za-z0-9_-]{43}$/;

export type ExportFile =
  | { kind: "company"; withFiles: boolean }
  | { kind: "files"; part: string }
  | { kind: "worker"; workerId: string };

export interface LinkOwner {
  organisationId: string;
  userId: string;
}

function payload(file: ExportFile, owner: LinkOwner, exp: number): string {
  const what =
    file.kind === "company"
      ? file.withFiles
        ? "files"
        : "data"
      : file.kind === "files"
        ? file.part
        : file.workerId;
  return `v1|${file.kind}|${owner.organisationId}|${owner.userId}|${what}|${exp}`;
}

function sign(text: string): string {
  return createHmac("sha256", derivePiiSubkey("data-export-link")).update(text).digest("base64url");
}

function validFile(file: ExportFile): boolean {
  if (file.kind === "company") return typeof file.withFiles === "boolean";
  return file.kind === "files" ? /^\d{4}-\d{1,4}$/.test(file.part) : UUID.test(file.workerId);
}

export function exportPath(file: ExportFile): string {
  if (file.kind === "worker") return `/app/people/${file.workerId}/data-export`;
  return file.kind === "files" ? "/app/settings/data/files" : "/app/settings/data/export";
}

/** A signed link to build `file`, working for `EXPORT_LINK_SECONDS`. */
export function signedExportLink(
  file: ExportFile,
  owner: LinkOwner,
  now: Date = new Date(),
): { href: string; expiresAt: string } {
  if (!validFile(file)) throw new RangeError("signedExportLink: bad file");
  const exp = Math.floor(now.getTime() / 1000) + EXPORT_LINK_SECONDS;
  const sig = sign(payload(file, owner, exp));
  const files =
    file.kind === "company"
      ? `files=${file.withFiles ? 1 : 0}&`
      : file.kind === "files"
        ? `part=${file.part}&`
        : "";
  return {
    href: `${exportPath(file)}?${files}exp=${exp}&sig=${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

export type LinkCheck = "ok" | "expired" | "invalid";

export function checkExportLink(
  file: ExportFile,
  owner: LinkOwner,
  params: { exp: string | null; sig: string | null },
  now: Date = new Date(),
): LinkCheck {
  if (!validFile(file) || !params.exp || !params.sig) return "invalid";
  if (!/^\d{10}$/.test(params.exp) || !SIG.test(params.sig)) return "invalid";
  const exp = Number(params.exp);
  const expected = Buffer.from(sign(payload(file, owner, exp)));
  const given = Buffer.from(params.sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) return "invalid";
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (exp > nowSeconds + EXPORT_LINK_SECONDS + 60) return "invalid";
  return exp < nowSeconds ? "expired" : "ok";
}
