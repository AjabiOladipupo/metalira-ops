"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";

import { SIGN_IN_PATH } from "@/lib/auth/routes";
import type { BriefActionResult } from "@/lib/brief";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError, mutate } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";

import { setCompanyBriefSpec, setMyBriefSchema, setMyBriefSpec } from "./settings";

function failed(error: unknown, what: string): BriefActionResult {
  if (error instanceof MutationError) {
    if (error.code === "unauthenticated") redirect(SIGN_IN_PATH);
    if (error.code === "forbidden") return { ok: false, message: error.message };
    if (error.code === "invalid") {
      return { ok: false, message: Object.values(error.fieldErrors)[0] ?? error.message };
    }
  }
  console.error(
    `brief.${what}_failed:`,
    errorSummary(error instanceof MutationError ? error.cause : error),
  );
  return { ok: false, message: "That was not saved. Try again in a minute." };
}

/** The owner's switch and time (slice ML.1), through `mutate()`. The database checks again. */
export async function setCompanyBriefAction(input: unknown): Promise<BriefActionResult> {
  try {
    await mutate(setCompanyBriefSpec, input);
  } catch (error) {
    return failed(error, "switch");
  }
  revalidatePath("/app", "layout");
  revalidatePath("/m", "layout");
  return { ok: true };
}

/** A manager stops or starts their own brief in the company they are working in. */
export async function setMyBriefAction(input: unknown): Promise<BriefActionResult> {
  try {
    await mutate(setMyBriefSpec, input);
  } catch (error) {
    return failed(error, "own_switch");
  }
  revalidatePath("/app", "layout");
  return { ok: true };
}

/** Someone on the phone app stops or starts their own. */
export async function setWorkerBriefAction(input: unknown): Promise<BriefActionResult> {
  const parsed = setMyBriefSchema.safeParse(input);
  if (!parsed.success) return { ok: false, message: "Choose on or off." };
  const lookup = await lookupWorkerSession();
  if (lookup.type !== "worker") return { ok: false, message: "Sign in again, then try once more." };
  try {
    const supabase = await createServerSupabase();
    const { error } = await supabase.rpc("set_my_morning_brief", {
      p_organisation_id: lookup.session.organisationId,
      p_on: parsed.data.on,
    });
    if (error) {
      const plain = refusalText(error.code);
      if (plain) return { ok: false, message: plain };
      throw new Error(`Could not change your brief (${error.code})`);
    }
  } catch (error) {
    return failed(error, "worker_switch");
  }
  revalidatePath("/m", "layout");
  return { ok: true };
}

const seenSchema = z.object({ organisationId: z.guid(), on: z.iso.date() });

/**
 * "I have seen this day's brief", when the page opens it or the card is dismissed, in either app. It
 * names the company its screen was drawn for, not the one active now: with two companies in two
 * tabs, dismissing one's never touches the other's. The database takes it only from someone who
 * has a brief there, and only for today.
 */
export async function markBriefSeenAction(input: unknown): Promise<{ ok: boolean }> {
  const parsed = seenSchema.safeParse(input);
  if (!parsed.success) return { ok: false };
  try {
    if ((await lookupWorkerSession()).type !== "worker" && !(await getSession())) {
      return { ok: false };
    }
    const supabase = await createServerSupabase();
    const { data, error } = await supabase.rpc("mark_morning_brief_seen", {
      p_organisation_id: parsed.data.organisationId,
      p_on: parsed.data.on,
    });
    if (error) throw new Error(`Could not note the brief (${error.code})`);
    return { ok: data === true };
  } catch (error) {
    console.error("brief.seen_failed:", errorSummary(error));
    return { ok: false };
  }
}
