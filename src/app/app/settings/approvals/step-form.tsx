"use client";

import { useActionState, useState } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { EXTRA_ROLES, type ExtraKind, type ExtraSetup } from "@/lib/extra-approvals";
import { keepForm } from "@/lib/keep-form";
import { formatNaira, toKobo } from "@/lib/money";
import { ROLE_LABELS } from "@/lib/roles";
import { saveExtraStepAction } from "@/server/people/extra-approval-actions";

const INPUT = "min-h-11 w-full rounded-lg border border-line bg-background px-3 text-sm";

export function ExtraStepForm({
  kind,
  rule,
  people,
}: {
  kind: ExtraKind;
  rule: ExtraSetup["rules"][number] | null;
  people: ExtraSetup["people"];
}) {
  const [state, action, pending] = useActionState(saveExtraStepAction, null);
  const [on, setOn] = useState(rule !== null);
  const leave = kind === "leave";
  const title = leave ? "Leave" : "Expense claims";
  const approver = rule?.role ? `role:${rule.role}` : rule ? `person:${rule.membership_id}` : "";
  const over = leave
    ? (rule?.over_days ?? "")
    : rule?.over_kobo
      ? formatNaira(toKobo(rule.over_kobo)).replace("₦", "")
      : "";
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={title}
      className="flex max-w-md flex-col gap-3 rounded-xl border border-line p-4"
    >
      <h2 className="m-0 type-h3">{title}</h2>
      <p className="m-0 text-sm text-fg-muted">
        {leave
          ? "Today: line manager, then HR. The extra approval comes before HR."
          : "Today: line manager, then Finance above your limit. The extra approval comes before the last of these."}
      </p>
      <input type="hidden" name="kind" value={kind} />
      {rule?.membership_id && !people.some((p) => p.id === rule.membership_id) ? (
        <p data-testid="approver-gone" className="m-0 text-sm font-medium">
          The person chosen can&apos;t approve now because their role or access has changed. An
          owner or super admin approves instead. Choose someone else.
        </p>
      ) : null}
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          name="enabled"
          checked={on}
          data-kept
          onChange={(e) => setOn(e.target.checked)}
          className="size-[18px] accent-foreground"
        />
        Ask for an extra approval
      </label>
      {on ? (
        // Keyed on what is saved, so the fields take the new values after a save.
        <div key={`${approver}:${over}`} data-kept className="flex flex-col gap-3">
          <label className="flex flex-col gap-1 text-sm font-medium">
            Who approves
            <select name="approver" required defaultValue={approver} className={INPUT}>
              <option value="">Choose</option>
              <optgroup label="Anyone with the role">
                {EXTRA_ROLES.map((r) => (
                  <option key={r} value={`role:${r}`}>
                    {ROLE_LABELS[r]}
                  </option>
                ))}
              </optgroup>
              <optgroup label="One person">
                {people.map((p) => (
                  <option key={p.id} value={`person:${p.id}`}>
                    {p.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm font-medium">
            {leave ? "Only for leave over this many days" : "Only for claims over (₦)"}
            <input name="over" inputMode="decimal" defaultValue={over} className={INPUT} />
            <span className="font-normal text-fg-muted">Leave empty to ask for every one.</span>
          </label>
        </div>
      ) : null}
      <Button type="submit" disabled={pending} className="h-11 self-start">
        Save
      </Button>
      {state?.ok ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : (
        <FormAlert message={state?.message} />
      )}
    </form>
  );
}
