"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { CONSENT_NOTICES, type ConsentKind } from "@/lib/messages/consent";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { acceptMyNoticeAction } from "@/server/workforce/my-time-actions";

function ReadButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" disabled={pending}>
      {pending ? "Saving…" : "I have read this"}
    </Button>
  );
}

/**
 * One clock-in notice (location or selfie) on My time (slice MC.1): the worker app's notice, its
 * current version, shown before the first clock-in. "I have read this" records the reading as the
 * worker app does (public.accept_worker_consent with this version).
 */
export function NoticeCard({ kind }: { kind: ConsentKind }) {
  const notice = CONSENT_NOTICES[kind];
  const [state, action] = useActionState<CompanyFormState, FormData>(acceptMyNoticeAction, null);
  const headingId = `my-notice-${kind}`;
  return (
    <section
      aria-labelledby={headingId}
      data-testid={`my-notice-${kind}`}
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
    >
      <h3 id={headingId} className="m-0 text-base font-semibold">
        {notice.title}
      </h3>
      {notice.body.map((line) => (
        <p key={line} className="m-0 text-sm">
          {line}
        </p>
      ))}
      <form action={action} className="flex flex-col gap-2">
        <input type="hidden" name="kind" value={kind} />
        <div>
          <ReadButton />
        </div>
        {state && !state.ok ? <FormAlert message={state.formError} /> : null}
      </form>
    </section>
  );
}
