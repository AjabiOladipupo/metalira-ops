"use client";

import { useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { CodeAgainField } from "@/app/_two-step/code-again-field";
import { setDailyEmailAction } from "@/server/home/email-preference-actions";
import {
  changePasswordAction,
  reenableGoogleAction,
  sendPasswordSetupLinkAction,
  unlinkGoogleAction,
  type AccountState,
} from "@/server/identity/google-actions";
import { keepForm } from "@/lib/keep-form";

function Result({ state }: { state: AccountState }) {
  if (!state) return null;
  if (state.formError) return <FormAlert message={state.formError} />;
  return state.message ? (
    <p role="status" className="m-0 text-sm">
      {state.message}
    </p>
  ) : null;
}

/** A Google-only login sets its first password from a link emailed to its own address. */
export function SetPasswordButton() {
  const [state, action] = useActionState(sendPasswordSetupLinkAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <SubmitButton pendingLabel="Sending…" className="w-auto self-start px-5">
        Set a password
      </SubmitButton>
      <Result state={state} />
    </form>
  );
}

/** Change a password the login already has: the current one is required. */
export function ChangePasswordForm() {
  const [state, action] = useActionState(changePasswordAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex max-w-md flex-col gap-4"
      aria-label="Change your password"
      noValidate
    >
      <Field
        label="Current password"
        name="currentPassword"
        type="password"
        autoComplete="current-password"
        required
      />
      <Field
        label="New password"
        name="newPassword"
        type="password"
        autoComplete="new-password"
        required
        minLength={8}
        maxLength={72}
        hint="At least 8 characters, with letters and numbers."
      />
      <Result state={state} />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        Change password
      </SubmitButton>
    </form>
  );
}

export function UnlinkGoogleButton({ allowed }: { allowed: boolean }) {
  const [state, action] = useActionState(unlinkGoogleAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-3">
      <SubmitButton
        pendingLabel="Unlinking…"
        className="w-auto self-start px-5"
        disabled={!allowed}
      >
        Unlink Google
      </SubmitButton>
      {!allowed ? (
        <p className="m-0 text-sm text-fg-muted">
          Set a password first. Without one, Google is your only way in.
        </p>
      ) : null}
      <Result state={state} />
    </form>
  );
}

/** Turn Google back on after a block, with the password typed again (re-review M-R1). */
export function ReenableGoogleForm() {
  const [state, action] = useActionState(reenableGoogleAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex max-w-md flex-col gap-4"
      aria-label="Turn Google back on"
      noValidate
    >
      <Field
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
      />
      <CodeAgainField />
      <Result state={state} />
      <SubmitButton pendingLabel="Turning on…" className="w-auto self-start px-5">
        Turn Google back on
      </SubmitButton>
    </form>
  );
}

/**
 * The morning email's switch (slice 11.14): one button that sets the other state, so the form
 * works without script. `on` is what the database holds now; the action refreshes the page.
 */
export function DailyEmailForm({ on }: { on: boolean }) {
  const [state, action] = useActionState(setDailyEmailAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-3"
      aria-label="Morning email"
    >
      <input type="hidden" name="on" value={on ? "off" : "on"} />
      <SubmitButton pendingLabel="Saving…" className="w-auto self-start px-5">
        {on ? "Stop the morning email" : "Send me the morning email"}
      </SubmitButton>
      {state && !state.ok ? <FormAlert message={state.formError ?? "That was not saved."} /> : null}
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
