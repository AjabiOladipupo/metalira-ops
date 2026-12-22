"use client";

import { useEffect, useRef, useState } from "react";

import { cn } from "@/lib/utils";

export const WEEK_STEPS = [
  { title: "Roster", body: "Shifts are built against the headcount at each branch or site and published to workers." },
  { title: "Clock-in", body: "Workers clock in on their phones at work, with location and a selfie." },
  { title: "Timesheet", body: "Punches become timesheet days that line managers approve." },
  { title: "Payroll", body: "Approved days flow into payroll, and you upload the bank file to your bank." },
  { title: "Invoice", body: "If you bill clients, the same approved hours become invoices at contract rates." },
] as const;

/** How many steps are lit for a share of the section scrolled past (0 to 1). */
export function stepsLit(progress: number, count: number): number {
  return Math.min(count, Math.max(1, Math.ceil(Math.min(1, Math.max(0, progress)) * count)));
}

/**
 * "How a week runs" (slice LP.1): roster to payday and invoice, lit one step at a time as the strip scrolls
 * up the screen. The server renders every step lit; once this runs, steps below the reading line
 * dim (marketing.css, never with reduced motion). Opacity and transform only.
 */
export function WeekStrip() {
  const ref = useRef<HTMLOListElement>(null);
  const [lit, setLit] = useState<number>(WEEK_STEPS.length);
  const [ready, setReady] = useState(false);

  useEffect(() => {
    const el = ref.current;
    if (!el || window.matchMedia("(prefers-reduced-motion: reduce)").matches) return;
    let frame = 0;
    const measure = () => {
      frame = 0;
      const rect = el.getBoundingClientRect();
      const vh = window.innerHeight;
      // 0 when the strip's top reaches 85% of the screen, 1 when its bottom reaches 45%.
      const start = vh * 0.85;
      const end = vh * 0.45;
      const span = rect.height + (start - end);
      setLit(stepsLit((start - rect.top) / span, WEEK_STEPS.length));
    };
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure);
    };
    setReady(true);
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
      cancelAnimationFrame(frame);
    };
  }, []);

  return (
    <div className="flex flex-col gap-5" data-week-js={ready ? "" : undefined}>
      <div aria-hidden="true" className="relative h-0.5 overflow-hidden rounded-full bg-line">
        <div
          className="week-bar absolute inset-0 bg-foreground"
          style={{ "--progress": lit / WEEK_STEPS.length } as React.CSSProperties}
        />
      </div>
      <ol ref={ref} className="m-0 grid list-none gap-3 p-0 sm:grid-cols-2 lg:grid-cols-5">
        {WEEK_STEPS.map((step, i) => (
          <li
            key={step.title}
            data-on={i < lit ? "" : undefined}
            data-tilt
            className={cn("week-step glass flex flex-col gap-2 rounded-xl p-4 lg:p-5")}
          >
            <span className="flex items-center gap-2.5">
              <span
                aria-hidden="true"
                className="inline-flex size-7 items-center justify-center rounded-full bg-foreground font-display text-[13px] font-bold text-background tabular-nums"
              >
                {i + 1}
              </span>
              <span className="text-[17px] font-semibold">{step.title}</span>
            </span>
            <span className="text-[15px] leading-normal text-fg-muted">{step.body}</span>
          </li>
        ))}
      </ol>
    </div>
  );
}
