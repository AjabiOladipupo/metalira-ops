"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  MAX_DOCUMENT_REASON,
  WRONG_KINDS,
  WRONG_KIND_LABELS,
  type AddableType,
  type WrongKind,
} from "@/lib/staff-documents";
import {
  cancelStaffDocumentRequestAction,
  checkStaffDocumentAction,
  correctStaffDocumentAction,
  findDocumentPersonAction,
  requestStaffDocumentsAction,
} from "@/server/people/staff-document-actions";

type Result = { ok: true } | { ok: false; message: string };

/** Runs one action, then shows what the server now says. */
function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  function save<R extends Result>(
    run: () => Promise<R>,
    after?: (result: R & { ok: true }) => void,
  ) {
    setError(undefined);
    start(async () => {
      try {
        const result = await run();
        if (!result.ok) return setError(result.message);
        after?.(result as R & { ok: true });
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return { save, error, pending };
}

export interface CurrentPaper {
  id: string;
  label: string;
}

/** Accept or turn down a person's own upload, after opening it. */
export function CheckDocumentForm({
  documentId,
  typeName,
  needsExpiry,
  issuedOn,
  expiresOn,
  current,
  today,
}: {
  documentId: string;
  typeName: string;
  needsExpiry: boolean;
  issuedOn: string | null;
  expiresOn: string | null;
  current: readonly CurrentPaper[];
  today: string;
}) {
  const [step, setStep] = useState<"yes" | "no" | null>(null);
  const { save, error, pending } = useSave();
  if (step === null) {
    return (
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" className="min-h-11" onClick={() => setStep("yes")}>
          Accept
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          className="min-h-11"
          onClick={() => setStep("no")}
        >
          Don&apos;t accept
        </Button>
      </div>
    );
  }
  return (
    <form
      noValidate
      aria-label={step === "yes" ? `Accept ${typeName}` : `Turn down ${typeName}`}
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(() => checkStaffDocumentAction({ ...f, documentId, accept: step }));
      }}
    >
      {step === "yes" ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
          <Field
            label="Issued on (optional)"
            name="issuedOn"
            type="date"
            max={today}
            defaultValue={issuedOn ?? ""}
          />
          <Field
            label={needsExpiry ? "Expires on" : "Expires on (optional)"}
            name="expiresOn"
            type="date"
            defaultValue={expiresOn ?? ""}
            hint="Check it against the document."
          />
          {current.length > 0 ? (
            <SelectField
              label="Takes the place of"
              name="replaces"
              defaultValue={current[0]!.id}
              options={[
                ...current.map((c) => ({ value: c.id, label: c.label })),
                { value: "", label: "Nothing. Keep both" },
              ]}
            />
          ) : null}
        </div>
      ) : (
        <Field
          label="Why it isn't accepted"
          name="reason"
          maxLength={MAX_DOCUMENT_REASON}
          autoComplete="off"
          hint="They read this in the app. The document they had stays."
        />
      )}
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className="min-h-11" disabled={pending}>
          {pending ? "Saving…" : step === "yes" ? "Accept it" : "Send it back"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11"
          onClick={() => setStep(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

const KIND_HINTS: Record<WrongKind, string> = {
  wrong_person: "It closes for this person at once and goes on the right person's file.",
  wrong_details: "It stays on this person's file, with the right type or dates.",
  wrong_file: "It closes for everyone. Upload the right one after.",
};

/** "Something is wrong": wrong person, wrong type or dates, or wrong file, with a reason. */
export function CorrectDocumentForm({
  documentId,
  typeId,
  typeName,
  types,
  issuedOn,
  expiresOn,
}: {
  documentId: string;
  typeId: string;
  typeName: string;
  types: readonly AddableType[];
  issuedOn: string | null;
  expiresOn: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [kind, setKind] = useState<WrongKind>("wrong_person");
  const [toType, setToType] = useState(typeId);
  const [person, setPerson] = useState<{ id: string; name: string } | null>(null);
  const { save, error, pending } = useSave();
  const to = types.find((t) => t.id === toType);
  if (!open) {
    return (
      <button
        type="button"
        className="inline-flex min-h-11 cursor-pointer items-center border-0 bg-transparent p-0 text-sm text-fg-muted underline-offset-2 hover:underline"
        onClick={() => setOpen(true)}
        aria-label={`Something is wrong with this ${typeName}`}
      >
        Something is wrong
      </button>
    );
  }
  return (
    <form
      noValidate
      aria-label={`Correct ${typeName}`}
      data-testid="correct-document"
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          () =>
            correctStaffDocumentAction({
              ...f,
              documentId,
              kind,
              toWorkerId: person?.id ?? "",
              toTypeId: toType,
            }),
          () => setOpen(false),
        );
      }}
    >
      <fieldset className="m-0 flex flex-col gap-1 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-medium">What is wrong?</legend>
        {WRONG_KINDS.map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-start gap-3 py-1.5">
            <input
              data-kept
              type="radio"
              name="kind"
              value={k}
              checked={kind === k}
              onChange={() => setKind(k)}
              className="mt-0.5 size-[18px] shrink-0 accent-foreground"
            />
            <span className="flex flex-col">
              <span className="text-[15px] font-medium">{WRONG_KIND_LABELS[k]}</span>
              <span className="text-sm text-fg-muted">{KIND_HINTS[k]}</span>
            </span>
          </label>
        ))}
      </fieldset>
      {kind === "wrong_person" ? <PersonPicker person={person} onPick={setPerson} /> : null}
      {kind !== "wrong_file" ? (
        <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,180px),1fr))] gap-3">
          <SelectField
            label="Type"
            name="toTypeId"
            value={toType}
            onChange={(e) => setToType(e.target.value)}
            options={types.map((t) => ({ value: t.id, label: t.name }))}
            hint={
              to && !to.restricted
                ? "Admins and operations managers can open this type."
                : undefined
            }
          />
          <Field
            label="Issued on (optional)"
            name="issuedOn"
            type="date"
            defaultValue={issuedOn ?? ""}
          />
          <Field
            label={to?.needs_expiry ? "Expires on" : "Expires on (optional)"}
            name="expiresOn"
            type="date"
            defaultValue={expiresOn ?? ""}
          />
        </div>
      ) : null}
      <Field
        label="Reason"
        name="reason"
        maxLength={MAX_DOCUMENT_REASON}
        autoComplete="off"
        hint="Kept in the change log with your name. Leave personal numbers out."
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" className="min-h-11" disabled={pending}>
          {pending ? "Saving…" : "Correct it"}
        </Button>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          className="min-h-11"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Finds one person by name or staff ID. */
