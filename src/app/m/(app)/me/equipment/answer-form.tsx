"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MAX_WRONG_NOTE, WRONG_REASONS, WRONG_REASON_LABELS } from "@/lib/equipment";
import { answerEquipmentAction } from "@/server/people/own-equipment-actions";

/** "I received this", one tap; "This is wrong" asks what, from a list. */
export function AnswerHandOver({
  movementId,
  label,
  saidWrong,
  onPaper = false,
}: {
  movementId: string;
  label: string;
  saidWrong: boolean;
  /** Settled by a signed form: only "This is wrong" is left to say. */
  onPaper?: boolean;
}) {
  const router = useRouter();
  const [wrong, setWrong] = useState(false);
  const [why, setWhy] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  function send(input: Record<string, unknown>) {
    setError(undefined);
    start(async () => {
      try {
        const r = await answerEquipmentAction({ movementId, ...input });
        if (!r.ok) return setError(r.message);
        setWrong(false);
        router.refresh();
      } catch {
        setError("No connection. Try again when you're online.");
      }
    });
  }
  if (wrong) {
    return (
      <form
        noValidate
        aria-label={`What is wrong: ${label}`}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          const f = Object.fromEntries(new FormData(event.currentTarget));
          send({ received: false, why, note: f.note });
        }}
      >
        <SelectField
          label="What is wrong?"
          name="why"
          placeholder="Choose"
          value={why}
          onChange={(e) => setWhy(e.target.value)}
          options={WRONG_REASONS.map((r) => ({ value: r, label: WRONG_REASON_LABELS[r] }))}
        />
        <Field
          label={why === "other" ? "Say what" : "Anything to add? (optional)"}
          name="note"
          maxLength={MAX_WRONG_NOTE}
          autoComplete="off"
          hint="Your managers read this. No phone or ID numbers."
        />
        <FormAlert message={error} />
        <div className="flex flex-wrap gap-2">
          <Button type="submit" className="h-12 rounded-lg px-5" disabled={pending}>
            {pending ? "Sending…" : "Send"}
          </Button>
          <Button
            type="button"
            variant="ghost"
            className="h-12 rounded-lg"
            onClick={() => setWrong(false)}
          >
            Cancel
          </Button>
        </div>
      </form>
    );
  }
  return (
    <div className="flex flex-col gap-2 pt-1">
      <div className="flex flex-wrap gap-2">
        {onPaper ? null : (
          <Button
            type="button"
            className="h-12 flex-1 rounded-lg px-5"
            disabled={pending}
            aria-label={`I received this: ${label}`}
            onClick={() => send({ received: true })}
          >
            {pending ? "Sending…" : "I received this"}
          </Button>
        )}
        {saidWrong ? null : (
          <Button
            type="button"
            variant="outline"
            className="h-12 rounded-lg"
            disabled={pending}
            aria-label={`This is wrong: ${label}`}
            onClick={() => setWrong(true)}
          >
            This is wrong
          </Button>
        )}
      </div>
      <FormAlert message={error} />
    </div>
  );
}
