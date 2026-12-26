"use client";

import { useId } from "react";

import { SelectField } from "@/components/form";
import type { ReviewAnswers, ReviewQuestion, ReviewScale } from "@/lib/reviews";

const TEXTAREA = "w-full rounded-lg border border-line bg-background p-3 text-[15px]";

export function TextArea({
  label,
  value,
  onChange,
  maxLength = 2000,
  hint,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  maxLength?: number;
  hint?: string;
}) {
  const id = useId();
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="text-[13px] font-medium">
        {label}
      </label>
      <textarea
        id={id}
        rows={3}
        maxLength={maxLength}
        value={value}
        data-kept
        onChange={(e) => onChange(e.target.value)}
        className={TEXTAREA}
      />
      {hint ? <span className="text-xs text-fg-muted">{hint}</span> : null}
    </div>
  );
}

export type Draft = Record<string, { words: string; score: string }>;

export const draftOf = (questions: ReviewQuestion[], saved: ReviewAnswers | null): Draft =>
  Object.fromEntries(
    questions.map((q) => [
      q.id,
      { words: saved?.[q.id]?.words ?? "", score: String(saved?.[q.id]?.score ?? "") },
    ]),
  );

/** The form's questions to fill in: words, and a score where the question takes one. */
export function ReviewFields({
  questions,
  scale,
  draft,
  onChange,
}: {
  questions: ReviewQuestion[];
  scale: ReviewScale;
  draft: Draft;
  onChange: (draft: Draft) => void;
}) {
  return (
    <>
      {questions.map((q) => {
        const a = draft[q.id] ?? { words: "", score: "" };
        const set = (part: Partial<typeof a>) => onChange({ ...draft, [q.id]: { ...a, ...part } });
        return (
          <div key={q.id} className="flex flex-col gap-2">
            <TextArea label={q.text} value={a.words} onChange={(words) => set({ words })} />
            {q.scored ? (
              <SelectField
                label={`${scale.name} (optional)`}
                value={a.score}
                onChange={(e) => set({ score: e.target.value })}
                options={[
                  { value: "", label: "No score" },
                  ...scale.steps.map((s, i) => ({ value: String(i + 1), label: s })),
                ]}
              />
            ) : null}
          </div>
        );
      })}
    </>
  );
}
