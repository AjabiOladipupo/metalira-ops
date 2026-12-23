"use client";

import Link from "next/link";
import { useActionState, useState } from "react";

import { FormAlert, SubmitButton } from "@/components/form";
import { personHref } from "@/lib/person-tabs";
import { CARDS_AT_ONCE } from "@/lib/id-cards";
import { keepForm } from "@/lib/keep-form";
import { makeIdCardsAction } from "@/server/people/id-card-actions";

export interface ReadyPerson {
  workerId: string;
  photoId: string;
  name: string;
  detail: string;
  url: string | null;
  /** The viewer's own picture: somebody else confirms it. */
  own: boolean;
}

/** Up to 50 pictures, each ticked by hand after looking at it. There is no "tick all". */
export function MakeManyForm({ people }: { people: ReadyPerson[] }) {
  const [state, submit] = useActionState(makeIdCardsAction, null);
  const [ticked, setTicked] = useState(0);
  return (
    <form
      action={submit}
      className="flex flex-col gap-4"
      data-testid="make-id-cards"
      onChange={(e) =>
        setTicked(e.currentTarget.querySelectorAll('input[name="people"]:checked').length)
      }
      onReset={(e) => {
        keepForm(state)(e);
        if (!e.defaultPrevented) setTicked(0);
      }}
    >
      <p className="m-0 max-w-2xl text-sm">
        Look at each picture. Tick it if it is that person and the face is clear. Up to{" "}
        {CARDS_AT_ONCE} at a time.
      </p>
      {people.length > 0 ? (
        <ul className="m-0 grid list-none grid-cols-2 gap-3 p-0 sm:grid-cols-3 lg:grid-cols-5">
          {people.map((p) => (
            <li key={p.workerId}>
              <label className="flex h-full cursor-pointer flex-col gap-2 rounded-xl border border-line p-3 text-sm has-checked:border-foreground has-checked:bg-surface has-disabled:cursor-default">
                {p.url ? (
                  // eslint-disable-next-line @next/next/no-img-element -- a short-lived signed link
                  <img
                    src={p.url}
                    alt={`${p.name}'s picture`}
                    className="aspect-square w-full rounded-lg object-cover"
                  />
                ) : (
                  <span className="grid aspect-square w-full place-items-center rounded-lg bg-surface p-2 text-center text-fg-muted">
                    The picture didn&apos;t load
                  </span>
                )}
                <span className="flex min-w-0 flex-1 flex-col">
                  <span className="font-semibold break-words">{p.name}</span>
                  <span className="break-words text-fg-muted">{p.detail}</span>
                </span>
                {p.own ? (
                  <span className="text-fg-muted">
                    This is you. Open{" "}
                    <Link href={personHref(p.workerId, "id-card")}>your page</Link>.
                  </span>
                ) : (
                  <span className="flex min-h-8 items-center gap-2 font-medium">
                    <input
                      type="checkbox"
                      name="people"
                      value={`${p.workerId}:${p.photoId}`}
                      disabled={!p.url}
                      aria-label={`${p.name}: it is them, and the face is clear`}
                      className="size-5 accent-foreground"
                    />
                    It&apos;s them
                  </span>
                )}
              </label>
            </li>
          ))}
        </ul>
      ) : null}
      {state?.message ? (
        state.ok ? (
          <p role="status" className="m-0 text-sm font-medium">
            {state.message}
          </p>
        ) : (
          <FormAlert message={state.message} />
        )
      ) : null}
      {state?.left?.length ? (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5 text-sm">
          {state.left.map((l, i) => (
            <li key={i}>
              {l.name}: {l.why}
            </li>
          ))}
        </ul>
      ) : null}
      {people.length > 0 ? (
        <div className="sticky bottom-0 border-t border-line bg-background py-3">
          <SubmitButton
            pendingLabel="Making the cards…"
            className="w-auto px-5"
            disabled={ticked === 0}
          >
            {ticked === 0 ? "Make cards" : `Make ${ticked} ${ticked === 1 ? "card" : "cards"}`}
          </SubmitButton>
        </div>
      ) : null}
    </form>
  );
}
