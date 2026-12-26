"use client";

import { useActionState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { keepForm } from "@/lib/keep-form";
import {
  assignBranchShiftAction,
  decideBranchHoursAction,
  decideBranchLeaveAction,
  publishBranchRotaAction,
  removeBranchShiftAction,
  type BranchState,
} from "@/server/people/branch-actions";

function Result({ state }: { state: BranchState }) {
  if (!state) return null;
  if (!state.ok) return <FormAlert message={state.message} />;
  return (
    <p role="status" className="m-0 text-sm text-fg-muted">
      {state.message}
    </p>
  );
}

export function AssignForm({
  postId,
  date,
  label,
  people,
}: {
  postId: string;
  date: string;
  label: string;
  people: { value: string; label: string }[];
}) {
  const [state, action] = useActionState(assignBranchShiftAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Add to ${label}`}
      className="flex flex-col gap-2"
      noValidate
    >
      <input type="hidden" name="postId" value={postId} />
      <input type="hidden" name="date" value={date} />
      <SelectField
        label="Add a person"
        name="workerId"
        defaultValue=""
        options={[{ value: "", label: "Choose" }, ...people]}
      />
      <SubmitButton variant="outline" pendingLabel="Adding">
        Add
      </SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function RemoveForm({ assignmentId, name }: { assignmentId: string; name: string }) {
  const [state, action] = useActionState(removeBranchShiftAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Take ${name} off`}
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="assignmentId" value={assignmentId} />
      <SubmitButton variant="outline" pendingLabel="Taking off" className="w-auto">
        Take off
      </SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function PublishForm({ siteId, weekStart }: { siteId: string; weekStart: string }) {
  const [state, action] = useActionState(publishBranchRotaAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Publish this week"
      className="flex flex-col gap-2"
    >
      <input type="hidden" name="siteId" value={siteId} />
      <input type="hidden" name="weekStart" value={weekStart} />
      <SubmitButton pendingLabel="Publishing">Publish this week</SubmitButton>
      <Result state={state} />
    </form>
  );
}

export function DecideHoursForm({ lineId, name }: { lineId: string; name: string }) {
  const [state, action] = useActionState(decideBranchHoursAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Decide ${name}'s day`}
      className="flex flex-col gap-2"
      noValidate
    >
      <input type="hidden" name="lineId" value={lineId} />
      <Field label="Reason (needed to reject)" name="reason" maxLength={500} />
      <div className="grid grid-cols-2 gap-2">
        <button
          type="submit"
          name="decision"
          value="approved"
          className="h-11 rounded-lg bg-foreground text-sm text-background"
        >
          Approve
        </button>
        <button
          type="submit"
          name="decision"
          value="rejected"
          className="h-11 rounded-lg border border-foreground text-sm"
        >
          Reject
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function DecideLeaveForm({ requestId, name }: { requestId: string; name: string }) {
  const [state, action] = useActionState(decideBranchLeaveAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label={`Decide ${name}'s leave`}
      className="flex flex-col gap-2"
      noValidate
    >
      <input type="hidden" name="requestId" value={requestId} />
      <Field label="Note (needed to decline)" name="note" maxLength={500} />
      <div className="grid grid-cols-2 gap-2">
        <button
          type="submit"
          name="decision"
          value="approved"
          className="h-11 rounded-lg bg-foreground text-sm text-background"
        >
          Approve
        </button>
        <button
          type="submit"
          name="decision"
          value="declined"
          className="h-11 rounded-lg border border-foreground text-sm"
        >
          Decline
        </button>
      </div>
      <Result state={state} />
    </form>
  );
}
