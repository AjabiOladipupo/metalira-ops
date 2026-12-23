"use client";

import { useActionState, useId, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { Input } from "@/components/ui/input";
import {
  DEFAULT_DOCUMENT_STYLE,
  DOCUMENT_COLOUR_HINTS,
  DOCUMENT_COLOUR_LABELS,
  DOCUMENT_STYLE_BLURBS,
  DOCUMENT_STYLE_LABELS,
  DOCUMENT_STYLES,
  colourProblem,
  isHexColour,
  normaliseHex,
  textOn,
  type DocumentColour,
  type DocumentStyle,
  type DocumentStyleName,
} from "@/lib/pdf-theme";
import { setDocumentStyleAction } from "@/server/pdf/document-style-actions";
import { keepForm } from "@/lib/keep-form";

import { DocumentPreview } from "./document-preview";

/**
 * Settings > Documents and PDFs (slice PDF.1): pick one of three styles and three colours, see an
 * HTML likeness at once, open a real sample PDF, save, or reset to Metalira's defaults. Owners and
 * super admins only; everyone else gets `DocumentStyleView`. The colour checks run as you type and
 * again on the server and in the database.
 */

const COLOURS: readonly DocumentColour[] = ["main", "accent", "soft"];

function sampleHref(doc: "invoice" | "payslip", choice: DocumentStyle): string {
  const q = new URLSearchParams({ doc, ...choice });
  return `/app/settings/documents/sample?${q.toString()}`;
}

function contrastNote(colour: DocumentColour, value: string): string | null {
  if (!isHexColour(value) || colour === "soft") return null;
  const { ink, ratio } = textOn(normaliseHex(value));
  return `${ink === "#FFFFFF" ? "White" : "Black"} text on it, ${ratio.toFixed(1)} to 1.`;
}

function ColourField({
  colour,
  value,
  onChange,
  serverError,
}: {
  colour: DocumentColour;
  value: string;
  onChange: (v: string) => void;
  serverError?: string;
}) {
  const id = useId();
  const problem = colourProblem(colour, value);
  const note = problem?.message ?? serverError ?? contrastNote(colour, value);
  const label = DOCUMENT_COLOUR_LABELS[colour];
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={`${id}-hex`} className="text-[13px] font-medium">
        {label}
      </label>
      <p id={`${id}-hint`} className="m-0 text-sm text-fg-muted">
        {DOCUMENT_COLOUR_HINTS[colour]}
      </p>
      <div className="flex items-center gap-2">
        <input
          data-kept
          type="color"
          aria-label={`${label} colour picker`}
          value={isHexColour(value) ? normaliseHex(value).toLowerCase() : "#000000"}
          onChange={(e) => onChange(e.target.value.toUpperCase())}
          className="size-11 shrink-0 cursor-pointer rounded-lg border border-line bg-background p-1"
        />
        <Input
          id={`${id}-hex`}
          name={colour}
          value={value}
          onChange={(e) => onChange(e.target.value.trim())}
          inputMode="text"
          autoComplete="off"
          spellCheck={false}
          maxLength={7}
          aria-invalid={problem || serverError ? true : undefined}
          aria-describedby={`${id}-hint ${id}-note`}
          className="h-11 w-full min-w-0 rounded-lg font-mono text-[15px] uppercase"
        />
      </div>
      <p
        id={`${id}-note`}
        aria-live="polite"
        className={`m-0 text-sm ${problem || serverError ? "font-medium text-foreground" : "text-fg-muted"}`}
      >
        {note}
        {problem?.suggestion ? (
          <>
            {" "}
            <button
              type="button"
              onClick={() => onChange(problem.suggestion!)}
              className="text-signal underline underline-offset-2"
            >
              Use {problem.suggestion}
            </button>
          </>
        ) : null}
      </p>
    </div>
  );
}

function SampleLinks({ choice }: { choice: DocumentStyle }) {
  return (
    <p className="m-0 flex flex-wrap gap-x-4 gap-y-1 text-sm">
      <a
        href={sampleHref("invoice", choice)}
        target="_blank"
        rel="noopener"
        className="text-signal"
      >
        Open a sample invoice PDF
      </a>
      <a
        href={sampleHref("payslip", choice)}
        target="_blank"
        rel="noopener"
        className="text-signal"
      >
        Open a sample payslip PDF
      </a>
    </p>
  );
}

