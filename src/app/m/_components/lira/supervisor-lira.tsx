"use client";

import { ChevronRight, SendHorizontal, Sparkles } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { LiraCardView } from "@/components/lira/lira-card";
import { LiraMarkdown } from "@/components/lira-markdown";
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
  isSafeWorkerLiraHref,
  LIRA_MAX_CHARS,
  LIRA_MAX_TURNS,
  type ConfirmLiraCardResult,
  type LiraCard,
  type LiraLink,
} from "@/lib/lira";
import { workerMessages } from "@/lib/messages/worker";
import {
  askSupervisorLiraAction,
  confirmSupervisorCardAction,
} from "@/server/lira/supervisor/actions";

import { useOnline } from "../offline/hooks";

/**
 * Ask Lira for crew supervisors in the worker app (slice L2.21), 390px first. A row on home
 * (`variant="row"`) or a small button in the My team and Clock in crew headers, opening a
 * full-height sheet. Shown only when the server says so (crew above 0, Lira on, the deploy flag
 * on, a model connected). Offline it says Lira needs a connection: questions are never queued.
 *
 * The conversation lives only in this component's memory. Lira's words are plain text. A card
 * that needs the phone's location takes it at Confirm (high accuracy, no cached fix, 20 s); if
 * the person refuses, the consent wording shows and nothing is sent to the server.
 */

interface Message {
  role: "user" | "assistant";
  content: string;
  links?: LiraLink[];
  cards?: LiraCard[];
  notice?: boolean;
}

const copy = workerMessages.lira;

/** The phone's location now, or why not. Never cached, never stored. */
function currentPosition(): Promise<GeolocationPosition | "denied" | "failed"> {
  return new Promise((resolve) => {
    if (typeof navigator === "undefined" || !navigator.geolocation) {
      resolve("failed");
      return;
    }
    navigator.geolocation.getCurrentPosition(
      (position) => resolve(position),
      (error) => resolve(error.code === error.PERMISSION_DENIED ? "denied" : "failed"),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20_000 },
    );
  });
}

async function confirmCard(card: LiraCard): Promise<ConfirmLiraCardResult> {
  if (card.needs !== "location") return confirmSupervisorCardAction({ token: card.token });
  const position = await currentPosition();
  if (position === "denied") return { ok: false, message: copy.locationDenied };
  if (position === "failed") return { ok: false, message: copy.locationFailed };
  return confirmSupervisorCardAction({
    token: card.token,
    context: {
      lat: position.coords.latitude,
      lng: position.coords.longitude,
      accuracyM: position.coords.accuracy,
      fixAt: Math.round(position.timestamp),
      deviceTime: Date.now(),
    },
  });
}

