import type { Metadata } from "next";
import Link from "next/link";

import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { TO_WRITE } from "@/lib/letters";
import { OFFERS_PATH } from "@/lib/offers";
import { loadOfferPrefill } from "@/server/people/hiring-data";
import { loadLetterTemplates } from "@/server/people/letters-data";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../../_shell/slots";
import { NewOfferForm } from "./offer-form";

export const metadata: Metadata = { title: "Send a job offer" };

/** Who, for which job, on what pay; then the letter filled in; then it goes (slice 2.2b). */
async function NewOffer({ searchParams }: Props) {
  const ctx = await peoplePageContext();
  // Slice 5.4a: from an applicant's page, their name, address and job are filled in, read as the viewer.
  // Everything about sending an offer is unchanged.
  const { applicant } = await searchParams;
  const prefill = await loadOfferPrefill(ctx.supabase, ctx.organisationId, applicant);
  const templates = (await loadLetterTemplates(ctx.supabase, ctx.organisationId)).filter(
    (t) =>
      !t.archived &&
      t.kind === "sign" &&
      t.isPrivate &&
      !TO_WRITE.test(t.body) &&
      !t.body.includes("{{staff_id}}"),
  );
  return (
    <>
      <PageHeader
        back={{ href: OFFERS_PATH, label: "Job offers" }}
        eyebrow="Job offers"
        title="Send a job offer"
        description="You see the letter filled in before anything goes."
      />
      {templates.length === 0 ? (
        <EmptyState
          message="No letter can go as an offer yet. It has to be private, to sign, finished, and without a staff ID in it."
          action={
            <Button asChild className="h-11 rounded-lg px-5">
              <Link href="/app/settings/letter-templates">Write one</Link>
            </Button>
          }
        />
      ) : (
        <NewOfferForm
          prefill={prefill}
          templates={templates.map((t) => ({ id: t.id, name: t.name, body: t.body }))}
        />
      )}
    </>
  );
}

type Props = { searchParams: Promise<{ applicant?: string }> };

export default function Page(props: Props) {
  return (
    <RouteGate href={OFFERS_PATH}>
      <NewOffer {...props} />
    </RouteGate>
  );
}
