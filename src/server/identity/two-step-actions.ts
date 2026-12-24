"use server";

import { createHash, randomInt, randomUUID } from "node:crypto";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";

import { signedInWithGoogle } from "@/lib/auth/amr";
import { SIGN_IN_PATH, safeNextPath } from "@/lib/auth/routes";
import {
  cleanCode,
  cleanEmailCode,
  functionMissing,
  isTwoStepRule,
  MAX_DEVICES,
  TWO_STEP_RULES,
  TWO_STEP_TEXT,
} from "@/lib/auth/two-step";
import { errorSummary } from "@/lib/observability/scrub";
import { refusalText } from "@/lib/refusals";
import { createServerSupabase } from "@/lib/supabase/server";

import { finishGoogleSignIn } from "./google";
import { formFields } from "./schemas";
import { getSession } from "./session";
import { ensureOrganisationForNewUser } from "./sign-up";
import { sendOwnerWelcome } from "./welcome";
import { checkCode, codeMessage, listDevices, readTwoStep, supabaseWantsCode } from "./two-step";
import { sendTwoStepEmail } from "@/server/email/two-step";
import { createAdminSupabase } from "@/server/supabase/admin";
import { notifyRuleRelaxed, notifyTwoStep, sendTwoStepDeviceNotices } from "./two-step-notices";

/**
 * Slice 2.6a: two-step sign-in's Server Functions. Each works on the signed-in person's own login, except
 * the company's rule and a reset, which the database gives to owners (and super admins) only: it reads who
 * asks from their session. The secret key is used once, to send the signed-in person their own email code. Never through Lira (MLTW0).
 */

export type TwoStepFormState = {
  ok?: boolean;
  message?: string;
  formError?: string;
  /** Codes refused so far on this form. */
  tries?: number;
} | null;

type Client = Awaited<ReturnType<typeof createServerSupabase>>;

/** The refusal's own words for a known code, else `fallback`. */
function said(error: { code?: string | null }, fallback: string = TWO_STEP_TEXT.failed): string {
  return refusalText(error.code) ?? fallback;
}

/** Checks the typed code on `supabase`'s session. Null: it was right. */
async function codeRefused(
  supabase: Client,
  prev: TwoStepFormState,
  formData: FormData,
  deviceIds?: string[],
): Promise<TwoStepFormState> {
  const code = cleanCode(formData.get("code"));
  if (!code) return { formError: TWO_STEP_TEXT.needCode, tries: prev?.tries ?? 0 };
  const result = await checkCode(supabase, code, deviceIds);
  if (result === "right") return null;
  const tries = (prev?.tries ?? 0) + (result === "wrong" ? 1 : 0);
  return { formError: codeMessage(result, tries), tries };
}

/** What a sign-in does once nothing more is owed (the end of finish-sign-in.ts and signInWithPassword). */
async function landAfterCode(supabase: Client, next: string): Promise<never> {
  const [{ data }, claims] = await Promise.all([
    supabase.auth.getUser(),
    supabase.auth.getClaims(),
  ]);
  if (!data.user) redirect(SIGN_IN_PATH);
  const user = data.user;
  if (signedInWithGoogle((claims.data?.claims as { amr?: unknown } | undefined)?.amr)) {
    redirect((await finishGoogleSignIn(supabase, user, next)).path);
  }
  try {
    const created = await ensureOrganisationForNewUser(supabase, user);
    if (created) after(() => sendOwnerWelcome(user, created, user.user_metadata?.full_name));
  } catch (error) {
    console.error("identity.first_organisation_failed:", errorSummary(error));
  }
  redirect(next);
}

/** The code page. */
export async function signInCodeAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const next = safeNextPath(formFields(formData).next);
  const supabase = await createServerSupabase();
  const state = await readTwoStep(supabase);
  if (state.mode === "off" && !(await supabaseWantsCode(supabase))) redirect(next);
  const refused = await codeRefused(supabase, prev, formData);
  if (refused) return refused;
  // Past the date with a finished phone app but never switched on: this code does it.
  if (!state.on && state.overdue) {
    const failed = await switchOn(
      supabase,
      (await supabase.auth.getUser()).data.user?.id ?? "",
      true,
    );
    if (failed) return { formError: failed };
  }
  return landAfterCode(supabase, next);
}

