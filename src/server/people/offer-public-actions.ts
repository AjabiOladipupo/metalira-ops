"use server";

import { headers } from "next/headers";
import { after } from "next/server";
import { z } from "zod";

import type { OpenedOffer } from "@/lib/offers";

import { answerOffer, openOffer } from "./offer-links";
import { afterOfferAnswered } from "./offer-notices";

/**
 * What the signed-out page /letter/[token] sends (slice 2.2b). It trusts nothing: the link and the address
 * are checked again on every press, and the company, the person and the text come from the database.
 */
export type OpenOfferResult = { ok: true; offer: OpenedOffer } | { ok: false; message: string };
export type AnswerOfferResult =
  | { ok: true; state: "accepted" | "declined" | "withdrawn" }
  | { ok: false; message: string; field?: string };

/** One sentence for every link that doesn't open: wrong address, old, used up, never there, too many tries. */
const NOT_OPENED =
  "That didn't open a letter. Check the address, exactly as the email was sent to it. If it still doesn't open, ask whoever sent it for a new link, or try again in an hour.";
const FAILED = "That didn't work. Try again in a minute.";

const text = (max: number) => z.string().max(max).catch("");
const openSchema = z.object({ token: text(200), email: text(400) });

export async function openOfferAction(input: unknown): Promise<OpenOfferResult> {
  const { token, email } = openSchema.parse(input ?? {});
  const found = await openOffer({ token, email, headers: await headers() });
  if (found === "failed") return { ok: false, message: FAILED };
  return found ? { ok: true, offer: found.offer } : { ok: false, message: NOT_OPENED };
}

const answerSchema = openSchema.extend({
  answer: z.enum(["accepted", "declined"]),
  typedName: text(200),
  agreed: z.boolean().catch(false),
  reason: text(600),
  bodySha256: text(64),
  pdfSha256: text(64),
});

const REFUSED = {
  name: {
    field: "typedName",
    message: "Type your full name as the letter has it, and tick the box.",
  },
  unprintable: { field: "typedName", message: "Type your name in ordinary letters." },
  reason: { field: "reason", message: "Say why, in up to 500 characters." },
  changed: { field: undefined, message: "Open the letter again, then answer." },
} as const;

export async function answerOfferAction(input: unknown): Promise<AnswerOfferResult> {
  const parsed = answerSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: FAILED };
  const { token, email, ...answer } = parsed.data;
  const result = await answerOffer({ token, email, headers: await headers() }, answer);
  if (result === "failed") return { ok: false, message: FAILED };
  if (!result) return { ok: false, message: NOT_OPENED };
  const { outcome, linkId } = result;
  if (outcome in REFUSED) {
    const { field, message } = REFUSED[outcome as keyof typeof REFUSED];
    return { ok: false, message, ...(field ? { field } : {}) };
  }
  if (outcome === "already") {
    return { ok: false, message: "It was answered already. Open the letter again to see it." };
  }
  if (outcome === "accepted" || outcome === "declined") {
    after(() => afterOfferAnswered(linkId, outcome));
  }
  return { ok: true, state: outcome as "accepted" | "declined" | "withdrawn" };
}
