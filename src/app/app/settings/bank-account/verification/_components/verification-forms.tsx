"use client";

import { useRouter } from "next/navigation";
import { useActionState, useState, useTransition } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { CodeAgainField } from "@/app/_two-step/code-again-field";
import { Button } from "@/components/ui/button";
import {
  BUSINESS_TYPES,
  BUSINESS_TYPE_LABEL,
  DOCUMENT_KINDS_FOR,
  DOCUMENT_KIND_LABEL,
  MAX_VERIFICATION_FILES,
  REQUIRED_KIND,
  type BusinessType,
  type DocumentKind,
} from "@/lib/bank-verification";
import { DOCUMENT_ACCEPT, DOCUMENT_TYPE_HINT, checkChosenFile } from "@/lib/contract-documents";
import { keepForm } from "@/lib/keep-form";
import { createBrowserSupabase } from "@/lib/supabase/client";
import {
  confirmSoloVerificationAction,
  decideVerificationAction,
  openVerificationFileAction,
  startVerificationUploadAction,
  submitVerificationAction,
  withdrawVerificationAction,
} from "@/server/billing/bank-verification-actions";

const BUCKET = "bank-verification";

interface Chosen {
  key: number;
  file: File;
  kind: DocumentKind;
}

/**
 * "Send documents" (slice 9.5): each document goes straight to the private bucket at the path the
 * server gave; on Send the server checks each file's bytes, looks the account name up with the
 * bank and compares the names, then records everything at once. No document number is asked for.
 */
