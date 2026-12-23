"use client";

import { useActionState } from "react";

import { Button } from "@/components/ui/button";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  dismissBillChecklist,
  dismissPayrollChecklist,
  dismissSetupChecklist,
} from "@/server/setup/actions";
import { keepForm } from "@/lib/keep-form";

const ACTIONS = {
  setup: dismissSetupChecklist,
  bill: dismissBillChecklist,
  payroll: dismissPayrollChecklist,
} as const;

/**
 * "Hide this checklist" (slices 11.5 and 11.7; `which` says which Home checklist): hides the card for this person for good. The card goes when
 * the action revalidates Home; a refusal says so under the button.
 */
export function DismissChecklist({ which = "setup" }: { which?: keyof typeof ACTIONS }) {
  const [state, action, pending] = useActionState(
    (): Promise<CompanyFormState> => ACTIONS[which](),
    null,
  );
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col items-start gap-1">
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
