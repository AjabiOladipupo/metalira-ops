"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  acceptManagerClockLinkAction,
  cancelManagerClockLinkAction,
  declineManagerClockLinkAction,
  startManagerClockLinkAction,
  unlinkManagerClockLinkAction,
} from "@/server/people/manager-clock-link-actions";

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
    <form action={action} aria-label="Start a clock-in link" className="flex flex-col gap-2">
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
    <form action={action} aria-label="Cancel the clock-in link" className="flex flex-col gap-2">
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
    <form action={action} aria-label="Unlink the manager login" className="flex flex-col gap-2">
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
        <form action={accept} aria-label="Accept the link">
          <input type="hidden" name="linkId" value={linkId} />
          <Submit pendingLabel="Linking…">Accept</Submit>
        </form>
        <form action={decline} aria-label="Decline the link">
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
