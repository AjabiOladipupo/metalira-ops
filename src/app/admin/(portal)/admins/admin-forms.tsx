"use client";

import { useActionState } from "react";

import { Field, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  ADMIN_ROLES,
  ADMIN_ROLE_HINTS,
  ADMIN_ROLE_LABELS,
  type AdminRole,
} from "@/lib/admin/roles";
import { keepForm } from "@/lib/keep-form";
import {
  addAdminAction,
  cancelAdminInviteAction,
  cancelAdminRequestAction,
  changeAdminRoleAction,
  confirmAdminRequestAction,
  removeAdminAction,
  resendAdminInviteAction,
  type AdminActionState,
} from "@/server/admin/actions";
import { cn } from "@/lib/utils";

const ROLE_OPTIONS = ADMIN_ROLES.map((r) => ({ value: r, label: ADMIN_ROLE_LABELS[r] }));

function Result({ state }: { state: AdminActionState }) {
  if (!state) return null;
  return (
    <p
      role="status"
      className={cn(
        "m-0 rounded-lg border px-3 py-2 text-sm",
        state.ok ? "border-line bg-surface" : "border-foreground bg-surface",
      )}
    >
      {state.message}
    </p>
  );
}

export function AddAdminForm() {
  const [state, action] = useActionState(addAdminAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-4" noValidate>
      <div className="grid gap-4 sm:grid-cols-[1fr_200px]">
        <Field
          label="Email"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="off"
          required
        />
        <SelectField label="Role" name="role" options={ROLE_OPTIONS} defaultValue="support" />
      </div>
      <ul className="m-0 flex list-none flex-col gap-1 p-0 text-xs text-fg-muted">
        {ADMIN_ROLES.map((r) => (
          <li key={r}>
            <span className="font-medium text-foreground">{ADMIN_ROLE_LABELS[r]}:</span>{" "}
            {ADMIN_ROLE_HINTS[r]}
          </li>
        ))}
      </ul>
      <Result state={state} />
      <SubmitButton pendingLabel="Adding…" className="self-start">
        Invite admin
      </SubmitButton>
    </form>
  );
}

/** One button that posts hidden fields to an action, with its result under it. */
function ButtonForm({
  action,
  fields,
  label,
  pendingLabel,
  variant = "outline",
}: {
  action: (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>;
  fields: Record<string, string>;
  label: string;
  pendingLabel: string;
  variant?: "default" | "outline";
}) {
  const [state, formAction, pending] = useActionState(action, null);
  return (
    <form action={formAction} onReset={keepForm(state)} className="flex flex-col gap-2">
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Button type="submit" size="sm" variant={variant} disabled={pending}>
        {pending ? pendingLabel : label}
      </Button>
      <Result state={state} />
    </form>
  );
}

export function ChangeRoleForm({ userId, role }: { userId: string; role: AdminRole }) {
  const [state, action, pending] = useActionState(changeAdminRoleAction, null);
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="userId" value={userId} />
      <div className="flex flex-wrap items-end gap-2">
        <label className="flex flex-col gap-1 text-[13px] font-medium">
          New role
          <select
            name="role"
            key={role}
            defaultValue={role}
            className="h-8 rounded-lg border border-line bg-background px-2 text-sm"
          >
            {ROLE_OPTIONS.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </select>
        </label>
        <Button type="submit" size="sm" variant="outline" disabled={pending}>
          {pending ? "Saving…" : "Change role"}
        </Button>
      </div>
      <Result state={state} />
    </form>
  );
}

export function RemoveAdminForm({ userId }: { userId: string }) {
  return (
    <ButtonForm
      action={removeAdminAction}
      fields={{ userId }}
      label="Remove"
      pendingLabel="Removing…"
    />
  );
}

export function ConfirmRequestForm({ requestId }: { requestId: string }) {
  return (
    <ButtonForm
      action={confirmAdminRequestAction}
      fields={{ requestId }}
      label="Confirm"
      pendingLabel="Confirming…"
      variant="default"
    />
  );
}

export function CancelRequestForm({ requestId, mine }: { requestId: string; mine: boolean }) {
  return (
    <ButtonForm
      action={cancelAdminRequestAction}
      fields={{ requestId }}
      label={mine ? "Withdraw" : "Decline"}
      pendingLabel="Closing…"
    />
  );
}

export function ResendInviteForm({ inviteId }: { inviteId: string }) {
  return (
    <ButtonForm
      action={resendAdminInviteAction}
      fields={{ inviteId }}
      label="Resend"
      pendingLabel="Sending…"
    />
  );
}

export function CancelInviteForm({ inviteId }: { inviteId: string }) {
  return (
    <ButtonForm
      action={cancelAdminInviteAction}
      fields={{ inviteId }}
      label="Cancel invite"
      pendingLabel="Cancelling…"
    />
  );
}
