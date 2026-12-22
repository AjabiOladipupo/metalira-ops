"use client";

import { useEffect } from "react";

import type { IdCardFace } from "@/lib/id-cards";
import { forgetIdCard, saveIdCard } from "@/lib/offline/id-card";

/** Keeps this phone's copy the same as the server's: saved while the card works, else deleted. */
export function KeepCard({
  organisationId,
  workerId,
  card,
}: {
  organisationId: string;
  workerId: string;
  card: { face: IdCardFace; validUntil: string; checkedAt: string; timeZone: string } | null;
}) {
  useEffect(() => {
    const owner = { organisationId, workerId };
    // A phone that can't store it still shows the card while online.
    (card ? saveIdCard(owner, card) : forgetIdCard(owner)).catch(() => {});
  }, [organisationId, workerId, card]);
  return null;
}
