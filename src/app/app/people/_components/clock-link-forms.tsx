"use client";

import { useSay } from "@/components/words";
import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SubmitButton } from "@/components/form";
import { CodeAgainField } from "@/app/_two-step/code-again-field";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  acceptManagerClockLinkAction,
  cancelManagerClockLinkAction,
  declineManagerClockLinkAction,
  linkOwnRecordSoleOwnerAction,
  startManagerClockLinkAction,
  unlinkManagerClockLinkAction,
} from "@/server/people/manager-clock-link-actions";
import { keepForm } from "@/lib/keep-form";

/**
 * Manager clock-in link forms (slice MC.1): start, cancel and unlink on the employee page, and
 * accept or decline on My time > link. Each posts to its Server Action, which checks the role,
 * the area and the database's rules again.
 */

function Submit({
  children,
  pendingLabel,
  variant = "default",
}: {
  children: React.ReactNode;
  pendingLabel: string;
  variant?: "default" | "outline" | "ghost";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant={variant} disabled={pending}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

function Result({ state }: { state: CompanyFormState }) {
  if (!state) return null;
  if (state.ok) {
    return (
      <span role="status" className="text-xs font-medium">
        {state.message}
      </span>
    );
  }
  return <FormAlert message={state.formError ?? Object.values(state.fieldErrors ?? {})[0]} />;
}

export function StartClockLinkForm({ workerId, label }: { workerId: string; label: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    startManagerClockLinkAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Start a clock-in link"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div>
        <Submit pendingLabel="Sending…">{label}</Submit>
      </div>
      <Result state={state} />
    </form>
  );
}

export function CancelClockLinkForm({ workerId, linkId }: { workerId: string; linkId: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    cancelManagerClockLinkAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Cancel the clock-in link"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <input type="hidden" name="linkId" value={linkId} />
      <div>
        <Submit pendingLabel="Cancelling…" variant="outline">
          Cancel link
        </Submit>
      </div>
      <Result state={state} />
    </form>
  );
}

export function UnlinkClockLinkForm({ workerId }: { workerId: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    unlinkManagerClockLinkAction,
    null,
  );
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Unlink the manager login"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div>
        <Submit pendingLabel="Unlinking…" variant="outline">
          Unlink
        </Submit>
      </div>
      <Result state={state} />
    </form>
  );
}

export function AcceptClockLinkForms({ linkId }: { linkId: string }) {
  const [accepted, accept] = useActionState<CompanyFormState, FormData>(
    acceptManagerClockLinkAction,
    null,
  );
  const [declined, decline] = useActionState<CompanyFormState, FormData>(
    declineManagerClockLinkAction,
    null,
  );
  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        <form action={accept} onReset={keepForm(accepted)} aria-label="Accept the link">
          <input type="hidden" name="linkId" value={linkId} />
          <Submit pendingLabel="Linking…">Accept</Submit>
        </form>
        <form action={decline} onReset={keepForm(declined)} aria-label="Decline the link">
          <input type="hidden" name="linkId" value={linkId} />
          <Submit pendingLabel="Declining…" variant="outline">
            Decline
          </Submit>
        </form>
      </div>
      <Result state={accepted} />
      <Result state={declined} />
    </div>
  );
}

/**
 * Slice MC.3: the company's only owner links their own login to their own employee record. The
 * password signs them in again on the server (the database wants a password sign-in in the last
 * 5 minutes, as for confirming a bank-account change alone). Shown on My time and on the owner's
 * own employee page.
 */
export function SoleOwnerLinkForm({
  workerId,
  recordLabel,
  warning,
}: {
  workerId: string;
  /** "Ada Obi (MC-0001)". */
  recordLabel: string;
  /**
   * Money review L2: who sets the owner's pay, approves their days and decides their leave once
   * linked; `nobody` when no other member could (shown prominently, never a refusal).
   */
  warning: { rule: string; nobody: string | null };
}) {
  const say = useSay();
  const [state, action] = useActionState<CompanyFormState, FormData>(
    linkOwnRecordSoleOwnerAction,
    null,
  );
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="sole-owner-link-done">
        {state.message}
      </p>
    );
  }
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={say("Link my own {employee|adj} record")}
      data-testid="sole-owner-link"
      className="flex min-w-0 flex-col gap-3 rounded-lg border border-line p-3 sm:p-4"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <div className="flex flex-col gap-1">
        <span className="text-[15px] font-medium">{say("Link my own {employee|adj} record")}</span>
        <p className="m-0 text-sm text-fg-muted">
          You are the company&apos;s only owner, so nobody else can link your login. Enter your
          password to link it to {recordLabel}. You then clock in from My time and see your own
          hours, leave and pay under Me. Only another owner can unlink it. We email you when
          it&apos;s done.
        </p>
      </div>
      <p className="m-0 text-sm" data-testid="sole-owner-link-rule">
        {warning.rule}
      </p>
      {warning.nobody ? (
        <div
          role="alert"
          data-testid="sole-owner-link-nobody"
          className="rounded-xl border border-foreground bg-surface p-3 text-sm font-medium sm:p-4"
        >
          {warning.nobody}
        </div>
      ) : null}
      <Field
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errors?.password}
        className="max-w-sm"
      />
      <CodeAgainField error={errors?.code} className="max-w-sm" />
      <FormAlert
        message={
          state && !state.ok && !errors?.password && !errors?.code ? state.formError : undefined
        }
      />
      <div className="max-w-sm">
        <SubmitButton pendingLabel="Linking…">
          {say("Link my own {employee|adj} record")}
        </SubmitButton>
      </div>
    </form>
  );
}
