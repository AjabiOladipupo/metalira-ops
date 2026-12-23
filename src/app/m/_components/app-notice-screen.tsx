"use client";

import { useActionState } from "react";
import { useFormStatus } from "react-dom";

import { Button } from "@/components/ui/button";
import type { AppNotice } from "@/lib/messages/consent";
import { workerMessages } from "@/lib/messages/worker";
import { readAppNoticeAction } from "@/server/workforce/app-notice-actions";
import { keepForm } from "@/lib/keep-form";

const copy = workerMessages.appNotice;

function ReadButton({ label }: { label: string }) {
  const { pending } = useFormStatus();
  return (
    <Button
      type="submit"
      disabled={pending}
      aria-disabled={pending}
      className="h-[52px] w-full rounded-xl text-base"
    >
      {pending ? copy.pending : label}
    </Button>
  );
}

/**
 * The worker app notice, shown once to a worker whose latest recorded reading is of an older
 * version (security review M2, 4 Dec 2026). A notice, not consent: "I acknowledge" records the
 * acknowledgement with its time and version, and the app carries on. The notice in force comes from
 * the server (slice 9.3: 2.1 while the Worker Privacy Notice is a draft, 3.0 once approved), with a
 * link to the full Worker Privacy Notice.
 */
export function AppNoticeScreen({ notice }: { notice: AppNotice }) {
  const [result, action] = useActionState(readAppNoticeAction, null);
  return (
    <main className="flex flex-1 flex-col gap-4 px-4 py-6" data-testid="app-notice">
      <p
        className="m-0 rounded-xl bg-surface px-4 py-3 text-[15px]"
        data-testid="app-notice-updated"
      >
        {notice.updated}
      </p>
      <h1 className="m-0 font-display text-2xl font-bold">{notice.title}</h1>
      {notice.body.map((paragraph) => (
        <p key={paragraph} className="m-0 text-[15px]">
          {paragraph}
        </p>
      ))}
      <p className="m-0 text-[15px]">
        <a
          href={notice.fullNotice.href}
          target="_blank"
          rel="noopener"
          className="font-medium text-signal underline-offset-2 hover:underline"
          data-testid="app-notice-full"
        >
          {notice.fullNotice.label}
        </a>
      </p>
      <form action={action} onReset={keepForm(result)} className="flex flex-col gap-2 pt-1">
        <ReadButton label={notice.acknowledge} />
        <p role="status" className="m-0 min-h-5 text-sm text-fg-muted">
          {result && !result.ok ? result.message : null}
        </p>
      </form>
    </main>
  );
}
