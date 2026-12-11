import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { derivePiiSubkey } from "@/server/crypto/pii";

import { MONTH_PATTERN } from "@/lib/reports/service-report";

/**
 * Short-lived download links for the service report and the accountant pack (slice L2.12,
 * docs/LIRA.md "L2.12": "The link is short-lived and signed for the user and company").
 *
 * A link names what to build (the client and month, or the year) and when it stops working, with
 * an HMAC-SHA256 over the company, the person, the file and the expiry, keyed by a subkey of the
 * personal data key (`report-download-link`, never the key itself). The route checks it against
 * the signed-in session: another person, another company, another file, a changed month or an
 * expired link is refused before anything is read. The route then checks the role and the areas
 * again through `mutate()`, so a link is never a permission on its own; it only proves the
 * person asked for this file in the app (the reports page or Lira), which also keeps a link from
 * another site from writing a download audit row.
 *
 * Nothing secret is in a link: the signature is useless to anyone but the person it was made
 * for, signed in to that company. Links are never logged and never sent to the model.
 */

/** How long a link works: 15 minutes (Claude default under the owner's delegation, 4 Dec 2026). */
export const REPORT_LINK_SECONDS = 15 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const YEAR = /^20\d{2}$/;
const SIG = /^[A-Za-z0-9_-]{43}$/;

export type ReportFile =
  { kind: "service"; clientId: string; month: string } | { kind: "accountant"; year: string };

export interface LinkOwner {
  organisationId: string;
  userId: string;
}

function payload(file: ReportFile, owner: LinkOwner, exp: number): string {
  const what = file.kind === "service" ? `${file.clientId}|${file.month}` : file.year;
  return `v1|${file.kind}|${owner.organisationId}|${owner.userId}|${what}|${exp}`;
}

function sign(text: string): string {
  return createHmac("sha256", derivePiiSubkey("report-download-link"))
    .update(text)
    .digest("base64url");
}

function validFile(file: ReportFile): boolean {
  return file.kind === "service"
    ? UUID.test(file.clientId) && MONTH_PATTERN.test(file.month)
    : YEAR.test(file.year);
}

/** The path of the route that builds `file` (no query). */
export function reportPath(file: ReportFile): string {
  return file.kind === "service"
    ? `/app/reports/service/${file.clientId}`
    : "/app/reports/accountant";
}

/** A signed link to download `file`, working for `REPORT_LINK_SECONDS`. */
export function signedReportLink(
  file: ReportFile,
  owner: LinkOwner,
  now: Date = new Date(),
): { href: string; expiresAt: string } {
  if (!validFile(file)) throw new RangeError("signedReportLink: bad file");
  const exp = Math.floor(now.getTime() / 1000) + REPORT_LINK_SECONDS;
  const sig = sign(payload(file, owner, exp));
  const query =
    file.kind === "service"
      ? `month=${file.month}&exp=${exp}&sig=${sig}`
      : `year=${file.year}&exp=${exp}&sig=${sig}`;
  return { href: `${reportPath(file)}?${query}`, expiresAt: new Date(exp * 1000).toISOString() };
}

export type LinkCheck = "ok" | "expired" | "invalid";

/**
 * Whether `params` (the link's query) is a link `owner` made for `file`, still in time. Expired
 * is told apart so the page can say "make a new link"; anything else is invalid.
 */
export function checkReportLink(
  file: ReportFile,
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
  // A link from the future beyond its own lifetime was never made here.
  if (exp > nowSeconds + REPORT_LINK_SECONDS + 60) return "invalid";
  return exp < nowSeconds ? "expired" : "ok";
}
