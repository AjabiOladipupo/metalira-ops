"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  MAX_QUESTIONS,
  MIN_ANSWERS,
  MIN_GROUP,
  QUESTION_KINDS,
  type QuestionKind,
} from "@/lib/surveys";
import { saveSurveyAction } from "@/server/surveys/actions";

export interface DraftSurvey {
  id: string | null;
  title: string;
  intro: string;
  groupId: string;
  questions: { kind: QuestionKind; prompt: string; options: string }[];
}

export const EMPTY_DRAFT: DraftSurvey = {
  id: null,
  title: "",
  intro: "",
  groupId: "",
  questions: [{ kind: "scale", prompt: "", options: "" }],
};

/** Writes or changes a draft survey (slice 5.5). Choices are typed one to a line. */
export function SurveyForm({
  draft,
  groups,
}: {
  draft: DraftSurvey;
  groups: { id: string; name: string }[];
}) {
  const router = useRouter();
  const [form, setForm] = useState(draft);
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();

  function change(next: Partial<DraftSurvey>) {
    setSaved(false);
    setForm((now) => ({ ...now, ...next }));
  }
  function changeQuestion(at: number, next: Partial<DraftSurvey["questions"][number]>) {
    change({ questions: form.questions.map((q, i) => (i === at ? { ...q, ...next } : q)) });
  }

  function save(e: React.FormEvent) {
    e.preventDefault();
    setError(undefined);
    start(async () => {
      const result = await saveSurveyAction({
        id: form.id,
        title: form.title,
        intro: form.intro,
        audience: form.groupId ? "group" : "everyone",
        groupId: form.groupId || null,
        questions: form.questions.map((q) => ({
          kind: q.kind,
          prompt: q.prompt,
          options: q.kind === "choice" ? q.options.split("\n").filter((o) => o.trim()) : [],
        })),
      });
      if (!result.ok) return setError(result.message);
      if (form.id) {
        setSaved(true);
        router.refresh();
      } else router.push(`/app/surveys/${result.result}`);
    });
  }

  return (
    <form noValidate onSubmit={save} className="flex w-full max-w-2xl flex-col gap-4">
      <Field
        label="Title"
        value={form.title}
        maxLength={100}
        onChange={(e) => change({ title: e.target.value })}
      />
      <Field
        label="A line to introduce it (optional)"
        value={form.intro}
        maxLength={500}
        onChange={(e) => change({ intro: e.target.value })}
      />
      <SelectField
        data-kept
        label="Who is asked"
        value={form.groupId}
        onChange={(e) => change({ groupId: e.target.value })}
        options={[
          { value: "", label: "Everyone who has signed in" },
          ...groups.map((g) => ({ value: g.id, label: `Group: ${g.name}` })),
        ]}
        hint={`Everyone: at least ${MIN_ANSWERS} people who have signed in. A group: at least ${MIN_GROUP}. Results need ${MIN_ANSWERS} answers.`}
      />
      {form.questions.map((q, i) => (
        <fieldset key={i} className="m-0 flex flex-col gap-3 rounded-xl border border-line p-4">
          <legend className="px-1 text-sm font-semibold">Question {i + 1}</legend>
          <Field
            label="Question"
            value={q.prompt}
            maxLength={200}
            onChange={(e) => changeQuestion(i, { prompt: e.target.value })}
          />
          <SelectField
            data-kept
            label="Answered with"
            value={q.kind}
            onChange={(e) => changeQuestion(i, { kind: e.target.value as QuestionKind })}
            options={QUESTION_KINDS}
          />
          {q.kind === "choice" ? (
            <label className="flex flex-col gap-1.5">
              <span className="text-[13px] font-medium">Choices, one to a line (2 to 8)</span>
              <textarea
                data-kept
                rows={4}
                value={q.options}
                onChange={(e) => changeQuestion(i, { options: e.target.value })}
                className="w-full rounded-lg border border-line bg-background p-3 text-[15px]"
              />
            </label>
          ) : null}
          {form.questions.length > 1 ? (
            <Button
              type="button"
              variant="outline"
              className="self-start"
              onClick={() => change({ questions: form.questions.filter((_, n) => n !== i) })}
            >
              Remove question {i + 1}
            </Button>
          ) : null}
        </fieldset>
      ))}
      <FormAlert message={error} />
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={pending} className="h-11 rounded-lg px-5">
          {pending ? "Saving" : "Save draft"}
        </Button>
        {form.questions.length < MAX_QUESTIONS ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg px-5"
            onClick={() =>
              change({ questions: [...form.questions, { kind: "scale", prompt: "", options: "" }] })
            }
          >
            Add a question
          </Button>
        ) : null}
        <span role="status" className="text-sm font-medium">
          {saved ? "Saved." : null}
        </span>
      </div>
    </form>
  );
}
