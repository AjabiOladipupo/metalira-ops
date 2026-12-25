"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  enrolmentAction,
  healthPlanAction,
  healthSwitchAction,
  removeEnrolmentAction,
  type HealthActionState,
} from "@/server/people/health-plan-actions";

const INPUT = "h-11 w-full rounded-lg border border-line bg-background px-3 text-base";
const LABEL = "flex flex-col gap-1 text-sm font-medium";

function Said({ state }: { state: HealthActionState }) {
  return state?.ok ? (
    <p role="status" className="m-0 text-sm font-medium">
      {state.message}
    </p>
  ) : (
    <FormAlert message={state?.message} />
  );
}

export function HealthSwitchForm({ enabled }: { enabled: boolean }) {
  const [state, action] = useActionState(healthSwitchAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="enabled" value={enabled ? "off" : "on"} />
      <p className="m-0 text-sm">
        {enabled ? "The health plan register is on." : "The health plan register is off."}
      </p>
      <SubmitButton pendingLabel="Saving…" variant={enabled ? "outline" : undefined}>
        {enabled ? "Switch the register off" : "Switch the register on"}
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function PlanForm({
  plan,
}: {
  plan?: { id: string; providerName: string; planName: string; retired: boolean };
}) {
  const [state, action] = useActionState(healthPlanAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="planId" value={plan?.id ?? ""} />
      <label className={LABEL}>
        Provider
        <input
          name="providerName"
          required
          maxLength={100}
          defaultValue={plan?.providerName}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        Plan name
        <input
          name="planName"
          required
          maxLength={100}
          defaultValue={plan?.planName}
          className={INPUT}
        />
      </label>
      {plan ? (
        <label className="flex min-h-11 cursor-pointer items-center gap-3 text-sm font-medium">
          <input
            type="checkbox"
            name="retired"
            defaultChecked={plan.retired}
            className="size-[18px] accent-foreground"
          />
          Retired: nobody new can be added to it
        </label>
      ) : null}
      <SubmitButton pendingLabel="Saving…">{plan ? "Save plan" : "Add plan"}</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function EnrolmentForm({
  people,
  plans,
  entry,
}: {
  people?: readonly { id: string; label: string }[];
  plans: readonly { id: string; label: string }[];
  entry?: {
    id: string;
    planId: string;
    memberNumber: string;
    startsOn: string;
    endsOn: string | null;
  };
}) {
  const [state, action] = useActionState(enrolmentAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex max-w-md flex-col gap-3">
      <input type="hidden" name="enrolmentId" value={entry?.id ?? ""} />
      {people ? (
        <label className={LABEL}>
          Person
          <select name="workerId" required defaultValue="" className={INPUT}>
            <option value="" disabled>
              Choose a person
            </option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </select>
        </label>
      ) : null}
      <label className={LABEL}>
        Plan
        <select name="planId" required defaultValue={entry?.planId ?? ""} className={INPUT}>
          <option value="" disabled>
            Choose a plan
          </option>
          {plans.map((p) => (
            <option key={p.id} value={p.id}>
              {p.label}
            </option>
          ))}
        </select>
      </label>
      <label className={LABEL}>
        Member number
        <input name="memberNumber" maxLength={40} autoComplete="off" className={INPUT} />
        {entry?.memberNumber ? (
          <span className="font-normal text-fg-muted">
            On file: {entry.memberNumber}. Leave empty to keep it.
          </span>
        ) : null}
      </label>
      <label className={LABEL}>
        Start date
        <input
          type="date"
          name="startsOn"
          required
          defaultValue={entry?.startsOn}
          className={INPUT}
        />
      </label>
      <label className={LABEL}>
        End date (when they leave the plan)
        <input type="date" name="endsOn" defaultValue={entry?.endsOn ?? ""} className={INPUT} />
      </label>
      <SubmitButton pendingLabel="Saving…">{entry ? "Save" : "Add"}</SubmitButton>
      <Said state={state} />
    </form>
  );
}

export function RemoveForm({ enrolmentId }: { enrolmentId: string }) {
  const [state, action] = useActionState(removeEnrolmentAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="enrolmentId" value={enrolmentId} />
      <SubmitButton pendingLabel="Removing…" variant="outline">
        Remove (added by mistake)
      </SubmitButton>
      <Said state={state} />
    </form>
  );
}