function PersonPicker({
  person,
  onPick,
}: {
  person: { id: string; name: string } | null;
  onPick: (person: { id: string; name: string } | null) => void;
}) {
  const id = useId();
  const [text, setText] = useState("");
  const [found, setFound] = useState<{ id: string; name: string; staffId: string }[] | null>(null);
  const [message, setMessage] = useState<string | undefined>();
  const [pending, start] = useTransition();

  function find() {
    setMessage(undefined);
    start(async () => {
      const result = await findDocumentPersonAction({ text });
      if (!result.ok) return setMessage(result.message);
      setFound(result.people);
    });
  }

  if (person) {
    return (
      <p className="m-0 flex flex-wrap items-center gap-3 text-[15px]">
        It belongs to <strong>{person.name}</strong>
        <button
          type="button"
          className="min-h-11 cursor-pointer border-0 bg-transparent p-0 text-sm font-semibold text-signal"
          onClick={() => onPick(null)}
        >
          Change
        </button>
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-2">
      <label htmlFor={id} className="text-[13px] font-medium">
        Who does it belong to?
      </label>
      <div className="flex gap-2">
        <input
          id={id}
          data-kept
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              find();
            }
          }}
          maxLength={80}
          autoComplete="off"
          placeholder="Name or staff ID"
          className="h-11 min-w-0 flex-1 rounded-lg border border-line bg-background px-3 text-[15px]"
        />
        <Button type="button" variant="outline" className="h-11" disabled={pending} onClick={find}>
          {pending ? "Looking…" : "Find"}
        </Button>
      </div>
      <FormAlert message={message} />
      {found ? (
        found.length === 0 ? (
          <p role="status" className="m-0 text-sm text-fg-muted">
            Nobody by that name or staff ID.
          </p>
        ) : (
          <ul className="m-0 flex list-none flex-col gap-1 p-0">
            {found.map((p) => (
              <li key={p.id}>
                <button
                  type="button"
                  className="flex min-h-11 w-full cursor-pointer items-center justify-between gap-3 rounded-lg border border-line bg-background px-3 text-left text-[15px] hover:border-foreground"
                  onClick={() => onPick(p)}
                >
                  <span className="font-medium">{p.name}</span>
                  <span className="text-sm text-fg-muted">{p.staffId}</span>
                </button>
              </li>
            ))}
          </ul>
        )
      ) : null}
    </div>
  );
}

/** "Ask for it": an inbox item, and an email if they have an address. */
export function AskForDocumentButton({
  workerIds,
  typeIds,
  label = "Ask for it",
  name,
}: {
  workerIds: readonly string[];
  typeIds: readonly string[];
  label?: string;
  /** What is asked for, for a screen reader. */
  name?: string;
}) {
  const [said, setSaid] = useState<string | null>(null);
  const { save, error, pending } = useSave();
  return (
    <span className="inline-flex flex-col items-start gap-1">
      <Button
        type="button"
        size="sm"
        variant="outline"
        className="min-h-11"
        disabled={pending || workerIds.length === 0}
        aria-label={name ? `${label}: ${name}` : undefined}
        onClick={() =>
          save(
            () => requestStaffDocumentsAction({ workerIds, typeIds }),
            (r) => setSaid(r.message),
          )
        }
      >
        {pending ? "Asking…" : label}
      </Button>
      <span role="status" className="text-xs font-medium">
        {said}
      </span>
      <FormAlert message={error} />
    </span>
  );
}

export function CancelRequestButton({ requestId, name }: { requestId: string; name: string }) {
  const { save, error, pending } = useSave();
  return (
    <span className="inline-flex flex-col gap-1">
      <button
        type="button"
        disabled={pending}
        aria-label={`Stop asking for ${name}`}
        className="inline-flex min-h-11 cursor-pointer items-center border-0 bg-transparent p-0 text-sm text-fg-muted underline-offset-2 hover:underline disabled:opacity-60"
        onClick={() => save(() => cancelStaffDocumentRequestAction({ requestId }))}
      >
        Stop asking
      </button>
      <FormAlert message={error} />
    </span>
  );
}
