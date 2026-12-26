import type { Metadata } from "next";
import { Suspense } from "react";

import { NOT_TAKING } from "@/lib/applications";
import { loadPublicOpening } from "@/server/people/application-public";
import { offerReportEmail } from "@/server/people/offer-report";

import { ApplyForm } from "./apply-form";

// Kept out of search engines: the company shares the link itself. next.config.ts sends it as a header too.
export const metadata: Metadata = {
  title: "Apply for a job",
  referrer: "no-referrer",
  robots: { index: false, follow: false, nocache: true },
};

/** /apply/[code] (slice 5.4b): one opening, for somebody with no sign-in. */
async function Opening({ code }: { code: string }) {
  const opening = await loadPublicOpening(code);
  if (!opening) {
    return (
      <>
        <h1 className="m-0 type-h1">Not taking applications</h1>
        <p className="m-0 text-[15px]">{NOT_TAKING}</p>
      </>
    );
  }
  return <ApplyForm code={code} opening={opening} reportEmail={offerReportEmail()} />;
}

export default function ApplyPage({ params }: PageProps<"/apply/[code]">) {
  return (
    <Suspense fallback={<p className="m-0 text-sm text-fg-muted">Opening…</p>}>
      {params.then(({ code }) => (
        <Opening code={code} />
      ))}
    </Suspense>
  );
}
