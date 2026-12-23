"use client";

import { useSay } from "@/components/words";
import { useActionState, useEffect, useId, useRef, useState } from "react";

import { Field, FormAlert, SelectField, SubmitButton } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  CLIENT_SUMMARY_MAX,
  DESCRIPTION_MAX,
  INCIDENT_SEVERITIES,
  KIND_NAME_MAX,
  NOTE_MAX,
  REASON_MAX,
  SEVERITY_LABELS,
  TITLE_MAX,
} from "@/lib/incidents";
import { keepForm } from "@/lib/keep-form";
import type { CompanyFormState } from "@/server/identity/company-form-state";
import {
  addIncidentKindAction,
  addIncidentNoteAction,
  incidentPhotoLinkAction,
  logIncidentAction,
  updateIncidentKindAction,
} from "@/server/workforce/incident-actions";

const TEXTAREA =
  "w-full min-w-0 rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] text-foreground focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal aria-invalid:border-foreground";

const SEVERITY_OPTIONS = INCIDENT_SEVERITIES.map((s) => ({ value: s, label: SEVERITY_LABELS[s] }));

function TextArea({
  label,
  name,
  max,
  rows = 4,
  hint,
  error,
  defaultValue,
  required = true,
}: {
  label: string;
  name: string;
  max: number;
  rows?: number;
  hint?: string;
  error?: string;
  defaultValue?: string;
  required?: boolean;
}) {
  const id = useId();
  const note = error ?? hint;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <textarea
        id={id}
        name={name}
        rows={rows}
        maxLength={max}
        required={required}
        defaultValue={defaultValue}
        aria-invalid={error ? true : undefined}
        aria-describedby={note ? `${id}-note` : undefined}
        className={TEXTAREA}
      />
      {note ? (
        <p
          id={`${id}-note`}
          className={
            error ? "m-0 text-xs font-medium text-foreground" : "m-0 text-xs text-fg-muted"
          }
        >
          {note}
        </p>
      ) : null}
    </div>
  );
}

function Saved({ state }: { state: CompanyFormState }) {
  if (!state?.ok || !state.message) return null;
  return (
    <p role="status" className="m-0 text-sm font-semibold" data-testid="incident-saved">
      {state.message}
    </p>
  );
}

/** Log an incident (the Incidents page's form). The time is the company's. */
export function LogIncidentForm({
  sites,
  kinds,
  now,
  timeZoneLabel,
  defaultSiteId,
  billing = true,
}: {
  sites: { id: string; label: string }[];
  kinds: { id: string; name: string }[];
  /** The company's "now" as a datetime-local value. */
  now: string;
  timeZoneLabel: string;
  defaultSiteId: string | null;
  /** Slice 12.0: false while Clients and billing is off, so nothing here mentions a client. */
  billing?: boolean;
}) {
  const say = useSay();
  const [state, action] = useActionState(logIncidentAction, null);
  const v = state?.values ?? {};
  const e = state?.fieldErrors ?? {};
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex max-w-xl flex-col gap-4"
      data-testid="log-incident-form"
    >
      <SelectField
        label={say("{Site}")}
        name="siteId"
        defaultValue={v.siteId ?? defaultSiteId ?? ""}
        placeholder={say("Choose {a site}")}
        options={sites.map((s) => ({ value: s.id, label: s.label }))}
        error={e.siteId}
        required
      />
      <Field
        label="When it happened"
        type="datetime-local"
        name="occurredAt"
        defaultValue={v.occurredAt ?? now}
        max={now}
        hint={`Company time (${timeZoneLabel}). Up to 31 days back.`}
        error={e.occurredAt}
        required
      />
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <SelectField
          label="Kind"
          name="kindId"
          defaultValue={v.kindId ?? ""}
          placeholder="Choose a kind"
          options={kinds.map((k) => ({ value: k.id, label: k.name }))}
          error={e.kindId}
          required
        />
        <SelectField
          label="Severity"
          name="severity"
          defaultValue={v.severity ?? "medium"}
          options={SEVERITY_OPTIONS}
          hint="High emails the ops managers once."
          error={e.severity}
          required
        />
      </div>
      <Field
        label="Title"
        name="title"
        maxLength={TITLE_MAX}
        defaultValue={v.title}
        error={e.title}
        required
      />
      <TextArea
        label="What happened"
        name="description"
        max={DESCRIPTION_MAX}
        rows={6}
        defaultValue={v.description}
        hint={`Plain words. No phone, account or ID numbers.${billing ? " Not shared with the client until you share a summary." : ""}`}
        error={e.description}
      />
      <FormAlert message={state?.formError} />
      <SubmitButton pendingLabel="Logging…" className="sm:w-auto sm:px-6">
        Log incident
      </SubmitButton>
    </form>
  );
}

