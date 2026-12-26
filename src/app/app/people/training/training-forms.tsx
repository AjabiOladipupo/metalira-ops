"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/dates";
import { confirmedWords, STATUS_WORDS, type Assignment, type Course } from "@/lib/training";
import {
  assignTrainingAction,
  confirmTrainingAction,
  courseStatusAction,
  refuseTrainingAction,
  saveCourseAction,
} from "@/server/people/training-actions";

type Outcome = { ok: boolean; message?: string };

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

export function CourseForm({
  course,
  certificateTypes,
}: {
  course?: Course;
  certificateTypes: { id: string; name: string }[];
}) {
  const router = useRouter();
  const { save, error, saved, pending } = useSave();
  const [type, setType] = useState(course?.certificateTypeId ?? "");
  return (
    <form
      noValidate
      aria-label={course ? `Change ${course.name}` : "Add a course"}
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = Object.fromEntries(new FormData(event.currentTarget));
        save(
          () => saveCourseAction({ ...f, courseId: course?.id ?? "", certificateTypeId: type }),
          (r) => {
            if (!course && "result" in r) {
              router.push(`/app/people/training/${(r.result as { id: string }).id}`);
            }
            return "Saved.";
          },
        );
      }}
    >
      <Field label="Name" name="name" maxLength={100} defaultValue={course?.name} />
      <Field
        label="What it covers (optional)"
        name="description"
        maxLength={1000}
        defaultValue={course?.description ?? ""}
      />
      <Field
        label="Web page (optional)"
        name="link"
        type="url"
        inputMode="url"
        maxLength={500}
        defaultValue={course?.link ?? ""}
        hint="Starts with https://. The app holds no course material."
      />
      {certificateTypes.length > 0 ? (
        <>
          <SelectField
            label="Certificate it adds (optional)"
            value={type}
            onChange={(e) => setType(e.target.value)}
            options={[
              { value: "", label: "None" },
              ...certificateTypes.map((t) => ({ value: t.id, label: t.name })),
            ]}
          />
          {type ? (
            <Field
              label="Months the certificate lasts (optional)"
              name="validMonths"
              type="number"
              min={1}
              max={120}
              defaultValue={course?.validMonths ?? ""}
              hint="Blank: it doesn't expire. An owner or HR confirms who finished."
            />
          ) : null}
        </>
      ) : null}
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Saving…" : course ? "Save" : "Add course"}
      </Button>
    </form>
  );
}

export function CourseStatusButton({ course }: { course: Course }) {
  const { save, error, pending } = useSave();
  const active = course.status !== "active";
  return (
    <div className="flex flex-col gap-2">
      <Button
        type="button"
        variant="outline"
        className="h-11 self-start rounded-lg"
        disabled={pending}
        onClick={() =>
          save(
            () => courseStatusAction({ courseId: course.id, active }),
            () => undefined,
          )
        }
      >
        {active ? "Use it again" : "Stop using it"}
      </Button>
      <FormAlert message={error} />
    </div>
  );
}

export function AssignForm({
  courseId,
  people,
  groups,
  everyone,
}: {
  courseId: string;
  people: { id: string; name: string; staffId: string }[];
  groups: { id: string; name: string }[];
  /** Owner and HR may choose everyone or a saved group. */
  everyone: boolean;
}) {
  const { save, error, saved, pending } = useSave();
  const [to, setTo] = useState("people");
  const [groupId, setGroupId] = useState("");
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [find, setFind] = useState("");
  const shown = people
    .filter((p) => `${p.name} ${p.staffId}`.toLowerCase().includes(find.trim().toLowerCase()))
    .slice(0, 100);
  return (
    <form
      noValidate
      aria-label="Give this course"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const dueOn = new FormData(event.currentTarget).get("dueOn");
        save(
          () =>
            assignTrainingAction({
              courseId,
              to,
              workerIds: to === "people" ? [...chosen] : [],
              groupId: to === "group" ? groupId : "",
              dueOn,
            }),
          (r) => {
            if (!r.ok) return;
            setChosen(new Set());
            return `Given to ${r.assigned}. ${r.skipped} skipped (already on it, left, or not yours).`;
          },
        );
      }}
    >
      {everyone ? (
        <SelectField
          label="Give it to"
          value={to}
          onChange={(e) => setTo(e.target.value)}
          options={[
            { value: "people", label: "People I choose" },
            { value: "everyone", label: "Everyone" },
            ...(groups.length > 0 ? [{ value: "group", label: "A saved group" }] : []),
          ]}
        />
      ) : null}
      {to === "group" ? (
        <SelectField
          label="Group"
          value={groupId}
          placeholder="Choose"
          onChange={(e) => setGroupId(e.target.value)}
          options={groups.map((g) => ({ value: g.id, label: g.name }))}
        />
      ) : null}
      {to === "people" ? (
        <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
          <legend className="p-0 text-sm font-semibold">Who ({chosen.size} chosen)</legend>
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
      <Field label="Due (optional)" name="dueOn" type="date" />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" className="h-11 self-start rounded-lg px-5" disabled={pending}>
        {pending ? "Saving…" : "Give the course"}
      </Button>
    </form>
  );
}

