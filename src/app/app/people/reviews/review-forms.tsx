"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { draftOf, ReviewFields, TextArea, type Draft } from "@/components/review-fields";
import { Button } from "@/components/ui/button";
import type { Review, ReviewAnswers, ReviewForm, ReviewRound } from "@/lib/reviews";
import {
  addReviewPeopleAction,
  archiveReviewFormAction,
  managerReviewAction,
  reviewNoteAction,
  saveReviewFormAction,
  startRoundAction,
} from "@/server/people/review-actions";

type Outcome = { ok: boolean; message?: string };
type Named = { id: string; name: string };
type Person = Named & { staffId: string };

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [pending, start] = useTransition();
  function save<R extends Outcome>(run: () => Promise<R>, after: (r: R) => string | void) {
    setError(undefined);
    setSaved(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        setSaved(after(r) || undefined);
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return { save, error, saved, pending };
}

const Saved = ({ message }: { message?: string }) =>
  message ? (
    <p role="status" className="m-0 text-sm">
      {message}
    </p>
  ) : null;

const added = (r: { added?: number; skipped?: number }) =>
  `${r.added} added. ${r.skipped} skipped (left, or already in the round).`;

/** Who is in: chosen people, everyone or a saved group. */
function useAudience(people: Person[], groups: Named[]) {
  const [audience, setAudience] = useState("people");
  const [groupId, setGroupId] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const shown = people
    .filter((p) => `${p.name} ${p.staffId}`.toLowerCase().includes(find.trim().toLowerCase()))
    .slice(0, 100);
  return {
    value: () => ({
      audience,
      workerIds: audience === "people" ? [...chosen] : [],
      groupId: audience === "group" ? groupId : "",
    }),
    clear: () => setChosen(new Set()),
    fields: (
      <>
        <SelectField
          label="Who"
          value={audience}
          onChange={(e) => setAudience(e.target.value)}
          options={[
            { value: "people", label: "People I choose" },
            { value: "everyone", label: "Everyone" },
            ...(groups.length > 0 ? [{ value: "group", label: "A saved group" }] : []),
          ]}
        />
        {audience === "group" ? (
          <SelectField
            label="Group"
            value={groupId}
            placeholder="Choose"
            onChange={(e) => setGroupId(e.target.value)}
            options={groups.map((g) => ({ value: g.id, label: g.name }))}
          />
        ) : null}
        {audience === "people" ? (
          <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
            <legend className="p-0 text-sm font-semibold">{chosen.size} chosen</legend>
            <Field
              label="Find by name or staff ID"
              value={find}
              onChange={(e) => setFind(e.target.value)}
            />
            <ul className="m-0 max-h-64 list-none overflow-y-auto rounded-lg border border-line p-0">
              {shown.map((p) => (
                <li key={p.id}>
                  <label className="flex min-h-11 items-center gap-3 px-3">
                    <input
                      type="checkbox"
                      checked={chosen.has(p.id)}
                      data-kept
                      onChange={(e) => {
                        const next = new Set(chosen);
                        if (e.target.checked) next.add(p.id);
                        else next.delete(p.id);
                        setChosen(next);
                      }}
                    />
                    <span>{p.name}</span>
                    <span className="text-sm text-fg-muted">{p.staffId}</span>
                  </label>
                </li>
              ))}
              {shown.length === 0 ? <li className="p-3 text-sm">Nobody matches.</li> : null}
            </ul>
          </fieldset>
        ) : null}
      </>
    ),
  };
}

export function StartRoundForm({
  forms,
  people,
  groups,
}: {
  forms: Named[];
  people: Person[];
  groups: Named[];
}) {
  const { save, error, saved, pending } = useSave();
  const who = useAudience(people, groups);
  const [formId, setFormId] = useState(forms[0]?.id ?? "");
  return (
    <form
      noValidate
      aria-label="Start a round"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          () => startRoundAction({ ...f, formId, ...who.value() }),
          (r) => {
            if (!r.ok) return;
            who.clear();
            return `Round started. ${added(r)}`;
          },
        );
      }}
    >
      <Field label="Name" name="name" maxLength={100} hint="For example: December reviews." />
      <SelectField
        label="Form"
        value={formId}
        onChange={(e) => setFormId(e.target.value)}
        options={forms.map((f) => ({ value: f.id, label: f.name }))}
      />
      <Field label="Self-reviews due" name="selfDueOn" type="date" />
      <Field label="All signed by" name="dueOn" type="date" />
      {who.fields}
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Starting…" : "Start the round"}
      </Button>
    </form>
  );
}

export function AddPeopleForm({
  roundId,
  people,
  groups,
}: {
  roundId: string;
  people: Person[];
  groups: Named[];
}) {
  const { save, error, saved, pending } = useSave();
  const who = useAudience(people, groups);
  return (
    <form
      noValidate
      aria-label="Add people"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save(
          () => addReviewPeopleAction({ roundId, ...who.value() }),
          (r) => {
            if (!r.ok) return;
            who.clear();
            return added(r);
          },
        );
      }}
    >
      {who.fields}
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Adding…" : "Add to the round"}
      </Button>
    </form>
  );
}

