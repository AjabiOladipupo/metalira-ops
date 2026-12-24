"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MAX_LETTER_REASON } from "@/lib/letters";
import {
  letterOnPaperAction,
  remindLettersAction,
  stopPolicyAction,
  withdrawLetterAction,
} from "@/server/people/letter-actions";

type Result = { ok: true } | { ok: false; message: string };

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

/** "Remind": one notice in the app each, and an email within the day's limits. */
export function RemindButton({
  letterIds,
  label = "Remind",
  name,
}: {
  letterIds: readonly string[];
  label?: string;
  /** For a screen reader: "Remind Musa Ibrahim of Leave policy". */
  name?: string;
}) {
  const { save, error, pending } = useSave();
  const [done, setDone] = useState<string | null>(null);
  if (done) {
    return (
      <span role="status" className="text-sm font-medium">
        {done}
      </span>
    );
  }
  return (
    <span className="flex flex-col gap-1">
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg"
        disabled={pending}
        aria-label={name ? `Remind ${name}` : undefined}
        onClick={() =>
          save(
            () => remindLettersAction({ letterIds }),
            (r) => setDone(r.message),
          )
        }
      >
        {pending ? "Reminding…" : label}
      </Button>
      <FormAlert message={error} />
    </span>
  );
}

/** Stops a policy going to people who join, and may take it back from everybody who hasn't answered. */
export function StopSendForm({
  policySendId,
  name,
  joiners,
}: {
  policySendId: string;
  name: string;
  joiners: boolean;
}) {
  const { save, error, pending } = useSave();
  const [step, setStep] = useState<"stop" | "withdraw" | null>(null);
  const [done, setDone] = useState<string | null>(null);
  if (done) {
    return (
      <span role="status" className="text-sm font-medium">
        {done}
      </span>
    );
  }
  if (step === null) {
    return (
      <span className="flex flex-wrap gap-2">
        {joiners ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg"
            aria-label={`Stop ${name} for people who join`}
            onClick={() => setStep("stop")}
          >
            Stop for people who join
          </Button>
        ) : null}
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          aria-label={`Take ${name} back`}
          onClick={() => setStep("withdraw")}
        >
          Take it back
        </Button>
      </span>
    );
  }
  const withdraw = step === "withdraw";
  return (
    <form
      noValidate
      aria-label={withdraw ? `Take ${name} back` : `Stop ${name}`}
      className="flex w-full flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const reason = String(new FormData(event.currentTarget).get("reason") ?? "");
        save(
          () => stopPolicyAction({ policySendId, withdraw, reason }),
          (r) =>
            setDone(
              withdraw
                ? `Taken back from ${r.withdrawn.toLocaleString("en-NG")} who hadn't answered.`
                : "Stopped.",
            ),
        );
      }}
    >
      <p className="m-0 text-sm">
        {withdraw
          ? "It closes for everybody who hasn't answered it, and no longer goes to people who join. Answers already given stay."
          : "People who join from now on don't get it. Everybody who has it keeps it."}
      </p>
      {withdraw ? (
        <Field
          label="Why"
          name="reason"
          maxLength={MAX_LETTER_REASON}
          autoComplete="off"
          hint="They read this in the app."
        />
      ) : null}
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Saving…" : withdraw ? "Take it back" : "Stop"}
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 rounded-lg"
          onClick={() => setStep(null)}
        >
          Cancel
        </Button>
      </div>
    </form>
  );
}

/** Takes back one letter nobody has signed. The person reads the reason. */
export function WithdrawLetterForm({ letterId, person }: { letterId: string; person: string }) {
  const { save, error, pending } = useSave();
  const [open, setOpen] = useState(false);
  if (!open) {
    return (
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg"
        onClick={() => setOpen(true)}
      >
        Withdraw
      </Button>
    );
  }
  return (
    <form
      noValidate
      aria-label="Withdraw the letter"
      className="flex w-full max-w-xl flex-col gap-3 rounded-xl bg-surface p-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = new FormData(event.currentTarget);
        save(
          () =>
            withdrawLetterAction({
              letterId,
              reason: f.get("reason"),
              wrongPerson: f.get("kind") === "wrong_person",
            }),
          () => setOpen(false),
        );
      }}
    >
      <SelectField
        label="What is wrong"
        name="kind"
        defaultValue="mistake"
        options={[
          { value: "mistake", label: "Sent by mistake, or the wording is wrong" },
          { value: "wrong_person", label: "It is about somebody else" },
        ]}
        hint={`If it is about somebody else, the app and a copy of ${person}'s data say only that a letter was sent and taken back, when and by whom.`}
      />
      <Field
        label="Why"
        name="reason"
        maxLength={MAX_LETTER_REASON}
        autoComplete="off"
        hint="If it was a mistake, they read this in the app. If it is about somebody else, they don't. Don't name anybody."
      />
      <FormAlert message={error} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" className="h-11 rounded-lg" disabled={pending}>
          {pending ? "Withdrawing…" : "Withdraw the letter"}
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

/** "They signed on paper": points the letter at the scan in the person's Documents. */
export function OnPaperForm({
  letterId,
  scans,
}: {
  letterId: string;
  scans: readonly { value: string; label: string }[];
}) {
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Signed on paper"
      className="flex max-w-xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const documentId = new FormData(event.currentTarget).get("documentId");
        save(() => letterOnPaperAction({ letterId, documentId }));
      }}
    >
      <SelectField label="The scan" name="documentId" options={scans} />
      <FormAlert message={error} />
      <Button
        type="submit"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending}
      >
        {pending ? "Saving…" : "Mark as signed on paper"}
      </Button>
    </form>
  );
}
