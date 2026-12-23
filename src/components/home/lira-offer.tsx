"use client";

import Link from "next/link";
import { useEffect, useState } from "react";

import { LiraFacts } from "@/components/lira/lira-facts";
import { Button } from "@/components/ui/button";
import { LIRA_SETTINGS_HREF } from "@/lib/home/lira-offer";

const KEY = "metalira.lira-offer-hidden";

function readHidden(): string[] {
  try {
    const parsed: unknown = JSON.parse(window.localStorage.getItem(KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
}

/**
 * Home's offer to turn Lira on (slice 13.6). "Not now" hides it in this browser for this person
 * and company (`id`), as an announcement is dismissed; drawn only once that is known, so a hidden
 * one never flashes. The other button opens the setting: this card changes nothing.
 */
export function LiraOfferCard({ id, supervisors }: { id: string; supervisors: boolean }) {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    // Read once after mount (localStorage is browser-only).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setShown(!readHidden().includes(id));
  }, [id]);
  if (!shown) return null;
  return (
    <section
      aria-labelledby="lira-offer-title"
      data-testid="lira-offer"
      className="flex flex-col gap-3 rounded-xl border border-line p-4 sm:p-5"
    >
      <h2 id="lira-offer-title" className="m-0 text-base font-semibold">
        Lira is off for your company
      </h2>
      <p className="m-0 text-sm">
        An assistant that answers managers&apos; questions in plain English, with a link to the
        screen that shows the full answer. Only an owner can turn it on.
      </p>
      <LiraFacts supervisors={supervisors} />
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="outline" className="h-11 px-4">
          <Link href={LIRA_SETTINGS_HREF}>Open the Lira setting</Link>
        </Button>
        <Button
          type="button"
          variant="ghost"
          className="h-11 px-3 text-fg-muted"
          onClick={() => {
            try {
              window.localStorage.setItem(KEY, JSON.stringify([...readHidden(), id].slice(-50)));
            } catch {
              // Storage blocked: hidden for this page view only.
            }
            setShown(false);
          }}
        >
          Not now
        </Button>
      </div>
    </section>
  );
}