export function ReviewFormBuilder({ form }: { form?: ReviewForm }) {
  const { save, error, saved, pending } = useSave();
  const blank = { text: "", scored: false };
  const [name, setName] = useState(form?.name ?? "");
  const [scaleName, setScaleName] = useState(form?.scale.name ?? "");
  const [scale, setScale] = useState(form?.scale.steps.join(", ") ?? "");
  const [questions, setQuestions] = useState(
    form?.questions.map((q) => ({ text: q.text, scored: q.scored })) ?? [blank],
  );
  const steps = scale
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return (
    <form
      noValidate
      aria-label={form ? `Change ${form.name}` : "New form"}
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        save(
          () =>
            saveReviewFormAction({
              formId: form?.id ?? "",
              name,
              questions: questions.filter((q) => q.text.trim()),
              scaleName,
              scale: steps,
            }),
          () => {
            if (!form) {
              setName("");
              setScale("");
              setScaleName("");
              setQuestions([blank]);
            }
            return "Saved.";
          },
        );
      }}
    >
      <Field
        label="Form name"
        value={name}
        maxLength={100}
        onChange={(e) => setName(e.target.value)}
      />
      <Field
        label="Scale steps, lowest first (optional)"
        value={scale}
        onChange={(e) => setScale(e.target.value)}
        hint="Separate with commas. For example: Needs work, Good, Very good. Leave empty for no scores."
      />
      {steps.length > 0 ? (
        <Field
          label="What the scale is called"
          value={scaleName}
          maxLength={60}
          onChange={(e) => setScaleName(e.target.value)}
          hint="For example: Rating."
        />
      ) : null}
      {questions.map((q, i) => (
        <div key={i} className="flex flex-col gap-1">
          <Field
            label={`Question ${i + 1}`}
            value={q.text}
            maxLength={300}
            onChange={(e) =>
              setQuestions(questions.map((x, n) => (n === i ? { ...x, text: e.target.value } : x)))
            }
          />
          {steps.length > 0 ? (
            <label className="flex min-h-11 items-center gap-3 text-sm">
              <input
                type="checkbox"
                checked={q.scored}
                data-kept
                onChange={(e) =>
                  setQuestions(
                    questions.map((x, n) => (n === i ? { ...x, scored: e.target.checked } : x)),
                  )
                }
              />
              Ask for a score
            </label>
          ) : null}
        </div>
      ))}
      {questions.length < 20 ? (
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start rounded-lg"
          onClick={() => setQuestions([...questions, blank])}
        >
          Add a question
        </Button>
      ) : null}
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Saving…" : "Save the form"}
      </Button>
    </form>
  );
}

export function ArchiveForm({ formId }: { formId: string }) {
  const { save, error, pending } = useSave();
  return (
    <>
      <Button
        type="button"
        variant="ghost"
        className="h-11 self-start rounded-lg"
        disabled={pending}
        onClick={() =>
          save(
            () => archiveReviewFormAction({ formId }),
            () => undefined,
          )
        }
      >
        Archive
      </Button>
      <FormAlert message={error} />
    </>
  );
}

export function ManagerReviewForm({
  review,
  round,
  answers,
  summary,
}: {
  review: Review;
  round: ReviewRound;
  answers: ReviewAnswers | null;
  summary: string | null;
}) {
  const { save, error, saved, pending } = useSave();
  const [draft, setDraft] = useState<Draft>(() => draftOf(round.questions, answers));
  const [words, setWords] = useState(summary ?? "");
  const send = (share: boolean) =>
    save(
      () =>
        managerReviewAction({
          reviewId: review.id,
          answers: draft,
          summary: words,
          share,
          seen: review.managerSavedAt ?? "",
        }),
      () => (share ? "Shared for sign-off." : "Draft saved. The person can't see it yet."),
    );
  return (
    <form
      noValidate
      aria-label="Manager's review"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        send(false);
      }}
    >
      <ReviewFields
        questions={round.questions}
        scale={round.scale}
        draft={draft}
        onChange={setDraft}
      />
      <TextArea label="Summary (optional)" value={words} onChange={setWords} />
      <FormAlert message={error} />
      <Saved message={saved} />
      <div className="flex flex-wrap gap-2">
        <Button type="submit" variant="outline" className="h-11 rounded-lg" disabled={pending}>
          Save draft
        </Button>
        <Button
          type="button"
          className="h-11 rounded-lg"
          disabled={pending}
          onClick={() => send(true)}
        >
          Share for sign-off
        </Button>
      </div>
      <p className="m-0 text-xs text-fg-muted">
        Once shared, the person reads it and it can&apos;t be changed.
      </p>
    </form>
  );
}

const NOTE_WORDS = {
  correction: { button: "Add the note", open: "Add a correction" },
  closed: { button: "Close it", open: "Close without their signature" },
  cancelled: { button: "Cancel the review", open: "Cancel this review" },
};

export function NoteForm({ reviewId, step }: { reviewId: string; step: keyof typeof NOTE_WORDS }) {
  const { save, error, saved, pending } = useSave();
  const [note, setNote] = useState("");
  const [reason, setReason] = useState("");
  return (
    <details className="max-w-xl">
      <summary className="flex min-h-11 cursor-pointer items-center font-semibold">
        {NOTE_WORDS[step].open}
      </summary>
      <form
        noValidate
        aria-label={NOTE_WORDS[step].open}
        className="flex flex-col gap-3"
        onSubmit={(event) => {
          event.preventDefault();
          save(
            () => reviewNoteAction({ reviewId, step, note, reason }),
            () => {
              setNote("");
              setReason("");
              return "Saved.";
            },
          );
        }}
      >
        {step === "correction" ? (
          <TextArea label="The note" value={note} onChange={setNote} maxLength={1000} />
        ) : null}
        <Field
          label="Why?"
          value={reason}
          maxLength={500}
          onChange={(e) => setReason(e.target.value)}
          hint="The person can read this. No phone or ID numbers."
        />
        <FormAlert message={error} />
        <Saved message={saved} />
        <Button
          type="submit"
          variant="outline"
          className="h-11 self-start rounded-lg"
          disabled={pending}
        >
          {NOTE_WORDS[step].button}
        </Button>
      </form>
    </details>
  );
}
