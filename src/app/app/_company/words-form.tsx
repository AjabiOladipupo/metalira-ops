"use client";

import { useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import {
  PEOPLE_WORDS,
  PLACE_WORDS,
  peopleWordLabel,
  placeWordLabel,
  type PeopleWord,
  type PlaceWord,
} from "@/lib/words";
import { setCompanyWordsAction } from "@/server/identity/company-words-actions";

interface Chosen {
  place: PlaceWord | null;
  people: PeopleWord | null;
}

/** One question: the app's own words, or a word from the list. Each choice saves by itself. */
function Question<W extends string>({
  name,
  question,
  words,
  label,
  value,
  disabled,
  onChoose,
}: {
  name: string;
  question: string;
  words: readonly W[];
  label: (word: W) => string;
  value: W | null;
  disabled: boolean;
  onChoose: (word: W | null) => void;
}) {
  const options: (W | null)[] = [null, ...words];
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-2 border-0 p-0">
      <legend className="p-0 text-[15px] font-semibold">{question}</legend>
      <div role="radiogroup" aria-label={question} className="mt-2 flex flex-wrap gap-2">
        {options.map((word) => {
          const on = value === word;
          return (
            <button
              key={word ?? "default"}
              type="button"
              role="radio"
              aria-checked={on}
              disabled={disabled}
              onClick={() => onChoose(word)}
              className={cn(
                "flex min-h-11 items-center gap-2 rounded-xl border px-4 text-sm font-medium disabled:cursor-default",
                on ? "border-signal ring-1 ring-signal" : "border-line hover:bg-surface",
              )}
              data-testid={`${name}-${word ?? "default"}`}
            >
              <span
                aria-hidden
                className={cn(
                  "inline-block size-3 rounded-full border-[1.5px]",
                  on ? "border-signal bg-signal" : "border-foreground",
                )}
              />
              {word === null ? "The app's own words" : label(word)}
            </button>
          );
        })}
      </div>
    </fieldset>
  );
}

/**
 * Settings > App and features > Words (slice 12.5): what the company calls its premises and its people. An
 * owner or an admin changes it; others read it. The kind of organisation suggests a pair and never
 * sets it.
 */
export function WordsForm({
  words,
  suggestion,
  canChange,
}: {
  words: Chosen;
  suggestion: { place: PlaceWord; people: PeopleWord } | null;
  canChange: boolean;
}) {
  const shown = `${words.place}-${words.people}`;
  const [current, setCurrent] = useState<Chosen>(words);
  const [seen, setSeen] = useState(shown);
  const [error, setError] = useState<string | undefined>();
  const [saved, setSaved] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();
  // The page is kept while the person is elsewhere: when it comes back with other words (another
  // admin's change), those are the ones to show. The page keys the form on the company.
  if (seen !== shown) {
    setSeen(shown);
    setCurrent(words);
  }

  /** Saves only what the person chose; the other word is left as the company has it. */
  function save(change: Partial<Chosen>) {
    const next = { ...current, ...change };
    if (pending || (next.place === current.place && next.people === current.people)) return;
    setError(undefined);
    setSaved(null);
    const before = current;
    setCurrent(next);
    startTransition(async () => {
      const result = await setCompanyWordsAction(change);
      if (result.ok) setSaved("Saved. Your screens now use these words.");
      else {
        setCurrent(before);
        setError(result.message);
      }
    });
  }

  const disabled = !canChange || pending;
  return (
    <div className="flex flex-col gap-6" data-testid="words-form">
      {suggestion && canChange && current.place === null && current.people === null ? (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl bg-surface p-4">
          <p className="m-0 text-sm">
            Organisations like yours often say {placeWordLabel(suggestion.place).toLowerCase()} and{" "}
            {suggestion.people}.
          </p>
          <Button
            type="button"
            variant="outline"
            className="h-11"
            disabled={pending}
            onClick={() => save(suggestion)}
            data-testid="words-use-suggestion"
          >
            Use these words
          </Button>
        </div>
      ) : null}
      <Question
        name="place-word"
        question="What do you call your premises?"
        words={PLACE_WORDS}
        label={placeWordLabel}
        value={current.place}
        disabled={disabled}
        onChoose={(place) => save({ place })}
      />
      <Question
        name="people-word"
        question="What do you call your people?"
        words={PEOPLE_WORDS}
        label={peopleWordLabel}
        value={current.people}
        disabled={disabled}
        onChoose={(people) => save({ people })}
      />
      {canChange ? null : (
        <p className="m-0 text-sm text-fg-muted">Only an owner or an admin can change this.</p>
      )}
      <p role="status" className="m-0 text-sm font-medium" data-testid="words-saved">
        {saved}
      </p>
      <FormAlert message={error} />
    </div>
  );
}
