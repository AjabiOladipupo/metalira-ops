import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { Status } from "@/components/status";
import { Button } from "@/components/ui/button";
import { hasAnyPack } from "@/lib/access";
import { ID_CARD_SWITCHERS, idCardsOn, loadCardPeople } from "@/server/people/id-cards";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../_shell/slots";
import { IdCardSwitch } from "./switch-form";

export const metadata: Metadata = { title: "ID cards" };

/** Settings > ID cards (slice ID.1): off until an owner or super admin turns cards on. */
async function IdCardSettings() {
  const { supabase, organisationId, access } = await peoplePageContext();
  const [on, people] = await Promise.all([
    idCardsOn(supabase, organisationId),
    loadCardPeople(supabase, organisationId),
  ]);
  const cards = people.filter((p) => p.state === "card").length;
  return (
    <>
      <PageHeader
        back={{ href: "/app/settings", label: "Settings" }}
        eyebrow="Settings"
        title="ID cards"
        description="A digital ID card for each person, with a code anyone can scan to check it."
      />
      <section className="flex max-w-2xl flex-col gap-4 rounded-xl border border-line p-4 sm:p-5">
        <Status tone={on ? "done" : "pending"}>{on ? "ID cards are on" : "ID cards are off"}</Status>
        <p className="m-0 text-sm">
          The card shows a person&apos;s picture, name, job title, department, staff ID and your
          company. Anyone who scans it sees their picture, name, job title, staff ID and company,
          and that the card works today. It never shows a phone number, home address, date of
          birth, NIN, bank details or where they work.
        </p>
        <p className="m-0 text-sm">
          Each person reads a notice first. An owner, a super admin or HR checks the picture and
          makes the card. It works for one year, and stops when they leave.
        </p>
        <p className="m-0 text-sm" data-testid="id-card-count">
          {cards} of {people.length} people have a card.
        </p>
        {hasAnyPack(access, ID_CARD_SWITCHERS) ? (
          <IdCardSwitch enabled={on} />
        ) : (
          <p className="m-0 text-sm text-fg-muted">
            Only an owner or a super admin turns ID cards on or off.
          </p>
        )}
        {on ? (
          <Button asChild variant="outline" className="h-11 self-start rounded-lg px-5">
            <Link href="/app/people/id-cards">Make ID cards</Link>
          </Button>
        ) : null}
      </section>
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        The card uses your company&apos;s logo and main colour. Change them in{" "}
        <Link href="/app/settings/documents">Documents and PDFs</Link> and{" "}
        <Link href="/app/settings/company">Company details</Link>.
      </p>
    </>
  );
}

export default function IdCardSettingsPage() {
  return (
    <RouteGate href="/app/settings/id-cards">
      <IdCardSettings />
    </RouteGate>
  );
}
