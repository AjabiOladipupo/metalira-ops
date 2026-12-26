"use client";

import { useRouter } from "next/navigation";
import { useId, useState, useTransition } from "react";

import { Field, FormAlert, SelectField } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  applicantPath,
  CV_BUCKET,
  CV_HINT,
  KEEP_OUT,
  MAX_CV_BYTES,
  openingPath,
  STAGE_WORDS,
  STAGES,
  type Applicant,
  type Opening,
  type Stage,
} from "@/lib/hiring";
import { createBrowserSupabase } from "@/lib/supabase/client";
import {
  addApplicantAction,
  applicantHoldAction,
  applicantNoteAction,
  applicantStageAction,
  attachCvAction,
  deleteApplicantAction,
  openingStatusAction,
  publicPageAction,
  saveOpeningAction,
  startCvAction,
  updateApplicantAction,
} from "@/server/people/hiring-actions";

type Outcome = { ok: boolean; message?: string };

function useSave() {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [saved, setSaved] = useState<string>();
  const [pending, start] = useTransition();
  function save<R extends Outcome>(run: () => Promise<R>, after?: (r: R) => string | void) {
    setError(undefined);
    setSaved(undefined);
    start(async () => {
      try {
        const r = await run();
        if (!r.ok) return setError(r.message);
        setSaved(after?.(r) || undefined);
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

function TextBox({
  label,
  name,
  maxLength,
  defaultValue,
  hint,
}: {
  label: string;
  name: string;
  maxLength: number;
  defaultValue?: string;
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
        name={name}
        rows={4}
        maxLength={maxLength}
        defaultValue={defaultValue}
        aria-describedby={hint ? `${id}-note` : undefined}
        className="w-full rounded-lg border border-line bg-background p-3 text-[15px] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-signal"
      />
      {hint ? (
        <p id={`${id}-note`} className="m-0 text-xs text-fg-muted">
          {hint}
        </p>
      ) : null}
    </div>
  );
}

const values = (form: HTMLFormElement) => Object.fromEntries(new FormData(form));

export function OpeningForm({
  opening,
  departments,
  sites,
}: {
  opening?: Opening;
  departments: { id: string; name: string }[];
  sites: { id: string; name: string }[];
}) {
  const router = useRouter();
  const { save, error, saved, pending } = useSave();
  const choices = (list: { id: string; name: string }[]) => [
    { value: "", label: "Not said" },
    ...list.map((x) => ({ value: x.id, label: x.name })),
  ];
  return (
    <form
      noValidate
      aria-label={opening ? `Change ${opening.title}` : "Add an opening"}
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = values(event.currentTarget);
        save(
          () => saveOpeningAction({ ...f, openingId: opening?.id ?? "" }),
          (r) => {
            if (!opening && "result" in r) {
              router.push(openingPath((r.result as { id: string }).id));
            }
            return "Saved.";
          },
        );
      }}
    >
      <Field label="Job title" name="title" maxLength={100} defaultValue={opening?.title} />
      <TextBox
        label="About the job (optional)"
        name="description"
        maxLength={4000}
        defaultValue={opening?.description ?? ""}
      />
      <SelectField
        label="Department (optional)"
        name="departmentId"
        defaultValue={opening?.departmentId ?? ""}
        options={choices(departments)}
      />
      <SelectField
        label="Where (optional)"
        name="siteId"
        defaultValue={opening?.siteId ?? ""}
        options={choices(sites)}
      />
      <Field
        label="How many people"
        name="positions"
        type="number"
        min={1}
        max={1000}
        defaultValue={opening?.positions ?? 1}
      />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        {opening ? "Save the opening" : "Add opening"}
      </Button>
    </form>
  );
}

export function OpeningStatus({ opening }: { opening: Opening }) {
  const { save, error, saved, pending } = useSave();
  const open = opening.status === "open";
  return (
    <div className="flex max-w-2xl flex-col gap-2">
      <p className="m-0 text-sm text-fg-muted">
        {open
          ? "Closing it marks everyone at New, Shortlisted or Interview as not successful. Their 6 months start then."
          : "Opening it again changes nobody's stage."}
      </p>
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        className="h-11 w-fit rounded-lg px-5"
        onClick={() =>
          save(
            () => openingStatusAction({ openingId: opening.id, open: !open }),
            (r) => {
              const n = "result" in r ? (r.result as { decided: number }).decided : 0;
              return open ? `Closed. ${n} marked not successful.` : "Open again.";
            },
          )
        }
      >
        {open ? "Close the opening" : "Open it again"}
      </Button>
    </div>
  );
}

function ApplicantFields({ applicant }: { applicant?: Applicant }) {
  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field
          label="First name"
          name="firstName"
          autoComplete="off"
          maxLength={100}
          defaultValue={applicant?.firstName}
        />
        <Field
          label="Last name"
          name="lastName"
          autoComplete="off"
          maxLength={100}
          defaultValue={applicant?.lastName}
        />
        <Field
          label="Email address"
          name="email"
          type="email"
          autoComplete="off"
          autoCapitalize="none"
          maxLength={254}
          defaultValue={applicant?.email ?? ""}
          hint="An email address or a phone number is needed."
        />
        <Field
          label="Phone number"
          name="phone"
          type="tel"
          autoComplete="off"
          maxLength={20}
          defaultValue={applicant?.phone ?? ""}
        />
      </div>
      <TextBox
        label="Why they may suit the job (optional)"
        name="summary"
        maxLength={2000}
        defaultValue={applicant?.summary ?? ""}
        hint={KEEP_OUT}
      />
    </>
  );
}

export function AddApplicantForm({ openingId }: { openingId: string }) {
  const router = useRouter();
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Add an applicant"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = values(event.currentTarget);
        save(
          () => addApplicantAction({ ...f, openingId }),
          (r) => {
            if ("result" in r) router.push(applicantPath((r.result as { id: string }).id));
          },
        );
      }}
    >
      <p className="m-0 text-sm text-fg-muted">
        Tell them you keep these details to fill this job. If they aren&apos;t taken, the app
        deletes them 6 months after you decide. You can attach their CV on the next screen.
      </p>
      <ApplicantFields />
      <FormAlert message={error} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        Add applicant
      </Button>
    </form>
  );
}

