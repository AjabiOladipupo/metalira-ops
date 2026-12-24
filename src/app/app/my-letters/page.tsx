import type { Metadata } from "next";

import { MyLettersView } from "@/app/m/(app)/letters/my-letters";
import { PageHeader } from "@/components/page-header";
import { isOwner } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { MY_LETTERS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyLetters } from "@/server/people/letters-data";

import { RouteGate } from "../_shell/slots";
import { NotLinked } from "../my-time/not-linked";

export const metadata: Metadata = { title: "My letters" };

const PATH = MY_LETTERS_NAV_ITEM.href;

/** A linked manager's own letters (slice 2.2a), as the worker app's /m/letters shows them. */
async function MyLettersPage() {
  const active = (await getPageSession())?.active;
  if (!active) return null;
  const header = (
    <PageHeader title={MY_LETTERS_NAV_ITEM.label} description={MY_LETTERS_NAV_ITEM.description} />
  );
  if (!active.linkedWorkerId) {
    return (
      <>
        {header}
        <NotLinked organisationName={active.organisationName} owner={isOwner(active.access)} />
      </>
    );
  }
  const letters = await loadMyLetters(await createServerSupabase(), active.organisationId);
  return (
    <>
      {header}
      <div className="w-full max-w-xl">
        <MyLettersView letters={letters ?? []} base={PATH} today={lagosToday()} />
      </div>
    </>
  );
}

export default function Page() {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyLettersPage />
      </div>
    </RouteGate>
  );
}
