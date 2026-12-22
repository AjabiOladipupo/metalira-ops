"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { SIGN_IN_PATH, WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";
import type { PhotoActionState } from "@/lib/profile-photo-state";
import { GENERIC_REFUSAL, refusalCodeOf, refusalText } from "@/lib/refusals";
import { MutationError, mutate, subscriptionRefusal } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import { ownContext } from "./own-requests";
import {
  readPhotoNotice,
  readPhotoNoticeSpec,
  removeMemberPhotoSpec,
  removeMyPhoto,
  removeMyPhotoSpec,
  removeWorkerPhotoSpec,
  saveMyPhoto,
  saveMyPhotoSpec,
  type PhotoContext,
} from "./profile-photos";

/**
 * Server Actions behind profile pictures: Settings > Your account for a manager, Me for a worker
 * or supervisor, and "Remove picture" on an employee's page and Settings > Team. Whose picture it
 * is comes from the session, never the form. Logs carry error names and codes only.
 */

function refusal(error: unknown, signIn: string): PhotoActionState {
  if (error instanceof MutationError && error.code === "unauthenticated") redirect(signIn);
  // The subscription's own sentence first, then the database's refusals in plain words.
  const message =
    subscriptionRefusal(error) ??
    (error instanceof MutationError && error.code !== "failed"
      ? (Object.values(error.fieldErrors).find(Boolean) ?? error.message)
      : refusalText(refusalCodeOf(error)));
  if (message) return { ok: false, message };
  console.error("people.profile_photo_failed:", errorSummary(error));
  return { ok: false, message: GENERIC_REFUSAL };
}

/** Every page of the app shows faces: the top bar is on all of them. */
const refreshManager = () => revalidatePath("/app", "layout");
const refreshWorker = () => revalidatePath("/m", "layout");

async function asManager(change: () => Promise<void>, done: string): Promise<PhotoActionState> {
  try {
    await change();
  } catch (error) {
    return refusal(error, SIGN_IN_PATH);
  }
  refreshManager();
  return { ok: true, message: done };
}

async function asWorker(
  change: (ctx: PhotoContext) => Promise<void>,
  done: string,
): Promise<PhotoActionState> {
  try {
    const { supabase, organisationId } = await ownContext();
    await change({ supabase, organisationId, channel: "worker_app" });
  } catch (error) {
    return refusal(error, WORKER_SIGN_IN_PATH);
  }
  refreshWorker();
  return { ok: true, message: done };
}

const SAVED = "Your picture is saved.";
const REMOVED = "Your picture is removed.";

export async function readPhotoNoticeAction(): Promise<PhotoActionState> {
  return asManager(() => mutate(readPhotoNoticeSpec, {}), "");
}

export async function saveMyPhotoAction(form: FormData): Promise<PhotoActionState> {
  return asManager(() => mutate(saveMyPhotoSpec, { photo: form.get("photo") }), SAVED);
}

export async function removeMyPhotoAction(): Promise<PhotoActionState> {
  return asManager(() => mutate(removeMyPhotoSpec, {}), REMOVED);
}

export async function readWorkerPhotoNoticeAction(): Promise<PhotoActionState> {
  return asWorker(readPhotoNotice, "");
}

export async function saveWorkerPhotoAction(form: FormData): Promise<PhotoActionState> {
  return asWorker((ctx) => saveMyPhoto(ctx, form.get("photo")), SAVED);
}

export async function removeWorkerOwnPhotoAction(): Promise<PhotoActionState> {
  return asWorker(removeMyPhoto, REMOVED);
}

export async function removeWorkerPhotoAction(
  _prev: PhotoActionState | null,
  form: FormData,
): Promise<PhotoActionState> {
  return asManager(
    () => mutate(removeWorkerPhotoSpec, formFields(form)),
    "Picture removed. They'll see why.",
  );
}

export async function removeMemberPhotoAction(
  _prev: PhotoActionState | null,
  form: FormData,
): Promise<PhotoActionState> {
  return asManager(
    () => mutate(removeMemberPhotoSpec, formFields(form)),
    "Picture removed. They'll see why.",
  );
}
