"use client";

import { QrCode, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";

import { FormAlert } from "@/components/form";
import { IdCardBack, IdCardFront, ScanCode } from "@/components/id-card";
import { Button } from "@/components/ui/button";
import { ID_CARD_NOTICE } from "@/lib/id-card-notice";
import type { IdCardActionState } from "@/lib/id-card-state";
import { FRESH_MINUTES, checkedLately, type IdCardFace } from "@/lib/id-cards";
import { cn } from "@/lib/utils";

const say = (at: Date, timeZone: string, more: Intl.DateTimeFormatOptions = {}) =>
  new Intl.DateTimeFormat("en-GB", {
    timeZone,
    day: "numeric",
    month: "short",
    hour: "2-digit",
    minute: "2-digit",
    ...more,
  }).format(at);

/**
 * The employee's own card: a clock that keeps moving, so a screenshot is easy to spot, both sides
 * and a bigger code. It says "Active" only while the server said so in the last few minutes;
 * offline, or on a screen left open, it says when it was last checked.
 */
export function IdCardPhone({
  face,
  checkedAt,
  timeZone,
  live = true,
}: {
  face: IdCardFace;
  checkedAt: string;
  timeZone: string;
  /** False for a copy saved on the phone: never "Active", never asks the server. */
  live?: boolean;
}) {
  const router = useRouter();
  const [now, setNow] = useState<Date | null>(null);
  const [online, setOnline] = useState(true);
  const [view, setView] = useState<"front" | "back" | "code">("front");

  useEffect(() => {
    const tick = () => {
      setNow(new Date());
      setOnline(navigator.onLine);
    };
    tick();
    const timer = setInterval(tick, 1000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!live) return;
    const again = () => {
      if (document.visibilityState === "visible" && navigator.onLine) router.refresh();
    };
    const timer = setInterval(again, (FRESH_MINUTES / 2) * 60_000);
    document.addEventListener("visibilitychange", again);
    window.addEventListener("online", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
      window.removeEventListener("online", again);
    };
  }, [live, router]);

  const checked = new Date(checkedAt);
  const age = now ? now.getTime() - checked.getTime() : 0;
  const fresh = live && online && age < FRESH_MINUTES * 60_000;
  if (now && !checkedLately(checkedAt, now.getTime())) {
    return (
      <p className="m-0 text-[15px]" data-testid="my-id-card-old">
        Your card was last checked {say(checked, timeZone)}. Connect to the internet to show it.
      </p>
    );
  }
  return (
    <div
      className="flex flex-col items-center gap-4"
      data-testid="my-id-card"
      data-ready={now !== null}
    >
      <p className="m-0 flex flex-wrap items-center justify-center gap-x-2 text-sm">
        <span
          aria-hidden
          className={cn(
            "size-2.5 shrink-0 rounded-full border-2 border-foreground",
            fresh && "bg-foreground",
          )}
        />
        <span className="font-semibold" role="status" data-testid="my-id-card-state">
          {fresh ? "Active" : `Last checked ${say(checked, timeZone)}`}
        </span>
        <span className="text-fg-muted tabular-nums" aria-hidden data-testid="my-id-card-clock">
          {now ? say(now, timeZone, { weekday: "short", second: "2-digit" }) : ""}
        </span>
      </p>
      <div className="w-full max-w-[320px]">
        {view === "code" && face.code ? (
          <div className="rounded-2xl border border-line bg-white p-5">
            <ScanCode code={face.code} />
          </div>
        ) : view === "back" ? (
          <IdCardBack face={face} />
        ) : (
          <IdCardFront face={face} />
        )}
      </div>
      <div className="flex w-full max-w-[320px] gap-2.5">
        <Button
          type="button"
          className="h-11 flex-1 rounded-lg px-3"
          onClick={() => setView(view === "back" ? "front" : "back")}
        >
          <RefreshCw strokeWidth={1.75} aria-hidden />
          Turn over
        </Button>
        {face.code ? (
          <Button
            type="button"
            variant="outline"
            className="h-11 flex-1 rounded-lg px-3"
            aria-pressed={view === "code"}
            onClick={() => setView(view === "code" ? "front" : "code")}
          >
            <QrCode strokeWidth={1.75} aria-hidden />
            Bigger code
          </Button>
        ) : null}
      </div>
    </div>
  );
}

const LOST = "That didn't go through. Check your connection.";

/** Runs an action with no fields and shows what it says; a change shows on the refreshed page. */
function useRun(action: () => Promise<IdCardActionState>) {
  const router = useRouter();
  const [problem, setProblem] = useState("");
  const [pending, start] = useTransition();
  const run = () =>
    start(async () => {
      const answer = await action().catch(() => ({ ok: false, message: LOST }));
      setProblem(answer.ok ? "" : answer.message);
      if (answer.ok) router.refresh();
    });
  return { run, pending, problem };
}

/** The notice, read once before a card can be made. A notice, never consent. */
export function IdCardNotice({ action }: { action: () => Promise<IdCardActionState> }) {
  const { run, pending, problem } = useRun(action);
  return (
    <section
      className="flex flex-col gap-3 rounded-xl border border-line p-4"
      data-testid="id-card-notice"
    >
      <h2 className="m-0 text-[15px] font-semibold">{ID_CARD_NOTICE.title}</h2>
      <ul className="m-0 flex list-disc flex-col gap-2 pl-5 text-sm">
        {ID_CARD_NOTICE.points.map((point) => (
          <li key={point}>{point}</li>
        ))}
      </ul>
      <Button
        type="button"
        className="h-11 self-start rounded-lg px-5"
        disabled={pending}
        onClick={run}
      >
        {pending ? "Saving…" : ID_CARD_NOTICE.confirm}
      </Button>
      <FormAlert message={problem} />
    </section>
  );
}

/** "Remove the picture on my card": asked twice, because the card stops with it. */
export function RemoveCardPicture({ action }: { action: () => Promise<IdCardActionState> }) {
  const { run, pending, problem } = useRun(action);
  return (
    <details className="w-full text-sm" data-testid="remove-card-picture">
      <summary className="flex min-h-11 w-fit cursor-pointer items-center font-medium underline underline-offset-4">
        Remove the picture on my card
      </summary>
      <div className="flex flex-col gap-3 pt-1">
        <p className="m-0">
          The picture is deleted and your card stops working, printed ones too. Your profile picture
          stays.
        </p>
        <Button
          type="button"
          variant="outline"
          className="h-11 self-start rounded-lg px-5"
          disabled={pending}
          onClick={run}
        >
          {pending ? "Removing…" : "Remove picture and stop my card"}
        </Button>
        <FormAlert message={problem} />
      </div>
    </details>
  );
}
