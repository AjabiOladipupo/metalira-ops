"use client";

import { useRouter } from "next/navigation";
import { useRef, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { WORKER_CATEGORY_LABELS, WORKER_CATEGORY_OPTIONS } from "@/lib/people";
import {
  DOCUMENT_ACCESS,
  DOCUMENT_ACCESS_HINTS,
  DOCUMENT_ACCESS_LABELS,
  REQUIRED_OF,
  REQUIRED_OF_LABELS,
  type DocumentAccess,
  type DocumentTypeView,
  type RequiredOf,
} from "@/lib/staff-documents";
import { cn } from "@/lib/utils";
import {
  archiveDocumentTypeAction,
  saveDocumentTypeAction,
} from "@/server/people/staff-document-actions";

type Department = { value: string; label: string };

/** The most open choice first on screen would tempt; the strictest is first, and Restricted is the start. */
const CHOICES = DOCUMENT_ACCESS;

/** Adds a type, or changes one. Letting more people in says how many files that opens and asks again. */
export function DocumentTypeForm({
  type,
  departments,
  onDone,
}: {
  type?: DocumentTypeView;
  departments: readonly Department[];
  onDone?: () => void;
}) {
  const router = useRouter();
  const say = useSay();
  const form = useRef<HTMLFormElement>(null);
  const [access, setAccess] = useState<DocumentAccess>(type?.access ?? "restricted");
  const [requiredOf, setRequiredOf] = useState<RequiredOf>(type?.requiredOf ?? "nobody");
  const [opens, setOpens] = useState<number | null>(null);
  const [error, setError] = useState<{
    message: string;
    fields?: Partial<Record<string, string>>;
  }>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const uid = type?.id ?? "new";

  function save(filesSeen: number | null) {
    const data = new FormData(form.current!);
    setError(undefined);
    setSaved(null);
    start(async () => {
      try {
        const result = await saveDocumentTypeAction({
          typeId: type?.id ?? "",
          name: data.get("name"),
          access,
          needsExpiry: data.get("needsExpiry") === "on",
          requiredOf,
          categories: data.getAll("categories"),
          departmentIds: data.getAll("departmentIds"),
          warnDays: data.get("warnDays"),
          filesSeen: filesSeen ?? "",
        });
        if (!result.ok) {
          setOpens(null);
          return setError(result);
        }
        if (!result.saved) return setOpens(result.opens);
        setOpens(null);
        setSaved(type ? "Saved." : `${String(data.get("name"))} added.`);
        if (!type) {
          form.current?.reset();
          setAccess("restricted");
          setRequiredOf("nobody");
        }
        router.refresh();
        onDone?.();
      } catch {
        setError({ message: "That was not saved. Check your connection and try again." });
      }
    });
  }

  return (
    <form
      ref={form}
      noValidate
      aria-label={type ? `Change ${type.name}` : "Add a document type"}
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        save(null);
      }}
    >
      <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,220px),1fr))] items-start gap-4">
        <Field
          label="Name"
          name="name"
          defaultValue={type?.name ?? ""}
          maxLength={60}
          placeholder="For example Medical form"
          error={error?.fields?.name}
        />
        <Field
          label="Warn this many days before it expires"
          name="warnDays"
          type="number"
          inputMode="numeric"
          min={1}
          max={180}
          defaultValue={String(type?.warnDays ?? 30)}
          error={error?.fields?.warnDays}
        />
        <label className="flex min-h-11 cursor-pointer items-center gap-3 self-end text-[15px]">
          <input
            type="checkbox"
            name="needsExpiry"
            defaultChecked={type?.needsExpiry ?? false}
            className="size-[18px] shrink-0 accent-foreground"
          />
          It always has an expiry date
        </label>
      </div>

      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
        <legend className="mb-1 p-0 text-[13px] font-medium">Who opens it</legend>
        {CHOICES.map((c) => (
          <label
            key={c}
            className={cn(
              "flex cursor-pointer items-start gap-3 rounded-xl border p-3",
              access === c ? "border-foreground" : "border-line",
            )}
          >
            <input
              data-kept
              type="radio"
              name={`access-${uid}`}
              checked={access === c}
              onChange={() => {
                setAccess(c);
                setOpens(null);
              }}
              className="mt-0.5 size-[18px] shrink-0 accent-foreground"
            />
            <span className="flex flex-col gap-0.5">
              <span className="text-[15px] font-semibold">{DOCUMENT_ACCESS_LABELS[c]}</span>
              <span className="text-sm text-fg-muted">{DOCUMENT_ACCESS_HINTS[c]}</span>
            </span>
          </label>
        ))}
      </fieldset>

      <div className="flex flex-col gap-3">
        <SelectField
          label="Who must have it"
          name={`requiredOf-${uid}`}
          value={requiredOf}
          onChange={(e) => setRequiredOf(e.target.value as RequiredOf)}
          options={REQUIRED_OF.map((r) => ({ value: r, label: REQUIRED_OF_LABELS[r] }))}
          hint="Anyone who must have it and hasn't shows as missing."
          className="max-w-sm"
        />
        {requiredOf === "categories" ? (
          <Ticks
            legend={say("{Staff|adj} categories")}
            name="categories"
            options={WORKER_CATEGORY_OPTIONS}
            on={type?.categories ?? []}
            error={error?.fields?.categories}
          />
        ) : null}
        {requiredOf === "departments" ? (
          departments.length > 0 ? (
            <Ticks
              legend="Departments, each with those under it"
              name="departmentIds"
              options={departments}
              on={type?.departmentIds ?? []}
              error={error?.fields?.departmentIds}
            />
          ) : (
            <p className="m-0 text-sm">Your company has no departments yet.</p>
          )
        ) : null}
      </div>

      {opens !== null ? (
        <div
          role="alertdialog"
          aria-label="Open it to more people"
          className="flex flex-col gap-3 rounded-xl border border-foreground bg-surface p-4"
          data-testid="opens-more"
        >
          <p className="m-0 text-[15px]">
            This opens <strong>{opens === 1 ? "1 file" : `${opens} files`}</strong> already on file
            to more people: {DOCUMENT_ACCESS_HINTS[access].split(".")[0]!.toLowerCase()}.
          </p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" disabled={pending} onClick={() => save(opens)}>
              Open {opens === 1 ? "it" : `all ${opens}`}
            </Button>
            <Button type="button" variant="outline" onClick={() => setOpens(null)}>
              Keep it as it is
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button type="submit" disabled={pending}>
            {pending ? "Saving…" : type ? "Save" : "Add type"}
          </Button>
          <p role="status" className="m-0 text-sm font-medium">
            {saved}
          </p>
        </div>
      )}
      <FormAlert message={error && !error.fields?.name ? error.message : undefined} />
    </form>
  );
}

