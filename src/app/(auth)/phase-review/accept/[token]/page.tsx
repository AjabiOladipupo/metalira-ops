import type { Metadata } from "next";
import { headers } from "next/headers";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { formatNaira } from "@/lib/money";
import { clientIp } from "@/server/identity/worker-sign-in";
import { REVIEW_LINK_REFUSAL, lookupReviewLink } from "@/server/projects/reviews";

import { ReviewAcceptForm } from "./accept-form";

// The token is in the path: keep it out of Referer headers and search engines.
export const metadata: Metadata = {
  title: "Accept a project phase",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const MESSAGES = {
  invalid: REVIEW_LINK_REFUSAL,
  unavailable: "We couldn't check this link just now. Try again in a minute.",
  limited: "We couldn't check this link just now. Try again in a minute.",
} as const;

function Heading({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">Project sign-off</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

/**
 * Slice 8.5: the page a client accept link opens. It works without signing in. Opening it
 * changes nothing (mail scanners follow links); the button does. It shows the company, project
 * and phase names, what was handed over and the milestone's amount before VAT, never a person's
 * name, contact or number. Every link that can't be used gets the same message.
 */
async function Accept({ token }: { token: string }) {
  const ip = clientIp(await headers());
  const found = await lookupReviewLink(token, ip);
  if (found.state !== "ready") {
    return (
      <>
        <Heading title="This link can't be used" />
        <FormAlert message={MESSAGES[found.state]} />
      </>
    );
  }
  return (
    <>
      <Heading
        title={`Accept ${found.phaseName}?`}
        body={`${found.organisationName} asks you to sign off this phase of ${found.projectName}.`}
      />
      <section className="flex flex-col gap-2 rounded-xl border border-line p-4">
        <h2 className="m-0 text-sm font-semibold">What was handed over</h2>
        <p className="m-0 text-[15px] break-words whitespace-pre-line">{found.note}</p>
        {found.amountKobo !== null ? (
          <p className="m-0 text-sm text-fg-muted" data-testid="review-accept-amount">
            Milestone: <span className="tabular-nums">{formatNaira(found.amountKobo)}</span> before
            VAT, invoiced after you accept.
          </p>
        ) : null}
      </section>
      <ReviewAcceptForm token={token} />
    </>
  );
}

export default function AcceptPhaseReviewPage({
  params,
}: PageProps<"/phase-review/accept/[token]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Checking the link…</p>}>
      {params.then(({ token }) => (
        <Accept token={token} />
      ))}
    </Suspense>
  );
}
