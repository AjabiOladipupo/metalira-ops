"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import type { IdCardActionState } from "@/lib/id-card-state";
import { errorSummary } from "@/lib/observability/scrub";
import { GENERIC_REFUSAL, refusalCodeOf, refusalText } from "@/lib/refusals";
import { MutationError, mutate, subscriptionRefusal } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  giveIdCardNoticeSpec,
  makeIdCardSpec,
  makeIdCardsSpec,
  readIdCardNotice,
  readIdCardNoticeSpec,
  removeMyIdCardPicture,
  removeMyIdCardPictureSpec,
  replaceIdCardSpec,
  setIdCardsSpec,
  stopIdCardSpec,
} from "./id-cards";
import { ownContext } from "./own-requests";
import type { PhotoContext } from "./profile-photos";

/**
 * Server Actions behind ID cards (docs/ID_CARDS.md): the switch in Settings, the notice in the
 * worker app and My time, and making and stopping cards on a person's page and for many. Whose
 * notice it is comes from the session, never the form. Logs carry error names and codes only.
 */

function why(error: unknown): string {
  const message =
    subscriptionRefusal(error) ??
    (error instanceof MutationError && error.code !== "failed"
      ? (Object.values(error.fieldErrors).find(Boolean) ?? error.message)
      : refusalText(refusalCodeOf(error)));
  if (message) return message;
  console.error("people.id_card_failed:", errorSummary(error));
  return GENERIC_REFUSAL;
}

function refusal(error: unknown, signIn: string): IdCardActionState {
  if (error instanceof MutationError && error.code === "unauthenticated") redirect(signIn);
  return { ok: false, message: why(error) };
}

async function asManager(
  change: () => Promise<unknown>,
  done: string,
): Promise<IdCardActionState> {
  try {
    await change();
  } catch (error) {
    return refusal(error, SIGN_IN_PATH);
  }
  revalidatePath("/app", "layout");
  return { ok: true, message: done };
}

export async function setIdCardsAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  const fields = formFields(form);
  return asManager(
    () => mutate(setIdCardsSpec, fields),
    fields.enabled === "on"
      ? "ID cards are on."
      : "ID cards are off. No card passes a check until you turn them on again.",
  );
}

export async function readManagerIdCardNoticeAction(): Promise<IdCardActionState> {
  return asManager(() => mutate(readIdCardNoticeSpec, {}), "");
}

const REMOVED = "The picture is removed and your card has stopped.";

export async function removeManagerIdCardPictureAction(): Promise<IdCardActionState> {
  return asManager(() => mutate(removeMyIdCardPictureSpec, {}), REMOVED);
}

async function asWorker(
  change: (ctx: PhotoContext) => Promise<void>,
  done: string,
): Promise<IdCardActionState> {
  try {
    const { supabase, organisationId } = await ownContext();
    await change({ supabase, organisationId, channel: "worker_app" });
  } catch (error) {
    return refusal(error, WORKER_SIGN_IN_PATH);
  }
  revalidatePath("/m/me", "layout");
  return { ok: true, message: done };
}

export async function readWorkerIdCardNoticeAction(): Promise<IdCardActionState> {
  return asWorker(readIdCardNotice, "");
}

export async function removeWorkerIdCardPictureAction(): Promise<IdCardActionState> {
  return asWorker(removeMyIdCardPicture, REMOVED);
}

export async function giveIdCardNoticeAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  return asManager(() => mutate(giveIdCardNoticeSpec, formFields(form)), "The notice is recorded.");
}

export async function makeIdCardAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  return asManager(() => mutate(makeIdCardSpec, { ...formFields(form), photo: form.get("photo") }), "The card is made.");
}

export async function replaceIdCardAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  const fields = formFields(form);
  return asManager(
    () => mutate(replaceIdCardSpec, { ...fields, photo: form.get("photo") }),
    fields.keepOld === "on"
      ? "The new card is made. The old one stops within 14 days."
      : "The new card is made. The old one has stopped.",
  );
}

export async function stopIdCardAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  return asManager(() => mutate(stopIdCardSpec, formFields(form)), "The card has stopped working.");
}

/** `people` holds one "<employee id>:<picture id>" for each ticked person. */
export async function makeIdCardsAction(
  _prev: IdCardActionState | null,
  form: FormData,
): Promise<IdCardActionState> {
  try {
    const people = form.getAll("people").map((value) => {
      const [workerId, photoId] = String(value).split(":");
      return { workerId, photoId };
    });
    const { made, left } = await mutate(makeIdCardsSpec, { people });
    revalidatePath("/app", "layout");
    return {
      ok: left.length === 0,
      message: `${made} ${made === 1 ? "card" : "cards"} made.${
        left.length > 0 ? ` ${left.length} couldn't be made:` : ""
      }`,
      left: left.map((l) => ({ name: l.name, why: why(l.error) })),
    };
  } catch (error) {
    return refusal(error, SIGN_IN_PATH);
  }
}
