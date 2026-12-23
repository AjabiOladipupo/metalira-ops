"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { requestMyDataCopyAction } from "@/server/data-export/request-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * "Your data" on the worker app's Me page (slice 9.2, NDPA): ask for a copy of the personal data
 * the company holds about you. HR makes it and gives it to you. One request at a time.
 */
export function DataRequestForm({ status }: { status: string | null }) {
  const [state, action] = useActionState(requestMyDataCopyAction, null);
  const waiting = state?.ok === true;
  return (
    <section
      aria-labelledby="me-data"
      data-testid="my-data-request"
      className="flex flex-col gap-2 rounded-xl border border-line px-4 py-3"
    >
      <h2 id="me-data" className="m-0 text-[15px] font-semibold">
        Your data
      </h2>
      <p className="m-0 text-sm text-fg-muted">
        Ask for a copy of the personal data the company holds about you. HR prepares it and gives it
        to you.
      </p>
      {status && !waiting ? (
        <p className="m-0 text-sm" data-testid="my-data-request-status">
          {status}
        </p>
      ) : null}
      {waiting ? (
        <p role="status" className="m-0 text-sm" data-testid="my-data-request-sent">
          {state.message}
        </p>
      ) : (
        <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
          <FormAlert message={state && !state.ok ? state.formError : undefined} />
          <SubmitButton pendingLabel="Sending…" className="h-11 rounded-lg">
            Ask for a copy of my data
          </SubmitButton>
        </form>
      )}
    </section>
  );
}