export function SupervisorLira({ variant = "row" }: { variant?: "row" | "header" }) {
  const [open, setOpen] = useState(false);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState("");
  const [pending, startTransition] = useTransition();
  const endRef = useRef<HTMLDivElement>(null);
  const online = useOnline();

  function ask(question: string) {
    const text = question.trim();
    if (!text || pending || !online) return;
    const next: Message[] = [...messages, { role: "user", content: text }];
    setMessages(next);
    setDraft("");
    const context = next
      .filter((m) => !m.notice)
      .slice(-LIRA_MAX_TURNS)
      .map((m) => ({ role: m.role, content: m.content.slice(0, LIRA_MAX_CHARS) }));
    startTransition(async () => {
      const result = await askSupervisorLiraAction({ messages: context }).catch(() => null);
      setMessages((current) => [
        ...current,
        result?.ok
          ? { role: "assistant", content: result.answer, links: result.links, cards: result.cards }
          : { role: "assistant", content: result?.message ?? copy.failed, notice: true },
      ]);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    });
  }

  return (
    <Sheet open={open} onOpenChange={setOpen}>
      <SheetTrigger asChild>
        {variant === "row" ? (
          <button
            type="button"
            data-testid="supervisor-lira-row"
            className="flex min-h-14 w-full items-center gap-3.5 rounded-xl border border-line px-4 text-left text-base font-medium text-foreground hover:bg-surface"
          >
            <Sparkles strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
            <span className="flex min-w-0 flex-1 flex-col">
              <span>{copy.ask}</span>
              <span className="text-[13px] font-normal text-fg-muted">{copy.askLine}</span>
            </span>
            <ChevronRight
              strokeWidth={1.75}
              className="size-4 shrink-0 text-fg-muted"
              aria-hidden
            />
          </button>
        ) : (
          <Button
            type="button"
            variant="outline"
            data-testid="supervisor-lira-button"
            className="h-11 shrink-0 gap-1.5 rounded-lg px-3"
          >
            <Sparkles strokeWidth={1.75} className="size-4" aria-hidden />
            {copy.ask}
          </Button>
        )}
      </SheetTrigger>
      <SheetContent
        side="bottom"
        className="h-dvh max-h-dvh gap-0 p-0"
        data-testid="supervisor-lira-panel"
      >
        <SheetHeader className="border-b border-line px-4 py-3 pr-14">
          <SheetTitle className="font-display text-lg font-semibold">{copy.title}</SheetTitle>
          <SheetDescription className="text-sm text-fg-muted">{copy.description}</SheetDescription>
        </SheetHeader>

        {!online ? (
          <div className="flex flex-col gap-3 px-4 py-6" data-testid="supervisor-lira-offline">
            <p className="m-0 text-base font-semibold" role="status">
              {copy.offline}
            </p>
            <Link
              href="/m/crew"
              onClick={() => setOpen(false)}
              className="inline-flex min-h-[52px] items-center justify-center rounded-lg border border-line text-base font-medium"
            >
              {copy.offlineLink}
            </Link>
          </div>
        ) : (
          <>
            <div className="flex min-h-0 flex-1 flex-col gap-4 overflow-y-auto px-4 py-4">
              {messages.length === 0 ? (
                <div className="flex flex-col gap-2">
                  <p className="m-0 text-sm text-fg-muted">{copy.tryThese}</p>
                  <ul className="m-0 flex list-none flex-col gap-2 p-0">
                    {copy.examples.map((example) => (
                      <li key={example}>
                        <button
                          type="button"
                          onClick={() => ask(example)}
                          className="min-h-[52px] w-full rounded-lg border border-line px-3 text-left text-[15px] hover:bg-surface"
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
                        : "mr-2 flex flex-col gap-2"
                    }
                    data-testid={
                      m.role === "user" ? "supervisor-lira-question" : "supervisor-lira-answer"
                    }
                  >
                    <span className="sr-only">{m.role === "user" ? "You:" : "Lira:"}</span>
                    {m.role === "assistant" && !m.notice ? (
                      // Lira's answer, read as the manager panel's safe Markdown (slice L2.R): lists,
                      // bold, short tables. No links inside the text: the worker app's pages are
                      // the server's links below the answer.
                      <LiraMarkdown text={m.content} />
                    ) : (
                      // The person's own words and the app's notices stay plain text.
                      <p className="m-0 text-[15px] whitespace-pre-wrap">{m.content}</p>
                    )}
                    {m.links && m.links.length > 0 ? (
                      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                        {m.links
                          .filter((link) => isSafeWorkerLiraHref(link.href))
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
                        large
                        onNavigate={() => setOpen(false)}
                        onConfirm={confirmCard}
                        isSafeHref={isSafeWorkerLiraHref}
                      />
                    ))}
                  </li>
                ))}
                {pending ? (
                  <li className="text-sm text-fg-muted" role="status">
                    {copy.looking}
                  </li>
                ) : null}
              </ol>
              <div ref={endRef} />
            </div>
            <form
              className="flex items-end gap-2 border-t border-line px-4 py-3"
              onSubmit={(event) => {
                event.preventDefault();
                ask(draft);
              }}
            >
              <label className="flex min-w-0 flex-1 flex-col">
                <span className="sr-only">{copy.placeholder}</span>
                <textarea
                  data-kept
                  value={draft}
                  onChange={(event) => setDraft(event.target.value)}
                  maxLength={LIRA_MAX_CHARS}
                  rows={2}
                  placeholder={copy.placeholder}
                  className="min-h-[52px] w-full resize-none rounded-lg border border-line bg-background px-3 py-2.5 text-base outline-none placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-signal"
                />
              </label>
              <Button
                type="submit"
                size="icon"
                className="size-[52px] rounded-lg"
                aria-label={copy.send}
                disabled={pending || draft.trim().length === 0}
              >
                <SendHorizontal strokeWidth={1.75} className="size-5" aria-hidden />
              </Button>
            </form>
          </>
        )}
      </SheetContent>
    </Sheet>
  );
}
