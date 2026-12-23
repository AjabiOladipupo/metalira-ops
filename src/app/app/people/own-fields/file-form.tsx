"use client";

import { useActionState, useId, useState } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { keepForm } from "@/lib/keep-form";
import { ownFieldFileAction, type OwnFieldFileState } from "@/server/people/own-fields-actions";

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

function Buttons({ changes }: { changes: number | null }) {
  const { pending } = useFormStatus();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="submit"
        name="intent"
        value="check"
        variant={changes ? "outline" : "default"}
        disabled={pending}
        className="h-11 rounded-lg px-5"
      >
        {pending ? "Working…" : changes === null ? "Check the file" : "Check again"}
      </Button>
      {changes ? (
        <Button
          type="submit"
          name="intent"
          value="save"
          disabled={pending}
          className="h-11 rounded-lg px-5"
        >
          Save {count(changes, "answer", "answers")}
        </Button>
      ) : null}
    </div>
  );
}

/** The first press shows what would change; the second saves exactly that. */
export function OwnFieldFileForm() {
  const [state, action] = useActionState<OwnFieldFileState, FormData>(ownFieldFileAction, null);
  // Another file means another check. The browser keeps the chosen file between the two presses.
  const [changedAfter, setChangedAfter] = useState<OwnFieldFileState>(null);
  const id = useId();
  const preview = state?.preview && state !== changedAfter ? state.preview : null;
  return (
    <form
      action={action}
      onReset={keepForm(state)}
      aria-label="Fill in from a file"
      className="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium">
          CSV or Excel (.xlsx), under 2 MB
        </label>
        <input
          id={id}
          type="file"
          name="file"
          required
          accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
          onChange={() => setChangedAfter(state)}
          className="w-full max-w-md rounded-lg border border-line p-2 text-sm file:mr-3 file:h-9 file:cursor-pointer file:rounded-md file:border-0 file:bg-surface file:px-3 file:text-foreground"
        />
      </div>
      {state && !state.ok ? (
        <FormAlert
          message={state.formError ?? Object.values(state.fieldErrors ?? {}).find(Boolean)}
        />
      ) : null}
      {state?.ok && state.message ? (
        <p role="status" className="m-0 text-sm font-medium">
          {state.message}
        </p>
      ) : null}
      {preview ? (
        <div className="flex flex-col gap-4" data-testid="own-field-preview">
          <input type="hidden" name="digest" value={preview.digest} />
          <p role="status" className="m-0 text-base font-semibold">
            {preview.changes === 0
              ? "Nothing changes: everyone already has these answers."
              : `${count(preview.changes, "answer changes", "answers change")} for ${count(preview.people, "person", "people")}`}
          </p>
          <div className="flex flex-col gap-1 text-sm text-fg-muted">
            <p className="m-0">Read: {preview.columns.join(", ")}.</p>
            {preview.ignored.length > 0 ? (
              <p className="m-0">Ignored: {preview.ignored.join(", ")}.</p>
            ) : null}
          </div>
          {preview.problems.length > 0 ? (
            <section aria-labelledby={`${id}-problems`} className="flex flex-col gap-2">
              <h2 id={`${id}-problems`} className="m-0 text-sm font-semibold">
                Left out · {preview.problems.length + preview.moreProblems}
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {preview.problems.map((p, i) => (
                  <li key={i} className="break-words">
                    Row {p.row}: {p.message}
                  </li>
                ))}
                {preview.moreProblems > 0 ? (
                  <li className="text-fg-muted">And {preview.moreProblems} more.</li>
                ) : null}
              </ul>
            </section>
          ) : null}
          {preview.shown.length > 0 ? (
            <ul
              aria-label="What changes"
              className="m-0 flex list-none flex-col divide-y divide-line rounded-xl border border-line p-0"
            >
              {preview.shown.map((s, i) => (
                <li
                  key={i}
                  className="flex flex-wrap justify-between gap-x-4 gap-y-0.5 px-4 py-2.5 text-sm"
                >
                  <span className="min-w-0 break-words">
                    <span className="font-medium">{s.name}</span>{" "}
                    <span className="text-fg-muted">
                      {s.staffId} · {s.field}
                    </span>
                  </span>
                  <span className="min-w-0 break-words">
                    {s.was === null ? "" : <span className="text-fg-muted">{s.was} → </span>}
                    {s.becomes}
                  </span>
                </li>
              ))}
              {preview.changes > preview.shown.length ? (
                <li className="px-4 py-2.5 text-sm text-fg-muted">
                  And {(preview.changes - preview.shown.length).toLocaleString("en-NG")} more.
                </li>
              ) : null}
            </ul>
          ) : null}
        </div>
      ) : null}
      <Buttons changes={preview ? preview.changes : null} />
    </form>
  );
}
