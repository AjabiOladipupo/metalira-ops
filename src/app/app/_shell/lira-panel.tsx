"use client";

import { SendHorizontal } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { LiraAvatar } from "@/components/lira-avatar";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
  SheetTrigger,
} from "@/components/ui/sheet";
import {
  isSafeLiraHref,
  LIRA_COPY,
  LIRA_MAX_CHARS,
  LIRA_MAX_TURNS,
  type LiraLink,
  type LiraStatus,
} from "@/lib/lira";
import { askLiraAction } from "@/server/lira/actions";

/**
 * The "Ask Lira" panel in the manager shell (docs/LIRA_STAGE_1.md), opened from Lira's floating
 * avatar button in the bottom-left corner (slice L1.3). The panel slides in from the left, the
 * side the button sits on, on wide screens and fills the screen on a phone. The conversation lives only in this component's memory:
 * nothing is stored on the server, and a reload starts afresh. Lira's words are shown as plain
 * text. Links come from the server (the screens behind the tools Lira used), never from the
 * model's text, and only links to the app's own screens are shown.
 */

interface Message {
  role: "user" | "assistant";
  content: string;
  links?: LiraLink[];
  /** A refusal or error from the app, not an answer: not sent back as context. */
  notice?: boolean;
}

const EXAMPLES = [
  "How many clients still need billing details?",
  "Which sites have no geofence?",
  "How many people are clocked in today?",
];