export function DocumentStyleForm({
  initial,
  companyName,
}: {
  initial: DocumentStyle;
  companyName: string;
}) {
  const [state, action] = useActionState(setDocumentStyleAction, null);
  const [choice, setChoice] = useState<DocumentStyle>(initial);
  const errors = state && !state.ok ? state.fieldErrors : undefined;
  const ready = COLOURS.every((c) => colourProblem(c, choice[c]) === null);
  // The preview keeps every colour that reads and the saved one for a colour that doesn't yet.
  const pick = (c: DocumentColour) =>
    colourProblem(c, choice[c]) === null ? normaliseHex(choice[c]) : initial[c];
  const valid: DocumentStyle = {
    style: choice.style,
    main: pick("main"),
    accent: pick("accent"),
    soft: pick("soft"),
  };
  const setStyle = (style: DocumentStyleName) => setChoice((c) => ({ ...c, style }));
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      noValidate
      aria-label="PDF style and colours"
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]"
      data-testid="document-style-form"
    >
      <div className="flex min-w-0 flex-col gap-6">
        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="mb-3 text-base font-semibold">Style</legend>
          <div className="grid grid-cols-3 gap-2 sm:gap-3">
            {DOCUMENT_STYLES.map((style) => (
              <label
                key={style}
                className={`flex min-w-0 cursor-pointer flex-col gap-2 rounded-xl border p-2 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-signal sm:p-3 ${
                  choice.style === style ? "border-signal ring-1 ring-signal" : "border-line"
                }`}
              >
                <input
                  data-kept
                  type="radio"
                  name="style"
                  value={style}
                  checked={choice.style === style}
                  onChange={() => setStyle(style)}
                  className="sr-only"
                />
                <DocumentPreview choice={{ ...valid, style }} companyName={companyName} />
                <span className="text-sm font-semibold">{DOCUMENT_STYLE_LABELS[style]}</span>
                <span className="hidden text-sm text-fg-muted sm:block">
                  {DOCUMENT_STYLE_BLURBS[style]}
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <fieldset className="m-0 flex min-w-0 flex-col gap-3 border-0 p-0">
          <legend className="mb-3 text-base font-semibold">Colours</legend>
          <div className="grid grid-cols-[repeat(auto-fit,minmax(min(100%,200px),1fr))] gap-4">
            {COLOURS.map((c) => (
              <ColourField
                key={c}
                colour={c}
                value={choice[c]}
                onChange={(v) => setChoice((cur) => ({ ...cur, [c]: v }))}
                serverError={errors?.[c]}
              />
            ))}
          </div>
          <p className="m-0 text-sm text-fg-muted">
            Text colours on Main and Accent are picked for you, white or black, whichever reads
            better. Colours that would be hard to read, on screen or printed in grey, can&apos;t be
            saved.{" "}
            {choice.style === "classic"
              ? "Classic uses Main for its titles (when dark enough to read on white) and the payslip's pay box, and Soft for panels and row lines; Accent shows in Bold header and Modern minimal."
              : null}
          </p>
        </fieldset>

        <FormAlert message={state && !state.ok ? state.formError : undefined} />
        <div className="flex flex-wrap items-center gap-3">
          <SubmitButton pendingLabel="Saving…" className="w-auto px-5" disabled={!ready}>
            Save
          </SubmitButton>
          <button
            type="submit"
            name="intent"
            value="reset"
            onClick={() => setChoice(DEFAULT_DOCUMENT_STYLE)}
            className="h-11 rounded-lg border border-line px-4 text-sm hover:bg-surface"
          >
            Reset to Metalira defaults
          </button>
          <p role="status" className="m-0 text-sm text-fg-muted">
            {state?.ok ? state.message : null}
          </p>
        </div>
        <p className="m-0 text-sm text-fg-muted">
          New invoices, credit notes, receipts, payslips and service reports use what you save. PDFs
          already made keep the look they were made with.
        </p>
      </div>

      <div className="flex min-w-0 flex-col gap-3 lg:sticky lg:top-6 lg:self-start">
        <h2 className="m-0 text-base font-semibold">Preview</h2>
        <div className="mx-auto w-full max-w-[420px]" data-testid="document-style-preview">
          <DocumentPreview
            choice={valid}
            companyName={companyName}
            label={`Sample invoice in ${DOCUMENT_STYLE_LABELS[valid.style]} with Main ${valid.main}, Accent ${valid.accent} and Soft ${valid.soft}`}
          />
        </div>
        {ready ? (
          <SampleLinks choice={valid} />
        ) : (
          <p className="m-0 text-sm text-fg-muted">Fix the colours to open a sample PDF.</p>
        )}
      </div>
    </form>
  );
}

/** What everyone who can't change it sees: the style and colours in use, and the samples. */
export function DocumentStyleView({
  current,
  companyName,
}: {
  current: DocumentStyle;
  companyName: string;
}) {
  return (
    <div
      className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,420px)]"
      data-testid="document-style-readonly"
    >
      <dl className="m-0 grid grid-cols-[auto_1fr] content-start gap-x-6 gap-y-3 text-[15px]">
        <dt className="text-fg-muted">Style</dt>
        <dd className="m-0 font-semibold">{DOCUMENT_STYLE_LABELS[current.style]}</dd>
        {COLOURS.map((c) => (
          <div key={c} className="contents">
            <dt className="text-fg-muted">{DOCUMENT_COLOUR_LABELS[c]}</dt>
            <dd className="m-0 flex items-center gap-2 font-mono">
              <span
                aria-hidden
                className="inline-block size-5 rounded border border-line"
                style={{ background: current[c] }}
              />
              {current[c]}
            </dd>
          </div>
        ))}
        <dd className="col-span-2 m-0 text-sm text-fg-muted">
          Only an owner or a super admin can change how the company&apos;s PDFs look.
        </dd>
      </dl>
      <div className="flex min-w-0 flex-col gap-3">
        <h2 className="m-0 text-base font-semibold">Preview</h2>
        <div className="mx-auto w-full max-w-[420px]">
          <DocumentPreview
            choice={current}
            companyName={companyName}
            label={`Sample invoice in ${DOCUMENT_STYLE_LABELS[current.style]}`}
          />
        </div>
        <SampleLinks choice={current} />
      </div>
    </div>
  );
}