export interface DeviceSetUp {
  factorId: string;
  qrCode: string;
  secret: string;
  /** Opens the phone app on this very phone. */
  link: string;
}

export type EmailCodeState = { sent?: boolean; confirmed?: boolean; formError?: string } | null;

/**
 * Before two-step is switched on, the person shows the email address is theirs: a password alone never
 * does it, or whoever stole one could lock its owner out. Sends the code, or checks the one typed.
 */
export async function emailCodeAction(
  prev: EmailCodeState,
  formData: FormData,
): Promise<EmailCodeState> {
  const fields = formFields(formData);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user?.email) return { formError: TWO_STEP_TEXT.ended };
  if (fields.intent !== "check") {
    // The person's own session must count apart from the code; the database says so with a row.
    if ((await readTwoStep(supabase)).mode !== "live") return { formError: TWO_STEP_TEXT.failed };
    const code = String(randomInt(10_000_000, 100_000_000));
    const { data: to, error } = await createAdminSupabase().rpc("two_step_email_code_issue", {
      p_user_id: user.id,
      p_code_hash: `\\x${createHash("sha256").update(code).digest("hex")}`,
    });
    if (error) return { sent: prev?.sent ?? false, formError: TWO_STEP_TEXT.failed };
    if (!to) {
      return {
        sent: prev?.sent ?? false,
        formError: "You asked for 5 codes this hour. Try again later.",
      };
    }
    const notSent = {
      sent: prev?.sent ?? false,
      formError: "The email didn't go. Try again in a minute.",
    };
    try {
      const result = await sendTwoStepEmail({
        kind: "email_code",
        to,
        toPerson: true,
        personName: "",
        eventId: randomUUID(),
        emailCode: code,
      });
      if (result.status !== "sent") return notSent;
    } catch (sendError) {
      console.error("identity.two_step_email_code_failed:", errorSummary(sendError));
      return notSent;
    }
    return { sent: true };
  }
  const code = cleanEmailCode(fields.emailCode);
  if (!code) return { sent: true, formError: "Type the 8 digits from the email." };
  const { data: right, error } = await supabase.rpc("two_step_confirm_email", { p_code: code });
  if (error) return { sent: true, formError: said(error) };
  return right === true
    ? { confirmed: true }
    : {
        sent: true,
        formError: "That isn't the code in the newest email. Check it, or send a new one.",
      };
}

/** Starts setting a phone app up. It counts only after its first code. */
export async function startDeviceAction(): Promise<DeviceSetUp | { error: string }> {
  const supabase = await createServerSupabase();
  const { data: user } = await supabase.auth.getUser();
  if (!user.user) return { error: TWO_STEP_TEXT.ended };
  // Before it is on, a phone app already there may be anybody's who has the password: it goes, now that this
  // session typed the emailed code (review N1). A Metalira admin's stays, and is used instead.
  const state = await readTwoStep(supabase);
  if (state.mode === "live" && !state.on && !state.metaliraAdmin) {
    const { error } = await supabase.rpc("two_step_start_clean");
    if (error) return { error: said(error) };
  }
  const { data: factors, error: listError } = await supabase.auth.mfa.listFactors();
  if (listError) return { error: TWO_STEP_TEXT.failed };
  // One started earlier and never finished makes room.
  for (const f of factors.all) {
    if (f.status !== "verified") await supabase.auth.mfa.unenroll({ factorId: f.id });
  }
  const finished = factors.all.filter((f) => f.status === "verified");
  if (finished.length >= MAX_DEVICES) {
    return { error: `You have ${MAX_DEVICES} phone apps. Remove one first.` };
  }
  const names = new Set(finished.map((f) => f.friendly_name));
  const name = ["Phone app", "Spare phone app", "Second spare phone app"].find(
    (n) => !names.has(n),
  );
  const { data, error } = await supabase.auth.mfa.enroll({
    factorType: "totp",
    friendlyName: name ?? `Phone app ${randomUUID().slice(0, 4)}`,
    issuer: "Metalira Ops",
  });
  if (error || !data) {
    if (error?.code === "insufficient_aal") return { error: TWO_STEP_TEXT.needCode };
    console.error("identity.two_step_enrol_failed:", errorSummary(error));
    return { error: TWO_STEP_TEXT.failed };
  }
  return {
    factorId: data.id,
    qrCode: data.totp.qr_code,
    secret: data.totp.secret,
    link: data.totp.uri,
  };
}