export function VerificationSubmitForm({
  accounts,
}: {
  accounts: readonly { id: string; label: string }[];
}) {
  const router = useRouter();
  const [, startTransition] = useTransition();
  const [type, setType] = useState<BusinessType>("registered");
  const [files, setFiles] = useState<Chosen[]>([]);
  const [phase, setPhase] = useState<"idle" | "uploading" | "checking">("idle");
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const busy = phase !== "idle";
  const kinds = DOCUMENT_KINDS_FOR[type];

  function add(list: FileList | null) {
    if (!list) return;
    const next = [...files];
    for (const file of Array.from(list)) {
      if (next.length >= MAX_VERIFICATION_FILES) break;
      const chosen = checkChosenFile(file);
      if (!chosen.ok) {
        setError({ message: `${file.name}: ${chosen.message}`, field: "files" });
        continue;
      }
      next.push({
        key: Date.now() + next.length,
        file,
        kind: next.some((f) => f.kind === REQUIRED_KIND[type]) ? "other" : REQUIRED_KIND[type],
      });
    }
    setFiles(next);
  }

  async function submit(form: HTMLFormElement) {
    setError(null);
    setDone(null);
    const data = new FormData(form);
    if (files.length === 0) {
      setError({ message: "Add the documents.", field: "files" });
      return;
    }
    setPhase("uploading");
    const uploaded: { fileId: string; fileExt: string; fileName: string; kind: DocumentKind }[] =
      [];
    for (const chosen of files) {
      const started = await startVerificationUploadAction({
        fileName: chosen.file.name,
        size: chosen.file.size,
      });
      if (!started.ok) {
        setPhase("idle");
        setError({ message: started.message, field: "files" });
        return;
      }
      const { error: uploadError } = await createBrowserSupabase()
        .storage.from(BUCKET)
        .uploadToSignedUrl(started.path, started.token, chosen.file, {
          contentType: started.contentType,
        });
      if (uploadError) {
        setPhase("idle");
        setError({
          message: "The upload didn't finish. Check your connection and try again.",
          field: "files",
        });
        return;
      }
      uploaded.push({
        fileId: started.fileId,
        fileExt: started.fileExt,
        fileName: chosen.file.name,
        kind: chosen.kind,
      });
    }
    setPhase("checking");
    const saved = await submitVerificationAction({
      accountId: String(data.get("accountId") ?? ""),
      businessType: type,
      documentName: String(data.get("documentName") ?? ""),
      note: String(data.get("note") ?? ""),
      files: uploaded,
    });
    setPhase("idle");
    if (!saved.ok) {
      const field = Object.keys(saved.fieldErrors ?? {})[0];
      setError({ message: saved.message, field });
      return;
    }
    setFiles([]);
    setDone(saved.message);
    startTransition(() => router.refresh());
  }

  if (done) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="verification-sent">
        {done}
      </p>
    );
  }

  return (
    <form
      aria-label="Send documents"
      data-testid="verification-submit"
      className="flex min-w-0 flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        void submit(event.currentTarget);
      }}
    >
      {accounts.length > 1 ? (
        <SelectField
          label="Account"
          name="accountId"
          options={accounts.map((a) => ({ value: a.id, label: a.label }))}
          className="max-w-md"
        />
      ) : (
        <input type="hidden" name="accountId" value={accounts[0]?.id ?? ""} />
      )}
      <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
        <legend className="mb-1 text-[13px] font-medium">The business</legend>
        {BUSINESS_TYPES.map((t) => (
          <label key={t} className="flex min-h-11 items-center gap-3 text-[15px]">
            <input
              data-kept
              type="radio"
              name="businessType"
              value={t}
              checked={type === t}
              onChange={() => {
                setType(t);
                setFiles((list) =>
                  list.map((f, i) => ({ ...f, kind: i === 0 ? REQUIRED_KIND[t] : "other" })),
                );
              }}
              className="size-4 accent-[var(--fg)]"
            />
            {BUSINESS_TYPE_LABEL[t]}
          </label>
        ))}
        <p className="m-0 text-xs text-fg-muted">
          {type === "registered"
            ? "Show the business's CAC certificate of registration, and any other CAC document that names it."
            : "Show an identity document of the account holder. The name on it must be the same as the account name."}
        </p>
      </fieldset>
      <Field
        label="Name on the documents"
        name="documentName"
        required
        maxLength={200}
        hint="Exactly as the documents print it. Don't type any document number."
        error={error?.field === "documentName" ? error.message : undefined}
        className="max-w-md"
      />
      <div className="flex min-w-0 flex-col gap-2">
        <label className="text-[13px] font-medium" htmlFor="verification-files">
          Documents
        </label>
        <input
          id="verification-files"
          type="file"
          multiple
          accept={DOCUMENT_ACCEPT}
          disabled={busy || files.length >= MAX_VERIFICATION_FILES}
          onChange={(event) => {
            add(event.currentTarget.files);
            event.currentTarget.value = "";
          }}
          className="text-sm"
        />
        <p className="m-0 text-xs text-fg-muted">
          {DOCUMENT_TYPE_HINT} Up to {MAX_VERIFICATION_FILES}. Kept privately; only your
          company&apos;s owners, super admins, admins, ops managers and Finance can open them.
        </p>
        {files.length > 0 ? (
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {files.map((f) => (
              <li
                key={f.key}
                className="flex min-w-0 flex-wrap items-end gap-3 rounded-lg border border-line p-3"
              >
                <span className="min-w-0 flex-1 text-sm break-words">{f.file.name}</span>
                <SelectField
                  label="What it is"
                  value={f.kind}
                  options={kinds.map((k) => ({ value: k, label: DOCUMENT_KIND_LABEL[k] }))}
                  onChange={(event) => {
                    const kind = event.currentTarget.value as DocumentKind;
                    setFiles((list) => list.map((x) => (x.key === f.key ? { ...x, kind } : x)));
                  }}
                  className="min-w-[200px]"
                />
                <Button
                  type="button"
                  variant="outline"
                  className="h-11 rounded-lg"
                  onClick={() => setFiles((list) => list.filter((x) => x.key !== f.key))}
                >
                  Remove
                </Button>
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      <Field label="Note" name="note" maxLength={500} hint="Optional." className="max-w-md" />
      <FormAlert message={error && error.field !== "documentName" ? error.message : undefined} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy} className="h-11 rounded-lg px-5">
          {phase === "uploading"
            ? "Uploading…"
            : phase === "checking"
              ? "Checking…"
              : "Send for checking"}
        </Button>
      </div>
    </form>
  );
}

/** Approve or reject, for an eligible person other than the sender. */
export function VerificationDecision({
  verificationId,
  noteRequired,
}: {
  verificationId: string;
  /** A close match needs a reason to approve. */
  noteRequired: boolean;
}) {
  const [state, action, pending] = useActionState(decideVerificationAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="verification-decided">
        {state.message}
      </p>
    );
  }
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Decide"
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="verificationId" value={verificationId} />
      <Field
        label="Note"
        name="note"
        maxLength={500}
        hint={
          noteRequired
            ? "Needed to approve a close match: say why they're the same business. Needed to reject."
            : "Needed to reject: say what to put right."
        }
        className="max-w-md"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button
          type="submit"
          name="decision"
          value="approve"
          disabled={pending}
          className="h-10 rounded-lg"
        >
          Approve
        </Button>
        <Button
          type="submit"
          name="decision"
          value="reject"
          variant="outline"
          disabled={pending}
          className="h-10 rounded-lg"
        >
          Reject
        </Button>
        {pending ? (
          <span role="status" className="text-sm text-fg-muted">
            Saving…
          </span>
        ) : null}
      </div>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
    </form>
  );
}