/** One of the incident page's actions: a note, a correction, close, reopen, share, unshare. */
export function NoteForm({
  incidentId,
  kind,
  kinds,
  currentSeverity,
  currentKindId,
  defaultSummary,
}: {
  incidentId: string;
  kind: "note" | "correction" | "closed" | "reopened" | "shared" | "unshared";
  kinds?: { id: string; name: string }[];
  currentSeverity?: string;
  currentKindId?: string;
  defaultSummary?: string | null;
}) {
  const say = useSay();
  const [state, action] = useActionState(addIncidentNoteAction, null);
  const formRef = useRef<HTMLFormElement>(null);
  const e = state?.fieldErrors ?? {};
  useEffect(() => {
    if (state?.ok && (kind === "note" || kind === "correction")) formRef.current?.reset();
  }, [state, kind]);
  const submit: Record<typeof kind, [string, string]> = {
    note: ["Add note", "Adding…"],
    correction: ["Save correction", "Saving…"],
    closed: ["Close incident", "Closing…"],
    reopened: ["Reopen incident", "Reopening…"],
    shared: ["Share with the client", "Sharing…"],
    unshared: ["Stop sharing", "Saving…"],
  };
  const [label, pending] = submit[kind];
  return (
    <form
      ref={formRef}
      action={action}
      onReset={keepForm(state)}
      className="flex flex-col gap-3"
      data-testid={`incident-${kind}-form`}
    >
      <input type="hidden" name="incidentId" value={incidentId} />
      <input type="hidden" name="kind" value={kind} />
      {kind === "note" ? (
        <TextArea label="Note" name="body" max={NOTE_MAX} rows={3} error={e.body} />
      ) : null}
      {kind === "correction" ? (
        <>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <SelectField
              label="Severity"
              name="newSeverity"
              defaultValue=""
              placeholder={`Keep ${SEVERITY_LABELS[currentSeverity as keyof typeof SEVERITY_LABELS] ?? "as is"}`}
              options={SEVERITY_OPTIONS.filter((o) => o.value !== currentSeverity)}
              error={e.newSeverity}
            />
            <SelectField
              label="Kind"
              name="newKindId"
              defaultValue=""
              placeholder="Keep the kind"
              options={(kinds ?? [])
                .filter((k) => k.id !== currentKindId)
                .map((k) => ({ value: k.id, label: k.name }))}
              error={e.newKindId}
            />
          </div>
          <TextArea
            label="Corrected words (optional)"
            name="body"
            max={NOTE_MAX}
            rows={3}
            required={false}
            error={e.body}
          />
          <TextArea
            label="Why"
            name="reason"
            max={REASON_MAX}
            rows={2}
            hint="The report stays as it was sent; the correction is added with your reason."
            error={e.reason}
          />
        </>
      ) : null}
      {kind === "closed" || kind === "reopened" || kind === "unshared" ? (
        <TextArea label="Why" name="reason" max={REASON_MAX} rows={2} error={e.reason} />
      ) : null}
      {kind === "shared" ? (
        <TextArea
          label="Summary for the client"
          name="body"
          max={CLIENT_SUMMARY_MAX}
          rows={4}
          defaultValue={defaultSummary ?? undefined}
          hint={say(
            "The client sees only this summary, the {site}, kind, severity and dates: never the report, the notes, the photos or who reported it.",
          )}
          error={e.body}
        />
      ) : null}
      <FormAlert message={state?.formError} />
      <Saved state={state} />
      <SubmitButton
        pendingLabel={pending}
        className={
          kind === "closed" || kind === "shared" ? "sm:w-auto sm:px-6" : "sm:w-auto sm:px-6"
        }
      >
        {label}
      </SubmitButton>
    </form>
  );
}

