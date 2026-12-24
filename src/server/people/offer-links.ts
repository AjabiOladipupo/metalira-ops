import "server-only";

import { createHash, randomBytes } from "node:crypto";

import { connection } from "next/server";
import { z } from "zod";

import type { OpenedOffer } from "@/lib/offers";
import { OFFER_LINK_PATH } from "@/lib/offers";
import { errorSummary } from "@/lib/observability/scrub";
import { emailAppUrl } from "@/server/email/config";
import { clientIp } from "@/server/identity/worker-sign-in";
import { createAdminSupabase } from "@/server/supabase/admin";

import { ensureOfferPdf } from "./offer-files";

/**
 * The link of a job offer, and the signed-out page behind it (slice 2.2b; docs/PHASE_12_WAVE_2.md "2.2b").
 *
 * - `<app>/letter/<link id>.<secret>`: 256 random bits, made here, given to the email and forgotten. The
 *   database keeps its SHA-256. Nobody in the company is shown a link or can make one.
 * - Opening the address reads nothing: the page is the same for every link, real or not. Only the person's
 *   own "Open" sends what they typed, and link previews and mail scanners don't.
 * - Every reason a link doesn't open gives one answer, which takes the same time to come (`noSooner`).
 */
const TOKEN =
  /^([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.([A-Za-z0-9_-]{43})$/;
const NO_LINK = "00000000-0000-0000-0000-000000000000";

const sha256 = (v: string) => createHash("sha256").update(v).digest("hex");

export function newOfferSecret(): { secret: string; hash: string } {
  const secret = randomBytes(32).toString("base64url");
  return { secret, hash: sha256(secret) };
}

export const offerUrl = (linkId: string, secret: string) =>
  `${emailAppUrl()}${OFFER_LINK_PATH}/${linkId}.${secret}`;

/** What to look up. An address that isn't a link looks up one that isn't there, which takes as long. */
function parseLink(raw: string): { id: string; hash: string } {
  const m = TOKEN.exec(raw);
  return { id: m?.[1] ?? NO_LINK, hash: sha256(m?.[2] ?? "") };
}

/** Longer than any check takes, so that how long an answer took says nothing. */
export const ANSWER_AFTER_MS = 900;

async function noSooner<T>(work: Promise<T>): Promise<T> {
  const [result] = await Promise.all([
    work,
    new Promise((done) => setTimeout(done, ANSWER_AFTER_MS)),
  ]);
  return result;
}

export interface LinkTry {
  token: string;
  email: string;
  headers: { get(name: string): string | null };
}

/**
 * A network address is counted by its hash. On Vercel it is always there; without it (local and CI runs,
 * where every visitor is the same machine) one key is fair, and on Vercel nothing opens.
 */
function limitKeys(id: string, headers: LinkTry["headers"]): string[] {
  const ip = clientIp(headers) ?? (process.env.VERCEL ? null : "local");
  return ip ? [`ip:${sha256(`offer:${ip}`)}`, `link:${sha256(`offer:${id}`)}`] : [];
}

const openedSchema = z.object({
  organisation_id: z.uuid(),
  offer_id: z.uuid(),
  status: z.enum(["sent", "accepted", "declined"]),
  name: z.string(),
  company_name: z.string(),
  person_name: z.string(),
  body: z.string(),
  body_sha256: z.string(),
  signer_name: z.string(),
  signer_role: z.string(),
  typed_name: z.string().nullable(),
  decline_reason: z.string().nullable(),
  answered_at: z.string().nullable(),
});

type Found = { offer: OpenedOffer; organisationId?: string; offerId?: string };

async function find({ token, email, headers }: LinkTry): Promise<Found | null> {
  await connection();
  const link = parseLink(token);
  const { data, error } = await createAdminSupabase({ channel: "system" }).rpc("open_offer", {
    p_link_id: link.id,
    p_token_hash: link.hash,
    p_email: email.slice(0, 320),
    p_keys: limitKeys(link.id, headers),
  });
  if (error) throw new Error(`An offer's link could not be checked (${error.code})`);
  if (!data) return null;
  if ((data as { status?: unknown }).status === "withdrawn") {
    return { offer: { state: "withdrawn" } };
  }
  const o = openedSchema.parse(data);
  // Stored, with its fingerprint recorded, before anybody can answer.
  const pdfSha256 = await ensureOfferPdf(o.organisation_id, o.offer_id, "sent");
  return {
    organisationId: o.organisation_id,
    offerId: o.offer_id,
    offer: {
      state: o.status,
      name: o.name,
      companyName: o.company_name,
      personName: o.person_name,
      signerName: o.signer_name,
      signerRole: o.signer_role,
      body: o.body,
      bodySha256: o.body_sha256,
      pdfSha256,
      typedName: o.typed_name,
      declineReason: o.decline_reason,
      answeredAt: o.answered_at,
    },
  };
}

/** The offer, for whoever has the link and types the address it went to. Null for everybody else. */
export async function openOffer(input: LinkTry): Promise<Found | null | "failed"> {
  return noSooner(
    find(input).catch((error: unknown) => {
      console.error("offers.open_failed:", errorSummary(error));
      return "failed" as const;
    }),
  );
}

export interface OfferAnswer {
  answer: "accepted" | "declined";
  typedName?: string;
  agreed?: boolean;
  reason?: string;
  bodySha256: string;
  pdfSha256: string;
}
export type AnswerOutcome =
  | "accepted"
  | "declined"
  | "already"
  | "withdrawn"
  | "name"
  | "reason"
  | "unprintable"
  | "changed";

export async function answerOffer(
  { token, email, headers }: LinkTry,
  a: OfferAnswer,
): Promise<{ outcome: AnswerOutcome; linkId: string } | null | "failed"> {
  const link = parseLink(token);
  return noSooner(
    (async () => {
      const { data, error } = await createAdminSupabase({ channel: "system" }).rpc("answer_offer", {
        p_link_id: link.id,
        p_token_hash: link.hash,
        p_email: email.slice(0, 320),
        p_keys: limitKeys(link.id, headers),
        p_answer: a.answer,
        p_typed_name: a.typedName,
        p_agreed: a.agreed,
        p_reason: a.reason,
        p_body_sha256: a.bodySha256,
        p_pdf_sha256: a.pdfSha256,
      });
      if (error) throw new Error(`An answer to an offer was not saved (${error.code})`);
      return data ? { outcome: data as AnswerOutcome, linkId: link.id } : null;
    })().catch((error: unknown) => {
      console.error("offers.answer_failed:", errorSummary(error));
      return "failed" as const;
    }),
  );
}
