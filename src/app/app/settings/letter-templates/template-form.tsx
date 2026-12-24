"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { LetterText } from "@/components/letters/letter-text";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { formatDate, lagosToday } from "@/lib/dates";
import {
  LETTER_KIND_LABELS,
  LETTER_OUTLINES,
  MAX_LETTER_CHARACTERS,
  OUTLINE_NOTE,
  TO_WRITE,
  blanksFor,
  type LetterKind,
} from "@/lib/letters";
import { cn } from "@/lib/utils";
import {
  archiveLetterTemplateAction,
  saveLetterTemplateAction,
} from "@/server/people/letter-actions";
import type { LetterTemplateView } from "@/server/people/letters-data";

interface Start {
  name: string;
  kind: LetterKind;
  isPrivate: boolean;
  isContract: boolean;
  body: string;
}

const EMPTY: Start = { name: "", kind: "sign", isPrivate: true, isContract: false, body: "" };

/** Starts from an outline or an empty page, then shows the form. */
export function NewLetterTemplate() {
  const [chosen, setChosen] = useState<{ key: string; start: Start } | null>(null);
  if (chosen) {
    return (
      <TemplateForm
        key={chosen.key}
        start={chosen.start}
        outline={chosen.key !== "empty"}
        onDone={() => setChosen(null)}
      />
    );
  }
  return (
    <div className="flex flex-col gap-3">
      <p className="m-0 max-w-2xl text-sm">{OUTLINE_NOTE}</p>
      <div className="flex flex-wrap gap-2">
        {LETTER_OUTLINES.map((o) => (
          <Button
            key={o.id}
            type="button"
            variant="outline"
            className="h-11 rounded-lg"
            onClick={() =>
              setChosen({
                key: o.id,
                start: {
                  name: o.name,
                  kind: o.kind,
                  isPrivate: o.isPrivate,
                  isContract: o.contract,
                  body: o.body,
                },
              })
            }
          >
            {o.name}
          </Button>
        ))}
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setChosen({ key: "empty", start: EMPTY })}
        >
          Empty page
        </Button>
      </div>
    </div>
  );
}

const KIND_HINTS: Record<LetterKind, string> = {
  sign: "Contracts, confirmations, warnings. They type their full name and their PIN or password, or say they don't agree.",
  confirm: "Policies and notices. They press “I have read this”. That isn't a signature.",
};

