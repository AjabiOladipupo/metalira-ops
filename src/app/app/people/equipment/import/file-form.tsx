"use client";

import Link from "next/link";
import { useActionState, useId, useState } from "react";
import { useFormStatus } from "react-dom";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { useSay } from "@/components/words";
import { keepForm } from "@/lib/keep-form";
import { equipmentFileAction, type EquipmentFileState } from "@/server/people/equipment-actions";

const count = (n: number, one: string, many: string) =>
  `${n.toLocaleString("en-NG")} ${n === 1 ? one : many}`;

function Buttons({ rows }: { rows: number | null }) {
  const { pending } = useFormStatus();
  return (
    <div className="flex flex-wrap items-center gap-3">
      <Button
        type="submit"
        name="intent"
        value="check"
        variant={rows ? "outline" : "default"}
        disabled={pending}
        className="h-11 rounded-lg px-5"
      >
        {pending ? "Working…" : rows === null ? "Check the file" : "Check again"}
      </Button>
      {rows ? (
        <Button
          type="submit"
          name="intent"
          value="save"
          disabled={pending}
          className="h-11 rounded-lg px-5"
        >
          Save
        </Button>
      ) : null}
    </div>
  );
}

/** The first press says what saving would do; Save does exactly that, or refuses. */
export function EquipmentFileForm() {
  const [state, action] = useActionState<EquipmentFileState, FormData>(equipmentFileAction, null);
  // Another file means another check.
  const [changedAfter, setChangedAfter] = useState<EquipmentFileState>(null);
  const id = useId();
  const say = useSay();
  const done = state?.ok && state.saved ? state : null;
  const check = state?.ok && !state.saved && state !== changedAfter ? state : null;
  const shown = check ?? done;
  const c = shown?.counts;
  return (
    <form
      action={action}
      // A checked file stays chosen for Save.
      onReset={keepForm(check ? { ok: false } : state)}
      aria-label="Import equipment"
      className="flex flex-col gap-5"
    >
      <div className="flex flex-col gap-1.5">
        <label htmlFor={id} className="text-[13px] font-medium">
          CSV or Excel (.xlsx), under 1 MB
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
      {state && !state.ok ? <FormAlert message={state.message} /> : null}
      {check ? (
        <>
          <input type="hidden" name="expected" value={JSON.stringify(check.counts)} />
          <input type="hidden" name="press" value={check.press} />
        </>
      ) : null}
      {shown && c ? (
        <div className="flex flex-col gap-3" data-testid="equipment-file-check">
          <p role="status" className="m-0 text-base font-semibold">
            {done ? "Saved: " : ""}
            {count(c.items, "item", "items")} {done ? "added" : "to add"}, {c.given} with people,{" "}
            {say`${c.placed} at {a site}.`}
          </p>
          <p className="m-0 text-sm">
            {c.people === 0
              ? "Nobody is asked to confirm anything."
              : done
                ? `${count(c.people, "person is", "people are")} asked in the app to say they received what is under their name.`
                : `${count(c.people, "person", "people")} will be asked in the app to say they received what is under their name. Nothing is confirmed for them.`}
          </p>
          {c.values_left_out > 0 ? (
            <p className="m-0 text-sm">
              {count(c.values_left_out, "cost", "costs")} left out: an owner or an operations
              manager sets what an item cost.
            </p>
          ) : null}
          {shown.ignored.length > 0 ? (
            <p className="m-0 text-sm text-fg-muted">
              Columns ignored: {shown.ignored.join(", ")}.
            </p>
          ) : null}
          {shown.problems.length > 0 ? (
            <section aria-labelledby={`${id}-problems`} className="flex flex-col gap-2">
              <h2 id={`${id}-problems`} className="m-0 text-sm font-semibold">
                Left out · {shown.problems.length}
              </h2>
              <ul className="m-0 flex list-none flex-col gap-1 p-0 text-sm">
                {shown.problems.slice(0, 50).map((p, i) => (
                  <li key={i} className="break-words">
                    Row {p.line}: {p.problem}
                  </li>
                ))}
                {shown.problems.length > 50 ? (
                  <li className="text-fg-muted">And {shown.problems.length - 50} more.</li>
                ) : null}
              </ul>
            </section>
          ) : null}
          {done ? (
            <Link
              href="/app/people/equipment"
              className="inline-flex min-h-11 items-center self-start"
            >
              See the register
            </Link>
          ) : null}
        </div>
      ) : null}
      <Buttons
        rows={check ? check.counts.items + check.counts.given + check.counts.placed : null}
      />
    </form>
  );
}
