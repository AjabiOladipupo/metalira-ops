"use client";

import Link from "next/link";
import { useState } from "react";

import { LiraAvatar } from "@/components/lira-avatar";
import { Button } from "@/components/ui/button";

import {
  markBriefSeen,
  undoBriefSeen,
  useBriefSeen,
  type BriefDay,
  type OnBriefSeen,
} from "./brief-seen";

/**
 * "Good morning, Ada. Your brief is ready." on Home, in both apps, until it is opened or dismissed
 * (slice ML.1). It holds no count, so it never waits for one; a worker's shift today when Home has
 * read it anyway.
 */
export function BriefCard({
  day,
  greeting,
  text,
  href,
  onSeen,
}: {
  day: BriefDay;
  greeting: string;
  text: string;
  href: "/app/brief" | "/m/brief";
  onSeen: OnBriefSeen;
}) {
  const gone = useBriefSeen(day);
  const [problem, setProblem] = useState(false);
  if (gone) return null;
  return (
    <section
      aria-label="Morning brief"
      data-testid="brief-card"
      className="flex flex-col gap-3 rounded-xl border border-line px-4 py-3.5 sm:flex-row sm:items-center"
    >
      <div className="flex min-w-0 flex-1 items-center gap-3.5">
        <span className="flex size-12 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-background">
          <LiraAvatar size={44} />
        </span>
        <span className="flex min-w-0 flex-col gap-0.5">
          <span className="font-semibold break-words">{greeting}</span>
          <span className="text-[15px] break-words text-fg-muted tabular-nums">{text}</span>
          {problem ? (
            <span role="alert" className="text-sm">
              That wasn&apos;t saved. Check your network and try again.
            </span>
          ) : null}
        </span>
      </div>
      <div className="flex gap-3">
        <Button asChild className="h-11 flex-1 sm:flex-none">
          <Link href={href}>Read it</Link>
        </Button>
        <Button
          type="button"
          variant="outline"
          className="h-11 flex-1 sm:flex-none"
          data-testid="brief-dismiss"
          onClick={async () => {
            setProblem(false);
            if (await markBriefSeen(day, onSeen)) return;
            undoBriefSeen(day);
            setProblem(true);
          }}
        >
          Dismiss
        </Button>
      </div>
    </section>
  );
}
