"use client";

import { SendHorizontal } from "lucide-react";
import Link from "next/link";
import { useRef, useState, useTransition } from "react";

import { LiraCardView } from "@/components/lira/lira-card";
import { LiraMarkdown } from "@/components/lira-markdown";
import { Button } from "@/components/ui/button";
import {
  isSafeWorkerLiraHref,
  LIRA_MAX_CHARS,
  LIRA_MAX_TURNS,
  type LiraCard,
  type LiraLink,
} from "@/lib/lira";
import { workerLiraMessages as copy, type WorkerLiraTopic } from "@/lib/messages/worker-lira";
import { askWorkerLiraAction, confirmWorkerCardAction } from "@/server/lira/worker/actions";

import { useOnline } from "../offline/hooks";

/**
 * The Ask box on /m/help (slice 9.7): a worker asks Lira about their own record, 390px first.
 * Shown only when the server says so (the shipping gate, the owner's switch, the plan, the notice
 * read, the worker's own switch on and a model connected). Offline it says Lira needs a connection:
 * questions are never queued. The conversation lives only in this component's memory; Lira's words
 * are read as safe Markdown with no links inside the text (the server's links go below).
 */

interface Message {
  role: "user" | "assistant";
  content: string;
  links?: LiraLink[];
  cards?: LiraCard[];
  notice?: boolean;
}

export function WorkerLiraAsk({ topic }: { topic: WorkerLiraTopic }) {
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
      const result = await askWorkerLiraAction({ messages: context }).catch(() => null);
      setMessages((current) => [
        ...current,
        result?.ok
          ? { role: "assistant", content: result.answer, links: result.links, cards: result.cards }
          : { role: "assistant", content: result?.message ?? copy.askFailed, notice: true },
      ]);
      requestAnimationFrame(() => endRef.current?.scrollIntoView({ block: "end" }));
    });
  }

  if (!online) {
    return (
      <div
        className="flex flex-col gap-2 rounded-xl bg-surface px-4 py-4"
        data-testid="worker-lira-offline"
      >
        <p className="m-0 text-base font-semibold" role="status">
          {copy.offline}
        </p>
        <p className="m-0 text-sm text-fg-muted">{copy.offlineLine}</p>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4" data-testid="worker-lira-ask">
      {messages.length === 0 ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-sm text-fg-muted">{copy.tryThese}</p>
          <ul className="m-0 flex list-none flex-col gap-2 p-0">
            {copy.examples[topic].map((example) => (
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
            data-testid={m.role === "user" ? "worker-lira-question" : "worker-lira-answer"}
          >
            <span className="sr-only">{m.role === "user" ? "You:" : "Lira:"}</span>
            {m.role === "assistant" && !m.notice ? (
              <LiraMarkdown text={m.content} />
            ) : (
              <p className="m-0 text-[15px] whitespace-pre-wrap">{m.content}</p>
            )}
            {m.links && m.links.length > 0 ? (
              <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1 p-0">
                {m.links
                  .filter((link) => isSafeWorkerLiraHref(link.href))
                  .map((link) => (
                    <li key={link.href}>
                      <Link href={link.href} className="text-sm font-medium text-signal">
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
                onNavigate={() => undefined}
                onConfirm={(c) => confirmWorkerCardAction({ token: c.token })}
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
      <form
        className="flex items-end gap-2 border-t border-line pt-3"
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
            data-testid="worker-lira-input"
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
    </div>
  );
}
