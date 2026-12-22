import type { Metadata } from "next";
import Link from "next/link";

import { PageHeader } from "@/components/page-header";
import { hasAnyPack } from "@/lib/access";
import { loadPrintPeople } from "@/server/people/id-card-print";
import { ID_CARD_MAKERS, idCardsOn } from "@/server/people/id-cards";
import { peoplePageContext } from "@/server/people/page-context";

import { RouteGate } from "../../../_shell/slots";
import { PrintManyCards } from "../../_components/id-card-print";

export const metadata: Metadata = { title: "Print ID cards" };

/** People > ID cards > Print (slice ID.2): one file, or as many as the company needs. */
async function PrintCards() {
  const ctx = await peoplePageContext();
  const canPrint = hasAnyPack(ctx.access, ID_CARD_MAKERS);
  const on = await idCardsOn(ctx.supabase, ctx.organisationId);
  return (
    <>
      <PageHeader
        back={{ href: "/app/people/id-cards", label: "ID cards" }}
        eyebrow="People"
        title="Print ID cards"
        description="One PDF for a card printer, a print shop or your own printer."
      />
      {!on ? (
        <p className="m-0 text-sm">
          ID cards are off. An owner or a super admin turns them on in{" "}
          <Link href="/app/settings/id-cards">Settings &gt; ID cards</Link>.
        </p>
      ) : canPrint ? (
        <PrintManyCards {...await loadPrintPeople(ctx)} />
      ) : (
        <p className="m-0 text-sm">An owner, a super admin or HR prints the cards.</p>
      )}
    </>
  );
}

export default function PrintIdCardsPage() {
  return (
    <RouteGate href="/app/people/id-cards">
      <PrintCards />
    </RouteGate>
  );
}
