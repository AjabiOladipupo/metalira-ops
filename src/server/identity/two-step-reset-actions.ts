"use server";

import { headers } from "next/headers";

import { answerResetLink } from "./two-step-reset";
import { clientIp } from "./worker-sign-in";

export type ResetLinkState = { ok: boolean; message: string } | null;

/** Slice 2.6a: the button on the page an emailed reset link opens. No sign-in: the link is the proof. */
export async function resetLinkAction(
  _prev: ResetLinkState,
  formData: FormData,
): Promise<ResetLinkState> {
  return answerResetLink(formData.get("token"), clientIp(await headers()));
}
