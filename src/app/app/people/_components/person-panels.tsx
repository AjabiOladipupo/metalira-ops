"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";

import {
  PERSON_SECTIONS,
  PERSON_TAB_LABELS,
  personHref,
  sectionFromHash,
  type PersonTab,
} from "@/lib/person-tabs";
import { cn } from "@/lib/utils";

import { PanelOpen } from "./panel-open";

/** How long a link to a section keeps finding it while the sections above it are still loading. */
const SETTLE_MS = 6000;

/** Brings a section into view, again while the page is still filling in, until the reader moves. */
function bringIntoView(id: string): () => void {
  const show = () => document.getElementById(id)?.scrollIntoView({ block: "start" });
  const watcher = new MutationObserver(show);
  const stop = () => {
    watcher.disconnect();
    window.clearTimeout(timer);
    for (const event of READER_MOVES) window.removeEventListener(event, stop);
  };
  const timer = window.setTimeout(stop, SETTLE_MS);
  watcher.observe(document.body, { childList: true, subtree: true });
  for (const event of READER_MOVES) window.addEventListener(event, stop, { passive: true });
  show();
  return stop;
}
const READER_MOVES = ["wheel", "touchstart", "keydown", "pointerdown"] as const;

/**
 * The person page's tabs (slice 13.5). Each tab is a link with its own address, and the server
 * reads only the one that is open. A tab already opened stays on the page, hidden, so a half-filled
 * form is still there when you come back to it.
 *
 * An address from before the tabs names a section only (`#bank`, Lira's `#query-draft=…`). The
 * browser never sends that part, so this opens the tab the section is in, keeping the section.
 */
export function PersonPanels({
  workerId,
  tabs,
  current,
  children,
}: {
  workerId: string;
  tabs: readonly PersonTab[];
  current: PersonTab;
  children: React.ReactNode;
}) {
  const router = useRouter();
  const nav = useRef<HTMLElement>(null);
  const [opened, setOpened] = useState<Partial<Record<PersonTab, React.ReactNode>>>({
    [current]: children,
  });
  if (opened[current] !== children) setOpened({ ...opened, [current]: children });

  useEffect(() => {
    let stop = () => {};
    const follow = () => {
      stop();
      const { hash } = window.location;
      const section = sectionFromHash(hash);
      if (!section) return;
      const tab = PERSON_SECTIONS[section];
      if (tab === current) stop = bringIntoView(section);
      else if (tabs.includes(tab)) {
        router.replace(`${personHref(workerId, { tab })}${hash}`, { scroll: false });
      }
    };
    follow();
    window.addEventListener("hashchange", follow);
    return () => {
      stop();
      window.removeEventListener("hashchange", follow);
    };
  }, [workerId, tabs, current, router]);

  // On a phone the row scrolls sideways: keep the open tab in sight.
  useEffect(() => {
    const row = nav.current;
    const link = row?.querySelector<HTMLElement>("[aria-current]");
    if (row && link) row.scrollLeft = link.offsetLeft - (row.clientWidth - link.offsetWidth) / 2;
  }, [current]);

  return (
    <div className="flex min-w-0 flex-col gap-6">
      {tabs.length > 1 ? (
        <nav
          ref={nav}
          aria-label="Person"
          data-testid="person-tabs"
          className="relative -mx-4 overflow-x-auto px-4 lg:mx-0 lg:px-0"
        >
          <ul className="m-0 flex w-max min-w-full list-none gap-1 border-b border-line p-0">
            {tabs.map((tab) => (
              <li key={tab} className="shrink-0">
                <Link
                  href={personHref(workerId, { tab })}
                  prefetch={false}
                  scroll={false}
                  aria-current={tab === current ? "page" : undefined}
                  className={cn(
                    "-mb-px inline-flex h-11 items-center border-b-2 px-3 text-sm font-medium whitespace-nowrap no-underline",
                    tab === current
                      ? "border-foreground font-semibold text-foreground"
                      : "border-transparent text-fg-muted hover:text-foreground",
                  )}
                >
                  {PERSON_TAB_LABELS[tab]}
                </Link>
              </li>
            ))}
          </ul>
        </nav>
      ) : null}
      {tabs.map((tab) => {
        const panel = tab === current ? children : opened[tab];
        return panel === undefined ? null : (
          <div
            key={tab}
            data-testid={`person-tab-${tab}`}
            hidden={tab !== current}
            // The tab row already draws the line above the first section.
            className={cn(
              "min-w-0 flex-col gap-8 [&>section:first-child]:border-t-0 [&>section:first-child]:pt-0",
              tab === current && "flex",
            )}
          >
            <PanelOpen value={tab === current}>{panel}</PanelOpen>
          </div>
        );
      })}
    </div>
  );
}
