"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { errorSummary } from "@/lib/observability/scrub";

import { branchLimitSpec } from "./branch-limit";
import { MutationError, mutate } from "./mutate";
import { sendBranchLimitNotices } from "./owner-notices";

export type BranchLimitState = { ok: boolean; message: string } | null;

export async function saveBranchLimitAction(
  _prev: BranchLimitState,
  formData: FormData,
): Promise<BranchLimitState> {
  let limited = false;
  try {
    const result = await mutate(branchLimitSpec, {
      membershipId: formData.get("membershipId"),
      limited: formData.get("limited"),
      siteIds: formData.getAll("siteIds"),
    });
    limited = result.limited;
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message };
    }
    console.error(
      "branch_limit.failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: "That was not saved. Try again in a minute." };
  }
  after(async () => void (await sendBranchLimitNotices()));
  revalidatePath("/app/settings/team");
  return {
    ok: true,
    message: limited ? "Saved. Every owner is emailed." : "Limit removed. Every owner is emailed.",
  };
}
