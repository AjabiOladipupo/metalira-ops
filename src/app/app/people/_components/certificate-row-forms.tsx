"use client";

import { useSay } from "@/components/words";
import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  confirmCertificateAction,
  rejectCertificateAction,
  remindCertificatesAction,
  removeCertificateAction,
} from "@/server/people/certificate-actions";
import { keepForm } from "@/lib/keep-form";

function SmallSubmit({
  children,
  pendingLabel,
  variant = "default",
}: {
  children: React.ReactNode;
  pendingLabel: string;
  variant?: "default" | "outline";
}) {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="sm" variant={variant} disabled={pending}>
      {pending ? pendingLabel : children}
    </Button>
  );
}

/** "Remind to renew": one fixed inbox message and email, at most once in 7 days. */
export function RemindButton({
  certificateIds,
  workerId,
  label = "Remind to renew",
}: {
  certificateIds: readonly string[];
  workerId?: string;
  label?: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    remindCertificatesAction,
    null,
  );
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-wrap items-center gap-2">
      {certificateIds.map((id) => (
        <input key={id} type="hidden" name="certificateIds" value={id} />
      ))}
      {workerId ? <input type="hidden" name="workerId" value={workerId} /> : null}
      <SmallSubmit variant="outline" pendingLabel="Sending…">
        {label}
      </SmallSubmit>
      {state?.ok ? (
        <span role="status" className="text-xs font-medium" data-testid="remind-status">
          {state.message}
        </span>
      ) : null}
      {state && !state.ok ? <FormAlert message={state.formError} /> : null}
    </form>
  );
}

/** "Confirm" a worker's own upload after looking at it: it replaces the one before. */
export function ConfirmCertificateForm({
  certificateId,
  workerId,
  typeName,
}: {
  certificateId: string;
  workerId: string;
  typeName: string;
}) {
  const [state, action] = useActionState<CompanyFormState, FormData>(
    confirmCertificateAction,
    null,
  );
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="certificateId" value={certificateId} />
      <input type="hidden" name="workerId" value={workerId} />
      <SmallSubmit pendingLabel="Confirming…">Confirm {typeName}</SmallSubmit>
      {state && !state.ok ? <FormAlert message={state.formError} /> : null}
    </form>
  );
}

/** "Reject" a worker's own upload, with the reason they see. The one before stays. */
export function RejectCertificateForm({
  certificateId,
  workerId,
  typeName,
}: {
  certificateId: string;
  workerId: string;
  typeName: string;
}) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<CompanyFormState, FormData>(rejectCertificateAction, null);
  if (!open) {
    return (
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(true)}>
        Reject
      </Button>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-2"
      aria-label={`Reject ${typeName}`}
    >
      <input type="hidden" name="certificateId" value={certificateId} />
      <input type="hidden" name="workerId" value={workerId} />
      <Field
        label="Why isn't it accepted?"
        name="reason"
        maxLength={500}
        error={state?.fieldErrors?.reason}
        hint={say("The {worker} sees this in the app. The certificate before stays.")}
      />
      <FormAlert message={state?.formError} />
      <div className="flex gap-2">
        <SmallSubmit pendingLabel="Rejecting…">Reject {typeName}</SmallSubmit>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** "Remove": for a certificate recorded in error, with the reason. Kept in the history. */
export function RemoveCertificateForm({
  certificateId,
  workerId,
  typeName,
}: {
  certificateId: string;
  workerId: string;
  typeName: string;
}) {
  const [open, setOpen] = useState(false);
  const [state, action] = useActionState<CompanyFormState, FormData>(removeCertificateAction, null);
  if (!open) {
    return (
      <Button variant="link" size="sm" className="h-auto p-0" onClick={() => setOpen(true)}>
        Remove
      </Button>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-2"
      aria-label={`Remove ${typeName}`}
    >
      <input type="hidden" name="certificateId" value={certificateId} />
      <input type="hidden" name="workerId" value={workerId} />
      <Field
        label="Why remove it?"
        name="reason"
        maxLength={500}
        error={state?.fieldErrors?.reason}
        hint="Kept in the history. To renew, add the new one instead."
      />
      <FormAlert message={state?.formError} />
      <div className="flex gap-2">
        <SmallSubmit pendingLabel="Removing…">Remove {typeName}</SmallSubmit>
        <Button type="button" variant="ghost" size="sm" onClick={() => setOpen(false)}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
