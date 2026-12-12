"use server";

import { revalidatePath } from "next/cache";

import type { RecordPunchResult, UploadSelfieResult } from "@/lib/punches/codes";
import { workerMessages } from "@/lib/messages/worker";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { MutationError, mutate } from "@/server/identity/mutate";
import { formFields } from "@/server/identity/schemas";

import {
  acceptMyNoticeSpec,
  readMyAppNoticeSpec,
  recordMyPunchSpec,
  uploadMySelfieSpec,
} from "./my-time";

/**
 * Server Actions behind My time (slice MC.1): a linked manager clocks in or out, sends the
 * clock-in's selfie, and records reading the location or selfie notice. Each goes through
 * `mutate()` (manager session, Shifts on, Zod), then the worker app's own server code and
 * database checks for the linked record. Answers to the clock are fixed codes only; logs carry
 * error names and codes, never coordinates, paths or bytes.
 */

function punchCode(
  error: unknown,
): "signed_out" | "not_worker" | "shifts_off" | "invalid" | "failed" {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") return "signed_out";
    if (error.code === "forbidden") {
      return /switched off/i.test(error.message) ? "shifts_off" : "not_worker";
    }
    if (error.code === "invalid") return "invalid";
  }
  const cause = error instanceof MutationError ? error.cause : error;
  console.error("workforce.my_time_failed:", cause instanceof Error ? cause.name : "unknown");
  return "failed";
}

/** One clock-in or clock-out from My time. */
export async function recordMyPunchAction(input: unknown): Promise<RecordPunchResult> {
  try {
    const result = await mutate(recordMyPunchSpec, input);
    if (result.ok) revalidatePath("/app/my-time");
    return result;
  } catch (error) {
    return { ok: false, code: punchCode(error) };
  }
}

/** The selfie of a clock-in just recorded (form fields: owner_org, owner_worker, punch_id, photo). */
export async function uploadMySelfieAction(formData: FormData): Promise<UploadSelfieResult> {
  const photo = formData.get("photo");
  try {
    return await mutate(uploadMySelfieSpec(photo instanceof Blob ? photo : null), {
      owner: {
        organisationId: formData.get("owner_org"),
        workerId: formData.get("owner_worker"),
      },
      punchId: formData.get("punch_id"),
    });
  } catch (error) {
    const code = punchCode(error);
    return { ok: false, code: code === "failed" ? "photo_failed" : code };
  }
}

/** "I have read this" on the location or selfie notice. */
export async function acceptMyNoticeAction(
  _prev: CompanyFormState,
  formData: FormData,
): Promise<CompanyFormState> {
  try {
    await mutate(acceptMyNoticeSpec, formFields(formData));
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return {
        ok: false,
        status: error.code === "invalid" ? 400 : 403,
        formError: error.message || workerMessages.consent.failed,
      };
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error("workforce.my_notice_failed:", cause instanceof Error ? cause.name : "unknown");
    return { ok: false, status: 500, formError: workerMessages.consent.failed };
  }
  revalidatePath("/app/my-time");
  return { ok: true, status: 200, message: "Thanks. You can clock in now." };
}

/** "I acknowledge" on the worker app notice (security review L5). */
export async function readMyAppNoticeAction(): Promise<CompanyFormState> {
  try {
    await mutate(readMyAppNoticeSpec, {});
  } catch (error) {
    if (error instanceof MutationError && error.code !== "failed") {
      return {
        ok: false,
        status: error.code === "invalid" ? 400 : 403,
        formError: error.message || workerMessages.appNotice.failed,
      };
    }
    const cause = error instanceof MutationError ? error.cause : error;
    console.error(
      "workforce.my_app_notice_failed:",
      cause instanceof Error ? cause.name : "unknown",
    );
    return { ok: false, status: 500, formError: workerMessages.appNotice.failed };
  }
  revalidatePath("/app/my-time");
  return { ok: true, status: 200, message: "Thanks." };
}
