"use client";

import { Ellipsis, SendHorizontal } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { LiraAvatar } from "@/components/lira-avatar";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import {
  isSafeLiraHref,
  LIRA_COPY,
  LIRA_MAX_CHARS,
  LIRA_MAX_TURNS,
  type LiraCard,
  type LiraLink,
  type LiraStatus,
} from "@/lib/lira";
import { askLiraAction } from "@/server/lira/actions";

import { LiraCardView } from "./lira-card";
import { LiraFab, useLiraPosition } from "./lira-fab";

/**
 * The "Ask Lira" panel in the manager shell (docs/LIRA_STAGE_1.md), opened from Lira's floating
 * avatar button (slice L1.3), which starts bottom-left and can be dragged to either edge (slice
 * L1.4, ./lira-fab.tsx). On wide screens the panel slides in from the side the button is on; on a
 * phone it fills the screen. The header's menu moves the button back to its corner. The
 * conversation lives only in this component's memory:
 * nothing is stored on the server, and a reload starts afresh. Lira's words are shown as plain
 * text. Lira's proposed changes show as confirmation cards (./lira-card.tsx, slice L2.2): nothing
 * changes until the person presses Confirm on one. Links come from the server (the screens behind the tools Lira used), never from the
 * model's text, and only links to the app's own screens are shown.
 */

interface Message {
  role: "user" | "assistant";
  content: string;
  links?: LiraLink[];
  /** Confirmation cards Lira proposed with this answer (slice L2.2). */
  cards?: LiraCard[];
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
  const { position, announcement, place, reset } = useLiraPosition();
  // The panel opens on the side the button is on; on a phone it fills the screen either way.
  const side = position?.edge ?? "left";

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
          ? {
              role: "assistant",
              content: result.answer,
              links: result.links,
              cards: result.cards,
            }
          : { role: "assistant", content: result?.message ?? LIRA_COPY.failed, notice: true },
      ]);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    });
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <LiraFab position={position} onPlace={place} />
      {/* Moves of the button, read out by screen readers. A bare live region (no status role), so it never clashes with a page's own status messages. */}
      <span aria-live="polite" aria-atomic="true" className="sr-only" data-testid="lira-fab-status">
        {announcement}
      </span>
      <SheetContent
        side={side}
        className="w-full gap-0 p-0 data-[side=left]:w-full data-[side=right]:w-full data-[side=left]:sm:max-w-md data-[side=right]:sm:max-w-md"
        data-testid="lira-panel"
      >
        <SheetHeader className="flex-row items-center gap-3 border-b border-line px-5 py-4 pr-24">
          <span className="size-10 shrink-0 overflow-hidden rounded-full border border-line">
            <LiraAvatar size={40} className="size-full" />
          </span>
          <div className="flex min-w-0 flex-col gap-0.5">
            <SheetTitle className="font-display text-lg font-semibold">Lira</SheetTitle>
            <SheetDescription className="text-sm text-fg-muted">
              Answers from your company&apos;s records, and changes for you to confirm.
            </SheetDescription>
          </div>
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label="More options"
                className="absolute top-3 right-12"
              >
                <Ellipsis strokeWidth={1.75} aria-hidden />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="end" className="w-auto min-w-56 p-1.5">
              <DropdownMenuItem
                className="px-2.5 py-2 text-[15px]"
                onSelect={() => {
                  reset();
                  setOpen(false);
                }}
              >
                Move Lira back to the corner
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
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
                    {m.cards?.map((card) => (
                      <LiraCardView
                        key={card.token}
                        card={card}
                        onNavigate={() => setOpen(false)}
                      />
                    ))}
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
