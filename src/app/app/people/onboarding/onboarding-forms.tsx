"use client";

import { labelInWords } from "@/lib/label-words";
import { useSay } from "@/components/words";
import { useActionState, useState, useSyncExternalStore } from "react";
import { useFormStatus } from "react-dom";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  isManagerOnboardingRole,
  isOnboardingRole,
  ONBOARDING_MANAGER_HINTS,
  ONBOARDING_MANAGER_ROLES,
  ONBOARDING_ROLE_LABELS,
} from "@/lib/self-onboarding";
import {
  cancelOnboardingInviteAction,
  inviteToOnboardAction,
  resendOnboardingInviteAction,
} from "@/server/people/self-onboarding-actions";
import type { OnboardingActionState } from "@/server/people/self-onboarding-state";
import { keepForm, useFormKey } from "@/lib/keep-form";

type Option = { value: string; label: string };

function Outcome({ state }: { state: OnboardingActionState }) {
  if (!state) return null;
  if (!state.ok) return <FormAlert message={state.formError ?? "That was not saved."} />;
  return (
    <p role="status" className="m-0 text-sm text-fg-muted">
      {state.message}
    </p>
  );
}

function ShareLink({ link }: { link: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <label className="text-[13px] font-medium" htmlFor="onboarding-invite-link">
        Invite link
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id="onboarding-invite-link"
          readOnly
          value={link}
          data-testid="onboarding-invite-link"
          onFocus={(e) => e.currentTarget.select()}
          className="h-11 min-w-0 flex-[1_1_240px] rounded-lg border border-line bg-background px-3 font-mono text-[13px]"
        />
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => {
            void navigator.clipboard?.writeText(link).then(() => setCopied(true));
          }}
        >
          {copied ? "Copied" : "Copy link"}
        </Button>
      </div>
    </div>
  );
}

const noopSubscribe = () => () => {};

/** False on the server and while React hydrates, true once the page is interactive. */
function useHydrated(): boolean {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  );
}

function Choice({
  name,
  value,
  label,
  hint,
  checked,
  onChoose,
}: {
  name: string;
  value: string;
  label: string;
  hint: string;
  checked: boolean;
  onChoose: () => void;
}) {
  return (
    <label className="flex min-h-11 cursor-pointer items-start gap-3 rounded-lg border border-line bg-background p-3 has-checked:border-foreground has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-signal">
      <input
        data-kept
        type="radio"
        name={name}
        value={value}
        defaultChecked={checked}
        onChange={onChoose}
        className="mt-0.5 size-4 shrink-0 accent-signal"
      />
      <span className="flex min-w-0 flex-col">
        <span className="text-[15px] font-medium">{label}</span>
        <span className="text-xs text-fg-muted">{hint}</span>
      </span>
    </label>
  );
}

type InviteValues = Partial<Record<string, string>>;

const CHOICES = "grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] gap-3";

/**
 * "Manager app or phone app?", then the manager role, or the job title typed for the phone app
 * (slice 12.2). Nothing is chosen to start with; HR invites to the phone app only.
 */
function WhoFields({
  values,
  errors,
  canInviteManagers,
}: {
  values: InviteValues;
  errors: Partial<Record<string, string>>;
  canInviteManagers: boolean;
}) {
  const say = useSay();
  const [app, setApp] = useState(canInviteManagers ? (values.app ?? "") : "phone");
  const [kind, setKind] = useState(values.role === "supervisor" ? "supervisor" : "staff");
  const [managerRole, setManagerRole] = useState<string>(
    isOnboardingRole(values.role) && isManagerOnboardingRole(values.role) ? values.role : "",
  );
  const hint =
    isOnboardingRole(managerRole) && isManagerOnboardingRole(managerRole)
      ? labelInWords(ONBOARDING_MANAGER_HINTS[managerRole], say)
      : "The role decides what they can see and do.";
  const appError = app === "" ? errors.role : undefined;
  return (
    <>
      {canInviteManagers ? (
        <fieldset
          className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0"
          aria-describedby={appError ? "invite-app-error" : undefined}
        >
          <legend className="mb-2 p-0 text-[13px] font-medium">Manager app or phone app?</legend>
          <div className={CHOICES}>
            <Choice
              name="app"
              value="phone"
              label="Phone app"
              hint="Clocks in, sees shifts, leave and payslips."
              checked={app === "phone"}
              onChoose={() => setApp("phone")}
            />
            <Choice
              name="app"
              value="manager"
              label="Manager app"
              hint="HR, Finance, operations or line manager."
              checked={app === "manager"}
              onChoose={() => setApp("manager")}
            />
          </div>
          {appError ? (
            <p id="invite-app-error" className="m-0 text-xs font-medium">
              {appError}
            </p>
          ) : null}
        </fieldset>
      ) : null}

      {app === "phone" ? (
        <fieldset className="m-0 flex min-w-0 flex-col gap-4 border-0 p-0">
          <legend className="mb-2 p-0 text-[13px] font-medium">What will they do?</legend>
          <div className={CHOICES}>
            <Choice
              name="role"
              value="staff"
              label="A job you name"
              hint="Cashier, driver, guard: you type it below."
              checked={kind === "staff"}
              onChoose={() => setKind("staff")}
            />
            <Choice
              name="role"
              value="supervisor"
              label="Crew supervisor"
              hint="Leads a crew. Shown as Supervisor."
              checked={kind === "supervisor"}
              onChoose={() => setKind("supervisor")}
            />
          </div>
          {kind === "staff" ? (
            <Field
              label="Job title"
              name="jobTitle"
              autoComplete="off"
              placeholder="Cashier"
              hint="For example Machine operator or Store keeper. It is in their email and can't change once sent."
              required
              className="max-w-[440px]"
              defaultValue={values.jobTitle ?? ""}
              error={errors.jobTitle}
            />
          ) : null}
        </fieldset>
      ) : null}

      {app === "manager" ? (
        <>
          <SelectField
            label="Role"
            name="role"
            options={ONBOARDING_MANAGER_ROLES.map((r) => ({
              value: r,
              label: ONBOARDING_ROLE_LABELS[r],
            }))}
            placeholder="Choose a role"
            className="max-w-[440px]"
            value={managerRole}
            onChange={(e) => setManagerRole(e.currentTarget.value)}
            hint={hint}
            error={errors.role ? "Choose their role" : undefined}
          />
          <label className="flex items-start gap-2 text-sm">
            <input
              type="checkbox"
              name="onPayroll"
              value="true"
              defaultChecked={values.onPayroll === "true"}
              className="mt-0.5 size-4"
            />
            <span>
              {say("Also paid through payroll (they can add {employee|adj} details too)")}
            </span>
          </label>
        </>
      ) : null}
    </>
  );
}