export function LiraPanel({ status }: { status: LiraStatus }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);

  function ask(question: string) {
    const text = question.trim();
    if (!text || pending) return;
    const next: Message[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setDraft("");
    const context = next
      .filter((m) => !m.notice)
      .slice(-LIRA_MAX_TURNS)
      .map((m) => ({ role: m.role, content: m.content.slice(0, LIRA_MAX_CHARS) }));
    startTransition(async () => {
      const result = await askLiraAction({ messages: context }).catch(() => null);
      setMessages((current) => [
        ...current,
        result?.ok
          ? { role: "assistant", content: result.answer, links: result.links }
          : { role: "assistant", content: result?.message ?? LIRA_COPY.failed, notice: true },
      ]);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    });
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      {/* Fixed to the bottom-left corner: of the screen on phones and tablets, of the content
          area beside the 240px sidebar on wide screens (so it never covers the plan card). Lifted
          clear of the iPhone home indicator and notch. Hidden on phones while a list's selection
          bar is showing (globals.css), so it never covers bulk actions. */}
      <div
        className="lira-fab fixed bottom-[calc(1rem+env(safe-area-inset-bottom))] left-[calc(1rem+env(safe-area-inset-left))] z-40 flex items-center lg:bottom-[calc(1.5rem+env(safe-area-inset-bottom))] lg:left-[calc(15rem+1.5rem+env(safe-area-inset-left))]"
        data-testid="lira-fab"
      >
        <SheetTrigger asChild>
          <button
            type="button"
            aria-label="Ask Lira"
            className="peer flex size-12 items-center justify-center overflow-hidden rounded-full border-2 border-foreground bg-background text-foreground outline-offset-2 focus-visible:outline-2 focus-visible:outline-signal motion-safe:transition-transform motion-safe:duration-150 motion-safe:ease-out motion-safe:hover:-translate-y-0.5 motion-safe:active:translate-y-0 lg:size-14"
          >
            <LiraAvatar size={48} className="size-full" />
          </button>
        </SheetTrigger>
        {/* The tooltip repeats the button's accessible name, so screen readers skip it. */}
        <span
          aria-hidden
          data-testid="lira-fab-tip"
          className="pointer-events-none ml-2 rounded-lg bg-foreground px-2.5 py-1.5 text-[13px] font-medium whitespace-nowrap text-background opacity-0 peer-hover:opacity-100 peer-focus-visible:opacity-100 motion-safe:transition-opacity motion-safe:duration-150"
        >
          Ask Lira
        </span>
      </div>
      <SheetContent
        side="left"
        className="w-full gap-0 p-0 data-[side=left]:w-full data-[side=left]:sm:max-w-md"
        data-testid="lira-panel"
      >
        <SheetHeader className="flex-row items-center gap-3 border-b border-line px-5 py-4 pr-12">
          <span className="size-10 shrink-0 overflow-hidden rounded-full border border-line">
            <LiraAvatar size={40} className="size-full" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <SheetTitle className="font-display text-lg font-semibold">Lira</SheetTitle>
            <SheetDescription className="text-sm text-fg-muted">
              Answers from your company&apos;s records. Lira can&apos;t make changes yet.
            </SheetDescription>
          </div>
        </SheetHeader>

        {status === "ready" ? (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-5 py-4">
              {messages.length === 0 ? (
                <div className="flex flex-col gap-3">
                  <p className="m-0 text-sm text-fg-muted">Try one of these:</p>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {EXAMPLES.map((example) => (
                      <li key={example}>
                        <button
                          type="button"
                          onClick={() => ask(example)}
                          className="w-full rounded-lg border border-line px-3 py-2.5 text-left text-sm hover:bg-surface focus-visible:outline-2 focus-visible:outline-signal"
                        >
                          {example}
                        </button>
                      </li>
                    ))}
                  </ul>
                </div>
              ) : null}
              <ol className="m-0 flex list-none flex-col gap-4 p-0" aria-live="polite">
                {messages.map((m, i) => (
                  <li
                    key={i}
                    className={
                      m.role === "user"
                        ? "ml-8 self-end rounded-xl bg-surface px-3.5 py-2.5"
                        : "mr-4 flex flex-col gap-2"
                    }
                  >
                    <span className="sr-only">{m.role === "user" ? "You:" : "Lira:"}</span>
                    <p className="m-0 text-[15px] whitespace-pre-wrap">{m.content}</p>
                    {m.links && m.links.length > 0 ? (
                      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                        {m.links
                          .filter((link) => isSafeLiraHref(link.href))
                          .map((link) => (
                            <li key={link.href}>
                              <Link
                                href={link.href}
                                onClick={() => setOpen(false)}
                                className="text-sm font-medium text-signal"
                              >
                                {link.label}
                              </Link>
                            </li>
                          ))}
                      </ul>
                    ) : null}
                  </li>
                ))}
                {pending ? (
                  <li className="text-sm text-fg-muted" role="status">
                    Lira is looking…
                  </li>
                ) : null}
              </ol>
              <div ref={endRef} />
            </div>
            <form
              className="flex items-end gap-2 border-t border-line px-5 py-4"
              onSubmit={(event) => {
                event.preventDefault();
                ask(draft);
              }}
            >
              <label className="flex min-w-0 flex-1 flex-col gap-1">
                <span className="sr-only">Your question</span>
                <textarea
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  onKeyDown={(event) => {
                    if (event.key === "Enter" && !event.shiftKey) {
                      event.preventDefault();
                      ask(draft);
                    }
                  }}
                  maxLength={LIRA_MAX_CHARS}
                  rows={2}
                  placeholder="Ask about clients, sites, rosters, leave…"
                  className="min-h-11 w-full resize-none rounded-lg border border-line bg-background px-3 py-2.5 text-[15px] outline-none placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-signal"
                />
              </label>
              <Button
                type="submit"
                size="icon"
                className="size-11 rounded-lg"
                aria-label="Ask"
                disabled={pending || draft.trim().length === 0}
              >
                <SendHorizontal strokeWidth={1.75} className="size-[18px]" aria-hidden />
              </Button>
            </form>
          </>
        ) : (
          <div className="flex flex-col gap-3 px-5 py-6">
            <p className="m-0 text-[15px] font-semibold" role="status">
              {status === "off" ? LIRA_COPY.off : LIRA_COPY.notConnected}
            </p>
            {status === "off" ? (
              <Link
                href="/app/settings/company#lira"
                onClick={() => setOpen(false)}
                className="text-sm font-medium text-signal"
              >
                Open company settings
              </Link>
            ) : null}
          </div>
        )}
      </SheetContent>
    </Sheet>
  );
}
