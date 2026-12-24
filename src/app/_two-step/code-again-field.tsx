"use client";

import { useEffect, useState } from "react";

import { Field } from "@/components/form";
import { owesCodeAgainAction } from "@/server/identity/two-step-actions";

/** The box every two-step code is typed in: a number pad on phones, and the phone may offer the code. */
export function CodeField({
  error,
  className,
  autoFocus,
  label = "6-digit code",
  hint = "From the app on your phone.",
}: {
  error?: string | undefined;
  className?: string | undefined;
  autoFocus?: boolean;
  label?: string;
  hint?: string;
}) {
  return (
    <Field
      label={label}
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={7}
      required
      autoFocus={autoFocus}
      hint={hint}
      error={error}
      className={className}
    />
  );
}

/**
 * Slice 2.6a: beside "Your password" in the steps that ask for it again, for someone with two-step sign-in
 * on. It asks the server once whether to show; if the form is sent first, the server's answer shows it.
 */
export function CodeAgainField({
  error,
  className,
}: {
  error?: string | undefined;
  className?: string | undefined;
}) {
  const [asked, setAsked] = useState(false);
  useEffect(() => {
    let live = true;
    owesCodeAgainAction().then(
      (owes) => {
        if (live) setAsked(owes);
      },
      () => undefined,
    );
    return () => {
      live = false;
    };
  }, []);
  return asked || error ? <CodeField error={error} className={className} /> : null;
}
