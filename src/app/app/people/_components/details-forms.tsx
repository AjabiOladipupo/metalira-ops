"use client";

import { InWords } from "@/components/words";
import { useSay } from "@/components/words";
import { useActionState, useState, useTransition } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { NameCheckStatus, TestLookupBadge } from "@/components/name-check";
import { Button } from "@/components/ui/button";
import { NEAR_REASON_MIN } from "@/lib/bank-name-match";
import { keepForm } from "@/lib/keep-form";
import {
  BANK_DISCARD_SENTENCE,
  BANK_STEP_WARNING,
  DETAIL_SECTIONS,
  DETAIL_SECTION_HINTS,
  DETAIL_SECTION_LABELS,
  type DetailSection,
} from "@/lib/worker-details";
import type { BankLookupView } from "@/server/billing/bank-lookup";
import {
  applyDetailsAction,
  askForDetailsAction,
  cancelDetailLinkAction,
  checkDetailsBankAction,
} from "@/server/people/detail-links-actions";
import type { DetailLinkActionState } from "@/server/people/detail-links-state";

function Outcome({ state }: { state: DetailLinkActionState }) {
  if (!state) return null;
  if (!state.ok) return <FormAlert message={state.formError ?? "That was not saved."} />;
  return (
    <p role="status" className="m-0 text-sm text-fg-muted">
      {state.message}
    </p>
  );
}

/**
 * The link, shown once to the person who asked for it, to paste into their own message. It is not
 * stored and can't be shown again; Metalira sends no SMS or WhatsApp.
 */
function ShareLink({ link, id }: { link: string; id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <label className="text-[13px] font-medium" htmlFor={id}>
        Link for them
      </label>
      <div className="flex flex-wrap gap-2">
        <input
          id={id}
          readOnly
          value={link}
          data-testid="details-link"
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
          {copied ? "Copied" : "Copy the link"}
        </Button>
      </div>
      <p className="m-0 text-xs text-fg-muted">
        Paste it into your own message to them. Anyone with this link also has to type the phone
        number or staff ID your company holds for them, and you review what they send before
        anything changes.
      </p>
    </div>
  );
}

function SendButton({
  value,
  children,
  pending,
  primary,
  disabled,
}: {
  value: "email" | "copy";
  children: React.ReactNode;
  pending: string;
  primary?: boolean;
  disabled?: boolean;
}) {
  const status = useFormStatus();
  return (
    <Button
      type="submit"
      name="delivery"
      value={value}
      variant={primary ? "default" : "outline"}
      className="h-11 rounded-lg px-4 text-sm"
      disabled={status.pending || disabled}
    >
      {status.pending ? pending : children}
    </Button>
  );
}

/**
 * Asks one employee for some sections of their details. The sections that are missing start
 * ticked, so "Ask for missing details" is one press. "Email the link" needs an address on file;
 * "Copy a link" works for everyone and shows the link once.
 */
