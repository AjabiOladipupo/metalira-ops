"use client";

import { useActionState, useState } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  DETAIL_SECTIONS,
  DETAIL_SECTION_HINTS,
  DETAIL_SECTION_LABELS,
  type DetailSection,
} from "@/lib/worker-details";
import {
  applyDetailsAction,
  askForDetailsAction,
  cancelDetailLinkAction,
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
  idPrefix,
}: {
  workerId: string;
  hasEmail: boolean;
  /** The sections to start ticked: what is missing. */
  ticked: readonly DetailSection[];
  /** A link is already out: a new one replaces it. */
  asking?: boolean;
  /** Keeps ids unique when several forms share a page. */
  idPrefix: string;
}) {
  const [state, action] = useActionState(askForDetailsAction, null);
  return (
    <form action={action} noValidate aria-label="Ask for details" className="flex flex-col gap-3">
      <input type="hidden" name="workerId" value={workerId} />
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium">What to ask for</legend>
        {DETAIL_SECTIONS.map((section) => (
          <label key={section} className="flex items-start gap-2.5 text-sm">
            <input
              type="checkbox"
              name="sections"
              value={section}
              defaultChecked={ticked.includes(section)}
              className="mt-0.5 size-[18px] shrink-0 accent-foreground"
            />
            <span className="flex flex-col gap-0.5">
              {DETAIL_SECTION_LABELS[section]}
              <span className="text-xs text-fg-muted">{DETAIL_SECTION_HINTS[section]}</span>
            </span>
          </label>
        ))}
      </fieldset>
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
      <form action={action}>
        <input type="hidden" name="linkId" value={linkId} />
        <input type="hidden" name="workerId" value={workerId} />
        <RowButton pending="Cancelling…">Cancel the link</RowButton>
      </form>
      <Outcome state={state} />
    </div>
  );
}

/**
 * Applies what the person sent: the employee's record changes, and a bank account waits. Mounted
 * for an applied link too (`closed`), so the outcome sentence survives the refresh after applying;
 * a closed link with nothing to say shows nothing.
 */
export function ApplyDetailsForm({
  linkId,
  hasBank,
  closed,
}: {
  linkId: string;
  hasBank: boolean;
  closed: boolean;
}) {
  const [state, action] = useActionState(applyDetailsAction, null);
  if (closed && !state) return null;
  return (
    <form action={action} className="flex flex-col gap-3 rounded-xl bg-surface p-4 sm:p-5">
      <input type="hidden" name="linkId" value={linkId} />
      {closed ? null : (
        <>
          <h2 className="m-0 type-h3">Apply these details</h2>
          <p className="m-0 text-sm text-fg-muted">
            This puts what they sent on their record, replacing what is on file for those fields.
            {hasBank
              ? " Their bank account does not take effect yet: a second person approves it in People, Approvals, and it waits 72 hours."
              : ""}
          </p>
        </>
      )}
      <Outcome state={state} />
      {closed ? null : (
        <div className="flex flex-wrap gap-2">
          <ApplyButton />
        </div>
      )}
    </form>
  );
}

function ApplyButton() {
  const status = useFormStatus();
  return (
    <Button type="submit" className="h-11 rounded-lg px-5 text-sm" disabled={status.pending}>
      {status.pending ? "Applying…" : "Apply details"}
    </Button>
  );
}
