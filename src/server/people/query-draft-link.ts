import "server-only";

import { createHmac, timingSafeEqual } from "node:crypto";

import { z } from "zod";

import { DRAFT_KINDS, QUERY_DRAFT_FRAGMENT } from "@/lib/query-draft";
import { QUERY_LIMITS } from "@/lib/queries";
import { derivePiiSubkey } from "@/server/crypto/pii";

/**
 * The link that opens the New query form prefilled with a draft Lira prepared (slice L2.15,
 * decision 45). It carries the draft as the model wrote it, with placeholders (never the
 * employee's details, the dates or the site), the employee, the kind, the date range and the
 * reply-by date, signed for the person and their company with an HMAC-SHA256 keyed by a subkey of
 * the personal data key (`query-draft-link`, never the key itself), for 15 minutes.
 *
 * The draft, its expiry and its signature ride in the URL FRAGMENT (`#query-draft=<draft>.<exp>.
 * <sig>`), never the query string (slice L2.20, security review L3): a browser never sends a
 * fragment to the server or in a Referer header, so the draft's wording is in no request log. The
 * person page reads it in the browser, takes it out of the address bar at once (the history entry
 * is replaced with `#hr-file`), and sends it in the body of a Server Action
 * (openQueryDraftAction), which checks it against the signed-in session (another person, another
 * company, another employee, a changed draft or an expired link is refused), fills the
 * placeholders from the attendance record read as the person (public.lira_query_draft_facts:
 * owner and HR only) and returns the form's prefill. Nothing is saved or sent: the person edits
 * the text and presses Send query, the screen's own raiseQueryAction. A link is never a
 * permission on its own, never sent to the model, and neither the action nor this module logs it.
 */

/** How long a draft link works (Claude default under the owner's delegation, 4 Dec 2026). */
export const QUERY_DRAFT_LINK_SECONDS = 15 * 60;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SIG = /^[A-Za-z0-9_-]{43}$/;
/** The draft's own part of the link: base64url, at most this long. */
export const MAX_DRAFT_PARAM = 4000;

const draftSchema = z.object({
  kind: z.enum(DRAFT_KINDS),
  from: z.iso.date(),
  to: z.iso.date(),
  replyBy: z.iso.date(),
  subject: z.string().min(1).max(QUERY_LIMITS.subject.max),
  body: z.string().min(1).max(QUERY_LIMITS.body.max),
});
export type QueryDraft = z.output<typeof draftSchema>;

export interface DraftOwner {
  organisationId: string;
  userId: string;
}

function encode(draft: QueryDraft): string {
  const ordered = {
    kind: draft.kind,
    from: draft.from,
    to: draft.to,
    replyBy: draft.replyBy,
    subject: draft.subject,
    body: draft.body,
  };
  return Buffer.from(JSON.stringify(ordered), "utf8").toString("base64url");
}

function sign(owner: DraftOwner, workerId: string, param: string, exp: number): string {
  return createHmac("sha256", derivePiiSubkey("query-draft-link"))
    .update(`v1|query-draft|${owner.organisationId}|${owner.userId}|${workerId}|${param}|${exp}`)
    .digest("base64url");
}

/** The signed path to the employee's page with the draft, working for 15 minutes. */
export function signedQueryDraftLink(
  workerId: string,
  draft: QueryDraft,
  owner: DraftOwner,
  now: Date = new Date(),
): { href: string; expiresAt: string } {
  if (!UUID.test(workerId)) throw new RangeError("signedQueryDraftLink: bad worker");
  const parsed = draftSchema.parse(draft);
  const param = encode(parsed);
  if (param.length > MAX_DRAFT_PARAM) throw new RangeError("signedQueryDraftLink: too long");
  const exp = Math.floor(now.getTime() / 1000) + QUERY_DRAFT_LINK_SECONDS;
  const sig = sign(owner, workerId, param, exp);
  return {
    href: `/app/people/${workerId}#${QUERY_DRAFT_FRAGMENT}${param}.${exp}.${sig}`,
    expiresAt: new Date(exp * 1000).toISOString(),
  };
}

/** What the HR file posts to open a draft link: the employee's page and the link's fragment. */
export const openQueryDraftSchema = z.object({
  workerId: z.uuid(),
  fragment: z
    .string()
    .min(1)
    .max(MAX_DRAFT_PARAM + 80),
});

export type DraftLinkParams = { draft: string | null; exp: string | null; sig: string | null };

/**
 * The three parts of a draft link's fragment (with or without the leading `#` and name), or all
 * null when it isn't one. Only splits: `checkQueryDraftLink` checks each part.
 */
export function queryDraftLinkParams(fragment: string): DraftLinkParams {
  const none = { draft: null, exp: null, sig: null };
  let rest = fragment.startsWith("#") ? fragment.slice(1) : fragment;
  if (rest.startsWith(QUERY_DRAFT_FRAGMENT)) rest = rest.slice(QUERY_DRAFT_FRAGMENT.length);
  if (rest.length > MAX_DRAFT_PARAM + 60) return none;
  const parts = rest.split(".");
  if (parts.length !== 3) return none;
  const [draft, exp, sig] = parts as [string, string, string];
  return { draft, exp, sig };
}

export type DraftCheck = { status: "ok"; draft: QueryDraft } | { status: "expired" | "invalid" };

/**
 * The draft in `params` if `owner` made it for this employee and it is still in time. Expired is
 * told apart so the page can say "ask Lira again"; anything else is invalid.
 */
export function checkQueryDraftLink(
  workerId: string,
  owner: DraftOwner,
  params: DraftLinkParams,
  now: Date = new Date(),
): DraftCheck {
  const { draft, exp, sig } = params;
  if (!UUID.test(workerId) || !draft || !exp || !sig) return { status: "invalid" };
  if (draft.length > MAX_DRAFT_PARAM || !/^[A-Za-z0-9_-]+$/.test(draft)) {
    return { status: "invalid" };
  }
  if (!/^\d{10}$/.test(exp) || !SIG.test(sig)) return { status: "invalid" };
  const expected = Buffer.from(sign(owner, workerId, draft, Number(exp)));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !timingSafeEqual(expected, given)) {
    return { status: "invalid" };
  }
  const nowSeconds = Math.floor(now.getTime() / 1000);
  if (Number(exp) > nowSeconds + QUERY_DRAFT_LINK_SECONDS + 60) return { status: "invalid" };
  if (Number(exp) < nowSeconds) return { status: "expired" };
  try {
    const parsed = draftSchema.safeParse(
      JSON.parse(Buffer.from(draft, "base64url").toString("utf8")),
    );
    return parsed.success ? { status: "ok", draft: parsed.data } : { status: "invalid" };
  } catch {
    return { status: "invalid" };
  }
}
