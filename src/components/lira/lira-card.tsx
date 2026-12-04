"use client";

import Link from "next/link";
import { useState, useTransition } from "react";

import { LiraCardPick } from "@/components/lira/lira-card-pick";
import { Button } from "@/components/ui/button";
import { whatsappLink } from "@/lib/billing/reminder-text";
import {
  isSafeLiraHref,
  type ConfirmLiraCardResult,
  type LiraCard,
  type LiraLink,
} from "@/lib/lira";

/**
 * One of Lira's confirmation cards in the panel (slice L2.2, docs/LIRA.md "How a card works"):
 * the capability's own preview, and Confirm and Cancel. Nothing changes until the person presses
 * Confirm, which sends only the card's token; the server holds what will change. A card works
 * once and for 10 minutes. Values are shown as plain text.
 *
 * A card whose button says Copy (slice L2.8, the payment reminder) makes no change: pressing it
 * asks the server for the finished message, which the panel copies and shows for the person to
 * send themselves, with a WhatsApp link. The text stays in this card only.
 *
 * Shared by the manager panel and the supervisor's sheet in the worker app (slice L2.21): each
 * passes its own `onConfirm` (its own Server Action) and the links it may show. A card that
 * needs the phone's location says so above the buttons; the sheet takes it at Confirm.
 */

type CardState =
  | { kind: "open" }
  | {
      kind: "done";
      message: string;
      link: LiraLink | null;
      copy: string | null;
      copied: boolean;
      rows: { label: string; after: string }[];
    }
  | { kind: "refused"; message: string }
  | { kind: "cancelled" };

export function LiraCardView({
  card,
  onNavigate,
  onConfirm,
  isSafeHref = isSafeLiraHref,
  large = false,
}: {
  card: LiraCard;
  onNavigate: () => void;
  /**
   * Sends the card's token (and, on the worker app, the location) to the server, with a pick
   * card's keys still ticked (decision 28).
   */
  onConfirm: (card: LiraCard, picked: { selected?: string[] }) => Promise<ConfirmLiraCardResult>;
  /** Which links may be shown: the manager app's or the worker app's own screens. */
  isSafeHref?: (href: string) => boolean;
  /** 52 px buttons for the worker app. */
  large?: boolean;
}) {
  const [state, setState] = useState<CardState>({ kind: "open" });
  const [pending, startTransition] = useTransition();
  // A pick card's rows all start ticked (decision 28).
  const [ticked, setTicked] = useState<ReadonlySet<string>>(
    () => new Set(card.pick?.rows.map((r) => r.key) ?? []),
  );
  const noneTicked = card.pick !== undefined && ticked.size === 0;

  function toggle(key: string) {
    setTicked((current) => {
      const next = new Set(current);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const isCopy = card.confirmLabel === "Copy";

  async function copyText(text: string): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      return false;
    }
  }

  function confirm() {
    if (pending || state.kind !== "open" || noneTicked) return;
    // In the card's own order, only the rows still ticked.
    const selected = card.pick?.rows.map((r) => r.key).filter((k) => ticked.has(k));
    startTransition(async () => {
      const result = await onConfirm(card, selected ? { selected } : {}).catch(() => null);
      if (!result?.ok) {
        setState({
          kind: "refused",
          message: result?.message ?? "That wasn't saved. Try again in a minute.",
        });
        return;
      }
      const copy = result.copy ?? null;
      const copied = copy ? await copyText(copy) : false;
      setState({
        kind: "done",
        message: result.message,
        link: result.link,
        copy,
        copied,
        rows: result.rows ?? [],
      });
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
      {card.pick && state.kind === "open" ? (
        <LiraCardPick pick={card.pick} ticked={ticked} onToggle={toggle} disabled={pending} />
      ) : null}
      {state.kind === "open" && card.link && isSafeHref(card.link.href) ? (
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
          {card.needs === "location" ? (
            <p className="m-0 text-sm font-medium" data-testid="lira-card-location">
              Confirm takes your location now.
            </p>
          ) : null}
          <p className="m-0 text-xs text-fg-muted">
            {isCopy
              ? "Nothing is sent. Copy adds the bank account in full for you to send yourself."
              : card.pick
                ? noneTicked
                  ? "Tick at least one row to confirm, or press Cancel."
                  : "Nothing changes until you press Confirm. Only the ticked rows change, each checked again."
                : "Nothing changes until you press Confirm."}{" "}
            This card works until {expires}.
          </p>
          <div className="flex gap-2">
            <Button
              type="button"
              onClick={confirm}
              disabled={pending || noneTicked}
              className={`${large ? "min-h-[52px]" : "min-h-11"} flex-1`}
            >
              {pending ? (isCopy ? "Copying…" : "Confirming…") : isCopy ? "Copy" : "Confirm"}
            </Button>
            <Button
              type="button"
              variant="outline"
              onClick={() => setState({ kind: "cancelled" })}
              disabled={pending}
              className={`${large ? "min-h-[52px]" : "min-h-11"} flex-1`}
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
          {state.kind === "done" && state.rows.length > 0 ? (
            <ul
              className="m-0 flex list-none flex-col gap-1 p-0 text-sm"
              data-testid="lira-card-rows"
            >
              {state.rows.map((row, i) => (
                <li key={i} className="min-w-0 break-words">
                  <span className="text-fg-muted">{row.label}</span>
                  <span aria-hidden> · </span>
                  {row.after}
                </li>
              ))}
            </ul>
          ) : null}
          {state.kind === "done" && state.copy ? (
            <CopiedText
              text={state.copy}
              copied={state.copied}
              onCopy={() => void copyText(state.copy ?? "")}
            />
          ) : null}
          {state.kind === "done" && state.link && isSafeHref(state.link.href) ? (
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

/** The finished reminder: shown in full for the person to check, copy again or open in WhatsApp. */
function CopiedText({
  text,
  copied,
  onCopy,
}: {
  text: string;
  copied: boolean;
  onCopy: () => void;
}) {
  return (
    <div className="flex flex-col gap-2" data-testid="lira-card-copy">
      <p className="m-0 text-xs text-fg-muted">
        {copied
          ? "Copied. Paste it into your own email or chat."
          : "Select the text below to copy it."}
      </p>
      <textarea
        readOnly
        value={text}
        rows={6}
        aria-label="Reminder to send"
        className="w-full resize-none rounded-lg border border-line bg-background p-2 text-sm"
        onFocus={(e) => e.currentTarget.select()}
      />
      <div className="flex gap-2">
        <Button type="button" variant="outline" onClick={onCopy} className="min-h-11 flex-1">
          Copy again
        </Button>
        <a
          href={whatsappLink(text)}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 flex-1 items-center justify-center rounded-md border border-line text-sm font-medium"
        >
          Open in WhatsApp
        </a>
      </div>
    </div>
  );
}
