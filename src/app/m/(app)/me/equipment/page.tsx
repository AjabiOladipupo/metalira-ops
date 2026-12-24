import type { Metadata } from "next";
import { Suspense } from "react";

import { workerMessages } from "@/lib/messages/worker";
import { createServerSupabase } from "@/lib/supabase/server";
import { requireWorkerPageSession } from "@/server/identity/worker-session";
import { loadMyEquipment } from "@/server/people/equipment-data";

import { WorkerTopBar } from "../../../_components/worker-top-bar";
import { MyEquipmentView } from "./equipment-view";

export const metadata: Metadata = { title: "My equipment" };

async function Equipment() {
  const session = await requireWorkerPageSession();
  const mine = await loadMyEquipment(await createServerSupabase(), session.organisationId);
  if (!mine) {
    return (
      <p className="m-0 text-[15px]">
        Your company doesn&apos;t keep its equipment list in the app now.
      </p>
    );
  }
  return <MyEquipmentView mine={mine} />;
}

/** Me > My equipment (slice 2.4): what the company gave this worker, and saying they received it. */
export default function MyEquipmentPage() {
  return (
    <main className="flex flex-1 flex-col">
      <div className="px-4 pt-3 pb-1">
        <WorkerTopBar back={{ href: "/m/me", label: workerMessages.back.me }} inbox>
          <h1 className="m-0 font-display text-xl font-bold">My equipment</h1>
        </WorkerTopBar>
      </div>
      <div className="flex flex-col gap-5 px-4 pt-2 pb-4">
        <Suspense fallback={<span aria-hidden className="h-64 w-full rounded bg-surface" />}>
          <Equipment />
        </Suspense>
      </div>
    </main>
  );
}