function Ticks({
  legend,
  name,
  options,
  on,
  error,
}: {
  legend: string;
  name: string;
  options: readonly { value: string; label: string }[];
  on: readonly string[];
  error?: string;
}) {
  return (
    <fieldset className="m-0 border-0 p-0">
      <legend className="mb-1 p-0 text-[13px] font-medium">{legend}</legend>
      <div className="grid grid-cols-[repeat(auto-fill,minmax(min(100%,200px),1fr))] gap-x-4">
        {options.map((o) => (
          <label
            key={o.value}
            className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]"
          >
            <input
              type="checkbox"
              name={name}
              value={o.value}
              defaultChecked={on.includes(o.value)}
              className="size-[18px] shrink-0 accent-foreground"
            />
            {o.label}
          </label>
        ))}
      </div>
      {error ? <p className="m-0 text-xs font-medium">{error}</p> : null}
    </fieldset>
  );
}

function requiredText(type: DocumentTypeView, departments: readonly Department[]): string {
  switch (type.requiredOf) {
    case "nobody":
      return "Nobody has to have it";
    case "everyone":
      return "Everyone must have it";
    case "categories":
      return `Must have it: ${type.categories.map((c) => WORKER_CATEGORY_LABELS[c].toLowerCase()).join(", ")}`;
    case "departments":
      return `Must have it: ${type.departmentIds.map((id) => departments.find((d) => d.value === id)?.label ?? "a department since removed").join(", ")}`;
  }
}

/** One type in the list, opened to change it. */
export function DocumentTypeCard({
  type,
  departments,
}: {
  type: DocumentTypeView;
  departments: readonly Department[];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, start] = useTransition();
  const archive = (on: boolean) =>
    start(async () => {
      setError(undefined);
      const result = await archiveDocumentTypeAction({ typeId: type.id, archive: on });
      if (result.ok) router.refresh();
      else setError(result.message);
    });
  return (
    <li
      className="flex flex-col gap-4 rounded-xl border border-line p-4"
      data-testid="document-type"
    >
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="text-base font-semibold">{type.name}</span>
          <span className="text-sm text-fg-muted">
            {DOCUMENT_ACCESS_LABELS[type.access]}. {requiredText(type, departments)}.
            {type.needsExpiry ? " Always has an expiry date." : ""}
          </span>
        </div>
        <div className="flex gap-2">
          {type.archived ? (
            <Button
              type="button"
              size="sm"
              variant="outline"
              className="min-h-11"
              disabled={pending}
              onClick={() => archive(false)}
            >
              Use it again
            </Button>
          ) : (
            <>
              <Button
                type="button"
                size="sm"
                variant="outline"
                className="min-h-11"
                aria-expanded={open}
                onClick={() => setOpen((v) => !v)}
              >
                {open ? "Close" : "Change"}
              </Button>
              <Button
                type="button"
                size="sm"
                variant="ghost"
                className="min-h-11"
                disabled={pending}
                onClick={() => archive(true)}
              >
                Archive
              </Button>
            </>
          )}
        </div>
      </div>
      <FormAlert message={error} />
      {open && !type.archived ? (
        <DocumentTypeForm type={type} departments={departments} onDone={() => setOpen(false)} />
      ) : null}
    </li>
  );
}
