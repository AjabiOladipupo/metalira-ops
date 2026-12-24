"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import type { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import { OFFERS_PATH, type OfferPreview } from "@/lib/offers";
import { MutationError, mutate, type MutationSpec } from "@/server/identity/mutate";

import { emailNewLetters } from "./letter-notices";
import { emailOfferLink, type OfferDelivery } from "./offer-notices";
import {
  closeOfferSpec,
  joinOfferSpec,
  offerLinkSpec,
  previewOfferSpec,
  sendOfferSpec,
  withdrawOfferSpec,
} from "./offers";

/** Job offers on the manager's screens (slice 2.2b). All through `mutate()`. Logs carry error names only. */
type Refused = { ok: false; message: string; fields?: Partial<Record<string, string>> };
export type OfferActionResult<T = unknown> = ({ ok: true } & T) | Refused;

async function run<S extends z.ZodType, R>(
  spec: MutationSpec<S, R>,
  input: unknown,
): Promise<{ ok: true; result: R } | Refused> {
  try {
    return { ok: true, result: await mutate(spec, input) };
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") {
        const first = Object.values(error.fieldErrors).find(Boolean);
        return { ok: false, message: first ?? error.message, fields: error.fieldErrors };
      }
    }
    console.error(
      "offers.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
}

function refresh() {
  revalidatePath(OFFERS_PATH, "layout");
  revalidatePath("/app");
}

/** What became of the email. While a new one hasn't gone, a link sent before goes on. */
function deliveryWords({
  delivery,
  olderWorks,
}: {
  delivery: OfferDelivery;
  olderWorks: boolean;
}): string {
  const older = olderWorks ? " The link they have still works." : "";
  switch (delivery) {
    case "sent":
      return "The link is on its way to them.";
    case "limit":
      return `Today's emails are used up.${older || " Send a new link tomorrow."}`;
    case "failed":
      return `The email didn't go.${older || " Send a new link in a few minutes."}`;
    case "off":
      return `Email isn't set up here, so no link went out.${older}`;
  }
}

export async function previewOfferAction(
  input: unknown,
): Promise<OfferActionResult<{ preview: OfferPreview }>> {
  const r = await run(previewOfferSpec, input);
  return r.ok ? { ok: true, preview: r.result } : r;
}

export async function sendOfferAction(
  input: unknown,
): Promise<OfferActionResult<{ id: string; message: string }>> {
  const r = await run(sendOfferSpec, input);
  if (!r.ok) return r;
  const sent = await emailOfferLink(r.result.linkId);
  refresh();
  return { ok: true, id: r.result.id, message: deliveryWords(sent) };
}

export async function newOfferLinkAction(
  input: unknown,
): Promise<OfferActionResult<{ message: string }>> {
  const r = await run(offerLinkSpec, input);
  if (!r.ok) return r;
  const sent = await emailOfferLink(r.result.linkId);
  refresh();
  return { ok: true, message: deliveryWords(sent) };
}

export async function withdrawOfferAction(input: unknown): Promise<OfferActionResult> {
  const r = await run(withdrawOfferSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function closeOfferAction(input: unknown): Promise<OfferActionResult> {
  const r = await run(closeOfferSpec, input);
  if (!r.ok) return r;
  refresh();
  return { ok: true };
}

export async function joinOfferAction(input: unknown): Promise<OfferActionResult> {
  const r = await run(joinOfferSpec, input);
  if (!r.ok) return r;
  const { organisationId } = r.result;
  after(() => emailNewLetters(organisationId, 1));
  refresh();
  revalidatePath("/app/people", "layout");
  return { ok: true };
}