/** "Show photo": a 60-second link made with the manager's own session. */
export function PhotoButton({ photoId, position }: { photoId: string; position: number }) {
  const [url, setUrl] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  const [loading, setLoading] = useState(false);
  async function open() {
    setLoading(true);
    setFailed(false);
    try {
      const result = await incidentPhotoLinkAction({ photoId });
      if (result.ok) setUrl(result.url);
      else setFailed(true);
    } catch {
      setFailed(true);
    } finally {
      setLoading(false);
    }
  }
  if (url) {
    return (
      <figure className="m-0 flex flex-col gap-1">
        {/* eslint-disable-next-line @next/next/no-img-element -- a 60-second signed link */}
        <img
          src={url}
          alt={`Photo ${position}`}
          className="max-h-[480px] w-full rounded-lg border border-line object-contain"
          data-testid="incident-photo"
          onError={() => {
            setUrl(null);
            setFailed(true);
          }}
        />
        <figcaption className="text-xs text-fg-muted">Photo {position}</figcaption>
      </figure>
    );
  }
  return (
    <div className="flex flex-col gap-1">
      <Button variant="outline" onClick={() => void open()} disabled={loading}>
        {loading ? "Opening…" : `Show photo ${position}`}
      </Button>
      {failed ? (
        <span className="text-xs">That photo couldn&apos;t be opened. Try again.</span>
      ) : null}
    </div>
  );
}

/** Add an incident kind. */
export function AddKindForm() {
  const [state, action] = useActionState(addIncidentKindAction, null);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state?.ok) formRef.current?.reset();
  }, [state]);
  return (
    <form
      ref={formRef}
      action={action}
      onReset={keepForm(state)}
      className="flex flex-wrap items-start gap-3"
      data-testid="add-kind-form"
    >
      <Field
        label="New kind"
        name="name"
        maxLength={KIND_NAME_MAX}
        error={state?.fieldErrors?.name}
        className="min-w-0 flex-[1_1_16rem]"
        required
      />
      <SubmitButton pendingLabel="Adding…" className="mt-[22px] sm:w-auto sm:px-6">
        Add kind
      </SubmitButton>
      <div className="basis-full">
        <FormAlert message={state?.formError} />
        <Saved state={state} />
      </div>
    </form>
  );
}

/** Rename, archive or restore one kind. */
export function EditKindForm({
  kind,
}: {
  kind: { id: string; name: string; status: "active" | "archived" };
}) {
  const [state, action] = useActionState(updateIncidentKindAction, null);
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      className="flex flex-wrap items-start gap-3"
      data-testid="edit-kind-form"
    >
      <input type="hidden" name="kindId" value={kind.id} />
      <Field
        label={kind.status === "archived" ? "Name (archived)" : "Name"}
        name="name"
        defaultValue={kind.name}
        maxLength={KIND_NAME_MAX}
        error={state?.fieldErrors?.name}
        className="min-w-0 flex-[1_1_14rem]"
        required
      />
      <SelectField
        label="Status"
        name="status"
        defaultValue={kind.status}
        options={[
          { value: "active", label: "In use" },
          { value: "archived", label: "Archived" },
        ]}
        className="w-36"
      />
      <SubmitButton pendingLabel="Saving…" className="mt-[22px] sm:w-auto sm:px-6">
        Save
      </SubmitButton>
      <div className="basis-full">
        <FormAlert message={state?.formError} />
        <Saved state={state} />
      </div>
    </form>
  );
}
