"use client";

import { useActionState, useState } from "react";

import { Field, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  COMPANY_LABELS,
  COMPANY_LABEL_NAMES,
  PLATFORM_MODULES,
  companyTurnsOn,
  type PlatformModule,
} from "@/lib/admin/modules";
import { PLAN_NAMES } from "@/lib/admin/labels";
import { keepForm } from "@/lib/keep-form";
import { PLAN_CODES } from "@/lib/subscriptions/plans";
import { cn } from "@/lib/utils";
import type { AdminActionState } from "@/server/admin/actions";
import { cancelAdminRequestAction } from "@/server/admin/actions";
import {
  addLabelAction,
  addNoteAction,
  banCompanyAction,
  confirmBanAction,
  creditInvoiceAction,
  extendTrialAction,
  liftHoldAction,
  removeLabelAction,
  resendOwnerInviteAction,
  reviewPaymentAction,
  setDiscountAction,
  setModuleAction,
  setPlanAction,
  suspendCompanyAction,
} from "@/server/admin/company-actions";

type Action = (prev: AdminActionState, formData: FormData) => Promise<AdminActionState>;

export function Result({ state }: { state: AdminActionState }) {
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

export function ReasonField({ label = "Reason", hint }: { label?: string; hint?: string }) {
  return (
    <label className="flex flex-col gap-1.5 text-sm font-medium">
      {label}
      <textarea
        name="reason"
        required
        minLength={3}
        maxLength={500}
        rows={2}
        className="min-h-16 rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
      />
      <span className="text-xs font-normal text-fg-muted">
        {hint ?? "Kept in the platform log. No account or ID numbers."}
      </span>
    </label>
  );
}

/**
 * A form for one company action. With `confirm`, the first press asks again in plain words and
 * the second press sends it (the pattern of Settings > App and features > Modules).
 */
export function ActionForm({
  action,
  organisationId,
  submit,
  pending,
  confirm,
  children,
  testId,
}: {
  action: Action;
  organisationId?: string;
  submit: string;
  pending: string;
  confirm?: string;
  children?: React.ReactNode;
  testId?: string;
}) {
  const [state, formAction] = useActionState(action, null);
  const [confirming, setConfirming] = useState(false);
  return (
    <form
      action={formAction}
      onReset={keepForm(state)}
      onSubmit={(event) => {
        if (confirm && !confirming) {
          event.preventDefault();
          setConfirming(true);
        }
      }}
      className="flex flex-col gap-3"
      data-testid={testId}
    >
      {organisationId ? <input type="hidden" name="organisationId" value={organisationId} /> : null}
      {children}
      {confirming ? (
        <div role="alertdialog" className="flex flex-col gap-3 rounded-xl bg-surface p-4">
          <p className="m-0 text-[15px] font-semibold">{confirm}</p>
          <div className="flex flex-wrap gap-3">
            <SubmitButton pendingLabel={pending} className="w-auto px-5">
              {submit}
            </SubmitButton>
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg px-4"
              onClick={() => setConfirming(false)}
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <SubmitButton pendingLabel={pending} className="w-auto self-start px-5">
          {submit}
        </SubmitButton>
      )}
      <Result state={state} />
    </form>
  );
}

export function HiddenButton({
  action,
  fields,
  label,
  pendingLabel,
  variant = "outline",
}: {
  action: Action;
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

// ---------------------------------------------------------------------------------------------
// Suspend and ban
// ---------------------------------------------------------------------------------------------

export function HoldActions({
  organisationId,
  name,
  hold,
}: {
  organisationId: string;
  name: string;
  hold: "suspend" | "ban" | null;
}) {
  if (hold) {
    return (
      <ActionForm
        action={liftHoldAction}
        organisationId={organisationId}
        submit={hold === "ban" ? "Lift the ban" : "Lift the suspension"}
        pending="Lifting…"
        confirm={
          hold === "ban"
            ? `Lift the ban on ${name}? Everyone can sign in again, the data is no longer due for deletion and the owners are emailed.`
            : `Lift the suspension on ${name}? New work starts again and the owners are emailed.`
        }
        testId="admin-lift-hold"
      >
        <ReasonField />
      </ActionForm>
    );
  }
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <ActionForm
        action={suspendCompanyAction}
        organisationId={organisationId}
        submit="Suspend"
        pending="Suspending…"
        confirm={`Suspend ${name}? The account becomes read-only (new payroll runs, invoices, people, rota publishing, client emails and Lira pause). Sign-in still works. The owners are emailed.`}
        testId="admin-suspend"
      >
        <ReasonField label="Why suspend" />
      </ActionForm>
      <ActionForm
        action={banCompanyAction}
        organisationId={organisationId}
        submit="Ban"
        pending="Banning…"
        confirm={`Ban ${name}? Nobody in the company can sign in, workers included; everyone is signed out now. The data is deleted in 12 months unless the ban is lifted. With more than one admin, a second admin must confirm.`}
        testId="admin-ban"
      >
        <ReasonField label="Why ban" />
      </ActionForm>
    </div>
  );
}

export function BanRequestActions({
  requestId,
  mine,
  canConfirm,
}: {
  requestId: string;
  mine: boolean;
  canConfirm: boolean;
}) {
  return (
    <div className="flex flex-wrap items-start gap-2">
      {canConfirm ? (
        <HiddenButton
          action={confirmBanAction}
          fields={{ requestId }}
          label="Confirm the ban"
          pendingLabel="Confirming…"
          variant="default"
        />
      ) : null}
      <HiddenButton
        action={cancelAdminRequestAction}
        fields={{ requestId }}
        label={mine ? "Withdraw" : "Decline"}
        pendingLabel="Closing…"
      />
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Modules
// ---------------------------------------------------------------------------------------------

export function ModuleActions({
  organisationId,
  modules,
  locked,
}: {
  organisationId: string;
  modules: Record<PlatformModule, boolean>;
  locked: readonly string[];
}) {
  const [module, setModule] = useState<PlatformModule>("shifts");
  const on = modules[module];
  const isLocked = locked.includes(module);
  const canAdd = companyTurnsOn(module) ? isLocked : !on || isLocked;
  const canRemove = !(isLocked && !on);
  return (
    <div className="flex flex-col gap-4">
      <ul className="m-0 grid list-none grid-cols-2 gap-2 p-0 text-sm sm:grid-cols-4">
        {PLATFORM_MODULES.map((m) => (
          <li key={m.id} className="rounded-lg border border-line px-3 py-2">
            <span className="font-medium">{m.name}</span>
            <span className="block text-xs text-fg-muted">
              {locked.includes(m.id)
                ? "Removed by Metalira"
                : modules[m.id]
                  ? "On"
                  : companyTurnsOn(m.id)
                    ? "Off (company's switch)"
                    : "Off"}
            </span>
          </li>
        ))}
      </ul>
      <label className="flex max-w-xs flex-col gap-1.5 text-sm font-medium">
        Module
        <select
          data-kept
          value={module}
          onChange={(e) => setModule(e.target.value as PlatformModule)}
          className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
        >
          {PLATFORM_MODULES.map((m) => (
            <option key={m.id} value={m.id}>
              {m.name}
            </option>
          ))}
        </select>
      </label>
      <div className="grid gap-5 lg:grid-cols-2">
        {canAdd ? (
          <ActionForm
            key={`add-${module}`}
            action={setModuleAction}
            organisationId={organisationId}
            submit={`Add ${PLATFORM_MODULES.find((m) => m.id === module)?.name ?? module}`}
            pending="Adding…"
            testId="admin-module-add"
          >
            <input type="hidden" name="module" value={module} />
            <input type="hidden" name="change" value="add" />
            <ReasonField />
          </ActionForm>
        ) : null}
        {canRemove ? (
          <ActionForm
            key={`remove-${module}`}
            action={setModuleAction}
            organisationId={organisationId}
            submit={`Remove ${PLATFORM_MODULES.find((m) => m.id === module)?.name ?? module}`}
            pending="Removing…"
            confirm="Remove it? It turns off for the whole company and the owner can't turn it back on. Nothing is deleted."
            testId="admin-module-remove"
          >
            <input type="hidden" name="module" value={module} />
            <input type="hidden" name="change" value="remove" />
            <ReasonField />
          </ActionForm>
        ) : null}
      </div>
    </div>
  );
}

// ---------------------------------------------------------------------------------------------
// Subscription
// ---------------------------------------------------------------------------------------------

export function ExtendTrialForm({ organisationId }: { organisationId: string }) {
  return (
    <ActionForm
      action={extendTrialAction}
      organisationId={organisationId}
      submit="Extend the trial"
      pending="Extending…"
      testId="admin-extend-trial"
    >
      <Field
        label="Free days"
        name="days"
        type="number"
        min={1}
        max={90}
        defaultValue={14}
        hint="1 to 90 days. Before the company's first paid period only."
        className="max-w-40"
      />
      <ReasonField />
    </ActionForm>
  );
}

export function SetPlanForm({ organisationId }: { organisationId: string }) {
  return (
    <ActionForm
      action={setPlanAction}
      organisationId={organisationId}
      submit="Set the next plan"
      pending="Saving…"
      testId="admin-set-plan"
    >
      <div className="grid gap-3 sm:grid-cols-3">
        <SelectField
          label="Plan"
          name="plan"
          options={PLAN_CODES.map((p) => ({ value: p, label: PLAN_NAMES[p] ?? p }))}
        />
        <SelectField
          label="Billing"
          name="cycle"
          options={[
            { value: "monthly", label: "Monthly" },
            { value: "annual", label: "Annual" },
          ]}
        />
        <Field
          label="Committed workers"
          name="committedWorkers"
          type="number"
          min={0}
          hint="Annual plans with workers only."
        />
      </div>
      <ReasonField hint="Applies from the next invoice, or when the trial ends. Posted invoices never change." />
    </ActionForm>
  );
}

export function DiscountForm({ organisationId }: { organisationId: string }) {
  return (
    <ActionForm
      action={setDiscountAction}
      organisationId={organisationId}
      submit="Save the discount"
      pending="Saving…"
      testId="admin-discount"
    >
      <Field
        label="Discount, %"
        name="percent"
        inputMode="decimal"
        hint="0 to 100, at most 2 decimal places. 0 removes it. From the next invoice."
        className="max-w-40"
      />
      <ReasonField
        label="Reason, shown to the customer"
        hint="The company's owners and Finance see it with their subscription. Up to 200 characters, no account numbers."
      />
    </ActionForm>
  );
}

export function CreditNoteForm({
  organisationId,
  invoices,
}: {
  organisationId: string;
  invoices: readonly { number: string; label: string }[];
}) {
  if (invoices.length === 0) {
    return <p className="m-0 text-sm text-fg-muted">No invoice to credit.</p>;
  }
  return (
    <ActionForm
      action={creditInvoiceAction}
      organisationId={organisationId}
      submit="Issue a credit note"
      pending="Issuing…"
      confirm="Issue a credit note for the whole invoice, VAT included? It can't be undone. A paid invoice's money is refunded by hand, outside the app."
      testId="admin-credit-note"
    >
      <SelectField
        label="Invoice"
        name="invoiceNumber"
        options={invoices.map((i) => ({ value: i.number, label: i.label }))}
      />
      <ReasonField
        label="Reason, shown to the customer"
        hint="Printed on the credit note the company's owners and Finance read. Up to 300 characters, no account numbers."
      />
    </ActionForm>
  );
}

export function ReviewPaymentForm({ paymentId }: { paymentId: string }) {
  return (
    <ActionForm
      action={reviewPaymentAction}
      submit="Mark as reviewed"
      pending="Saving…"
      testId="admin-review-payment"
    >
      <input type="hidden" name="paymentId" value={paymentId} />
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Note
        <textarea
          name="note"
          required
          minLength={3}
          maxLength={500}
          rows={2}
          className="min-h-16 rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
        />
        <span className="text-xs font-normal text-fg-muted">
          What was done, for example &quot;refunded by bank transfer on 14 Dec&quot;. No money moves
          here.
        </span>
      </label>
    </ActionForm>
  );
}

export function OwnerInviteForm({ organisationId }: { organisationId: string }) {
  return (
    <HiddenButton
      action={resendOwnerInviteAction}
      fields={{ organisationId }}
      label="Send the owner invite again"
      pendingLabel="Sending…"
    />
  );
}

// ---------------------------------------------------------------------------------------------
// Labels and notes
// ---------------------------------------------------------------------------------------------

export function LabelActions({
  organisationId,
  labels,
  kinds = COMPANY_LABELS,
}: {
  organisationId: string;
  labels: readonly { id: string; name: string; kind: string }[];
  /** The labels this admin may add and remove (the test label: owner and billing admins). */
  kinds?: readonly (typeof COMPANY_LABELS)[number][];
}) {
  const [kind, setKind] = useState<string>(kinds[0] ?? "pilot");
  return (
    <div className="flex flex-col gap-4">
      {labels.length > 0 ? (
        <ul className="m-0 flex list-none flex-wrap gap-2 p-0">
          {labels.map((l) => (
            <li
              key={l.id}
              className="flex items-center gap-2 rounded-lg border border-line px-3 py-1"
            >
              <span className="text-sm">{l.name}</span>
              {(kinds as readonly string[]).includes(l.kind) ? (
                <HiddenButton
                  action={removeLabelAction}
                  fields={{ organisationId, labelId: l.id }}
                  label="Remove"
                  pendingLabel="…"
                />
              ) : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="m-0 text-sm text-fg-muted">No labels.</p>
      )}
      <ActionForm
        action={addLabelAction}
        organisationId={organisationId}
        submit="Add label"
        pending="Adding…"
        testId="admin-add-label"
      >
        <div className="grid gap-3 sm:grid-cols-2">
          <label className="flex flex-col gap-1.5 text-sm font-medium">
            Label
            <select
              data-kept
              name="kind"
              value={kind}
              onChange={(e) => setKind(e.target.value)}
              className="h-11 rounded-lg border border-line bg-background px-3 text-[15px]"
            >
              {kinds.map((k) => (
                <option key={k} value={k}>
                  {COMPANY_LABEL_NAMES[k]}
                </option>
              ))}
            </select>
          </label>
          {kind === "custom" ? <Field label="Custom label" name="text" maxLength={40} /> : null}
        </div>
        {kind === "test" ? (
          <p className="m-0 text-xs text-fg-muted">
            A test account is left out of the overview&apos;s figures and revenue.
          </p>
        ) : null}
      </ActionForm>
    </div>
  );
}

export function NoteForm({ organisationId }: { organisationId: string }) {
  return (
    <ActionForm
      action={addNoteAction}
      organisationId={organisationId}
      submit="Add note"
      pending="Saving…"
      testId="admin-add-note"
    >
      <label className="flex flex-col gap-1.5 text-sm font-medium">
        Note
        <textarea
          name="body"
          required
          maxLength={2000}
          rows={3}
          className="min-h-20 rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
        />
        <span className="text-xs font-normal text-fg-muted">
          Admins only, never shown to the company. Notes can&apos;t be edited. No account or ID
          numbers.
        </span>
      </label>
    </ActionForm>
  );
}
