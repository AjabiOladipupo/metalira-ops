"use client";

import { useEffect, useId, useRef, useState } from "react";

import { cn } from "@/lib/utils";

import {
  AnswerBlock,
  ConfirmCard,
  LIRA_DEMOS,
  LiraAvatar,
  QuestionBubble,
  type LiraDemo,
} from "./lira-demo";

const TICK = 50;
const CHAR_MS = 30;

/** When each part of one conversation shows, in ms from its start. */
export function liraTimeline(question: string) {
  const typed = 350 + question.length * CHAR_MS;
  const sent = typed + 250;
  const answer = sent + 750;
  const card = answer + 1100;
  const press = card + 1500;
  const done = press + 320;
  const end = done + 2600;
  return { typed, sent, answer, card, press, done, end };
}

/**
 * The landing's Lira showcase (slice LP.1): a looping, scripted demo. A manager types a question,
 * Lira answers with names and numbers, then shows a confirmation card the manager clicks. Four
 * abilities in turn; the tabs pick one (arrow keys move between them). It pauses off screen and
 * while the tab is hidden. With reduced motion marketing.css hides it and shows
 * `LiraStaticCards` instead. The moving part is aria-hidden; screen readers get the whole
 * conversation of the chosen ability as text.
 */
export function LiraShowcase() {
  const [{ index, t }, setPlay] = useState({ index: 0, t: 0 });
  const [running, setRunning] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);
  const tabRefs = useRef<(HTMLButtonElement | null)[]>([]);
  const baseId = useId();
  const demo = LIRA_DEMOS[index] as LiraDemo;
  const time = liraTimeline(demo.question);

  useEffect(() => {
    const el = rootRef.current;
    if (!el) return;
    let inView = false;
    const update = () => setRunning(inView && !document.hidden);
    const io = new IntersectionObserver(([entry]) => {
      inView = !!entry?.isIntersecting;
      update();
    });
    io.observe(el);
    document.addEventListener("visibilitychange", update);
    return () => {
      io.disconnect();
      document.removeEventListener("visibilitychange", update);
    };
  }, []);

  useEffect(() => {
    if (!running) return;
    const id = window.setInterval(
      () =>
        setPlay((play) => {
          const current = LIRA_DEMOS[play.index] as LiraDemo;
          const t = play.t + TICK;
          return t >= liraTimeline(current.question).end
            ? { index: (play.index + 1) % LIRA_DEMOS.length, t: 0 }
            : { index: play.index, t };
        }),
      TICK,
    );
    return () => window.clearInterval(id);
  }, [running]);

  const choose = (next: number, focus = false) => {
    setPlay({ index: next, t: 0 });
    if (focus) tabRefs.current[next]?.focus();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    const last = LIRA_DEMOS.length - 1;
    const moves: Record<string, number> = {
      ArrowRight: index === last ? 0 : index + 1,
      ArrowDown: index === last ? 0 : index + 1,
      ArrowLeft: index === 0 ? last : index - 1,
      ArrowUp: index === 0 ? last : index - 1,
      Home: 0,
      End: last,
    };
    const next = moves[event.key];
    if (next === undefined) return;
    event.preventDefault();
    choose(next, true);
  };

  const typedChars = Math.max(0, Math.floor((t - 350) / CHAR_MS));
  const composer = t < time.sent ? demo.question.slice(0, typedChars) : "";
  const cardState = t >= time.done ? "done" : t >= time.press ? "pressed" : "waiting";
  const panelId = `${baseId}-panel`;

  return (
    <div ref={rootRef} className="lira-anim grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(0,460px)] lg:gap-10">
      <div
        role="tablist"
        aria-label="What Lira can do"
        aria-orientation="vertical"
        onKeyDown={onKeyDown}
        className="grid grid-cols-2 gap-2 self-start lg:grid-cols-1 lg:gap-3"
      >
        {LIRA_DEMOS.map((item, i) => {
          const selected = i === index;
          const progress = selected ? Math.min(1, t / time.end) : 0;
          return (
            <button
              key={item.title}
              ref={(el) => {
                tabRefs.current[i] = el;
              }}
              id={`${baseId}-tab-${i}`}
              type="button"
              role="tab"
              aria-selected={selected}
              aria-controls={panelId}
              tabIndex={selected ? 0 : -1}
              onClick={() => choose(i)}
              data-tilt
              className={cn(
                "relative flex min-h-11 flex-col gap-1 overflow-hidden rounded-xl border p-3 text-left lg:p-4",
                selected
                  ? "glass border-foreground text-foreground"
                  : "border-line bg-transparent text-fg-muted hover:text-foreground",
              )}
            >
              <span className="text-[15px] font-semibold text-foreground">{item.title}</span>
              <span className="hidden text-[14px] leading-snug lg:block">
                &ldquo;{item.question}&rdquo;
              </span>
              <span
                aria-hidden="true"
                className="absolute inset-x-0 bottom-0 h-0.5 origin-left bg-foreground"
                style={{ transform: `scaleX(${progress})` }}
              />
            </button>
          );
        })}
      </div>

      <div
        id={panelId}
        role="tabpanel"
        aria-labelledby={`${baseId}-tab-${index}`}
        className="glass shadow-float flex h-[500px] flex-col overflow-hidden rounded-xl sm:h-[480px]"
      >
        <div className="sr-only">
          <p>Sample conversation. A manager asks: {demo.question}</p>
          <p>
            Lira answers: {demo.answer}{" "}
            {demo.rows.map((row) => `${row.lead}, ${row.detail}.`).join(" ")}
          </p>
          <p>
            Lira shows a card to confirm: {demo.card.title}.{" "}
            {demo.card.rows.map((row) => `${row.label}: ${row.value}.`).join(" ")} The manager
            clicks {demo.card.action}. {demo.card.done}.
          </p>
        </div>
        <div aria-hidden="true" className="flex items-center gap-2.5 border-b border-line px-4 py-3">
          <LiraAvatar className="size-7" />
          <span className="text-[15px] font-semibold">Lira</span>
          <span className="ml-auto rounded-[4px] border border-line px-1.5 py-0.5 text-xs font-medium text-fg-muted">
            Sample data
          </span>
        </div>
        <div aria-hidden="true" className="flex flex-1 flex-col justify-end gap-3 overflow-hidden px-4 py-4">
          {t >= time.sent ? (
            <div key={`q-${index}`} className="lira-in flex">
              <QuestionBubble>{demo.question}</QuestionBubble>
            </div>
          ) : null}
          {t >= time.sent && t < time.answer ? (
            <div className="lira-in flex items-center gap-2.5">
              <LiraAvatar />
              <span className="lira-typing inline-flex gap-1">
                <span className="size-1.5 rounded-full bg-fg-muted" />
                <span className="size-1.5 rounded-full bg-fg-muted" />
                <span className="size-1.5 rounded-full bg-fg-muted" />
              </span>
            </div>
          ) : null}
          {t >= time.answer ? (
            <AnswerBlock key={`a-${index}`} demo={demo} className="lira-in" />
          ) : null}
          {t >= time.card ? (
            <ConfirmCard key={`c-${index}`} demo={demo} state={cardState} className="lira-in" />
          ) : null}
        </div>
        <div aria-hidden="true" className="border-t border-line p-3">
          <div className="flex min-h-11 items-center rounded-lg border border-line bg-background px-3 text-[14px]">
            {composer ? (
              <span>{composer}</span>
            ) : (
              <span className="text-fg-muted">Ask Lira</span>
            )}
            {t < time.sent ? (
              <span className="lira-caret ml-0.5 inline-block h-4 w-px bg-foreground" />
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
}
