"use client";

import { useActionState, useEffect, useState } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import {
  startTotpEnrolAction,
  verifyTotpEnrolAction,
  type TotpEnrolment,
} from "@/server/admin/actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Slice AP.1: the authenticator set-up. The QR code and the key come from Supabase Auth for this
 * session only; they are never stored by the app.
 */
export function EnrolTotp() {
  const [enrolment, setEnrolment] = useState<TotpEnrolment | { error: string } | null>(null);
  const [state, action] = useActionState(verifyTotpEnrolAction, null);

  useEffect(() => {
    let live = true;
    void startTotpEnrolAction().then((result) => {
      if (live) setEnrolment(result);
    });
    return () => {
      live = false;
    };
  }, []);

  if (!enrolment) {
    return <div aria-hidden className="h-64 rounded-xl bg-surface" />;
  }
  if ("error" in enrolment) return <FormAlert message={enrolment.error} />;

  return (
    <div className="flex flex-col gap-5">
      <ol className="m-0 flex flex-col gap-2 pl-5 text-sm">
        <li>Open an authenticator app on your phone (Google Authenticator, 1Password, Authy).</li>
        <li>Scan the QR code, or type the key below.</li>
        <li>Type the 6-digit code the app shows.</li>
      </ol>
      <div className="flex justify-center rounded-xl border border-line bg-white p-4">
        {/* An SVG data URL from Supabase Auth; next/image adds nothing here. */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={enrolment.qrCode}
          alt="QR code for your authenticator app"
          width={180}
          height={180}
          data-testid="totp-qr"
        />
      </div>
      <div className="flex flex-col gap-1">
        <span className="text-[13px] font-medium">Key</span>
        <code
          className="rounded-lg bg-surface px-3 py-2 text-sm break-all"
          data-testid="totp-secret"
        >
          {enrolment.secret}
        </code>
      </div>
      <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
        <input type="hidden" name="factorId" value={enrolment.factorId} />
        <Field
          label="Code"
          name="code"
          inputMode="numeric"
          autoComplete="one-time-code"
          pattern="[0-9]{6}"
          maxLength={6}
          required
          error={state?.fieldErrors?.code}
        />
        <FormAlert message={state?.formError} />
        <SubmitButton pendingLabel="Checking…">Turn on and continue</SubmitButton>
      </form>
    </div>
  );
}
