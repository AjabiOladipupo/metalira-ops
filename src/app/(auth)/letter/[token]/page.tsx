import type { Metadata } from "next";
import { Suspense } from "react";

import { offerReportEmail } from "@/server/people/offer-report";

import { OfferPage } from "./offer-page";

// The link is in the path: out of Referer headers and search engines. next.config.ts sends both as headers too.
export const metadata: Metadata = {
  title: "Open your letter",
  referrer: "no-referrer",
  robots: { index: false, follow: false, nocache: true },
};

/**
 * /letter/[token] (slice 2.2b): a job offer, for somebody with no sign-in. Opening this page looks nothing up,
 * so it is the same for every address, real or not, and a link preview or a mail scanner learns and changes
 * nothing. Only the person's own press sends the address they typed.
 */
export default function LetterLinkPage({ params }: PageProps<"/letter/[token]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Opening…</p>}>
      {params.then(({ token }) => (
        <OfferPage token={token} reportEmail={offerReportEmail()} />
      ))}
    </Suspense>
  );
}