export function VerificationWithdraw({ verificationId }: { verificationId: string }) {
  const [state, action] = useActionState(withdrawVerificationAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium">
        {state.message}
      </p>
    );
  }
  return (
    <form action={action} onReset={keepForm(state)} className="flex flex-col gap-2">
      <input type="hidden" name="verificationId" value={verificationId} />
      <SubmitButton pendingLabel="Withdrawing…" className="self-start sm:w-auto">
        Withdraw
      </SubmitButton>
      <FormAlert message={state && !state.ok ? state.formError : undefined} />
    </form>
  );
}

/** The owner confirms their own documents alone (FP.3's rules), with their password. */
export function VerificationSoloConfirm({
  verificationId,
  noteRequired,
}: {
  verificationId: string;
  noteRequired: boolean;
}) {
  const [state, action] = useActionState(confirmSoloVerificationAction, null);
  if (state?.ok) {
    return (
      <p role="status" className="m-0 text-sm font-medium" data-testid="verification-solo-done">
        {state.message}
      </p>
    );
  }
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Confirm on your own"
      data-testid="verification-solo"
      className="flex flex-col gap-3 rounded-lg border border-line p-3 sm:p-4"
    >
      <input type="hidden" name="verificationId" value={verificationId} />
      <div className="flex flex-col gap-1">
        <span className="text-[15px] font-medium">You can confirm this on your own</span>
        <p className="m-0 text-sm text-fg-muted">
          Nobody else in the company can approve. Confirm with your password; it counts as verified
          after 7 days. We email every owner a link that cancels it without signing in, and a
          reminder the day before. If someone who can approve joins in those 7 days, it waits for
          them instead.
        </p>
      </div>
      {noteRequired ? (
        <Field
          label="Why they're the same business"
          name="note"
          maxLength={500}
          required
          className="max-w-md"
        />
      ) : null}
      <Field
        label="Your password"
        name="password"
        type="password"
        autoComplete="current-password"
        required
        error={errors?.password}
        className="max-w-md"
      />
      <CodeAgainField error={errors?.code} className="max-w-md" />
      <FormAlert
        message={
          state && !state.ok && !errors?.password && !errors?.code ? state.formError : undefined
        }
      />
      <SubmitButton pendingLabel="Confirming…" className="self-start sm:w-auto">
        Confirm on my own
      </SubmitButton>
    </form>
  );
}

export function VerificationFileButton({ fileId, label }: { fileId: string; label: string }) {
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  return (
    <span className="inline-flex flex-col">
      <button
        type="button"
        disabled={busy}
        className="min-h-11 text-left text-sm underline underline-offset-4"
        onClick={async () => {
          setBusy(true);
          setMessage(null);
          const result = await openVerificationFileAction({ fileId });
          setBusy(false);
          if (!result.ok) setMessage(result.message);
          else window.location.assign(result.url);
        }}
      >
        {busy ? "Opening…" : label}
      </button>
      {message ? (
        <span role="alert" className="text-xs">
          {message}
        </span>
      ) : null}
    </span>
  );
}
