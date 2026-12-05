"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";
import { APP_NOTICE } from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { readAppNoticeAction } from "@/server/workforce/app-notice-actions";

const copy = workerMessages.appNotice;

function ReadButton() {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      disabled={pending}
      aria-disabled={pending}
      className="h-[52px] w-full rounded-xl text-base"
    >
      {pending ? copy.pending : APP_NOTICE.acknowledge}
    </Button>
  );
}

/**
 * The worker app notice, shown once to a worker whose latest recorded reading is of an older
 * version (security review M2, 4 Dec 2026). A notice, not consent: "I acknowledge" records the
 * acknowledgement with its time and version, and the app carries on.
 */
export function AppNoticeScreen() {
  const [result, action] = useActionState(readAppNoticeAction, null);
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 py-6" data-testid="app-notice">
      <p
        className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]"
        data-testid="app-notice-updated"
      >
        {APP_NOTICE.updated}
      </p>
      <h1 className="m-0 font-display text-2xl font-bold">{APP_NOTICE.title}</h1>
      {APP_NOTICE.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-[15px]">
          {paragraph}
        </p>
      ))}
      <form action={action} className="flex flex-col gap-2 pt-1">
        <ReadButton />
        <p role="status" className="m-0 min-h-5 text-sm text-fg-muted">
          {result && !result.ok ? result.message : null}
        </p>
      </form>
    </main>
  );
}
