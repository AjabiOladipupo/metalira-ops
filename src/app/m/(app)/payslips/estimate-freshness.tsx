"use client";

import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { workerMessages } from "@/lib/messages/worker";

import { useOnline } from "../../_components/offline/hooks";

const copy = workerMessages.payEstimate;

/**
 * When the estimate was worked out, and a refresh (slice PE.1). The figures stay on screen as last
 * loaded: offline, the card says so with their time, and a refresh says it needs a connection.
 * Nothing is stored on the phone (pay pages are never cached, src/lib/offline/sw-routes.ts).
 */
export function EstimateFreshness({ time }: { time: string }) {
  const online = useOnline();
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const [needsConnection, setNeedsConnection] = useState(false);
  return (
    <div className="flex items-center gap-3" data-testid="pay-estimate-freshness">
      <p className="m-0 min-w-0 flex-1 text-[13px] text-fg-muted" aria-live="polite">
        {online ? copy.workedOut(time) : copy.offline(time)}
        {needsConnection && !online ? ` ${copy.needsConnection}` : null}
      </p>
      <Button
        type="button"
        variant="outline"
        className="h-11 shrink-0 rounded-lg"
        disabled={pending}
        onClick={() => {
          if (!online) {
            setNeedsConnection(true);
            return;
          }
          setNeedsConnection(false);
          startTransition(() => router.refresh());
        }}
      >
        {pending ? copy.refreshing : copy.refresh}
      </Button>
    </div>
  );
}
