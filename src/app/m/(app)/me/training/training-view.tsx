"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { STATUS_WORDS } from "@/lib/training";
import { saidDoneAction } from "@/server/people/own-training-actions";
import type { MyCourse } from "@/server/people/training-data";

function Done({ course }: { course: MyCourse }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  return (
    <form
      noValidate
      aria-label={`I've done ${course.name}`}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        setError(undefined);
        start(async () => {
          try {
            const r = await saidDoneAction({ assignmentId: course.id, note });
            if (!r.ok) return setError(r.message);
            router.refresh();
          } catch {
            setError("No connection. Try again when you're online.");
          }
        });
      }}
    >
      <Field
        label="Anything to add? (optional)"
        value={note}
        maxLength={500}
        onChange={(e) => setNote(e.target.value)}
        hint="Your managers read this. No phone or ID numbers."
      />
      <FormAlert message={error} />
      <Button type="submit" className="h-12 rounded-lg" disabled={pending}>
        {pending ? "Sending…" : "I've done this"}
      </Button>
    </form>
  );
}

export function MyTrainingView({ courses }: { courses: MyCourse[] }) {
  if (courses.length === 0) return <p className="m-0 text-[15px]">No courses yet.</p>;
  return (
    <ul className="m-0 flex list-none flex-col gap-3 p-0">
      {courses.map((c) => (
        <li key={c.id} className="flex flex-col gap-2 rounded-xl border border-line p-4">
          <span className="font-semibold">{c.name}</span>
          <span className="text-sm text-fg-muted">
            {STATUS_WORDS[c.status]}
            {c.status === "assigned" && c.dueOn ? `. Due ${formatDate(c.dueOn)}` : ""}
            {c.completedOn ? ` on ${formatDate(c.completedOn)}` : ""}
          </span>
          {c.description ? <span className="text-sm">{c.description}</span> : null}
          {c.link ? (
            <a href={c.link} target="_blank" rel="noopener noreferrer" className="text-sm">
              Open the course page
            </a>
          ) : null}
          {c.status === "assigned" && c.sentBackReason ? (
            <span className="text-sm">Sent back: {c.sentBackReason}</span>
          ) : null}
          {c.status === "assigned" ? <Done course={c} /> : null}
        </li>
      ))}
    </ul>
  );
}
