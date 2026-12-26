"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { ANONYMITY_NOTICE, askedLine, type MySurvey, type SurveyQuestion } from "@/lib/surveys";
import { submitSurveyAction } from "@/server/surveys/actions";

/** The surveys waiting for one person (slice 5.5): the anonymity notice, then the questions. */
export function SurveyAnswerList({
  surveys,
  from,
}: {
  surveys: MySurvey[];
  from: "worker" | "manager";
}) {
  if (surveys.length === 0) {
    return (
      <p className="m-0 text-[15px] text-fg-muted" data-testid="surveys-none">
        No survey is waiting for you.
      </p>
    );
  }
  return (
    <ul className="m-0 flex list-none flex-col gap-4 p-0">
      {surveys.map((s) => (
        <li key={s.id} className="rounded-xl border border-line p-4">
          <SurveyAnswerForm survey={s} from={from} />
        </li>
      ))}
    </ul>
  );
}

function SurveyAnswerForm({ survey, from }: { survey: MySurvey; from: "worker" | "manager" }) {
  const [answers, setAnswers] = useState<Record<string, number | boolean | string>>({});
  const [error, setError] = useState<string>();
  const [sent, setSent] = useState(survey.answered);
  const [pending, start] = useTransition();

  function send(e: React.FormEvent) {
    e.preventDefault();
    const given = Object.fromEntries(Object.entries(answers).filter(([, v]) => v !== ""));
    if (Object.keys(given).length === 0) return setError("Answer at least one question.");
    setError(undefined);
    start(async () => {
      const result = await submitSurveyAction({ from, id: survey.id, answers: given });
      if (result.ok) {
        setAnswers({});
        setSent(true);
      } else setError(result.message);
    });
  }

  return (
    <div className="flex flex-col gap-3">
      <h2 className="m-0 text-base font-semibold break-words">{survey.title}</h2>
      {sent ? (
        <p role="status" className="m-0 text-sm font-medium">
          Sent. Thank you.
        </p>
      ) : (
        <form noValidate onSubmit={send} className="flex flex-col gap-4">
          {survey.intro ? <p className="m-0 text-sm break-words">{survey.intro}</p> : null}
          <ul
            className="m-0 flex list-disc flex-col gap-1 rounded-lg bg-surface py-3 pr-3 pl-7 text-sm"
            data-testid="survey-anonymity"
          >
            <li>{askedLine(survey.asked, survey.group)}</li>
            {ANONYMITY_NOTICE.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
          {survey.questions.map((q, i) => (
            <Question
              key={q.id}
              number={i + 1}
              question={q}
              value={answers[q.id]}
              onChange={(v) => setAnswers((now) => ({ ...now, [q.id]: v }))}
            />
          ))}
          <FormAlert message={error} />
          <Button type="submit" disabled={pending} className="h-11 rounded-lg px-5 sm:self-start">
            {pending ? "Sending" : "Send answers"}
          </Button>
        </form>
      )}
    </div>
  );
}

function Question({
  number,
  question,
  value,
  onChange,
}: {
  number: number;
  question: SurveyQuestion;
  value: number | boolean | string | undefined;
  onChange: (value: number | boolean | string) => void;
}) {
  const legend = `${number}. ${question.prompt}`;
  if (question.kind === "text") {
    return (
      <label className="flex flex-col gap-1.5">
        <span className="text-[15px] font-medium break-words">{legend}</span>
        <textarea
          data-kept
          rows={3}
          maxLength={500}
          value={typeof value === "string" ? value : ""}
          onChange={(e) => onChange(e.target.value)}
          className="w-full rounded-lg border border-line bg-background p-3 text-base"
        />
      </label>
    );
  }
  const choices: { label: string; value: number | boolean }[] =
    question.kind === "scale"
      ? [1, 2, 3, 4, 5].map((n) => ({ label: String(n), value: n }))
      : question.kind === "yesno"
        ? [
            { label: "Yes", value: true },
            { label: "No", value: false },
          ]
        : question.options.map((label, index) => ({ label, value: index }));
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[15px] font-medium break-words">{legend}</legend>
      {question.kind === "scale" ? (
        <span className="text-xs text-fg-muted">1 is the lowest, 5 the highest.</span>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {choices.map((c) => (
          <label
            key={c.label}
            className="flex min-h-11 min-w-11 cursor-pointer items-center gap-2 rounded-lg border border-line px-3 text-[15px] break-words"
          >
            <input
              data-kept
              type="radio"
              name={question.id}
              checked={value === c.value}
              onChange={() => onChange(c.value)}
              className="size-[18px] accent-foreground"
            />
            {c.label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
