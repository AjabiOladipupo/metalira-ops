"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { Button } from "@/components/ui/button";
import { isSafeLiraHref, type LiraCard, type LiraLink } from "@/lib/lira";
import { confirmLiraCardAction } from "@/server/lira/actions";

/**
 * One of Lira's confirmation cards in the panel (slice L2.2, docs/LIRA.md "How a card works"):
 * the capability's own preview, and Confirm and Cancel. Nothing changes until the person presses
 * Confirm, which sends only the card's token; the server holds what will change. A card works
 * once and for 10 minutes. Values are shown as plain text.
 */

type CardState =
  | { kind: "open" }
  | { kind: "done"; message: string; link: LiraLink | null }
  | { kind: "refused"; message: string }
  | { kind: "cancelled" };

export function LiraCardView({ card, onNavigate }: { card: LiraCard; onNavigate: () => void }) {
  const [state, setState] = useState<CardState>({ kind: "open" });
  const [pending, startTransition] = useTransition();

  function confirm() {
    if (pending || state.kind !== "open") return;
    startTransition(async () => {
      const result = await confirmLiraCardAction({ token: card.token }).catch(() => null);
      setState(
        result?.ok
          ? { kind: "done", message: result.message, link: result.link }
          : {
              kind: "refused",
              message: result?.message ?? "That wasn't saved. Try again in a minute.",
            },
      );
    });
  }

  const expires = new Date(card.expiresAt).toLocaleTimeString("en-NG", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Africa/Lagos",
  });

  return (
    <section
      aria-label={card.title}
      data-testid="lira-card"
      className="flex flex-col gap-3 rounded-xl border border-line bg-background p-4"
    >
      <div className="flex flex-col gap-1">
        <h3 className="m-0 text-sm font-semibold">{card.title}</h3>
        <p className="m-0 text-[15px]">{card.summary}</p>
      </div>
      {card.changes.length > 0 ? (
        <dl className="m-0 flex flex-col gap-1.5 text-sm">
          {card.changes.map((change, i) => (
            <div key={i} className="flex min-w-0 flex-wrap gap-x-2">
              <dt className="text-fg-muted">{change.label}</dt>
              <dd className="m-0 min-w-0 break-words">
                {change.before !== undefined ? (
                  <>
                    <span className="text-fg-muted line-through">{change.before}</span>
                    <span aria-hidden> → </span>
                    <span className="sr-only"> becomes </span>
                  </>
                ) : null}
                {change.after}
              </dd>
            </div>
          ))}
        </dl>
      ) : null}
      {state.kind === "open" && card.link && isSafeLiraHref(card.link.href) ? (
        <Link
          href={card.link.href}
          onClick={onNavigate}
          className="text-sm font-medium text-signal"
        >
          {card.link.label}
        </Link>
      ) : null}

      {state.kind === "open" ? (
        <div className="flex flex-col gap-2">
          <p className="m-0 text-xs text-fg-muted">
            Nothing changes until you press Confirm. This card works until {expires}.
          </p>
          <div className="flex gap-2">
            <Button type="button" onClick={confirm} disabled={pending} className="min-h-11 flex-1">
              {pending ? "Confirming…" : "Confirm"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setState({ kind: "cancelled" })}
              disabled={pending}
              className="min-h-11 flex-1"
            >
              Cancel
            </Button>
          </div>
        </div>
      ) : (
        <div className="flex flex-col gap-1" role="status">
          <p className="m-0 text-sm font-semibold" data-testid="lira-card-state">
            {state.kind === "done"
              ? state.message
              : state.kind === "refused"
                ? state.message
                : "Cancelled. Nothing changed."}
          </p>
          {state.kind === "done" && state.link && isSafeLiraHref(state.link.href) ? (
            <Link
              href={state.link.href}
              onClick={onNavigate}
              className="text-sm font-medium text-signal"
            >
              {state.link.label}
            </Link>
          ) : null}
        </div>
      )}
    </section>
  );
}