/** "This isn't my phone", on the code page of a login that hasn't two-step on: the phone app goes. */
export async function notMyPhoneAction(
  _prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const supabase = await createServerSupabase();
  const { data: removed, error } = await supabase.rpc("two_step_start_clean");
  if (error) return { formError: said(error) };
  if (!removed)
    return { formError: "That phone app can't be removed here. Ask an owner of your company." };
  return landAfterCode(supabase, safeNextPath(formFields(formData).next));
}

/** Switches it on for a session that just typed a right code. Null: done. */
async function switchOn(
  supabase: Client,
  userId: string,
  overdue: boolean,
): Promise<string | null> {
  const { data, error } = await supabase.rpc("two_step_turn_on");
  // Try-out: there is nothing to switch; the phone app itself is what the preview asks for.
  if (error && functionMissing(error)) return null;
  if (error) return said(error);
  // Past the date, whoever holds the password could be the one with the phone: the owners hear too.
  if (data === true) after(() => notifyTwoStep("on", userId, randomUUID(), { owners: overdue }));
  return null;
}

/**
 * The first code of a new phone app. It finishes the device, switches two-step sign-in on when it wasn't,
 * and goes on to `next` when this was somebody who had to set it up before the app opens.
 */
export async function finishDeviceAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const fields = formFields(formData);
  const factorId = z.uuid().safeParse(fields.factorId);
  const code = cleanCode(fields.code);
  if (!code || !factorId.success) {
    return { formError: TWO_STEP_TEXT.needCode, tries: prev?.tries ?? 0 };
  }
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(SIGN_IN_PATH);
  const before = await readTwoStep(supabase);
  const result = await checkCode(supabase, code, [factorId.data]);
  if (result !== "right") {
    const tries = (prev?.tries ?? 0) + (result === "wrong" ? 1 : 0);
    return { formError: codeMessage(result, tries), tries };
  }
  const user = data.user;
  if (before.on) {
    after(() => sendTwoStepDeviceNotices());
  } else {
    const failed = await switchOn(supabase, user.id, before.overdue);
    if (failed) return { formError: failed };
  }
  revalidatePath("/app", "layout");
  if (fields.next !== undefined) return landAfterCode(supabase, safeNextPath(fields.next));
  return { ok: true, message: before.on ? "Spare phone app added." : "Two-step sign-in is on." };
}

/** On, with a phone app the login already has (a Metalira admin's). */
export async function turnOnTwoStepAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(SIGN_IN_PATH);
  const refused = await codeRefused(supabase, prev, formData);
  if (refused) return refused;
  const failed = await switchOn(supabase, data.user.id, false);
  if (failed) return { formError: failed };
  revalidatePath("/app", "layout");
  return { ok: true, message: "Two-step sign-in is on." };
}

export async function turnOffTwoStepAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(SIGN_IN_PATH);
  const userId = data.user.id;
  const state = await readTwoStep(supabase);
  const refused = await codeRefused(supabase, prev, formData);
  if (refused) return refused;
  if (state.mode === "tryout") {
    // TRY-OUT ONLY: the phone apps go, except a Metalira admin's.
    if (state.metaliraAdmin) return { formError: TWO_STEP_TEXT.admin };
    for (const device of (await listDevices(supabase)) ?? []) {
      const { error } = await supabase.auth.mfa.unenroll({ factorId: device.id });
      if (error) return { formError: TWO_STEP_TEXT.failed };
    }
  } else {
    const { data: done, error } = await supabase.rpc("two_step_turn_off");
    if (error) return { formError: said(error) };
    if (done === true) after(() => notifyTwoStep("off", userId, randomUUID()));
  }
  revalidatePath("/app", "layout");
  return { ok: true, message: "Two-step sign-in is off. You sign in without a code." };
}

