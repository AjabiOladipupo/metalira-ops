import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { ConfirmEmailFirst } from "@/app/_two-step/confirm-email-first";
import { SetUpDevice } from "@/app/_two-step/set-up-device";
import { SIGN_IN_PATH, safeNextPath } from "@/lib/auth/routes";
import { TWO_STEP_TEXT, twoStepNext } from "@/lib/auth/two-step";
import { formatDate, formatDateTime, lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { claimsUser } from "@/server/identity/claims";
import { getTwoStep, listDevices, supabaseWantsCode } from "@/server/identity/two-step";

import { NotMyPhone, SignInCodeForm, UseAnotherLogin } from "./code-form";

export const metadata: Metadata = {
  title: "Two-step sign-in",
  robots: { index: false, follow: false },
};

function Heading({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">Two-step sign-in</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

function TryOutNote() {
  return (
    <p
      className="m-0 rounded-lg border border-line bg-surface p-3 text-sm"
      data-testid="two-step-try-out"
    >
      {TWO_STEP_TEXT.tryOut}
    </p>
  );
}

async function TwoStep({ next }: { next: string }) {
  await connection();
  const supabase = await createServerSupabase();
  const user = await claimsUser(supabase);
  if (!user) redirect(`${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`);
  const state = await getTwoStep();
  const step = twoStepNext(state);
  const devices = await listDevices(supabase);
  // Not on, though the login has a finished phone app: Supabase asks for its code before a new password.
  // Past the date the set-up starts clean, since that phone app may be anybody's; but for a Metalira admin's.
  const code =
    step === "code" ||
    (devices?.length &&
      (step === "set_up" ? state.metaliraAdmin : await supabaseWantsCode(supabase)));
  if (!code && step === "none") redirect(next);

  if (!code) {
    return (
      <>
        <Heading
          title="Set up your phone to go on"
          body={`Your company asks for two-step sign-in${
            state.dueAt ? ` from ${formatDate(lagosToday(new Date(state.dueAt)))}` : ""
          }. It takes about 2 minutes, once.`}
        />
        <ConfirmEmailFirst needed={!state.emailConfirmed} email={user.email}>
          <SetUpDevice start="Set up my phone" finish="Turn on and continue" next={next} />
        </ConfirmEmailFirst>
        <UseAnotherLogin />
      </>
    );
  }
  return (
    <>
      <Heading
        title="Type your code"
        body="Open the code app on your phone and type the 6 digits for Metalira Ops."
      />
      {state.mode === "tryout" ? <TryOutNote /> : null}
      {state.lockedUntil ? (
        <FormAlert
          message={`Too many wrong codes. Codes work again at ${formatDateTime(state.lockedUntil)}.`}
        />
      ) : null}
      {/* Past the date with a phone app, but never switched on here: that needs the email code too. */}
      <ConfirmEmailFirst needed={step === "set_up" && !state.emailConfirmed} email={user.email}>
        <SignInCodeForm next={next} />
      </ConfirmEmailFirst>
      <div className="flex flex-col gap-1 text-sm text-fg-muted">
        <p className="m-0 font-medium text-foreground">Lost your phone?</p>
        <p className="m-0">
          Use your spare phone app. No spare? An owner of your company can reset it in Settings,
          Team. If you are the only owner, write to Metalira support from this email address: it
          takes 3 days.
        </p>
        {state.mode === "live" && !state.on && !state.metaliraAdmin ? (
          <NotMyPhone next={next} email={user.email} confirmed={state.emailConfirmed} />
        ) : null}
        {state.resetDueAt ? (
          <p className="m-0" data-testid="two-step-reset-due">
            {`Your reset takes effect on ${formatDateTime(state.resetDueAt)}. Sign in again after that. Found your phone? Use the link in our email to stop it.`}
          </p>
        ) : null}
      </div>
      <UseAnotherLogin />
    </>
  );
}

/** /two-step (slice 2.6a): the code after a sign-in, or the set-up for someone past the date. */
export default function TwoStepPage({ searchParams }: PageProps<"/two-step">) {
  return (
    <Suspense fallback={<Heading title="One moment" />}>
      {searchParams.then((params) => (
        <TwoStep next={safeNextPath(typeof params.next === "string" ? params.next : null)} />
      ))}
    </Suspense>
  );
}
