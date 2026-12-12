import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDateTime } from "@/lib/dates";
import { maskAccount } from "@/lib/mask";
import { lookupSoloCancel } from "@/server/billing/solo-bank-change";
import { clientIp } from "@/server/identity/worker-sign-in";

import { SoloCancelForm } from "./cancel-form";

// The token is in the path: keep it out of Referer headers and search engines.
export const metadata: Metadata = {
  title: "Cancel a bank account change",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const STATE_MESSAGES = {
  invalid: "This link is not valid. Check you copied the whole link from the email.",
  unavailable: "We couldn't check this link just now. Try again in a minute.",
  limited: "We couldn't check this link just now. Try again in a minute.",
  used: "This link has already been used, so the change was cancelled.",
  expired:
    "This link has expired: the change has taken effect. Sign in to change the account again.",
  not_on_hold:
    "This change is no longer on hold, so there is nothing to cancel here. Sign in to see the account.",
} as const;

function Heading({ title, body }: { title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">Company bank account</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

/**
 * FP.3: the page the cancel link in the solo-change email opens. It works without signing in.
 * Opening it changes nothing (mail scanners follow links); the button does.
 */
async function Cancel({ token }: { token: string }) {
  const found = await lookupSoloCancel(token, clientIp(await headers()));
  if (found.state !== "ready") {
    return (
      <>
        <Heading title="This link can't cancel anything" />
        <FormAlert message={STATE_MESSAGES[found.state]} />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={SIGN_IN_PATH}>Go to sign in</Link>
        </Button>
      </>
    );
  }
  return (
    <>
      <Heading
        title="Cancel this bank account change?"
        body={`${found.organisationName}: invoices would show ${found.bankName} ${maskAccount(found.last4)} from ${found.appliesAfter ? formatDateTime(found.appliesAfter) : "the end of the hold"}. Cancel it if you didn't ask for it.`}
      />
      <SoloCancelForm token={token} />
    </>
  );
}

export default function CancelSoloBankChangePage({
  params,
}: PageProps<"/bank-change/cancel/[token]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Checking the link…</p>}>
      {params.then(({ token }) => (
        <Cancel token={token} />
      ))}
    </Suspense>
  );
}