export function EditApplicantForm({ applicant }: { applicant: Applicant }) {
  const { save, error, saved, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Their details"
      className="flex w-full max-w-2xl flex-col gap-4"
      onSubmit={(event) => {
        event.preventDefault();
        const f = values(event.currentTarget);
        save(
          () => updateApplicantAction({ ...f, applicantId: applicant.id }),
          () => "Saved.",
        );
      }}
    >
      <ApplicantFields applicant={applicant} />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        Save details
      </Button>
    </form>
  );
}

export function StageForm({ applicant }: { applicant: Applicant }) {
  const { save, error, saved, pending } = useSave();
  const [stage, setStage] = useState<Stage>(applicant.stage);
  return (
    <form
      noValidate
      aria-label="Stage"
      className="flex max-w-sm flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        save(
          () => applicantStageAction({ applicantId: applicant.id, stage }),
          () => "Saved.",
        );
      }}
    >
      <SelectField
        label="Stage"
        value={stage}
        onChange={(e) => setStage(e.target.value as Stage)}
        options={STAGES.map((s) => ({ value: s, label: STAGE_WORDS[s] }))}
      />
      <FormAlert message={error} />
      <Saved message={saved} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        Move
      </Button>
    </form>
  );
}

export function CvForm({ applicant }: { applicant: Applicant }) {
  const router = useRouter();
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  function upload(form: HTMLFormElement) {
    const file = new FormData(form).get("cv");
    setError(undefined);
    if (!(file instanceof File) || file.size === 0) return setError("Choose a file.");
    if (file.size > MAX_CV_BYTES) return setError("The file is larger than 5 MB.");
    start(async () => {
      try {
        const started = await startCvAction({
          applicantId: applicant.id,
          fileName: file.name,
          size: file.size,
        });
        if (!started.ok) return setError(started.message);
        const { fileId, path, token } = started.result;
        const put = await createBrowserSupabase()
          .storage.from(CV_BUCKET)
          .uploadToSignedUrl(path, token, file, { contentType: "application/pdf" });
        if (put.error) return setError("The upload didn't finish. Try again.");
        const added = await attachCvAction({
          applicantId: applicant.id,
          fileId,
          fileName: file.name,
        });
        if (!added.ok) return setError(added.message);
        form.reset();
        router.refresh();
      } catch {
        setError("That was not saved. Check your connection and try again.");
      }
    });
  }
  return (
    <form
      noValidate
      aria-label="CV"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        upload(event.currentTarget);
      }}
    >
      <Field
        label={applicant.cvFileName ? "Replace the CV" : "Attach their CV"}
        name="cv"
        type="file"
        accept=".pdf,application/pdf"
        className="[&_input]:py-2.5"
        hint={CV_HINT}
      />
      <FormAlert message={error} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        {pending ? "Uploading" : "Upload"}
      </Button>
    </form>
  );
}

