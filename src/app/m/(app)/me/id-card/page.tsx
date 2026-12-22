import type { Metadata } from "next";
import { Suspense } from "react";

import { MyIdCardView } from "@/components/my-id-card";
import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import {
  readWorkerIdCardNoticeAction,
  removeWorkerIdCardPictureAction,
} from "@/server/people/id-card-actions";
import { loadMyIdCard } from "@/server/people/id-cards";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { KeepCard } from "./keep-card";

export const metadata: Metadata = { title: "My ID card" };

async function MyCard() {
  const { organisationId, workerId } = await requireWorkerPageSession();
  const mine = await loadMyIdCard(await createServerSupabase(), organisationId);
  if (!mine) return null;
  const checkedAt = new Date().toISOString();
  return (
    <>
      <KeepCard
        organisationId={organisationId}
        workerId={workerId}
        card={
          mine.face && mine.card
            ? {
                face: mine.face,
                validUntil: mine.card.validUntil,
                checkedAt,
                timeZone: mine.timeZone,
              }
            : null
        }
      />
      <MyIdCardView
        mine={mine}
        checkedAt={checkedAt}
        timeZone={mine.timeZone}
        pictureHref="/m/me#picture"
        actions={{
          readNotice: readWorkerIdCardNoticeAction,
          removePicture: removeWorkerIdCardPictureAction,
        }}
      />
    </>
  );
}

/** Me > My ID card (slice ID.1): one's own card, saved on the phone so it opens with no network. */
export default function MyIdCardPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <span className="text-[17px] font-semibold">My ID card</span>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-4 px-4 pt-2 pb-8">
        <Suspense fallback={<span aria-hidden className="h-96 w-full rounded bg-surface" />}>
          <MyCard />
        </Suspense>
      </div>
    </main>
  );
}
