"use client";

import { useId, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import { nextTab } from "./landing/product-tabs";
import type { LiraDemo } from "./lira-demo";

/**
 * The landing's Lira section (slice LP.4, first built in LP.1): four things a manager might ask,
 * and the app's own panel with Lira's answer and the confirmation card. The card can be pressed,
 * as in the app: nothing happens until Confirm. The first conversation is in the page without
 * script; with motion each one comes in a line at a time (marketing.css `.lira-in`).
 */
export function LiraShowcase({
  demos,
  avatar,
  children,
}: {
  demos: readonly LiraDemo[];
  avatar: React.ReactNode;
  /** The section's heading and introduction, over the questions. */
  children: React.ReactNode;
}) {
  const [index, setIndex] = useState(0);
  const [answer, setAnswer] = useState<"open" | "confirmed" | "cancelled">("open");
  const refs = useRef<(HTMLButtonElement | null)[]>([]);
  const id = useId();
  const demo = demos[index] as LiraDemo;

  const show = (next: number) => {
    setIndex(next);
    setAnswer("open");
  };

  return (
    <div className="grid gap-10 lg:grid-cols-[minmax(0,1fr)_minmax(0,480px)] lg:gap-20">
      <div className="flex flex-col gap-9 lg:gap-12">
        {children}
      <div
        role="tablist"
        aria-label="What Lira can do"
        aria-orientation="vertical"
        className="flex flex-col"
        onKeyDown={(event) => {
          const next = nextTab(event.key, index, demos.length);
          if (next === null) return;
          event.preventDefault();
          show(next);
          refs.current[next]?.focus({ preventScroll: true });
        }}
      >
        {demos.map((item, i) => (
          <button
            key={item.title}
            ref={(el) => {
              refs.current[i] = el;
            }}
            type="button"
            role="tab"
            id={`${id}-tab-${i}`}
            aria-selected={i === index}
            aria-controls={`${id}-panel`}
            tabIndex={i === index ? 0 : -1}
            onClick={() => show(i)}
            className={cn(
              "flex min-h-11 flex-col gap-1 border-l-2 py-3 pl-5 text-left lg:pl-6",
              i === index
                ? "border-signal text-foreground"
                : "border-line text-fg-muted hover:text-foreground",
            )}
          >
            <span className={cn("text-[14px]", i === index && "text-signal")}>{item.title}</span>
            <span className="font-display text-[19px] leading-snug font-medium tracking-[-0.01em] lg:text-[22px]">
              {item.question}
            </span>
          </button>
        ))}
      </div>
      </div>

      <div
        id={`${id}-panel`}
        role="tabpanel"
        aria-labelledby={`${id}-tab-${index}`}
        className="flex min-h-[600px] flex-col rounded-xl border border-line bg-background sm:min-h-[560px]"
      >
        <div className="flex items-center gap-3 border-b border-line px-4 py-3.5 sm:px-5">
          <span className="size-10 shrink-0 light overflow-hidden rounded-full bg-background text-foreground">
            {avatar}
          </span>
          <span className="flex min-w-0 flex-col">
            <span className="font-display text-lg leading-tight font-semibold">Lira</span>
            <span className="text-[13px] text-fg-muted">Sample conversation</span>
          </span>
        </div>
        <div key={index} className="flex flex-1 flex-col gap-4 px-4 py-5 sm:px-5">
          <p className="lira-in m-0 max-w-[88%] self-end rounded-xl bg-surface px-4 py-2.5 text-[15px]">
            {demo.question}
          </p>
          <div className="lira-in flex flex-col gap-3 text-[15px] [--step:1]">
            <p className="m-0">{demo.answer}</p>
            <ul className="m-0 flex list-none flex-col gap-1.5 p-0">
              {demo.rows.map((row) => (
                <li key={row.lead} className="flex flex-wrap gap-x-2">
                  <b className="font-semibold">{row.lead}</b>
                  <span className="text-fg-muted">{row.detail}</span>
                </li>
              ))}
            </ul>
          </div>
          <section
            aria-label={demo.card.title}
            className="lira-in mt-auto flex flex-col gap-3 rounded-xl border border-line p-4 [--step:2]"
          >
            <h3 className="m-0 text-[15px] font-semibold">{demo.card.title}</h3>
            <dl className="m-0 flex flex-col gap-1.5 text-sm">
              {demo.card.rows.map((row) => (
                <div key={row.label} className="flex justify-between gap-3">
                  <dt className="text-fg-muted">{row.label}</dt>
                  <dd className="m-0 text-right tabular-nums">{row.value}</dd>
                </div>
              ))}
            </dl>
            <div aria-live="polite" className="flex min-h-[72px] flex-col justify-end gap-2">
              {answer === "open" ? (
                <>
                  <p className="m-0 text-[13px] text-fg-muted">
                    Nothing changes until you press Confirm.
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    <button
                      type="button"
                      onClick={() => setAnswer("confirmed")}
                      className="h-11 rounded-lg bg-foreground text-sm font-medium text-background"
                    >
                      Confirm
                    </button>
                    <button
                      type="button"
                      onClick={() => setAnswer("cancelled")}
                      className="h-11 rounded-lg border border-line text-sm font-medium hover:bg-surface"
                    >
                      Cancel
                    </button>
                  </div>
                </>
              ) : (
                <p
                  tabIndex={-1}
                  // The buttons are gone: keep a keyboard user's place in the card.
                  ref={(el) => el?.focus({ preventScroll: true })}
                  className="m-0 text-sm font-semibold outline-none"
                >
                  {answer === "confirmed" ? demo.card.done : "Cancelled. Nothing changed"}.
                </p>
              )}
            </div>
          </section>
        </div>
      </div>
    </div>
  );
}