export interface AssignmentRow extends Assignment {
  person: string;
  course?: string;
  late: boolean;
}

export function AssignmentList({ rows }: { rows: AssignmentRow[] }) {
  const { save, error, saved, pending } = useSave();
  const [chosen, setChosen] = useState<Set<string>>(new Set());
  const [asking, setAsking] = useState<{ id: string; cancel: boolean } | null>(null);
  const [reason, setReason] = useState("");
  const open = rows.filter((r) => r.status === "assigned" || r.status === "waiting");
  return (
    <div className="flex flex-col gap-3">
      <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="training-assignments">
        {rows.map((r) => {
          const isOpen = r.status === "assigned" || r.status === "waiting";
          return (
            <li key={r.id} className="flex flex-col gap-2 rounded-lg border border-line p-3">
              <label className="flex items-start gap-3">
                {isOpen ? (
                  <input
                    type="checkbox"
                    className="mt-1"
                    aria-label={`Choose ${r.person}`}
                    checked={chosen.has(r.id)}
                    data-kept
                    onChange={(e) => {
                      const next = new Set(chosen);
                      if (e.target.checked) next.add(r.id);
                      else next.delete(r.id);
                      setChosen(next);
                    }}
                  />
                ) : null}
                <span className="flex flex-col gap-0.5">
                  <Link href={`/app/people/${r.workerId}`} className="font-semibold">
                    {r.person}
                  </Link>
                  {r.course ? <span className="text-sm">{r.course}</span> : null}
                  <span className="text-sm text-fg-muted">
                    {STATUS_WORDS[r.status]}
                    {r.completedOn ? ` on ${formatDate(r.completedOn)}` : ""}
                    {isOpen && r.dueOn ? `. Due ${formatDate(r.dueOn)}` : ""}
                    {r.late ? ". Late" : ""}
                  </span>
                  {r.note ? <span className="text-sm">Their note: {r.note}</span> : null}
                  {r.sentBackReason && r.status === "assigned" ? (
                    <span className="text-sm">Sent back: {r.sentBackReason}</span>
                  ) : null}
                  {r.cancelReason ? (
                    <span className="text-sm">Cancelled: {r.cancelReason}</span>
                  ) : null}
                </span>
              </label>
              {r.status !== "cancelled" ? (
                <div className="flex flex-wrap gap-2">
                  {r.status === "waiting" ? (
                    <Button
                      type="button"
                      variant="outline"
                      className="h-11 rounded-lg"
                      onClick={() => setAsking({ id: r.id, cancel: false })}
                    >
                      Send back
                    </Button>
                  ) : null}
                  <Button
                    type="button"
                    variant="ghost"
                    className="h-11 rounded-lg"
                    onClick={() => setAsking({ id: r.id, cancel: true })}
                  >
                    {r.status === "completed" ? "Strike out" : "Cancel"}
                  </Button>
                </div>
              ) : null}
              {asking?.id === r.id ? (
                <form
                  noValidate
                  className="flex flex-col gap-2"
                  onSubmit={(event) => {
                    event.preventDefault();
                    save(
                      () =>
                        refuseTrainingAction({ assignmentId: r.id, reason, cancel: asking.cancel }),
                      () => {
                        setAsking(null);
                        setReason("");
                      },
                    );
                  }}
                >
                  <Field
                    label="Why?"
                    value={reason}
                    maxLength={500}
                    onChange={(e) => setReason(e.target.value)}
                    hint={
                      r.status === "completed"
                        ? "The person can read this. A certificate this course added is removed too. An older one it replaced is not put back."
                        : "The person can read this. No phone or ID numbers."
                    }
                  />
                  <Button type="submit" className="h-11 self-start rounded-lg" disabled={pending}>
                    {asking.cancel ? "Confirm cancel" : "Send it back"}
                  </Button>
                </form>
              ) : null}
            </li>
          );
        })}
      </ul>
      <FormAlert message={error} />
      <Saved message={saved} />
      {open.length > 0 ? (
        <Button
          type="button"
          className="h-11 self-start rounded-lg px-5"
          disabled={pending || chosen.size === 0}
          onClick={() =>
            save(
              () => confirmTrainingAction({ assignmentIds: [...chosen] }),
              (r) => {
                if (!r.ok) return;
                setChosen(new Set());
                return confirmedWords(r.confirmed);
              },
            )
          }
        >
          Confirm finished ({chosen.size})
        </Button>
      ) : null}
    </div>
  );
}
