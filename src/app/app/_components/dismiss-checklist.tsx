"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { dismissSetupChecklist } from "@/server/setup/actions";

/**
 * "Hide this checklist" (slice 11.5): hides the card for this person for good. The card goes when
 * the action revalidates Home; a refusal says so under the button.
 */
export function DismissChecklist() {
  const [state, action, pending] = useActionState(
    (): Promise<CompanyFormState> => dismissSetupChecklist(),
    null,
  );
  return (
    <form action={action} className="flex flex-col items-start gap-1">
      <Button type="submit" variant="ghost" className="h-11 px-3 text-fg-muted" disabled={pending}>
        {pending ? "Hiding…" : "Hide this checklist"}
      </Button>
      {state && !state.ok ? (
        <p role="alert" className="m-0 text-xs font-medium">
          {state.formError}
        </p>
      ) : null}
    </form>
  );
}
