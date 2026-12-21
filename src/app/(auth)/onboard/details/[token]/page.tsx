import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { sectionsPhrase } from "@/lib/worker-details";
import { lookupDetailsLink } from "@/server/people/detail-links-public";
import { onboardingAttemptAllowed } from "@/server/people/self-onboarding-public";

import { WorkerDetailsForm } from "./details-form";

// The token is in the path: keep it out of Referer headers and search engines.
export const metadata: Metadata = {
  title: "Fill in your details",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const STATE_MESSAGES = {
  invalid: "This link is not valid. Check you copied the whole link.",
  unavailable: "We couldn't check this link just now. Try again in a minute.",
  limited: "Too many tries from this network. Wait an hour and try again.",
  submitted: "Thanks. Your details were sent. Your company checks them before they are used.",
  applied: "Thanks. Your company has added your details. You don't need to do anything else.",
  cancelled: "This link was cancelled. Ask whoever sent it for a new one.",
  expired: "This link has expired. Ask whoever sent it for a new one.",
} as const;

function Heading({ eyebrow, title, body }: { eyebrow: string; title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">{eyebrow}</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

async function Details({ token }: { token: string }) {
  if (!(await onboardingAttemptAllowed({ kind: "view" }, await headers()))) {
    return (
      <>
        <Heading eyebrow="Your details" title="Please wait" />
        <FormAlert message={STATE_MESSAGES.limited} />
      </>
    );
  }
  const link = await lookupDetailsLink(token);
  if (link.state !== "pending") {
    const title =
      "organisationName" in link
        ? link.organisationName
        : link.state === "unavailable"
          ? "We couldn't check this link"
          : "This link can't be used";
    const done = link.state === "submitted" || link.state === "applied";
    return (
      <>
        <Heading eyebrow="Your details" title={title} />
        {done ? (
          <p role="status" className="m-0 text-sm">
            {STATE_MESSAGES[link.state]}
          </p>
        ) : (
          <FormAlert message={STATE_MESSAGES[link.state]} />
        )}
      </>
    );
  }
  return (
    <>
      <Heading
        eyebrow="Your details"
        title={link.organisationName}
        body={`${link.organisationName} asks you for: ${sectionsPhrase(link.sections)}. It takes a few minutes. They check what you send before it is used.`}
      />
      <WorkerDetailsForm token={token} sections={link.sections} checkKind={link.checkKind} />
    </>
  );
}

function DetailsSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <span className="h-3 w-24 rounded bg-surface" />
      <span className="h-9 w-56 rounded bg-surface" />
      <span className="h-4 w-80 max-w-full rounded bg-surface" />
    </div>
  );
}

/**
 * /onboard/details/[token] (slice 11.11): an employee fills in the sections of their own details
 * that their company asked for. No account. Phone first.
 */
export default function DetailsPage({ params }: PageProps<"/onboard/details/[token]">) {
  return (
    <Suspense fallback={<DetailsSkeleton />}>
      {params.then(({ token }) => (
        <Details token={token} />
      ))}
    </Suspense>
  );
}