/** The wording and who may know of it. A change of wording saves as the next version. */
export function TemplateForm({
  template,
  start,
  outline = false,
  onDone,
}: {
  template?: LetterTemplateView;
  start: Start;
  outline?: boolean;
  onDone?: () => void;
}) {
  const router = useRouter();
  const uid = useId();
  const text = useRef<HTMLTextAreaElement>(null);
  const [kind, setKind] = useState<LetterKind>(start.kind);
  const [isPrivate, setPrivate] = useState(start.isPrivate);
  const [isContract, setContract] = useState(start.isContract);
  const [body, setBody] = useState(start.body);
  const [look, setLook] = useState(false);
  const [error, setError] = useState<{
    message: string;
    fields?: Partial<Record<string, string>>;
  }>();
  const [warning, setWarning] = useState<string | null>(null);
  const [pending, begin] = useTransition();

  function insert(key: string) {
    const at = text.current;
    const blank = `{{${key}}}`;
    const from = at?.selectionStart ?? body.length;
    const to = at?.selectionEnd ?? body.length;
    setBody(body.slice(0, from) + blank + body.slice(to));
    requestAnimationFrame(() => {
      at?.focus();
      at?.setSelectionRange(from + blank.length, from + blank.length);
    });
  }

  return (
    <form
      noValidate
      aria-label={template ? `Change ${template.name}` : "Write a letter"}
      className="flex flex-col gap-5"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        setError(undefined);
        setWarning(null);
        begin(async () => {
          try {
            const result = await saveLetterTemplateAction({
              templateId: template?.id ?? "",
              name: f.get("name"),
              kind,
              isPrivate,
              isContract: kind === "sign" && isContract,
              body,
            });
            if (!result.ok) return setError(result);
            router.refresh();
            if (result.numberInOpenLetter) {
              setWarning(
                "Saved. It has a number in it and isn't private, so admins and operations managers can read the wording. If the number is somebody's pay, mark it private.",
              );
            } else onDone?.();
          } catch {
            setError({ message: "That was not saved. Check your connection and try again." });
          }
        });
      }}
    >
      {outline ? (
        <p className="m-0 max-w-2xl rounded-xl bg-surface px-4 py-3 text-sm">
          {OUTLINE_NOTE} Fill in each part marked [Write …]: a letter with one left can&apos;t be
          sent.
        </p>
      ) : null}
      <Field
        label="Name"
        name="name"
        defaultValue={start.name}
        maxLength={80}
        placeholder="For example Employment contract"
        hint="People see this name. Leave amounts out of it."
        error={error?.fields?.name}
        className="max-w-md"
      />
      <fieldset className="m-0 flex flex-col gap-2 border-0 p-0" disabled={template !== undefined}>
        <legend className="mb-1.5 p-0 text-[13px] font-medium">What people do with it</legend>
        {(["sign", "confirm"] as const).map((k) => (
          <label key={k} className="flex min-h-11 cursor-pointer items-start gap-3 text-[15px]">
            <input
              type="radio"
              data-kept
              name={`${uid}-kind`}
              checked={kind === k}
              onChange={() => {
                setKind(k);
                if (k === "confirm") setContract(false);
              }}
              className="mt-1 size-[18px] shrink-0 accent-foreground"
            />
            <span className="flex flex-col">
              <span className="font-medium">{k === "sign" ? "Sign it" : "Read it"}</span>
              <span className="text-sm text-fg-muted">{KIND_HINTS[k]}</span>
            </span>
          </label>
        ))}
        {template ? (
          <p className="m-0 text-sm text-fg-muted">
            This stays as it was made. Write a new letter to change it.
          </p>
        ) : null}
      </fieldset>
      <div className="flex flex-col gap-1">
        <label className="flex min-h-11 cursor-pointer items-start gap-3 text-[15px]">
          <input
            type="checkbox"
            data-kept
            checked={isPrivate || isContract}
            disabled={isContract}
            onChange={(e) => setPrivate(e.target.checked)}
            className="mt-1 size-[18px] shrink-0 accent-foreground"
          />
          <span className="flex flex-col">
            <span className="font-medium">Private</span>
            <span className="text-sm text-fg-muted">
              Only the owner, super admins, HR and the person know of it. A letter with pay or an
              amount in it is always private.
            </span>
          </span>
        </label>
        {kind === "sign" ? (
          <label className="flex min-h-11 cursor-pointer items-start gap-3 text-[15px]">
            <input
              type="checkbox"
              data-kept
              checked={isContract}
              onChange={(e) => setContract(e.target.checked)}
              className="mt-1 size-[18px] shrink-0 accent-foreground"
            />
            <span className="flex flex-col">
              <span className="font-medium">This is their employment contract</span>
              <span className="text-sm text-fg-muted">
                Shows on the person&apos;s page beside the date their written terms are due.
              </span>
            </span>
          </label>
        ) : null}
      </div>
      <div className="flex flex-col gap-2">
        <label htmlFor={`${uid}-body`} className="text-[13px] font-medium">
          The letter
        </label>
        <div className="flex flex-wrap gap-1.5" role="group" aria-label="Put in a blank">
          {blanksFor(kind).map((b) => (
            <button
              key={b.key}
              type="button"
              onClick={() => insert(b.key)}
              className="min-h-9 cursor-pointer rounded-lg border border-line bg-transparent px-2.5 text-[13px] text-foreground hover:bg-surface max-sm:min-h-11"
            >
              + {b.label}
            </button>
          ))}
        </div>
        <textarea
          ref={text}
          data-kept
          id={`${uid}-body`}
          value={body}
          onChange={(e) => setBody(e.target.value)}
          rows={16}
          maxLength={MAX_LETTER_CHARACTERS}
          aria-describedby={`${uid}-help`}
          aria-invalid={error?.fields?.body ? true : undefined}
          className="w-full rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] leading-relaxed text-foreground"
        />
        <p id={`${uid}-help`} className="m-0 text-xs text-fg-muted">
          Start a line with # for a heading, or with - for a bullet.{" "}
          {body.length.toLocaleString("en-NG")} of {MAX_LETTER_CHARACTERS.toLocaleString("en-NG")}{" "}
          characters.
          {TO_WRITE.test(body) ? " There is still a part marked [Write …]." : ""}
        </p>
      </div>
      {look ? (
        <div className="rounded-xl border border-line px-4 py-4" aria-label="How it reads">
          <LetterText body={body} />
        </div>
      ) : null}
      <FormAlert message={error?.message} />
      {warning ? (
        <p role="status" className="m-0 max-w-2xl text-sm font-medium">
          {warning}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg px-5" disabled={pending}>
          {pending ? "Saving…" : template ? "Save the change" : "Save the letter"}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 rounded-lg"
          onClick={() => setLook(!look)}
        >
          {look ? "Hide how it reads" : "See how it reads"}
        </Button>
        {onDone ? (
          <Button type="button" variant="ghost" className="h-11 rounded-lg" onClick={onDone}>
            {warning ? "Close" : "Cancel"}
          </Button>
        ) : null}
      </div>
    </form>
  );
}