/** Invite by email with one role or job title. The invitee can never change it. */
export function OnboardInviteForm({
  departments,
  lineManagers,
  emailsLeft,
  emailCap,
  canInviteManagers,
  startWith,
}: {
  departments: Option[];
  lineManagers: Option[];
  emailsLeft: number;
  emailCap: number;
  /** The owner and super admins; HR invites to the phone app only. */
  canInviteManagers: boolean;
  /** Slice 2.2b: who accepted a job offer. */
  startWith?: InviteValues;
}) {
  const [state, action] = useActionState(inviteToOnboardAction, null);
  const hydrated = useHydrated();
  const failed = state && !state.ok ? state : null;
  const values: InviteValues = failed?.values ?? (state?.ok ? {} : (startWith ?? {}));
  const errors = failed?.fieldErrors ?? {};
  const formKey = useFormKey(state, state?.ok ? (state.message ?? "sent") : JSON.stringify(values));
  return (
    <form
      // Empty after an invite goes; after a refusal it stays as it is.
      key={formKey}
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Invite to onboard"
      data-ready={hydrated ? "true" : "false"}
      className="flex flex-col gap-4 rounded-xl bg-surface p-4 sm:p-5"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="m-0 type-h3">Invite to onboard</h2>
        <span className="text-[13px] text-fg-muted" data-testid="emails-left">
          {emailsLeft} of {emailCap} emails left today
        </span>
      </div>
      <p className="m-0 text-sm text-fg-muted">
        They get an email link, fill in their own details and send them to you. The role or job
        title is fixed once sent: to change it, cancel the invite and send a new one. Nothing starts
        until you approve.
      </p>
      <Field
        label="Email"
        name="email"
        type="email"
        inputMode="email"
        autoComplete="off"
        placeholder="musa@example.com"
        required
        className="max-w-[440px]"
        defaultValue={values.email ?? ""}
        error={errors.email}
      />
      <WhoFields values={values} errors={errors} canInviteManagers={canInviteManagers} />
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <SelectField
          label="Department (optional)"
          name="departmentId"
          options={departments}
          placeholder="None"
          defaultValue={values.departmentId ?? ""}
          error={errors.departmentId}
        />
        <SelectField
          label="Line manager (optional)"
          name="lineManager"
          options={lineManagers}
          placeholder="None"
          defaultValue={values.lineManager ?? ""}
          error={errors.lineManagerWorkerId}
        />
      </div>
      <FormAlert message={failed?.formError} />
      {emailsLeft === 0 ? (
        <p className="m-0 text-sm font-medium">
          Today&apos;s email limit is reached. An invite made now is saved but not emailed until you
          resend it tomorrow.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <SubmitButton pendingLabel="Sending…" className="w-auto px-5">
          Send invite
        </SubmitButton>
        {state?.ok ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            {state.message}
          </p>
        ) : null}
      </div>
      {state?.ok && state.link ? <ShareLink link={state.link} /> : null}
    </form>
  );
}

function RowButton({ children, pending }: { children: React.ReactNode; pending: string }) {
  const status = useFormStatus();
  return (
    <Button
      type="submit"
      variant="outline"
      className="h-9 rounded-lg px-3 text-sm"
      disabled={status.pending}
    >
      {status.pending ? pending : children}
    </Button>
  );
}

/** Resend and Cancel on one invite. */
export function InviteRowActions({
  inviteId,
  canResend,
  canCancel,
}: {
  inviteId: string;
  canResend: boolean;
  canCancel: boolean;
}) {
  const [resent, resend] = useActionState(resendOnboardingInviteAction, null);
  const [cancelled, cancel] = useActionState(cancelOnboardingInviteAction, null);
  if (!canResend && !canCancel && !resent && !cancelled) return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex flex-wrap gap-2">
        {canResend ? (
          <form action={resend} onReset={keepForm(resent)}>
            <input type="hidden" name="inviteId" value={inviteId} />
            <RowButton pending="Sending…">Resend</RowButton>
          </form>
        ) : null}
        {canCancel ? (
          <form action={cancel} onReset={keepForm(cancelled)}>
            <input type="hidden" name="inviteId" value={inviteId} />
            <RowButton pending="Cancelling…">Cancel</RowButton>
          </form>
        ) : null}
      </div>
      <Outcome state={resent} />
      {resent?.ok && resent.link ? <ShareLink link={resent.link} /> : null}
      <Outcome state={cancelled} />
    </div>
  );
}
