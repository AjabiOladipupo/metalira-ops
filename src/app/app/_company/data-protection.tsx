"use client";

import { useActionState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Status } from "@/components/status";
import { formatDateTime } from "@/lib/dates";
import { keepForm } from "@/lib/keep-form";
import type { DpaState } from "@/lib/legal/documents";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import { acceptDpaAction } from "@/server/legal/dpa-actions";

export interface DataProtectionProps {
  state: DpaState;
  version: string;
  /** The page shows the Draft badge (the lawyer's approval is off, or the version is a 0.x). */
  draft: boolean;
  canAccept: boolean;
  acceptances: { version: string; acceptedAt: string; byYou: boolean }[];
  dpaHref: string;
  noticeHref: string;
}

function AcceptForm({ version }: { version: string }) {
  const [state, action] = useActionState<CompanyFormState, FormData>(acceptDpaAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm" data-testid="dpa-accepted-now">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-3"
      noValidate
      data-testid="dpa-accept-form"
    >
      <input type="hidden" name="version" value={version} />
      <label className="flex min-h-11 items-start gap-3 text-[15px]">
        <input
          type="checkbox"
          name="accept"
          value="yes"
          required
          className="mt-1 size-5 shrink-0 accent-[var(--fg)]"
        />
        <span>
          I have read the Data Processing Agreement, version {version}, and accept it on behalf of
          the company.
        </span>
      </label>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
      <div>
        <SubmitButton pendingLabel="Saving…">Accept the agreement</SubmitButton>
      </div>
    </form>
  );
}

/**
 * Settings > Company details > Data protection (slice 9.3): the customer DPA, its version and status, the
 * company's acceptances, and (owners, once the lawyer's approval is on) the accept form. While the
 * approval is off nothing can be accepted and nothing blocks.
 */
export function DataProtection({
  state,
  version,
  draft,
  canAccept,
  acceptances,
  dpaHref,
  noticeHref,
}: DataProtectionProps) {
  const latest = acceptances[0];
  return (
    <div className="flex flex-col gap-4" data-testid="data-protection" data-state={state}>
      <div className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-4">
        <span className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="text-base font-semibold">Data Processing Agreement</span>
          <span className="text-sm text-fg-muted">Version {version}</span>
        </span>
        {draft ? (
          <Status tone="pending" className="whitespace-nowrap">
            Draft
          </Status>
        ) : null}
        <a href={dpaHref} target="_blank" rel="noopener" className="text-sm text-signal">
          Read it
        </a>
      </div>

      {state === "finalising" ? (
        <p className="m-0 text-sm" data-testid="dpa-finalising">
          The DPA is being finalised; you&apos;ll be asked to accept it.
        </p>
      ) : state === "accepted" && latest ? (
        <p className="m-0 text-sm" data-testid="dpa-accepted">
          Accepted for the company{latest.byYou ? " by you" : " by an owner"} on{" "}
          {formatDateTime(latest.acceptedAt)} (version {latest.version}).
        </p>
      ) : canAccept ? (
        <AcceptForm version={version} />
      ) : (
        <p className="m-0 text-sm" data-testid="dpa-owner-accepts">
          An owner accepts the agreement for the company.
        </p>
      )}

      {acceptances.length > 1 ? (
        <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm text-fg-muted">
          {acceptances.slice(1).map((a) => (
            <li key={`${a.version}-${a.acceptedAt}`}>
              Version {a.version} accepted {formatDateTime(a.acceptedAt)}
            </li>
          ))}
        </ul>
      ) : null}

      <p className="m-0 text-sm text-fg-muted">
        Your workers see the{" "}
        <a href={noticeHref} target="_blank" rel="noopener" className="text-signal">
          Worker Privacy Notice
        </a>{" "}
        from the worker app. Your company is the controller of their data; Metalira processes it for
        you.
      </p>
    </div>
  );
}
