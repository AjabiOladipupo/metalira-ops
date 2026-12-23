"use client";

import { Check, Frown, Heart, Laugh, Reply, ThumbsUp, X, type LucideIcon } from "lucide-react";
import { useId, useRef, useState } from "react";

import { EVERYONE, REACTION_KINDS, REACTIONS, whoReacted, wordParts } from "@/lib/chat-extras";
import { chatFileLabel } from "@/lib/chat-files";
import type { ChatMessage, ChatQuote, ChatReaction, ChatReactionKind } from "@/lib/chat-types";
import { cn } from "@/lib/utils";

/**
 * Slice 14.4b: quoted replies, reactions and names, as the chat shows them. A swipe answers a message
 * on a phone; the menu does the same for everyone.
 */

const ICONS: Record<ChatReactionKind, LucideIcon> = {
  ok: ThumbsUp,
  done: Check,
  thanks: Heart,
  funny: Laugh,
  sorry: Frown,
};

/** Whose words, and the first of them. */
function QuoteWords({ quote }: { quote: ChatQuote }) {
  if (quote.state !== "shown") {
    return (
      <span className="opacity-75">
        {quote.state === "removed" ? "Message removed" : "An earlier message"}
      </span>
    );
  }
  const file = quote.file ? (quote.file.name ?? chatFileLabel(quote.file)) : null;
  return (
    <>
      <span className="font-semibold">
        <bdi>{quote.mine ? "You" : quote.name}</bdi>
      </span>
      <span className="line-clamp-2 opacity-85">
        <bdi>{[file, quote.body].filter(Boolean).join(": ")}</bdi>
      </span>
    </>
  );
}

const QUOTE =
  "mb-1.5 flex w-full min-w-0 flex-col rounded-sm border-l-2 border-current py-0.5 pl-2 text-left text-[13px] leading-[1.35] whitespace-normal";

/** Above a reply's words. Pressed, it leads to the message it answers. */
export function MessageQuote({ quote, onGo }: { quote: ChatQuote; onGo?: (seq: number) => void }) {
  if (quote.state === "earlier" || !onGo) {
    return (
      <div className={QUOTE} data-testid="chat-quote">
        <QuoteWords quote={quote} />
      </div>
    );
  }
  return (
    <button
      type="button"
      onClick={() => onGo(quote.seq)}
      data-testid="chat-quote"
      className={cn(QUOTE, "min-h-11 justify-center")}
    >
      <span className="sr-only">Go to the message this answers. </span>
      <QuoteWords quote={quote} />
    </button>
  );
}

/** Above the box: the message about to be answered. */
export function ReplyBar({ quote, onCancel }: { quote: ChatQuote; onCancel: () => void }) {
  return (
    <div className="flex items-center gap-1" data-testid="chat-replying">
      <Reply strokeWidth={1.75} className="size-5 shrink-0 text-fg-muted" aria-hidden />
      <div className={cn(QUOTE, "mb-0 flex-1")}>
        <span className="sr-only">Your answer to: </span>
        <QuoteWords quote={quote} />
      </div>
      <button
        type="button"
        onClick={onCancel}
        aria-label="Don't answer this message"
        className="flex size-11 shrink-0 items-center justify-center rounded-lg hover:bg-surface"
      >
        <X strokeWidth={1.75} className="size-4" aria-hidden />
      </button>
    </div>
  );
}

/** A message's words, with the names it really names standing out. */
export function MessageWords({ message, me }: { message: ChatMessage; me: string }) {
  return wordParts(message.body ?? "", message, me).map((part, i) =>
    part.names ? (
      <strong
        key={i}
        data-testid="chat-name"
        className={cn("font-semibold", part.names === "me" && "underline underline-offset-2")}
      >
        {part.text}
      </strong>
    ) : (
      part.text
    ),
  );
}

/** Under a message: how many of each. Pressed, it says who. */
export function Reactions({
  reactions,
  mine,
}: {
  reactions: readonly ChatReaction[];
  /** Under one's own message, on the right. */
  mine: boolean;
}) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const words = reactions.map((r) => `${REACTIONS[r.kind]}: ${whoReacted(r)}`);
  return (
    <div className={cn("flex max-w-full flex-col", mine ? "items-end" : "items-start")}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={id}
        aria-label={`Reactions. ${words.join(". ")}`}
        title={words.join("\n")}
        onClick={() => setOpen(!open)}
        data-testid="chat-reactions"
        className="flex min-h-11 items-center gap-1"
      >
        {reactions.map((r) => {
          const Icon = ICONS[r.kind];
          return (
            <span
              key={r.kind}
              data-kind={r.kind}
              className={cn(
                "flex h-7 items-center gap-1 rounded-full border px-2 text-xs font-medium tabular-nums",
                r.mine ? "border-foreground" : "border-line",
              )}
            >
              <Icon strokeWidth={2} className="size-3.5" aria-hidden />
              {r.count}
            </span>
          );
        })}
      </button>
      {open ? (
        <div
          id={id}
          data-testid="chat-who-reacted"
          className={cn("px-1 pb-1 text-sm", mine && "text-right")}
        >
          {reactions.map((r) => (
            <p key={r.kind} className="m-0">
              <span className="font-medium">{REACTIONS[r.kind]}:</span> <bdi>{whoReacted(r)}</bdi>
            </p>
          ))}
        </div>
      ) : null}
    </div>
  );
}

