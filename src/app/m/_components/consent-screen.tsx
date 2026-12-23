"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { CONSENT_NOTICES, type ConsentKind } from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { acceptConsentAction, withdrawConsentAction } from "@/server/workforce/consent-actions";
import {
  agreeMyNoticeAction,
  withdrawMyNoticeAction,
} from "@/server/workforce/my-self-service-actions";
import { keepForm } from "@/lib/keep-form";

/** Slice MC.2: the worker app's actions, or a linked manager's (the notices page under My time). */
type Variant = "worker" | "manager";

const workerCopy = workerMessages.consent;

interface ScreenCopy {
  intro: string;
  declineNote: string;
  agree: string;
  agreePending: string;
  withdraw: string;
  withdrawPending: string;
  agreedOn: (date: string) => string;
  notAgreed: string;
  withdrawnOn: (date: string) => string;
}

/**
 * Slice MC.2 (security review L4, CLAUDE.md rule 9): the manager notices page words these as
 * notices read, never as consent given: location and selfie rest on a lawful basis, not on a
 * choice. Since slice 9.3 the worker app's screen uses notice wording too (workerMessages.consent).
 */
const MANAGER_COPY: ScreenCopy = {
  intro:
    "Clocking in from My time records your location and takes a selfie. Read each notice before your first clock-in.",
  declineNote:
    "If you withdraw your reading, you can't clock in from My time until you read the notice again. Another manager can still correct your day.",
  agree: "I have read this",
  agreePending: "Saving…",
  withdraw: "Withdraw my reading",
  withdrawPending: "Withdrawing…",
  agreedOn: (date: string) => `You read this on ${date}`,
  notAgreed: "Not read yet",
  withdrawnOn: (date: string) => `You withdrew your reading on ${date}`,
};

const copyFor = (variant: Variant): ScreenCopy =>
  variant === "manager" ? MANAGER_COPY : workerCopy;

/** One notice's state, as the page read it ("14 Nov 2026" dates already formatted). */
export interface ConsentCardState {
  kind: ConsentKind;
  /** The day the open consent was given, or null when there is none. */
  agreedOn: string | null;
  /** The day the last consent was withdrawn, when the latest one is withdrawn. */
  withdrawnOn: string | null;
}

function PendingButton({
  children,
  pending: pendingLabel,
  variant,
}: {
  children: string;
  pending: string;
  variant: "default" | "outline";
}) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      variant={variant}
      disabled={pending}
      aria-disabled={pending}
      className="h-[52px] w-full rounded-xl text-base"
    >
      {pending ? pendingLabel : children}
    </Button>
  );
}

function ConsentCard({ state, variant }: { state: ConsentCardState; variant: Variant }) {
  const notice = CONSENT_NOTICES[state.kind];
  const agreed = state.agreedOn !== null;
  const [result, action] = useActionState(
    variant === "manager"
      ? agreed
        ? withdrawMyNoticeAction
        : agreeMyNoticeAction
      : agreed
        ? withdrawConsentAction
        : acceptConsentAction,
    null,
  );
  const headingId = `consent-${state.kind}`;
  const copy = copyFor(variant);

  return (
    <section
      aria-labelledby={headingId}
      data-testid={`consent-${state.kind}`}
      data-agreed={agreed ? "yes" : "no"}
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-4"
    >
      <div className="flex items-start justify-between gap-3">
        <h2 id={headingId} className="m-0 font-display text-lg font-bold">
          {notice.title}
        </h2>
        {agreed ? (
          <Status tone="done" className="whitespace-normal">
            {copy.agreedOn(state.agreedOn!)}
          </Status>
        ) : (
          <Status tone="pending" className="whitespace-normal">
            {state.withdrawnOn ? copy.withdrawnOn(state.withdrawnOn) : copy.notAgreed}
          </Status>
        )}
      </div>
      {notice.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-[15px]">
          {paragraph}
        </p>
      ))}
      <form action={action} onReset={keepForm(result)} className="flex flex-col gap-2 pt-1">
        <input type="hidden" name="kind" value={state.kind} />
        {agreed ? (
          <PendingButton variant="outline" pending={copy.withdrawPending}>
            {copy.withdraw}
          </PendingButton>
        ) : (
          <>
            {variant === "manager" ? null : (
              <p className="m-0 text-sm text-fg-muted">{notice.agree}.</p>
            )}
            <PendingButton variant="default" pending={copy.agreePending}>
              {copy.agree}
            </PendingButton>
          </>
        )}
        <p role="status" className="m-0 min-h-5 text-sm text-fg-muted">
          {result?.message ?? null}
        </p>
      </form>
    </section>
  );
}

/**
 * The location and selfie notices with "I have read this" or "Withdraw my reading" (slice 3.1;
 * notice wording since slice 9.3). Shown from Me -> Location and selfie, and by slice 3.5 before a
 * worker's first clock-in. Not reading one is a real option: the supervisor clocks the worker in
 * instead (owner decision, 20 Nov 2026).
 */
export function ConsentScreen({
  consents,
  variant = "worker",
}: {
  consents: readonly ConsentCardState[];
  variant?: Variant;
}) {
  const copy = copyFor(variant);
  return (
    <div className="flex flex-col gap-4">
      <p className="m-0 text-[15px]">{copy.intro}</p>
      {consents.map((state) => (
        // A new key when the state flips, so the form's last message resets.
        <ConsentCard
          key={`${state.kind}-${state.agreedOn ?? "no"}`}
          state={state}
          variant={variant}
        />
      ))}
      <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]" data-testid="consent-decline">
        {copy.declineNote}
      </p>
    </div>
  );
}
