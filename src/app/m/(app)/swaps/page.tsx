import { workerPageWords } from "@/server/identity/company-words";
import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";
import {
  claimStatusLine,
  OFFER_KIND_LABEL,
  shiftLine,
  type MySwaps,
  type SwapClaim,
} from "@/lib/shift-swaps";
import { createServerSupabase } from "@/lib/supabase/server";
import { sayWith } from "@/lib/words";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMySwaps, loadSwapChoices } from "@/server/workforce/shift-swaps";

import { WorkerTopBar } from "../../_components/worker-top-bar";
import { SwapButton } from "./swap-button";

export const metadata: Metadata = { title: "Swaps and open shifts" };

type On = Extract<MySwaps, { enabled: true }>;

const CARD = "flex flex-col gap-3 rounded-xl border border-line px-4 py-3";
const NOTE = "m-0 rounded-xl bg-surface px-4 py-3 text-[15px]";

function SwapWith({ claim, timeZone }: { claim: SwapClaim; timeZone: string }) {
  return claim.swap ? (
    <p className="m-0 text-sm break-words text-fg-muted">
      In return: {shiftLine(claim.swap, timeZone)}
    </p>
  ) : null;
}

/** My upcoming shifts: offer one, take it back, answer a colleague's swap. */
function Mine({ data }: { data: On }) {
  return (
    <section aria-labelledby="swaps-mine" className="flex flex-col gap-3">
      <h2 id="swaps-mine" className="m-0 type-label text-fg-muted">
        Your shifts
      </h2>
      {data.mine.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted">No published shifts coming up.</p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="swaps-mine">
          {data.mine.map((s) => (
            <li key={s.assignment_id} className={CARD}>
              <span className="text-[15px] font-medium break-words">
                {shiftLine(s.shift, data.time_zone)}
              </span>
              {s.offer ? (
                <>
                  <span className="text-sm font-semibold">
                    {s.offer.kind === "swap" ? "Offered to swap" : "Offered to give away"}
                  </span>
                  {s.offer.claims.map((c) => (
                    <div key={c.id} className="flex flex-col gap-2 border-t border-line pt-3">
                      <span className="text-[15px]">
                        {c.status === "proposed"
                          ? `${c.worker_name} wants to swap`
                          : `${c.worker_name} asked. Waiting for a manager.`}
                      </span>
                      <SwapWith claim={c} timeZone={data.time_zone} />
                      {c.status === "proposed" ? (
                        <div className="flex gap-2">
                          <SwapButton
                            act="answer"
                            fields={{ claimId: c.id, answer: "yes" }}
                            label="Accept"
                          />
                          <SwapButton
                            act="answer"
                            fields={{ claimId: c.id, answer: "no" }}
                            label="Say no"
                            quiet
                          />
                        </div>
                      ) : null}
                    </div>
                  ))}
                  <SwapButton
                    act="takeBack"
                    fields={{ offerId: s.offer.id }}
                    label="Take it back"
                    quiet
                  />
                </>
              ) : s.can_offer ? (
                <div className="flex gap-2">
                  <SwapButton
                    act="offer"
                    fields={{ assignmentId: s.assignment_id, kind: "swap" }}
                    label="Swap it"
                  />
                  <SwapButton
                    act="offer"
                    fields={{ assignmentId: s.assignment_id, kind: "give" }}
                    label="Give it away"
                    quiet
                  />
                </div>
              ) : (
                <span className="text-sm text-fg-muted">
                  Too close to offer: your company needs {data.notice_hours} hours&apos; notice.
                </span>
              )}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

/** Open shifts and colleagues' offers this person may ask for. */
async function Available({
  data,
  organisationId,
  choosing,
}: {
  data: On;
  organisationId: string;
  choosing: string | null;
}) {
  const say = sayWith(await workerPageWords());
  const choices =
    choosing && data.available.some((o) => o.id === choosing && o.kind === "swap")
      ? await loadSwapChoices(await createServerSupabase(), organisationId, choosing)
      : null;
  return (
    <section aria-labelledby="swaps-available" className="flex flex-col gap-3">
      <h2 id="swaps-available" className="m-0 type-label text-fg-muted">
        Shifts you can take
      </h2>
      {data.available.length === 0 ? (
        <p className="m-0 text-[15px] text-fg-muted">
          {say("Nothing going at your {sites} right now.")}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col gap-3 p-0" data-testid="swaps-available">
          {data.available.map((o) => {
            const live = o.claim?.status === "proposed" || o.claim?.status === "waiting";
            return (
              <li key={o.id} className={CARD}>
                <span className="text-sm font-semibold">
                  {o.from_name
                    ? `${o.from_name} · ${OFFER_KIND_LABEL[o.kind]}`
                    : OFFER_KIND_LABEL[o.kind]}
                </span>
                <span className="text-[15px] break-words">
                  {shiftLine(o.shift, data.time_zone)}
                </span>
                {o.claim ? (
                  <>
                    <span className="text-sm font-medium">{claimStatusLine(o.claim)}</span>
                    <SwapWith claim={o.claim} timeZone={data.time_zone} />
                  </>
                ) : null}
                {live && o.claim ? (
                  <SwapButton
                    act="takeBackRequest"
                    fields={{ claimId: o.claim.id }}
                    label="Take back my request"
                    quiet
                  />
                ) : o.kind !== "swap" ? (
                  <SwapButton act="ask" fields={{ offerId: o.id }} label="Ask for this shift" />
                ) : choosing === o.id && choices ? (
                  choices.length === 0 ? (
                    <span className="text-sm text-fg-muted">
                      None of your shifts can be swapped for this one.
                    </span>
                  ) : (
                    <div className="flex flex-col gap-2 border-t border-line pt-3">
                      <span className="text-sm">Which of your shifts do they take?</span>
                      {choices.map((c) => (
                        <SwapButton
                          key={c.assignment_id}
                          act="ask"
                          fields={{ offerId: o.id, swapAssignmentId: c.assignment_id }}
                          label={shiftLine(c.shift, data.time_zone)}
                          quiet
                        />
                      ))}
                    </div>
                  )
                ) : (
                  <Button asChild className="h-[52px] rounded-xl text-base">
                    <Link href={`/m/swaps?swap=${o.id}`} prefetch={false}>
                      Offer a shift in return
                    </Link>
                  </Button>
                )}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

async function Swaps({ searchParams }: { searchParams: PageProps<"/m/swaps">["searchParams"] }) {
  const query = await searchParams;
  const session = await requireWorkerPageSession();
  if (!session.shiftsEnabled) {
    return <p className={NOTE}>Your company doesn&apos;t use shifts in this app.</p>;
  }
  const data = await loadMySwaps(await createServerSupabase(), session.organisationId);
  if (!data.enabled) {
    return (
      <p className={NOTE} data-testid="swaps-off">
        Your company hasn&apos;t switched shift swaps on. Ask your supervisor if you can&apos;t do a
        shift.
      </p>
    );
  }
  const choosing = typeof query.swap === "string" ? query.swap : null;
  return (
    <div className="flex flex-col gap-6">
      <p className="m-0 text-[15px] text-fg-muted">
        A manager approves every change. Until then your shifts stay yours.
      </p>
      <Mine data={data} />
      <Available data={data} organisationId={session.organisationId} choosing={choosing} />
    </div>
  );
}

/** Swaps and open shifts (slice 3.1). */
export default function SwapsPage({ searchParams }: PageProps<"/m/swaps">) {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/shifts", label: "My shifts" }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">Swaps and open shifts</h1>
        </WorkerTopBar>
      </div>
      <div className="px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="block h-64 w-full rounded bg-surface" />}>
          <Swaps searchParams={searchParams} />
        </Suspense>
      </div>
    </main>
  );
}