/** The five, each with its name under it. The one put on is taken back by pressing it again. */
export function ReactionChoice({
  mine,
  onReact,
}: {
  mine: ChatReactionKind | null;
  onReact: (kind: ChatReactionKind | null) => void;
}) {
  return (
    <div role="group" aria-label="React" className="flex">
      {REACTION_KINDS.map((kind) => {
        const Icon = ICONS[kind];
        const on = mine === kind;
        return (
          <button
            key={kind}
            type="button"
            aria-pressed={on}
            onClick={() => onReact(on ? null : kind)}
            data-testid={`chat-react-${kind}`}
            className={cn(
              "flex h-13 w-[3.75rem] flex-col items-center justify-center gap-1 rounded-lg text-[11px] leading-none whitespace-nowrap",
              on ? "bg-foreground text-background" : "hover:bg-surface",
            )}
          >
            <Icon strokeWidth={1.75} className="size-5" aria-hidden />
            {REACTIONS[kind]}
          </button>
        );
      })}
    </div>
  );
}

export interface NameChoice {
  /** Null for everyone. */
  userId: string | null;
  name: string;
  detail: string;
}

export const everyoneChoice = (people: number): NameChoice => ({
  userId: null,
  name: EVERYONE,
  detail: `All ${people} people. 5 times a day`,
});

/** Whom "@" can name. Arrows and Enter choose too: the box keeps the keyboard (chat-composer.tsx). */
export function NameList({
  id,
  choices,
  at,
  onChoose,
}: {
  id: string;
  choices: readonly NameChoice[];
  at: number;
  onChoose: (choice: NameChoice) => void;
}) {
  return (
    <ul
      id={id}
      role="listbox"
      aria-label="People to name"
      data-testid="chat-names"
      className="m-0 max-h-56 list-none overflow-y-auto rounded-lg border border-line p-1"
    >
      {choices.map((choice, i) => (
        <li
          key={choice.userId ?? EVERYONE}
          id={`${id}-${i}`}
          role="option"
          aria-selected={i === at}
          // Keeps the box in use, and the phone's keyboard open.
          onPointerDown={(event) => event.preventDefault()}
          onClick={() => onChoose(choice)}
          className={cn(
            "flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-md px-3 text-[15px]",
            i === at && "bg-surface",
          )}
        >
          <span className="truncate font-medium">
            <bdi>{choice.name}</bdi>
          </span>
          <span className="shrink-0 type-caption text-fg-muted">{choice.detail}</span>
        </li>
      ))}
    </ul>
  );
}

const FAR = 56;
const MOST = 72;

/**
 * A swipe to the right on a touch screen answers the message. Not from the edge, which is the phone's
 * own way back, nor on something that is itself slid (a voice note's bar).
 */
export function useSwipe(onSwipe: (() => void) | undefined) {
  const row = useRef<HTMLDivElement>(null);
  const begun = useRef<{ x: number; y: number; far: number } | null>(null);
  const slide = (far: number) => {
    if (row.current) row.current.style.transform = far > 0 ? `translateX(${far}px)` : "";
  };
  const end = () => {
    const far = begun.current?.far ?? 0;
    begun.current = null;
    slide(0);
    if (far >= FAR) onSwipe?.();
  };
  return {
    ref: row,
    onTouchStart: (event: React.TouchEvent) => {
      const touch = event.touches[0];
      const slid = (event.target as Element).closest("input");
      if (!onSwipe || !touch || event.touches.length > 1 || touch.clientX < 24 || slid) return;
      begun.current = { x: touch.clientX, y: touch.clientY, far: 0 };
    },
    onTouchMove: (event: React.TouchEvent) => {
      const touch = event.touches[0];
      if (!begun.current || !touch) return;
      const { x, y, far } = begun.current;
      // The list is being scrolled.
      if (far === 0 && Math.abs(touch.clientY - y) > 10) {
        begun.current = null;
        return;
      }
      const by = touch.clientX - x;
      begun.current.far = by > 10 ? Math.min(by, MOST) : 0;
      slide(begun.current.far);
    },
    onTouchEnd: end,
    onTouchCancel: () => {
      begun.current = null;
      slide(0);
    },
  };
}
