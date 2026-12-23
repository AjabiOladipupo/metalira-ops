"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";

import { ownPath, type AlertApp } from "@/lib/alerts/alert";
import { OPEN_ALERT_MESSAGE } from "@/lib/alerts/messages";

import { forgetOthersAlerts, sayStillHere } from "./this-device";

/**
 * On every signed-in page of both apps (slice 14.5): whoever is signed in is whose device this is,
 * so anyone else's alerts go; and an alert that was pressed opens its page here. Draws nothing.
 */
export function AlertsOwner({
  app,
  organisationId,
  userId,
  publicKey,
}: {
  app: AlertApp;
  organisationId: string;
  userId: string;
  /** Null while the server has no key. */
  publicKey: string | null;
}) {
  const router = useRouter();
  useEffect(() => {
    void forgetOthersAlerts(userId).then(() =>
      publicKey ? sayStillHere(app, { organisationId, userId }, publicKey) : undefined,
    );
  }, [app, organisationId, userId, publicKey]);

  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const onMessage = (event: MessageEvent<unknown>) => {
      const data = event.data as { type?: unknown; path?: unknown } | null;
      if (data?.type === OPEN_ALERT_MESSAGE) router.push(ownPath(data.path, app));
    };
    navigator.serviceWorker.addEventListener("message", onMessage);
    navigator.serviceWorker.startMessages();
    return () => navigator.serviceWorker.removeEventListener("message", onMessage);
  }, [app, router]);
  return null;
}
