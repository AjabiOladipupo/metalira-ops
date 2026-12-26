"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { MIN_ANSWERS } from "@/lib/surveys";
import { closeSurveyAction, deleteSurveyAction, openSurveyAction } from "@/server/surveys/actions";

const ASK = {
  open: {
    button: "Open the survey",
    text: "Who is asked is fixed now, and the questions can't be changed after this. Save any change first.",
    confirm: "Open it",
    action: openSurveyAction,
  },
  close: {
    button: "Close the survey",
    text: `Closing is final. With fewer than ${MIN_ANSWERS} answers, they're deleted without anyone seeing them.`,
    confirm: "Close it",
    action: closeSurveyAction,
  },
  delete: {
    button: "Delete draft",
    text: "The draft and its questions are deleted.",
    confirm: "Delete it",
    action: deleteSurveyAction,
  },
} as const;

/** One step on a survey (slice 5.5), asked before it is taken. */
export function SurveyControl({ id, step }: { id: string; step: keyof typeof ASK }) {
  const router = useRouter();
  const [asking, setAsking] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const ask = ASK[step];

  function go() {
    setError(undefined);
    start(async () => {
      const result = await ask.action({ id });
      if (!result.ok) return setError(result.message);
      setAsking(false);
      if (step === "delete") router.push("/app/surveys");
      else router.refresh();
    });
  }

  return (
    <div className="flex flex-col gap-3">
      {asking ? (
        <div
          role="alertdialog"
          aria-label={ask.button}
          className="flex max-w-xl flex-col gap-3 rounded-xl bg-surface p-4"
        >
          <p className="m-0 text-sm">{ask.text}</p>
          <div className="flex flex-wrap gap-3">
            <Button type="button" disabled={pending} onClick={go}>
              {ask.confirm}
            </Button>
            <Button type="button" variant="outline" onClick={() => setAsking(false)}>
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          variant={step === "delete" ? "outline" : "default"}
          className="h-11 self-start rounded-lg px-5"
          onClick={() => setAsking(true)}
        >
          {ask.button}
        </Button>
      )}
      <FormAlert message={error} />
    </div>
  );
}