/** One letter: what it is, its version, and Change, Send and Archive. */
export function TemplateCard({ template }: { template: LetterTemplateView }) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string | undefined>();
  const [pending, begin] = useTransition();
  const toWrite = TO_WRITE.test(template.body);

  function archive(on: boolean) {
    setError(undefined);
    begin(async () => {
      try {
        const result = await archiveLetterTemplateAction({
          templateId: template.id,
          archive: on,
        });
        if (!result.ok) return setError(result.message);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }

  return (
    <li
      className={cn(
        "flex flex-col gap-4 rounded-xl border border-line px-4 py-3",
        template.archived && "text-fg-muted",
      )}
    >
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <div className="flex min-w-0 flex-col gap-1">
          <span className="text-[15px] font-semibold break-words">{template.name}</span>
          <span className="text-sm text-fg-muted">
            {LETTER_KIND_LABELS[template.kind]}
            {template.isPrivate ? " · Private" : ""}
            {template.isContract ? " · Employment contract" : ""} · Version {template.version},{" "}
            {formatDate(lagosToday(new Date(template.changedAt)))}
          </span>
          {toWrite && !template.archived ? (
            <Status tone="pending">Still has a part to write</Status>
          ) : null}
        </div>
        <div className="flex flex-wrap gap-2">
          {template.archived ? (
            <Button
              type="button"
              variant="outline"
              className="h-11 rounded-lg"
              disabled={pending}
              onClick={() => archive(false)}
            >
              Bring back
            </Button>
          ) : (
            <>
              {toWrite ? null : (
                <Button asChild variant="outline" className="h-11 rounded-lg">
                  <Link
                    href={`/app/people/letters/send?letter=${template.id}`}
                    aria-label={`Send ${template.name}`}
                  >
                    Send
                  </Link>
                </Button>
              )}
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-lg"
                aria-expanded={open}
                aria-label={`Change ${template.name}`}
                onClick={() => setOpen(!open)}
              >
                Change
              </Button>
              <Button
                type="button"
                variant="ghost"
                className="h-11 rounded-lg"
                disabled={pending}
                aria-label={`Archive ${template.name}`}
                onClick={() => archive(true)}
              >
                Archive
              </Button>
            </>
          )}
        </div>
      </div>
      <FormAlert message={error} />
      {open ? (
        <div className="border-t border-line pt-4">
          <TemplateForm
            template={template}
            start={{
              name: template.name,
              kind: template.kind,
              isPrivate: template.isPrivate,
              isContract: template.isContract,
              body: template.body,
            }}
            onDone={() => setOpen(false)}
          />
        </div>
      ) : null}
    </li>
  );
}
