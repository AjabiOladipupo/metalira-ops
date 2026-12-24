"use server";

import { revalidatePath } from "next/cache";
import { after } from "next/server";

import {
  answerSwapSchema,
  claimIdSchema,
  claimShiftSchema,
  offerIdSchema,
  offerShiftSchema,
} from "@/lib/shift-swaps";
import { createServerSupabase } from "@/lib/supabase/server";
import { formFields } from "@/server/identity/schemas";
import { requireWorkerSession } from "@/server/identity/worker-session";

import type { WorkerActionState } from "./action-state";
import { notifyShiftSwap } from "./shift-swap-notify";

/**
 * The worker app's shift swaps (slice 3.1): offer a shift, take one back, ask for one, answer a swap.
 * Each is one SQL function as the signed-in worker (audit channel worker_app); the database checks the
 * record is theirs and every rule. Logs carry error codes only.
 */

const FAILED = "That was not sent. Try again in a minute.";
/** Refusals whose sentence is written for the person who pressed the button. */
const SAID = /^(ML[A-Z0-9]{3}|42501|P0002)$/;

type DbError = { code: string; message: string } | null;

function refused(error: DbError, where: string): WorkerActionState {
  if (!error) return { ok: false, message: FAILED };
  if (SAID.test(error.code)) return { ok: false, message: error.message };
  console.error(`shift_swaps.${where}_failed:`, error.code);
  return { ok: false, message: FAILED };
}

async function own() {
  // Redirects to the worker sign-in when signed out.
  const session = await requireWorkerSession();
  return { organisationId: session.organisationId, supabase: await createServerSupabase() };
}

function done(message: string): WorkerActionState {
  revalidatePath("/m/swaps");
  return { ok: true, message };
}

export async function offerShiftAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  const parsed = offerShiftSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: "Choose a shift." };
  const { supabase, organisationId } = await own();
  const { data, error } = await supabase.rpc("offer_shift", {
    p_organisation_id: organisationId,
    p_assignment_id: parsed.data.assignmentId,
    p_kind: parsed.data.kind,
  });
  if (error) return refused(error, "offer");
  after(() => notifyShiftSwap(organisationId, "offered", { offerId: String(data) }));
  return done("Offered. It stays yours until a manager approves a change.");
}

export async function takeBackShiftAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  const parsed = offerIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: FAILED };
  const { supabase, organisationId } = await own();
  const { offerId } = parsed.data;
  const { error } = await supabase.rpc("withdraw_shift_offer", {
    p_organisation_id: organisationId,
    p_offer_id: offerId,
  });
  if (error) return refused(error, "take_back");
  after(() => notifyShiftSwap(organisationId, "closed", { offerId }));
  return done("Taken back. The shift is still yours.");
}

export async function askForShiftAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  const parsed = claimShiftSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: "Choose a shift to swap." };
  const { supabase, organisationId } = await own();
  const { data, error } = await supabase.rpc("claim_shift", {
    p_organisation_id: organisationId,
    p_offer_id: parsed.data.offerId,
    ...(parsed.data.swapAssignmentId ? { p_swap_assignment_id: parsed.data.swapAssignmentId } : {}),
  });
  if (error) return refused(error, "ask");
  after(() => notifyShiftSwap(organisationId, "asked", { claimId: String(data) }));
  return done(
    parsed.data.swapAssignmentId
      ? "Sent. Your colleague says yes or no, then a manager decides."
      : "Sent. A manager decides.",
  );
}

export async function answerSwapAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  const parsed = answerSwapSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: FAILED };
  const { supabase, organisationId } = await own();
  const { claimId, answer } = parsed.data;
  const { error } = await supabase.rpc("answer_shift_swap", {
    p_organisation_id: organisationId,
    p_claim_id: claimId,
    p_accept: answer === "yes",
  });
  if (error) return refused(error, "answer");
  after(() =>
    notifyShiftSwap(organisationId, answer === "yes" ? "accepted" : "refused", { claimId }),
  );
  return done(answer === "yes" ? "Accepted. A manager decides." : "Said no. Nothing changes.");
}

export async function takeBackRequestAction(
  _prev: WorkerActionState,
  formData: FormData,
): Promise<WorkerActionState> {
  const parsed = claimIdSchema.safeParse(formFields(formData));
  if (!parsed.success) return { ok: false, message: FAILED };
  const { supabase, organisationId } = await own();
  const { error } = await supabase.rpc("withdraw_shift_claim", {
    p_organisation_id: organisationId,
    p_claim_id: parsed.data.claimId,
  });
  if (error) return refused(error, "take_back_request");
  return done("Request taken back.");
}
