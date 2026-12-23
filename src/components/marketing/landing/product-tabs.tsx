"use client";

import { useId, useRef, useState } from "react";

import { cn } from "@/lib/utils";

/** The next tab for a key press: arrows wrap round, Home and End jump. Null for any other key. */
export function nextTab(key: string, index: number, count: number): number | null {
  if (key === "ArrowRight" || key === "ArrowDown") return (index + 1) % count;
  if (key === "ArrowLeft" || key === "ArrowUp") return (index - 1 + count) % count;
  if (key === "Home") return 0;
  if (key === "End") return count - 1;
  return null;
}

export type ProductTab = {
  id: string;
  label: string;
  /** The item of the app's own menu that lights up. */
  section: string;
};

/**
 * The tabs over the big product picture (slice LP.4). Every screen is drawn on the server; this
 * only says which one shows and which item of the app's menu is lit (`data-section`, styled in
 * marketing.css). Without script the first screen shows. The row scrolls sideways on a phone.
 */
export function ProductTabs({
  label,
  tabs,
  sidebar,
  topBar,
  screens,
}: {
  label: string;
  tabs: readonly ProductTab[];
  sidebar: React.ReactNode;
  topBar: React.ReactNode;
  screens: readonly React.ReactNode[];
}) {
  const [index, setIndex] = useState(0);
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();

  const show = (next: number) => {
    setIndex(next);
    const tab = refs.current[next];
    const row = tab?.parentElement;
    // Bring the tab into view inside its own row only; the page never moves.
    if (tab && row) {
      row.scrollTo({ left: tab.offsetLeft - (row.clientWidth - tab.clientWidth) / 2 });
    }
  };

  return (
    <div>
      <div
        role="tablist"
        aria-label={label}
        className="tab-row relative mb-4 flex gap-1 overflow-x-auto px-4 sm:mb-5 sm:px-0 lg:justify-between"
        onKeyDown={(event) => {
          const next = nextTab(event.key, index, tabs.length);
          if (next === null) return;
          event.preventDefault();
          show(next);
          refs.current[next]?.focus({ preventScroll: true });
        }}
      >
        {tabs.map((tab, i) => (
          <button
            key={tab.id}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === index}
            aria-controls={`${id}-panel-${i}`}
            tabIndex={i === index ? 0 : -1}
            onClick={() => show(i)}
            className={cn(
              "h-12 shrink-0 border-b-2 px-3 text-[15px] font-medium whitespace-nowrap -outline-offset-2",
              i === index
                ? "border-signal text-signal"
                : "border-transparent text-fg-muted hover:text-foreground",
            )}
          >
            {tab.label}
          </button>
        ))}
      </div>
      <div data-section={tabs[index]?.section} className="product-frame mx-4 sm:mx-0">
        {sidebar}
        <div className="flex min-w-0 flex-1 flex-col">
          {topBar}
          {screens.map((screen, i) => (
            <div
              key={tabs[i]?.id}
              role="tabpanel"
              id={`${id}-panel-${i}`}
              aria-labelledby={`${id}-tab-${i}`}
              tabIndex={0}
              hidden={i !== index}
              className="product-screen @container min-h-0 flex-1 overflow-hidden -outline-offset-2"
            >
              {screen}
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
