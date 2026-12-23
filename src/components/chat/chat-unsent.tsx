"use client";

import { useSyncExternalStore } from "react";

import { Button } from "@/components/ui/button";
import { chatFileLabel } from "@/lib/chat-files";
import type { ChatOutbox } from "./chat-outbox";

/**
 * Messages that couldn't be sent and whose chat isn't there to show them in: the person was taken
 * out of it, or chat is off for them. They read what it was, and delete it.
 */
export function UnsentMessages({
  outbox,
  shown,
  only,
}: {
  outbox: ChatOutbox;
  /** Chats in the list, which show their own. */
  shown?: ReadonlySet<string>;
  /** Only this chat's. */
  only?: string;
}) {
  const all = useSyncExternalStore(outbox.subscribe, outbox.all, outbox.all);
  const rows = all.filter(
    ({ conversationId, message }) =>
      message.state === "failed" &&
      (only === undefined ? !shown?.has(conversationId) : conversationId === only),
  );
  if (rows.length === 0) return null;
  return (
    <ul
      aria-label="Not sent"
      data-testid="chat-unsent"
      className="m-0 list-none divide-y divide-line border-y border-line p-0"
    >
      {rows.map(({ conversationId, message }) => (
        <li key={message.key} className="flex items-start gap-3 px-4 py-3">
          <span className="flex min-w-0 flex-1 flex-col gap-0.5 text-sm">
            <span className="font-medium">
              Not sent{message.title ? " to " : null}
              <bdi>{message.title}</bdi>
            </span>
            <span className="text-fg-muted">{message.error}</span>
            {message.file ? (
              <span className="[overflow-wrap:anywhere]">
                <bdi>{message.file.name ?? chatFileLabel(message.file)}</bdi>
              </span>
            ) : null}
            <span className="[overflow-wrap:anywhere] whitespace-pre-wrap">
              <bdi>{message.body}</bdi>
            </span>
          </span>
          <Button
            variant="outline"
            className="h-11 shrink-0"
            onClick={() => outbox.discard(conversationId, message.key)}
          >
            Delete
          </Button>
        </li>
      ))}
    </ul>
  );
}
