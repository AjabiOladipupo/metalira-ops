import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDateTime } from "@/lib/dates";
import { lookupReset } from "@/server/identity/two-step-reset";
import { clientIp } from "@/server/identity/worker-sign-in";

import { ResetLinkForm } from "./reset-form";

// The token is in the path: keep it out of Referer headers and search engines.
export const metadata: Metadata = {
  title: "Reset two-step sign-in",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

function Heading({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">Two-step sign-in</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

/** What an emailed reset link opens (slice 2.6a). Opening it changes nothing; the button does. */
async function ResetPage({ token }: { token: string }) {
  const found = await lookupReset(token, clientIp(await headers()));
  if (found.state === "confirm") {
    return (
      <>
        <Heading
          title="Reset your two-step sign-in?"
          body="You told Metalira support you can't type a code. If you confirm, it comes off in 3 days, and you then sign in with your password alone. We then email you a link that stops it."
        />
        <ResetLinkForm token={token} step="confirm" />
      </>
    );
  }
  if (found.state === "cancel") {
    return (
      <>
        <Heading
          title="Stop the reset?"
          body={`Two-step sign-in comes off ${found.dueAt ? `on ${formatDateTime(found.dueAt)}` : "soon"}. Stop it if you found your phone, or if you didn't ask for this.`}
        />
        <ResetLinkForm token={token} step="cancel" />
      </>
    );
  }
  return (
    <>
      <Heading title="This link can't be used" />
      <FormAlert
        message={
          found.state === "invalid"
            ? "It may have been used already or expired. Use the newest email, or ask Metalira support again."
            : "We couldn't check this link just now. Try again in a minute."
        }
      />
      <Button asChild className="h-11 self-start rounded-lg px-5">
        <Link href={SIGN_IN_PATH}>Go to sign in</Link>
      </Button>
    </>
  );
}

export default function TwoStepResetPage({ params }: PageProps<"/two-step/reset/[token]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Checking the link…</p>}>
      {params.then(({ token }) => (
        <ResetPage token={token} />
      ))}
    </Suspense>
  );
}
