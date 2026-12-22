import type { Metadata } from "next";

import { BackLink } from "@/components/back-link";
import { ID_CARD_NOTICE, ID_CARD_NOTICE_VERSION } from "@/lib/id-card-notice";
import { getPageSession } from "@/server/identity/session";

import { RouteGate } from "../../../_shell/slots";
import { PrintButton } from "./print-button";

export const metadata: Metadata = { title: "ID card notice" };

/** The notice for staff who don't use the app: shown to them or printed. No signature: it's a notice. */
async function Notice() {
  const company = (await getPageSession())?.active?.organisationName ?? "";
  return (
    <article className="flex max-w-2xl flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-3 print:hidden">
        <BackLink href="/app/people/id-cards" label="ID cards" />
        <PrintButton />
      </div>
      <p className="m-0 text-sm font-semibold">{company}</p>
      <h1 className="m-0 type-h1">{ID_CARD_NOTICE.title}</h1>
      <ul className="m-0 flex list-disc flex-col gap-3 pl-6 text-[17px]">
        {ID_CARD_NOTICE.points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <p className="m-0 text-[17px]">Questions? Ask HR, or the person who gave you this.</p>
      <p className="m-0 text-xs text-fg-muted">ID card notice, version {ID_CARD_NOTICE_VERSION}</p>
    </article>
  );
}

export default function IdCardNoticePage() {
  return (
    <RouteGate href="/app/people/id-cards">
      <Notice />
    </RouteGate>
  );
}
