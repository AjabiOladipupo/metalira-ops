"use client";

import { useId, useState } from "react";

import { cn } from "@/lib/utils";

/**
 * Kinds of organisation as one list beside one picture (slice LP.4): choosing a name opens its
 * line and changes the picture. Headings hold the buttons, so the six names are always there to
 * read and to jump between. Without script the one it starts on is open.
 */
export function Organisations({
  items,
  pictures,
  start,
}: {
  items: readonly { title: string; body: string }[];
  pictures: readonly React.ReactNode[];
  /** Which one is open at first. */
  start: number;
}) {
  const [open, setOpen] = useState(start);
  const id = useId();
  return (
    <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,560px)] lg:gap-20">
      <ul className="m-0 list-none border-t border-line p-0">
        {items.map((item, i) => (
          <li key={item.title} className="border-b border-line">
            <h3 className="m-0">
              <button
                type="button"
                aria-expanded={i === open}
                aria-controls={`${id}-${i}`}
                onClick={() => setOpen(i)}
                className={cn(
                  "flex min-h-14 w-full items-center gap-3 py-3 text-left font-display text-[20px] font-medium tracking-[-0.01em] lg:text-[23px]",
                  i === open ? "text-foreground" : "text-fg-muted hover:text-foreground",
                )}
              >
                <span aria-hidden="true" className="w-7 shrink-0">
                  <span
                    className={cn(
                      "block h-2.5 rounded-full",
                      i === open ? "w-7 bg-signal" : "w-2.5 bg-line",
                    )}
                  />
                </span>
                {item.title}
              </button>
            </h3>
            <div id={`${id}-${i}`} hidden={i !== open} className="pb-5 lg:pl-10">
              <p className="m-0 max-w-[460px] text-[16px] leading-[1.55] text-fg-muted">
                {item.body}
              </p>
              <div className="pt-5 lg:hidden">{i === open ? pictures[i] : null}</div>
            </div>
          </li>
        ))}
      </ul>
      <div className="hidden lg:block">
        <div className="sticky top-28">{pictures[open]}</div>
      </div>
    </div>
  );
}
