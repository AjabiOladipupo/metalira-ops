"use server";

import { headers } from "next/headers";

import { clientIp } from "@/server/identity/worker-sign-in";

import { acceptReviewByLink } from "./reviews";

/**
 * Slice 8.5: the client's "Accept this phase" button on the page the accept link opens. No
 * sign-in: the link is the proof (14 days, single use, the latest link only, checked in constant
 * time and again by the database), with limits per link and per address. The token is never
 * logged.
 */

export type ReviewAcceptState = { ok: boolean; message: string } | null;

export async function acceptReviewAction(
  _prev: ReviewAcceptState,
  formData: FormData,
): Promise<ReviewAcceptState> {
  const ip = clientIp(await headers());
  const result = await acceptReviewByLink(formData.get("token"), ip);
  if (!result.ok) return { ok: false, message: result.message };
  return {
    ok: true,
    message: "Accepted. Thank you: the company has been told the phase is signed off.",
  };
}