export function NoteForm({ applicantId }: { applicantId: string }) {
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Add a note"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        const f = values(form);
        save(
          () => applicantNoteAction({ ...f, applicantId }),
          () => form.reset(),
        );
      }}
    >
      <TextBox label="Note" name="body" maxLength={1000} hint={KEEP_OUT} />
      <FormAlert message={error} />
      <Button type="submit" disabled={pending} className="h-11 w-fit rounded-lg px-5">
        Add note
      </Button>
    </form>
  );
}

export function HoldForm({ applicant }: { applicant: Applicant }) {
  const { save, error, pending } = useSave();
  return (
    <form
      noValidate
      aria-label="Keep for a dispute"
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const f = values(event.currentTarget);
        save(() =>
          applicantHoldAction({
            applicantId: applicant.id,
            reason: applicant.holdReason ? "" : f.reason,
          }),
        );
      }}
    >
      {applicant.holdReason ? (
        <p className="m-0 text-sm">
          Kept for a dispute: {applicant.holdReason}. It isn&apos;t deleted until you release it.
        </p>
      ) : (
        <Field
          label="Why it must be kept"
          name="reason"
          maxLength={300}
          hint="Only for a live dispute about this application."
        />
      )}
      <FormAlert message={error} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        className="h-11 w-fit rounded-lg px-5"
      >
        {applicant.holdReason ? "Release it" : "Keep it for a dispute"}
      </Button>
    </form>
  );
}

export function DeleteApplicant({ applicant }: { applicant: Applicant }) {
  const router = useRouter();
  const { save, error, pending } = useSave();
  const [sure, setSure] = useState(false);
  return (
    <div className="flex max-w-2xl flex-col gap-2">
      <p className="m-0 text-sm text-fg-muted">
        Deletes their details, notes and CV now, for example when they ask you to.
      </p>
      <FormAlert message={error} />
      <Button
        type="button"
        variant="outline"
        disabled={pending}
        className="h-11 w-fit rounded-lg px-5"
        onClick={() => {
          if (!sure) return setSure(true);
          save(
            () => deleteApplicantAction({ applicantId: applicant.id }),
            () => router.replace(openingPath(applicant.openingId)),
          );
        }}
      >
        {sure ? "Yes, delete for good" : "Delete this application"}
      </Button>
    </div>
  );
}

/** Slice 5.4b: the link anyone can apply through. Locked until the applicant notice is approved. */
export function PublicPage({
  opening,
  unlocked,
  link,
  cvRoom,
}: {
  opening: Opening;
  unlocked: boolean;
  link: string | null;
  /** False when the public page can take no more CVs for this opening just now. */
  cvRoom: boolean;
}) {
  const { save, error, saved, pending } = useSave();
  if (!unlocked && !link) {
    return (
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        A link people can apply through is locked until a lawyer approves the notice applicants see.
        Until then, add applicants yourself.
      </p>
    );
  }
  const send = (input: Record<string, unknown>, done: string) =>
    save(
      () => publicPageAction({ openingId: opening.id, ...input }),
      () => done,
    );
  return (
    <form
      noValidate
      onReset={(e) => e.preventDefault()}
      className="flex max-w-2xl flex-col gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        send(
          {
            on: true,
            privacyEmail: form.get("privacyEmail"),
            privacyUrl: form.get("privacyUrl"),
          },
          "Saved.",
        );
      }}
    >
      {link ? (
        <p className="m-0 text-sm break-all">
          Anyone with this link can apply: <a href={link}>{link}</a>
        </p>
      ) : (
        <p className="m-0 text-sm">
          Make a link to share. What people send arrives in this opening as New.
        </p>
      )}
      {link && !cvRoom ? (
        <p role="status" className="m-0 text-sm font-medium">
          The page isn&apos;t taking CVs just now: the space or today&apos;s limit for them is used
          up. People can still apply without one. Deleting old applications makes room.
        </p>
      ) : null}
      {unlocked ? (
        <>
          <Field
            label="Email applicants write to about their details"
            name="privacyEmail"
            type="email"
            maxLength={254}
            defaultValue={opening.privacyEmail ?? ""}
          />
          <Field
            label="Your full notice for applicants (https://)"
            name="privacyUrl"
            type="url"
            maxLength={300}
            defaultValue={opening.privacyUrl ?? ""}
          />
        </>
      ) : null}
      <FormAlert message={error} />
      <Saved message={saved} />
      <div className="flex flex-wrap gap-2">
        {unlocked ? (
          <Button type="submit" disabled={pending} className="h-11 rounded-lg px-5">
            {link ? "Save" : "Make the link"}
          </Button>
        ) : null}
        {link ? (
          <Button
            type="button"
            variant="outline"
            disabled={pending}
            className="h-11 rounded-lg px-5"
            onClick={() => send({ on: false }, "The link is off.")}
          >
            Turn off the link
          </Button>
        ) : null}
      </div>
    </form>
  );
}
