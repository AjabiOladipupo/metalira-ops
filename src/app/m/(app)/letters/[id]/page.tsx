import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";
import { z } from "zod";

import { MyLetterView } from "@/components/letters/my-letters";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyLetterToAnswer } from "@/server/people/my-letter-page";

import { WorkerTopBar } from "../../../_components/worker-top-bar";

export const metadata: Metadata = { title: "Letter" };

async function Letter({ params }: { params: PageProps<"/m/letters/[id]">["params"] }) {
  const [{ id }, session] = await Promise.all([params, requireWorkerPageSession()]);
  const letter = z.uuid().safeParse(id).success
    ? await loadMyLetterToAnswer(await createServerSupabase(), session.organisationId, id)
    : null;
  if (!letter) {
    return (
      <p className="m-0 text-[15px]">
        That letter isn&apos;t here for you. See <Link href="/m/letters">My letters</Link>.
      </p>
    );
  }
  return (
    <>
      <h1 className="m-0 font-display text-[22px] leading-tight font-bold break-words">
        {letter.name}
      </h1>
      <MyLetterView letter={letter} base="/m/letters" secret="pin" />
    </>
  );
}

/** One letter (slice 2.2a): read it to the end, then sign it, say it was read, or say you don't agree. */
export default function LetterPage({ params }: PageProps<"/m/letters/[id]">) {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/letters", label: "My letters" }} inbox>
          <span className="font-display text-xl font-bold">Letter</span>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-6">
        <Suspense fallback={<span aria-hidden className="h-96 w-full rounded bg-surface" />}>
          <Letter params={params} />
        </Suspense>
      </div>
    </main>
  );
}
