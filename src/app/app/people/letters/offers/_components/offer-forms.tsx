"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MAX_OFFER_REASON, OFFERS_PATH, type OfferFacts } from "@/lib/offers";
import {
  closeOfferAction,
  joinOfferAction,
  newOfferLinkAction,
  withdrawOfferAction,
} from "@/server/people/offer-actions";

type Result = { ok: true; message?: string } | { ok: false; message: string };

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string | undefined>();
  const [done, setDone] = useState<string | undefined>();
  const [pending, start] = useTransition();
  function save(run: () => Promise<Result>) {
    setError(undefined);
    setDone(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        setDone(r.message);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return { save, error, done, pending };
}

export function NewLinkButton({ offerId, left }: { offerId: string; left: number }) {
  const { save, error, done, pending } = useSave();
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending || left === 0}
        onClick={() => save(() => newOfferLinkAction({ offerId }))}
      >
        {pending ? "Sending…" : "Send a new link"}
      </Button>
      <span className="text-[13px] text-fg-muted">
        {left === 0
          ? "This offer has had its 5 links. Withdraw it and send a new one."
          : `The link before stops working once this one is sent. ${left} left for this offer.`}
      </span>
      {done ? (
        <span role="status" className="text-sm font-medium" data-testid="link-sent">
          {done}
        </span>
      ) : null}
      <FormAlert message={error} />
    </div>
  );
}

export function WithdrawOfferForm({ offerId }: { offerId: string }) {
  const { save, error, pending } = useSave();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11 self-start rounded-lg"
        onClick={() => setOpen(true)}
      >
        Withdraw
      </Button>
    );
  }
  return (
    <form
      noValidate
      aria-label="Withdraw the offer"
      className="flex w-full max-w-xl flex-col gap-4 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        save(() =>
          withdrawOfferAction({
            offerId,
            wrongAddress: f.get("kind") === "wrong_address",
            reason: f.get("reason"),
          }),
        );
      }}
    >
      <SelectField
        label="What happened"
        name="kind"
        defaultValue="taken_back"
        options={[
          { value: "taken_back", label: "We took it back" },
          { value: "wrong_address", label: "It went to the wrong address" },
        ]}
        hint="With the wrong address, every link ends at once and the page tells whoever has one nothing."
      />
      <Field
        label="Why"
        name="reason"
        autoComplete="off"
        maxLength={MAX_OFFER_REASON}
        hint="For your own records. They don't see it."
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-3">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Saving…" : "Withdraw the offer"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setOpen(false)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

export function CloseOfferForm({ offerId }: { offerId: string }) {
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="They aren't joining"
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save(() =>
          closeOfferAction({ offerId, note: new FormData(event.currentTarget).get("note") }),
        );
      }}
    >
      <Field
        label="Why aren't they joining?"
        name="note"
        autoComplete="off"
        maxLength={MAX_OFFER_REASON}
      />
      <FormAlert message={error} />
      <Button
        type="submit"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending}
      >
        {pending ? "Saving…" : "Close the offer"}
      </Button>
    </form>
  );
}

/** "This is them", for a record whose address is proven to be the one the offer went to. */
export function JoinOfferButtons({
  offerId,
  offered,
  people,
}: {
  offerId: string;
  /** The name on the offer. */
  offered: string;
  people: OfferFacts["people"];
}) {
  const { save, error, pending } = useSave();
  const [ticked, setTicked] = useState<readonly string[]>([]);
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="offer-people">
        {people.map((p) => (
          <li
            key={p.worker_id}
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-line px-4 py-3"
          >
            <span className="flex min-w-0 flex-col gap-0.5">
              <span className="text-[15px] font-semibold break-words">
                {p.name}, {p.staff_id}
              </span>
              <span className="text-sm text-fg-muted">
                {p.proven
                  ? "They joined through an invite sent to this address, or sign in with it."
                  : "This address was only typed on their record. Email them their app invite. Once they use it, come back."}
              </span>
            </span>
            {p.proven && !p.same_name ? (
              <label className="flex min-h-11 w-full cursor-pointer items-center gap-3 text-sm">
                <input
                  type="checkbox"
                  data-kept
                  checked={ticked.includes(p.worker_id)}
                  onChange={(e) =>
                    setTicked((t) =>
                      e.target.checked ? [...t, p.worker_id] : t.filter((id) => id !== p.worker_id),
                    )
                  }
                  className="size-[18px] shrink-0 accent-foreground"
                />
                The offer names {offered}. I checked that {p.name} is the same person
              </label>
            ) : null}
            {p.proven ? (
              <Button
                type="button"
                className="h-11 rounded-lg"
                disabled={pending || (!p.same_name && !ticked.includes(p.worker_id))}
                onClick={() =>
                  save(() =>
                    joinOfferAction({
                      offerId,
                      workerId: p.worker_id,
                      otherName: ticked.includes(p.worker_id),
                    }),
                  )
                }
              >
                {pending ? "Sending…" : "This is them: send it to sign"}
              </Button>
            ) : null}
          </li>
        ))}
      </ul>
      <FormAlert message={error} />
    </div>
  );
}

/** A copy of what is held about somebody who never joined, for them. Posted, so it can't be a link. */
export function PersonCopyForm({ offerId }: { offerId: string }) {
  const [checked, setChecked] = useState(false);
  return (
    <form
      method="post"
      action={`${OFFERS_PATH}/${offerId}/copy`}
      className="flex max-w-xl flex-col gap-3"
    >
      <label className="flex min-h-11 cursor-pointer items-center gap-3 text-[15px]">
        <input
          type="checkbox"
          name="checked"
          value="yes"
          data-kept
          checked={checked}
          onChange={(e) => setChecked(e.target.checked)}
          className="size-[18px] shrink-0 accent-foreground"
        />
        I checked that whoever is asking is this person
      </label>
      <Button
        type="submit"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={!checked}
      >
        Download the copy
      </Button>
    </form>
  );
}

/** An answer that somebody else gave: every link ends, and the answer stays as it was. */
export function WrongAddressForm({ offerId }: { offerId: string }) {
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="It went to the wrong address"
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save(() =>
          withdrawOfferAction({
            offerId,
            wrongAddress: true,
            reason: new FormData(event.currentTarget).get("reason"),
          }),
        );
      }}
    >
      <Field
        label="What happened"
        name="reason"
        autoComplete="off"
        maxLength={MAX_OFFER_REASON}
        hint="Every link ends at once. The answer stays on record. Then send a new offer to the right address."
      />
      <FormAlert message={error} />
      <Button
        type="submit"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending}
      >
        {pending ? "Saving…" : "End every link"}
      </Button>
    </form>
  );
}
