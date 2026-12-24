"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { WORKER_SIGN_IN_PATH } from "@/lib/auth/routes";
import { MAX_DECLINE_REASON } from "@/lib/letters";
import { errorSummary } from "@/lib/observability/scrub";
import { MutationError } from "@/server/identity/mutate";
import { currentSessionId, passwordTypedAgain, pinTypedAgain } from "@/server/identity/type-again";
import { createAdminSupabase } from "@/server/supabase/admin";

import { finishSignedLetter } from "./letter-files";
import { emailLetterDeclined } from "./letter-notices";
import { fromLetterDbError } from "./letters";
import { ownRecord, type OwnRecord } from "./own-record";

/**
 * Answering one's own letter (slice 2.2a), in the worker app and for a manager linked to their own record.
 * The company and the person come from the session. Signing takes three steps on the server: the PIN or
 * password is checked, the database is told so for this letter and this session, then the person's own
 * call signs, with the fingerprint of the PDF they were shown.
 */
export type OwnLetterResult = { ok: true } | { ok: false; message: string; needsCode?: true };

const FAILED = "That was not saved. Try again in a minute.";
const letterId = z.uuid();
const fingerprint = z.string().regex(/^[0-9a-f]{64}$/, "Open the letter again first.");

async function own<S extends z.ZodType>(
  schema: S,
  input: unknown,
  run: (me: OwnRecord, data: z.output<S>) => Promise<OwnLetterResult>,
): Promise<OwnLetterResult> {
  try {
    const parsed = schema.safeParse(input);
    if (!parsed.success) {
      return { ok: false, message: parsed.error.issues[0]?.message ?? "Check the details." };
    }
    const result = await run(await ownRecord(), parsed.data);
    if (result.ok) {
      revalidatePath("/m", "layout");
      revalidatePath("/app/my-letters", "layout");
    }
    return result;
  } catch (error) {
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") redirect(WORKER_SIGN_IN_PATH);
      if (error.code !== "failed") return { ok: false, message: error.message || FAILED };
    }
    console.error(
      "letters.own_failed:",
      errorSummary(error instanceof MutationError ? error.cause : error),
    );
    return { ok: false, message: FAILED };
  }
}

const signSchema = z.object({
  letterId,
  pdfSha256: fingerprint,
  typedName: z.string().trim().min(2, "Type your full name.").max(160, "Type your full name."),
  agreed: z.literal(true, 'Tick "I agree to this letter" first.'),
  /** The PIN or the password. Checked and forgotten: never logged, stored or sent back. */
  secret: z.string().min(1, "Type your PIN or password again.").max(200),
  /** The two-step code, for a manager who has it on (slice 2.6a). */
  code: z.string().max(20).nullish(),
});

export async function signOwnLetterAction(input: unknown): Promise<OwnLetterResult> {
  return own(signSchema, input, async (me, data) => {
    const checked = me.staffId
      ? await pinTypedAgain({ ...me, staffId: me.staffId }, data.secret)
      : await passwordTypedAgain({ id: me.userId, email: me.email ?? "" }, data.secret, data.code);
    if (!checked.ok) return checked;
    const sessionId = await currentSessionId();
    if (!sessionId) return { ok: false, message: "Sign in again, then sign the letter." };
    const recorded = await createAdminSupabase({ channel: "system" }).rpc("record_letter_check", {
      p_organisation_id: me.organisationId,
      p_letter_id: data.letterId,
      p_user_id: me.userId,
      p_session_id: sessionId,
      p_checked_with: me.staffId ? "pin" : "password",
    });
    if (recorded.error) fromLetterDbError(recorded.error);
    const { data: answer, error } = await me.supabase.rpc("sign_letter", {
      p_organisation_id: me.organisationId,
      p_letter_id: data.letterId,
      p_pdf_sha256: data.pdfSha256,
      p_typed_name: data.typedName,
      p_agreed: data.agreed,
    });
    if (error) fromLetterDbError(error);
    if (answer === "signed") after(() => finishSignedLetter(me.organisationId, data.letterId));
    return { ok: true };
  });
}

const confirmSchema = z.object({ letterId, bodySha256: fingerprint });

export async function confirmOwnLetterAction(input: unknown): Promise<OwnLetterResult> {
  return own(confirmSchema, input, async (me, data) => {
    const { error } = await me.supabase.rpc("confirm_letter", {
      p_organisation_id: me.organisationId,
      p_letter_id: data.letterId,
      p_body_sha256: data.bodySha256,
    });
    if (error) fromLetterDbError(error);
    return { ok: true };
  });
}

const declineSchema = z.object({
  letterId,
  reason: z
    .string("Say why.")
    .trim()
    .min(1, "Say why.")
    .max(MAX_DECLINE_REASON, `Keep it to ${MAX_DECLINE_REASON} characters.`)
    .regex(/^[^\p{Cc}<>]*$/u, "Use plain text on one line."),
});

export async function declineOwnLetterAction(input: unknown): Promise<OwnLetterResult> {
  return own(declineSchema, input, async (me, data) => {
    const { data: answer, error } = await me.supabase.rpc("decline_letter", {
      p_organisation_id: me.organisationId,
      p_letter_id: data.letterId,
      p_reason: data.reason,
    });
    if (error) fromLetterDbError(error);
    if (answer === "declined") after(() => emailLetterDeclined(me.organisationId, data.letterId));
    return { ok: true };
  });
}