/** Takes one phone app away, with a code from another. The last one goes only by turning it off. */
export async function removeDeviceAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const id = z.uuid().safeParse(formFields(formData).factorId);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  if (!data.user) redirect(SIGN_IN_PATH);
  const [state, devices] = await Promise.all([readTwoStep(supabase), listDevices(supabase)]);
  if (!id.success || !devices?.some((d) => d.id === id.data)) {
    return { formError: "That phone app is already gone. Reload the page." };
  }
  if (state.metaliraAdmin) {
    return { formError: "The Metalira admin portal needs this phone app, so it stays." };
  }
  if (devices.length < 2) {
    return { formError: "This is your only phone app. Add a spare first, or turn two-step off." };
  }
  // The code comes from one that stays: it shows that one works, and this sign-in goes on with it.
  const refused = await codeRefused(
    supabase,
    prev,
    formData,
    devices.filter((d) => d.id !== id.data).map((d) => d.id),
  );
  if (refused) return refused;
  const { error } = await supabase.auth.mfa.unenroll({ factorId: id.data });
  if (error) return { formError: TWO_STEP_TEXT.failed };
  after(() => sendTwoStepDeviceNotices());
  revalidatePath("/app/settings/account");
  return { ok: true, message: "Phone app removed." };
}

/** Settings > Team: who must use it. */
export async function setTwoStepRuleAction(
  prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const who = formFields(formData).who;
  const session = await getSession();
  if (!session?.active) redirect(SIGN_IN_PATH);
  if (!isTwoStepRule(who)) return { formError: "Choose who must use it." };
  const supabase = await createServerSupabase();
  // Asking less of people needs a code (the database says so); asking more doesn't.
  if (formFields(formData).code) {
    const refused = await codeRefused(supabase, prev, formData);
    if (refused) return refused;
  }
  const { organisationId } = session.active;
  const { data: relaxed, error } = await supabase.rpc("set_two_step_rule", {
    p_organisation_id: organisationId,
    p_who: who,
  });
  if (error) return { formError: said(error) };
  if (relaxed === true) after(() => notifyRuleRelaxed(organisationId, randomUUID()));
  revalidatePath("/app", "layout");
  return {
    ok: true,
    message:
      who === "nobody"
        ? "Saved. Nobody has to use two-step sign-in."
        : `Saved: ${TWO_STEP_RULES[who].toLowerCase()}. People without it have 14 days and see the date in the app.`,
  };
}

const resetSchema = z.object({
  userId: z.uuid(),
  reason: z.string().trim().min(3, "Say why, in a few words.").max(500),
});

/** Settings > Team: a lost phone. */
export async function resetTwoStepAction(
  _prev: TwoStepFormState,
  formData: FormData,
): Promise<TwoStepFormState> {
  const parsed = resetSchema.safeParse(formFields(formData));
  const session = await getSession();
  if (!session?.active) redirect(SIGN_IN_PATH);
  if (!parsed.success) return { formError: parsed.error.issues[0]?.message ?? "Check the form." };
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("reset_two_step", {
    p_organisation_id: session.active.organisationId,
    p_user_id: parsed.data.userId,
    p_reason: parsed.data.reason,
  });
  if (error) {
    return {
      formError: said(
        error,
        error.code === "22023"
          ? "Write the reason in plain words, with no account or ID numbers."
          : undefined,
      ),
    };
  }
  after(() => notifyTwoStep("reset", parsed.data.userId, randomUUID(), { owners: true }));
  revalidatePath("/app/settings/team");
  return {
    ok: true,
    message:
      "Reset. They are signed out everywhere and sign in with their password alone. They and the owners are emailed.",
  };
}

/** Whether the steps that ask for the password again ask for a code too (the code field). */
export async function owesCodeAgainAction(): Promise<boolean> {
  return (await readTwoStep(await createServerSupabase())).on;
}
