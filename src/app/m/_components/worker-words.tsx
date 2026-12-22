"use client";

import { useMemo } from "react";

import { useSay } from "@/components/words";
import { workerMessagesIn, type WorkerMessages } from "@/lib/messages/worker";

/** The worker app's copy in the company's words (slice 12.5), for a client component. */
export function useWorkerMessages(): WorkerMessages {
  const say = useSay();
  return useMemo(() => workerMessagesIn(say), [say]);
}
