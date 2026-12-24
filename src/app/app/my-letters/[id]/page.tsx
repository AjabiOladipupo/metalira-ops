import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";

import { MyLetterView } from "@/app/m/(app)/letters/my-letters";
import { PageHeader } from "@/components/page-header";
import { MY_LETTERS_NAV_ITEM } from "@/lib/nav";
import { createServerSupabase } from "@/lib/supabase/server";
import { getPageSession } from "@/server/identity/session";
import { loadMyLetterToAnswer } from "@/server/people/my-letter-page";

import { RouteGate } from "../../_shell/slots";

export const metadata: Metadata = { title: "Letter" };

const PATH = MY_LETTERS_NAV_ITEM.href;

/** One of a linked manager's own letters (slice 2.2a), answered as any employee answers theirs. */
async function MyLetterPage({ params }: { params: PageProps<"/app/my-letters/[id]">["params"] }) {
  const [{ id }, session] = await Promise.all([params, getPageSession()]);
  const active = session?.active;
  if (!active?.linkedWorkerId || !z.uuid().safeParse(id).success) notFound();
  const letter = await loadMyLetterToAnswer(
    await createServerSupabase(),
    active.organisationId,
    id,
  );
  if (!letter) notFound();
  return (
    <>
      <PageHeader back={{ href: PATH, label: MY_LETTERS_NAV_ITEM.label }} title={letter.name} />
      <div className="w-full max-w-xl">
        <MyLetterView letter={letter} base={PATH} secret="password" />
      </div>
    </>
  );
}

export default function Page({ params }: PageProps<"/app/my-letters/[id]">) {
  return (
    <RouteGate href={PATH}>
      <div className="flex flex-col gap-4">
        <MyLetterPage params={params} />
      </div>
    </RouteGate>
  );
}