export function AskDetailsForm({
  workerId,
  hasEmail,
  ticked,
  asking,
  bankStepOk,
  idPrefix,
}: {
  workerId: string;
  hasEmail: boolean;
  /** The sections to start ticked: what is missing. */
  ticked: readonly DetailSection[];
  /** A link is already out: a new one replaces it. */
  asking?: boolean;
  /**
   * Three different people can ask, apply and approve a bank account (review L1). False: the
   * Bank section is unticked and disabled, with a warning. Null: not known (the read failed), no
   * warning; the database still refuses what can't be done.
   */
  bankStepOk?: boolean | null;
  /** Keeps ids unique when several forms share a page. */
  idPrefix: string;
}) {
  const [state, action] = useActionState(askForDetailsAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="Ask for details"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="workerId" value={workerId} />
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium">What to ask for</legend>
        {DETAIL_SECTIONS.map((section) => {
          const blocked = section === "bank" && bankStepOk === false;
          return (
            <label key={section} className="flex items-start gap-2.5 text-sm">
              <input
                type="checkbox"
                name="sections"
                value={section}
                defaultChecked={!blocked && ticked.includes(section)}
                disabled={blocked}
                aria-describedby={blocked ? `${idPrefix}-bank-warning` : undefined}
                className="mt-0.5 size-[18px] shrink-0 accent-foreground"
              />
              <span className="flex flex-col gap-0.5">
                {DETAIL_SECTION_LABELS[section]}
                <span className="text-xs text-fg-muted">{DETAIL_SECTION_HINTS[section]}</span>
                {blocked ? (
                  <span
                    id={`${idPrefix}-bank-warning`}
                    className="text-xs font-medium"
                    data-testid="details-bank-step-warning"
                  >
                    {BANK_STEP_WARNING}
                  </span>
                ) : null}
              </span>
            </label>
          );
        })}
      </fieldset>
      <p className="m-0 text-xs text-fg-muted" data-testid="details-bank-discard-note">
        <InWords text={BANK_DISCARD_SENTENCE} />
      </p>
      <div className="flex flex-wrap items-center gap-2">
        <SendButton value="email" pending="Sending…" primary disabled={!hasEmail}>
          {asking ? "Email a new link" : "Email the link"}
        </SendButton>
        <SendButton value="copy" pending="Making…">
          {asking ? "Copy a new link" : "Copy a link"}
        </SendButton>
      </div>
      {!hasEmail ? (
        <p className="m-0 text-xs text-fg-muted">
          There is no email address on file, so copy the link and send it yourself.
        </p>
      ) : null}
      {asking ? (
        <p className="m-0 text-xs text-fg-muted">The link already out stops working.</p>
      ) : null}
      <Outcome state={state} />
      {state?.ok && state.link ? <ShareLink link={state.link} id={`${idPrefix}-link`} /> : null}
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

/** Cancel a link: it stops working and anything sent is cleared. */
export function CancelLinkForm({ linkId, workerId }: { linkId: string; workerId: string }) {
  const [state, action] = useActionState(cancelDetailLinkAction, null);
  return (
    <div className="flex flex-col gap-1">
      <form action={action} onReset={keepForm(state)}>
        <input type="hidden" name="linkId" value={linkId} />
        <input type="hidden" name="workerId" value={workerId} />
        <RowButton pending="Cancelling…">Cancel the link</RowButton>
      </form>
      <Outcome state={state} />
    </div>
  );
}

/**
 * The bank section's check (review M2): "Check the account name" asks the bank, as the person
 * reviewing, and shows the bank's name beside the employee's. A match, or a close match with a
 * reason, unlocks "Apply details"; a different name never does. The number is never shown here.
 */
function BankCheck({
  linkId,
  workerName,
  typedName,
  onChange,
  reason,
  setReason,
}: {
  linkId: string;
  workerName: string;
  typedName: string | null;
  onChange: (result: Extract<BankLookupView, { ok: true }> | null) => void;
  reason: string;
  setReason: (value: string) => void;
}) {
  const say = useSay();
  const [view, setView] = useState<BankLookupView | null>(null);
  const [pending, startTransition] = useTransition();
  const done = view?.ok ? view : null;

  function check() {
    startTransition(async () => {
      let result: BankLookupView;
      try {
        result = await checkDetailsBankAction(linkId);
      } catch {
        result = { ok: false, message: "The account couldn't be checked. Try again in a minute." };
      }
      setView(result);
      onChange(result.ok ? result : null);
    });
  }

  return (
    <div className="flex flex-col gap-3" data-testid="details-bank-check">
      <div className="flex flex-wrap items-center gap-3">
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg px-4 text-sm"
          disabled={pending}
          onClick={check}
        >
          {pending ? "Checking…" : done ? "Check again" : "Check the account name"}
        </Button>
        <span className="text-sm text-fg-muted">
          The bank&apos;s name for the account must match {workerName}.
        </span>
      </div>
      {view && !view.ok ? (
        <p className="m-0 text-sm font-medium" role="alert" data-testid="details-bank-error">
          {view.message}
        </p>
      ) : null}
      {done ? (
        <div
          className="flex flex-col gap-2 rounded-lg border border-line bg-background px-3 py-3"
          data-testid="details-bank-result"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="type-label text-fg-muted">Account name from the bank</span>
            {done.test ? <TestLookupBadge /> : null}
          </div>
          <p className="m-0 text-[15px] font-semibold break-words">{done.accountName}</p>
          <p className="m-0 text-sm break-words text-fg-muted">
            {say("{Employee}: ")}
            {workerName}
            {typedName ? `. They typed ${typedName}.` : ""}
          </p>
          <NameCheckStatus status={done.result} />
          {done.blocked ? (
            <p className="m-0 text-sm" role="alert">
              {done.blocked}
            </p>
          ) : null}
          {done.result === "no_match" ? (
            <p className="m-0 text-sm" role="alert">
              This account belongs to someone else, so it can&apos;t be applied. Apply the rest
              without the bank account, or cancel the link and ask again.
            </p>
          ) : null}
        </div>
      ) : null}
      {done?.result === "near" ? (
        <div className="flex flex-col gap-1.5">
          <label htmlFor={`${linkId}-reason`} className="text-[13px] font-medium">
            Why is this the right account?
          </label>
          <input
            data-kept
            id={`${linkId}-reason`}
            name="nameCheckReason"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            maxLength={500}
            className="h-11 w-full rounded-lg border border-line bg-background px-3 text-[15px]"
          />
          <p className="m-0 text-xs text-fg-muted">
            The names are close but not the same. At least {NEAR_REASON_MIN} characters; the
            approver sees it.
          </p>
        </div>
      ) : null}
    </div>
  );
}

/**
 * Applies what the person sent: the employee's record changes, and a bank account waits for a
 * second person. Mounted for an applied link too (`closed`), so the outcome sentence survives the
 * refresh after applying; a closed link with nothing to say shows nothing.
 *
 * A bank account needs two things first (security review of PR #257): the account name checked
 * with the bank, and someone other than the person who asked for the details applying it. The
 * person who asked for them can apply everything else ("Apply without the bank account"), and so
 * can anyone when the bank can't be checked.
 */
export function ApplyDetailsForm({
  linkId,
  hasBank,
  closed,
  askedByYou,
  workerName,
  typedName,
}: {
  linkId: string;
  hasBank: boolean;
  closed: boolean;
  /** You asked for these details: the database refuses you the bank account (MLWDA). */
  askedByYou: boolean;
  workerName: string;
  /** The account name the employee typed. */
  typedName: string | null;
}) {
  const [state, action] = useActionState(applyDetailsAction, null);
  const [checked, setChecked] = useState<Extract<BankLookupView, { ok: true }> | null>(null);
  const [reason, setReason] = useState("");
  if (closed && !state) return null;
  const usable =
    checked !== null &&
    checked.lookupId !== "" &&
    (checked.result === "match" ||
      (checked.result === "near" && reason.trim().length >= NEAR_REASON_MIN));
  const needsCheck = hasBank && !askedByYou;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-3 rounded-xl bg-surface p-4 sm:p-5"
    >
      <input type="hidden" name="linkId" value={linkId} />
      <input type="hidden" name="bankLookupId" value={usable ? (checked?.lookupId ?? "") : ""} />
      {closed ? null : (
        <>
          <h2 className="m-0 type-h3">Apply these details</h2>
          <p className="m-0 text-sm text-fg-muted">
            This puts what they sent on their record, replacing what is on file for those fields.
            {hasBank
              ? " Their bank account does not take effect yet: a second person approves it in People, Approvals, and it waits 72 hours."
              : ""}
          </p>
          {hasBank && askedByYou ? (
            <p className="m-0 text-sm font-medium" data-testid="details-asked-by-you">
              You asked for these details, so someone else applies the bank account and a third
              person approves it. You can apply the rest now, without the bank account.
            </p>
          ) : null}
          {hasBank ? (
            <p className="m-0 text-sm text-fg-muted" data-testid="details-bank-discard">
              <InWords text={BANK_DISCARD_SENTENCE} /> Choosing &quot;Apply without the bank
              account&quot; discards them now.
            </p>
          ) : null}
          {needsCheck ? (
            <BankCheck
              linkId={linkId}
              workerName={workerName}
              typedName={typedName}
              onChange={setChecked}
              reason={reason}
              setReason={setReason}
            />
          ) : null}
        </>
      )}
      <Outcome state={state} />
      {closed ? null : (
        <div className="flex flex-wrap gap-2">
          {hasBank && askedByYou ? null : <ApplyButton disabled={needsCheck && !usable} />}
          {hasBank ? (
            <ApplyButton
              skipBank
              primary={askedByYou}
              label="Apply without the bank account"
              pending="Applying…"
            />
          ) : null}
        </div>
      )}
    </form>
  );
}

function ApplyButton({
  disabled,
  skipBank,
  primary = true,
  label = "Apply details",
  pending = "Applying…",
}: {
  disabled?: boolean;
  skipBank?: boolean;
  primary?: boolean;
  label?: string;
  pending?: string;
}) {
  const status = useFormStatus();
  return (
    <Button
      type="submit"
      name={skipBank ? "skipBank" : undefined}
      value={skipBank ? "true" : undefined}
      variant={primary ? "default" : "outline"}
      className="h-11 rounded-lg px-5 text-sm"
      disabled={status.pending || disabled}
    >
      {status.pending ? pending : label}
    </Button>
  );
}
