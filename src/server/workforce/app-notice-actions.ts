"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { workerMessages } from "@/lib/messages/worker";
import { MutationError } from "@/server/identity/mutate";
import { ownContext } from "@/server/people/own-requests";

import { recordAppNoticeReading } from "./app-notice";
import type { WorkerActionState } from "./action-state";

/**
 * "I acknowledge" on the worker app notice (security review M2, 4 Dec 2026): records the
 * reading with the worker's own session (channel worker_app). The database decides; logs carry
 * error names only.
 */
export async function readAppNoticeAction(): Promise<WorkerActionState> {
  try {
    const ctx = await ownContext();
    await recordAppNoticeReading(ctx.supabase, ctx.organisationId);
  } catch (error) {
    if (error instanceof MutationError && error.code === "unauthenticated") {
      redirect(WORKER_SIGN_IN_PATH);
    }
    console.error(
      "workforce.app_notice_failed:",
      error instanceof Error ? error.name : "unknown error",
    );
    return { ok: false, message: workerMessages.appNotice.failed };
  }
  revalidatePath("/m", "layout");
  return { ok: true, message: "" };
}
