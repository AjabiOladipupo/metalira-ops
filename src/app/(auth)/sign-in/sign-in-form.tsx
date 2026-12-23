"use client";

import { useSearchParams } from "next/navigation";
import { Suspense, useActionState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { ACCOUNT_CLOSED } from "@/lib/auth/account-closed";
import { googleErrorMessage } from "@/lib/auth/google";
import { keepForm } from "@/lib/keep-form";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { sendMagicLink, signInWithPassword } from "@/server/identity/actions";

/**
 * The send button, with ?next= beside it so the person lands where they were going. The address
 * arrives a moment after the rest of the page, so the button is off until it is here: a quick
 * click or Enter can't send the form without it. The server checks the address (safeNextPath).
 */
function SendTo({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  return (
    <Suspense
      fallback={
        <SubmitButton pendingLabel={pendingLabel} disabled>
          {label}
        </SubmitButton>
      }
    >
      <SendWithNext label={label} pendingLabel={pendingLabel} />
    </Suspense>
  );
}

function SendWithNext({ label, pendingLabel }: { label: string; pendingLabel: string }) {
  const next = useSearchParams().get("next");
  return (
    <>
      {next ? <input type="hidden" name="next" value={next} /> : null}
      <SubmitButton pendingLabel={pendingLabel}>{label}</SubmitButton>
    </>
  );
}

function LinkError() {
  const error = useSearchParams().get("error");
  return (
    <FormAlert
      message={
        error === "link"
          ? "That link has expired or was already used. Sign in below or ask for a new link."
          : error === "closed"
            ? ACCOUNT_CLOSED
            : googleErrorMessage(error)
      }
    />
  );
}

function PasswordForm() {
  const [state, action] = useActionState(signInWithPassword, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
      <Field
        label="Work email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        required
        defaultValue={state?.values?.email}
        error={state?.fieldErrors?.email}
      />
      <Field
        label="Password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={state?.fieldErrors?.password}
      />
      <FormAlert message={state?.formError} />
      <SendTo label="Sign in" pendingLabel="Signing in…" />
    </form>
  );
}

function MagicLinkForm() {
  const [state, action] = useActionState(sendMagicLink, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
      <Field
        label="Work email"
        name="email"
        type="email"
        autoComplete="email"
        inputMode="email"
        required
        hint="We email you a link that signs you in. It works once and expires in 1 hour."
        defaultValue={state?.values?.email}
        error={state?.fieldErrors?.email}
      />
      <FormAlert message={state?.formError} />
      <SendTo label="Send link" pendingLabel="Sending…" />
    </form>
  );
}

export function SignInForm() {
  return (
    <div className="flex flex-col gap-5">
      <Suspense fallback={null}>
        <LinkError />
      </Suspense>
      <Tabs defaultValue="password">
        <TabsList aria-label="Sign-in method">
          <TabsTrigger value="password">Password</TabsTrigger>
          <TabsTrigger value="link">Email link</TabsTrigger>
        </TabsList>
        <TabsContent value="password">
          <PasswordForm />
        </TabsContent>
        <TabsContent value="link">
          <MagicLinkForm />
        </TabsContent>
      </Tabs>
    </div>
  );
}
