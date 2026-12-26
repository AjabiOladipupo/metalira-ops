"use client";

import { useId, useState, useTransition } from "react";

import { Field, FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  applicantNotice,
  APPLY_PATH,
  CV_TOO_BIG,
  MAX_PUBLIC_CV_BYTES,
  NO_CV_ROOM,
  RECEIVED,
  type ApplicationResult,
  type PublicOpening,
} from "@/lib/applications";

export function ApplyForm({
  code,
  opening,
  reportEmail,
}: {
  code: string;
  opening: PublicOpening;
  reportEmail?: string;
}) {
  const [refused, setRefused] = useState<{ message: string; field?: string }>();
  const [sent, setSent] = useState<{ withoutCv?: boolean }>();
  const [pending, start] = useTransition();
  const messageId = useId();
  const cvId = useId();

  if (sent) {
    return (
      <>
        <h1 className="m-0 type-h1">Application sent</h1>
        <p role="status" className="m-0 text-[15px]">
          {sent.withoutCv ? "Your CV was not kept: there is no room for it just now. " : ""}
          {RECEIVED} To change or delete it, write to {opening.privacyEmail}.
        </p>
      </>
    );
  }
  const errorFor = (field: string) => (refused?.field === field ? refused.message : undefined);
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <p className="m-0 text-sm break-words text-fg-muted">{opening.companyName}</p>
        <h1 className="m-0 type-h1 break-words">{opening.title}</h1>
      </div>
      {opening.description ? (
        <p className="m-0 text-[15px] break-words whitespace-pre-wrap">{opening.description}</p>
      ) : null}
      <form
        noValidate
        aria-label="Apply"
        className="flex flex-col gap-4"
        onSubmit={(event) => {
          event.preventDefault();
          const body = new FormData(event.currentTarget);
          setRefused(undefined);
          const cv = body.get("cv");
          if (cv instanceof File && cv.size > MAX_PUBLIC_CV_BYTES) {
            setRefused({ field: "cv", message: CV_TOO_BIG });
            return;
          }
          start(async () => {
            try {
              const response = await fetch(`${APPLY_PATH}/${code}/send`, { method: "POST", body });
              const result = (await response.json()) as ApplicationResult;
              if (result.ok) setSent(result);
              else setRefused(result);
            } catch {
              setRefused({ message: "That didn't work. Check your connection and try again." });
            }
          });
        }}
      >
        <Field
          label="First name"
          name="firstName"
          autoComplete="given-name"
          maxLength={100}
          error={errorFor("firstName")}
        />
        <Field
          label="Last name"
          name="lastName"
          autoComplete="family-name"
          maxLength={100}
          error={errorFor("lastName")}
        />
        <Field
          label="Email address"
          name="email"
          type="email"
          inputMode="email"
          autoComplete="email"
          maxLength={254}
          hint="An email address or a phone number."
          error={errorFor("email")}
        />
        <Field
          label="Phone number"
          name="phone"
          type="tel"
          inputMode="tel"
          autoComplete="tel"
          maxLength={20}
          error={errorFor("phone")}
        />
        <div className="flex flex-col gap-1.5">
          <label htmlFor={messageId} className="text-[13px] font-medium">
            Why you may suit this job
          </label>
          <textarea
            id={messageId}
            name="message"
            rows={5}
            maxLength={2000}
            aria-invalid={errorFor("message") ? true : undefined}
            className="rounded-lg border border-input bg-transparent p-3 text-[15px]"
          />
        </div>
        {opening.cvOpen ? (
          <div className="flex flex-col gap-1.5">
            <label htmlFor={cvId} className="text-[13px] font-medium">
              Your CV (PDF, 2 MB or less)
            </label>
            <input
              id={cvId}
              name="cv"
              type="file"
              accept="application/pdf,.pdf"
              className="text-sm"
            />
          </div>
        ) : (
          <p className="m-0 text-[13px]">{NO_CV_ROOM}</p>
        )}
        {/* For programs that fill every box; people never see it. */}
        <div aria-hidden="true" className="absolute -left-[10000px] h-px w-px overflow-hidden">
          <label>
            Leave this empty
            <input name="website" tabIndex={-1} autoComplete="off" />
          </label>
        </div>
        <section aria-label="Your details" className="flex flex-col gap-2 text-[13px]">
          {applicantNotice(opening.companyName, opening.privacyEmail).map((paragraph) => (
            <p key={paragraph} className="m-0 break-words">
              {paragraph}
            </p>
          ))}
          <p className="m-0">
            <a href={opening.privacyUrl} target="_blank" rel="noopener noreferrer nofollow">
              Read the company&apos;s full notice for applicants
            </a>
          </p>
        </section>
        <p className="m-0 text-[13px] font-medium">
          Never pay anybody to apply for a job. Metalira doesn&apos;t check this company.
          {reportEmail ? ` If this page looks false, write to ${reportEmail}.` : ""}
        </p>
        <FormAlert message={refused?.message} />
        <Button type="submit" disabled={pending} className="h-[52px] rounded-xl text-base">
          {pending ? "Sending…" : "Send application"}
        </Button>
      </form>
    </>
  );
}
