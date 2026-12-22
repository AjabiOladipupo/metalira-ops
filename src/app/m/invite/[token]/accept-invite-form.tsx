"use client";

import { useActionState, useId } from "react";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import type { AppNotice } from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { dropEverySavedChat } from "@/lib/offline/chat-store";
import { forgetOtherIdCards } from "@/lib/offline/id-card";
import { acceptWorkerInvite } from "@/server/identity/worker-actions";

const copy = workerMessages.invite;

/**
 * Accepting signs this person in, so what the phone kept of anyone before them goes: saved chats and
 * the ID card. An accepted invite never answers here: the server sends the page on, which arrives as
 * a redirect thrown at the caller.
 */
const accept: typeof acceptWorkerInvite = async (state, form) => {
  const begunAt = Date.now();
  try {
    return await acceptWorkerInvite(state, form);
  } catch (error) {
    const { digest } = (error ?? {}) as { digest?: unknown };
    if (typeof digest === "string" && digest.startsWith("NEXT_REDIRECT")) {
      // Not waited for: another tab can hold a deletion up.
      void Promise.allSettled([dropEverySavedChat(begunAt), forgetOtherIdCards(null)]);
    }
    throw error;
  }
};

/** New PIN twice, the notice and its tick box. The PINs are never echoed back on an error. */
export function AcceptInviteForm({
  token,
  notice,
}: {
  token: string;
  /**
   * The worker app notice in force (slice 9.3, review L9): its title, body and the link to the
   * full Worker Privacy Notice, from the server's currentAppNotice().
   */
  notice: Pick<AppNotice, "title" | "body" | "fullNotice">;
}) {
  const fullNotice = notice.fullNotice;
  const [state, action] = useActionState(accept, null);
  const noticeId = useId();
  const noticeError = state?.fieldErrors?.notice;
  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="token" value={token} />
      <Field
        label={copy.pin}
        name="pin"
        inputSize="lg"
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        minLength={6}
        maxLength={6}
        autoComplete="new-password"
        required
        hint={copy.pinHint}
        error={state?.fieldErrors?.pin}
      />
      <Field
        label={copy.pinConfirm}
        name="pinConfirm"
        inputSize="lg"
        type="password"
        inputMode="numeric"
        pattern="[0-9]*"
        minLength={6}
        maxLength={6}
        autoComplete="new-password"
        required
        error={state?.fieldErrors?.pinConfirm}
      />
      <section
        aria-labelledby={`${noticeId}-title`}
        className="flex flex-col gap-2 rounded-xl border border-line p-4"
      >
        <h2 id={`${noticeId}-title`} className="m-0 text-[15px] font-semibold">
          {notice.title}
        </h2>
        <p className="m-0 text-sm text-fg-muted">{notice.body.join(" ")}</p>
        <p className="m-0 text-sm">
          <a
            href={fullNotice.href}
            target="_blank"
            rel="noopener"
            className="text-signal"
            data-testid="invite-full-notice"
          >
            {fullNotice.label}
          </a>
        </p>
        <label className="flex min-h-11 items-start gap-3 pt-1 text-[15px]">
          <input
            type="checkbox"
            name="notice"
            value="yes"
            required
            aria-invalid={noticeError ? true : undefined}
            aria-describedby={noticeError ? `${noticeId}-error` : undefined}
            className="mt-1 size-5 shrink-0 accent-[var(--fg)]"
          />
          <span>{copy.noticeAgree}</span>
        </label>
        {noticeError ? (
          <p id={`${noticeId}-error`} className="m-0 text-xs font-medium">
            {noticeError}
          </p>
        ) : null}
      </section>
      <FormAlert message={state?.formError} />
      <SubmitButton size="lg" pendingLabel={copy.pending}>
        {copy.submit}
      </SubmitButton>
    </form>
  );
}
