import type { Metadata } from "next";

import { LegalDocumentText } from "@/components/legal-document";
import { Status } from "@/components/status";
import { showsDraftBadge, type LegalDocument } from "@/lib/legal/documents";
import { legalDocsApproved, legalDocumentText } from "@/server/legal/approved";

/** A draft isn't indexed by search engines; an approved text is. */
export function legalMetadata(doc: LegalDocument): Metadata {
  const draft = showsDraftBadge(doc, legalDocsApproved());
  return {
    title: doc.title,
    description: `Metalira Ops ${doc.title}, version ${doc.version}.`,
    robots: draft ? { index: false, follow: false } : undefined,
  };
}

/**
 * One legal document's public page (slice 9.3): the title, its version, a "Draft" badge until the
 * lawyer's approval is switched on (LEGAL_DOCS_APPROVED) for a non-draft version, and the text.
 */
export function LegalPage({ doc }: { doc: LegalDocument }) {
  const draft = showsDraftBadge(doc, legalDocsApproved());
  return (
    <article
      className="mx-auto flex w-full max-w-[760px] flex-col gap-6 px-4 py-10 lg:px-6"
      data-testid="legal-page"
      data-draft={draft ? "yes" : "no"}
    >
      <header className="flex flex-col gap-3">
        <span className="type-label text-fg-muted">Legal</span>
        <h1 className="m-0 type-h1">{doc.title}</h1>
        <div className="flex flex-wrap items-center gap-3 text-sm text-fg-muted">
          <span>Version {doc.version}</span>
          {draft ? (
            <Status tone="pending" className="whitespace-nowrap">
              Draft
            </Status>
          ) : null}
        </div>
        {draft ? (
          <p className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]" data-testid="legal-draft">
            This is a draft for Metalira&apos;s lawyer to approve. It may change before it applies.
          </p>
        ) : null}
      </header>
      <LegalDocumentText text={legalDocumentText(doc)} skipTitle />
    </article>
  );
}
