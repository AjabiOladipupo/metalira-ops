"use client";

import { BellRing, MoreHorizontal } from "lucide-react";
import { memo } from "react";

import { Button } from "@/components/ui/button";
import type { ChatMessage } from "@/lib/chat-types";
import { chatTime, type Outgoing } from "@/lib/chat-view";
import { cn } from "@/lib/utils";

const BUBBLE =
  "w-fit max-w-full rounded-lg px-3 py-2 text-[15px] leading-[1.4] [overflow-wrap:anywhere] whitespace-pre-wrap";
const MINE = "bg-foreground text-background";
const THEIRS = "bg-surface text-foreground";

export const MessageRow = memo(function MessageRow({
  message,
  showName,
  first,
  onOptions,
  reported,
}: {
  message: ChatMessage;
  showName: boolean;
  first: boolean;
  /** One's own: edit or remove. Someone else's: report. */
  onOptions?: (message: ChatMessage) => void;
  /** This person reported it: whether someone has looked. */
  reported?: "waiting" | "looked";
}) {
  const removed = message.removedAt !== null;
  return (
    <div
      data-testid="chat-message"
      data-mine={message.mine}
      className={cn(
        "flex max-w-[86%] flex-col lg:max-w-[70%]",
        message.mine ? "items-end self-end" : "items-start self-start",
        first ? "mt-3" : "mt-1",
      )}
    >
      {showName && first && !message.mine ? (
        <span className="mb-1 px-1 type-caption font-medium text-fg-muted">
          <bdi>{message.senderName}</bdi>
        </span>
      ) : null}
      {message.urgent && !removed ? (
        <UrgentLabel from={message.mine ? null : message.senderName} />
      ) : null}
      <div className="flex max-w-full items-center gap-0.5">
        {(message.mine ? !removed : !reported) && onOptions ? (
          <button
            type="button"
            onClick={() => onOptions(message)}
            aria-label={
              message.mine
                ? `Change or remove your message of ${chatTime(message.createdAt)}`
                : `Report the message of ${chatTime(message.createdAt)}`
            }
            data-testid={message.mine ? "chat-options" : "chat-report-open"}
            className={cn(
              "flex h-11 w-9 shrink-0 items-center justify-center rounded-lg text-fg-muted hover:bg-surface hover:text-foreground",
              !message.mine && "order-last",
            )}
          >
            <MoreHorizontal strokeWidth={1.75} className="size-4" aria-hidden />
          </button>
        ) : null}
        <div
          className={cn(
            BUBBLE,
            "min-w-0",
            removed
              ? "border border-dashed border-line text-fg-muted"
              : message.mine
                ? MINE
                : THEIRS,
          )}
        >
          <bdi className="sr-only">{message.mine ? "You: " : `${message.senderName}: `}</bdi>
          {removed ? "Message removed" : <bdi>{message.body}</bdi>}
          <span
            className={cn(
              "float-right mt-1 ml-3 text-[11px] leading-4 whitespace-nowrap tabular-nums",
              removed || !message.mine ? "text-fg-muted" : "opacity-75",
            )}
          >
            {message.editedAt && !removed ? "Edited " : ""}
            {chatTime(message.createdAt)}
          </span>
        </div>
      </div>
      {reported ? (
        <span className="px-1 pt-0.5 type-caption text-fg-muted" data-testid="chat-reported">
          {reported === "looked"
            ? "Someone has looked at your report."
            : "You reported this. Only owners and HR can see that."}
        </span>
      ) : null}
    </div>
  );
});

/** Slice 14.5: a manager sent it as urgent, and the reader sees who. */
function UrgentLabel({ from }: { from: string | null }) {
  return (
    <span
      data-testid="chat-urgent-label"
      className="mb-1 flex items-center gap-1 px-1 type-caption font-semibold text-foreground"
    >
      <BellRing strokeWidth={2} className="size-3.5" aria-hidden />
      <span>
        Urgent
        {from ? (
          <>
            {" from "}
            <bdi>{from}</bdi>
          </>
        ) : null}
      </span>
    </span>
  );
}

/** Kept on the phone, it outlives closing the app. */
const WAITING_KEPT = "Waiting for network. It is saved on this phone.";

const GOING: Record<Outgoing["state"], string> = {
  sending: "Sending…",
  waiting: "Waiting for network. Keep the app open and it sends by itself.",
  failed: "Not sent.",
};

/** One's own message before it is saved, in the same place and shape. */
export function OutgoingRow({
  message,
  first,
  last,
  onRetry,
  onDiscard,
}: {
  message: Outgoing;
  first: boolean;
  /** Only the last says it is on its way: the others are the same. */
  last: boolean;
  onRetry: () => void;
  onDiscard: () => void;
}) {
  const failed = message.state === "failed";
  return (
    <div
      data-testid="chat-outgoing"
      data-state={message.state}
      className={cn(
        "flex max-w-[86%] flex-col items-end self-end lg:max-w-[70%]",
        first ? "mt-3" : "mt-1",
      )}
    >
      {message.urgent ? <UrgentLabel from={null} /> : null}
      <div className={cn(BUBBLE, MINE, failed && "opacity-60")}>
        <bdi>{message.body}</bdi>
        <span className="float-right mt-1 ml-3 text-[11px] leading-4 whitespace-nowrap tabular-nums opacity-75">
          {chatTime(message.at)}
        </span>
      </div>
      {failed ? (
        <div role="alert" className="flex flex-wrap items-center justify-end gap-x-1 text-sm">
          <span className="pt-1 text-right">
            {GOING.failed} {message.error}
          </span>
          <Button variant="ghost" className="h-11" onClick={onRetry}>
            Try again
          </Button>
          <Button variant="ghost" className="h-11" onClick={onDiscard}>
            Delete
          </Button>
        </div>
      ) : last ? (
        <StatusLine>
          {message.state === "waiting" && message.kept ? WAITING_KEPT : GOING[message.state]}
        </StatusLine>
      ) : null}
    </div>
  );
}

/** Under one's own newest message. */
export function StatusLine({ children }: { children: React.ReactNode }) {
  return (
    <span
      data-testid="chat-status"
      className="min-h-5 self-end px-1 pt-0.5 text-right type-caption text-fg-muted"
    >
      {children}
    </span>
  );
}
