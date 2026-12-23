"use client";

import { BellRing, SendHorizontal } from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Button } from "@/components/ui/button";
import {
  CHAT_LIMITS,
  PRIVATE_NUMBER_WARNINGS,
  privateNumberIn,
  URGENT_LIMITS,
  type PrivateNumberKind,
} from "@/lib/chat";

const MAX_HEIGHT = 132;

/**
 * The box. The warning about a BVN, NIN, account number or pension PIN takes the button's place
 * until the person sends anyway or changes the words. On a computer Enter sends and Shift+Enter
 * starts a line; on a phone Enter starts a line, as its keyboard says.
 */
export function ChatComposer({
  draft,
  onDraft,
  onSend,
  editing,
  onCancelEdit,
  busy = false,
  canUrgent = false,
}: {
  draft: string;
  onDraft: (text: string) => void;
  onSend: (text: string, urgent: boolean) => void;
  /** Slice 14.5: a manager may mark one message urgent; it goes off again once sent. */
  canUrgent?: boolean;
  /** Changing a message already sent. */
  editing: boolean;
  onCancelEdit: () => void;
  busy?: boolean;
}) {
  const box = useRef<HTMLTextAreaElement>(null);
  const [warning, setWarning] = useState<PrivateNumberKind | null>(null);
  const [urgent, setUrgent] = useState(false);
  const text = draft.trim();
  const length = [...text].length;
  const tooLong = length > CHAT_LIMITS.messageChars;

  useLayoutEffect(() => {
    const element = box.current;
    if (!element) return;
    element.style.height = "auto";
    element.style.height = `${Math.min(element.scrollHeight + 2, MAX_HEIGHT)}px`;
  }, [draft]);

  useEffect(() => {
    if (editing) box.current?.focus();
  }, [editing]);

  function send(anyway = false) {
    if (!text || tooLong || busy) return;
    const found = anyway ? null : privateNumberIn(text);
    setWarning(found);
    if (found) return;
    onSend(text, urgent && !editing);
    setUrgent(false);
    box.current?.focus();
  }

  return (
    <form
      className="flex shrink-0 flex-col gap-2 border-t border-line bg-background px-3 pt-2 pb-[max(0.5rem,env(safe-area-inset-bottom))]"
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {warning ? (
        <div
          role="alert"
          data-testid="chat-number-warning"
          className="flex flex-col gap-2 rounded-lg border border-foreground p-3 text-sm"
        >
          {PRIVATE_NUMBER_WARNINGS[warning]}
          <span className="flex gap-2">
            <Button
              variant="outline"
              className="h-11"
              onClick={() => {
                setWarning(null);
                box.current?.focus();
              }}
            >
              Change it
            </Button>
            <Button variant="outline" className="h-11" onClick={() => send(true)}>
              Send anyway
            </Button>
          </span>
        </div>
      ) : null}
      {editing ? (
        <div className="flex min-h-11 items-center justify-between gap-2 text-sm text-fg-muted">
          Changing a message you sent
          <Button variant="ghost" className="h-11" onClick={onCancelEdit}>
            Cancel
          </Button>
        </div>
      ) : null}
      {urgent && !editing ? (
        <p role="status" className="m-0 text-sm" data-testid="chat-urgent-on">
          <strong className="font-semibold">Urgent.</strong> It can ring phones outside working
          hours, but may not ring for everyone. You can send {URGENT_LIMITS.anHour} an hour and{" "}
          {URGENT_LIMITS.aDay} a day.
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        {canUrgent && !editing ? (
          <Button
            variant={urgent ? "default" : "ghost"}
            size="icon"
            className="size-11"
            aria-pressed={urgent}
            aria-label="Urgent"
            title="Urgent"
            data-testid="chat-urgent"
            onClick={() => {
              setUrgent(!urgent);
              box.current?.focus();
            }}
          >
            <BellRing strokeWidth={1.75} className="size-5" aria-hidden />
          </Button>
        ) : null}
        <textarea
          ref={box}
          value={draft}
          onChange={(event) => {
            setWarning(null);
            onDraft(event.target.value);
          }}
          onKeyDown={(event) => {
            if (event.key !== "Enter" || event.shiftKey || event.nativeEvent.isComposing) return;
            if (!window.matchMedia("(pointer: fine)").matches) return;
            event.preventDefault();
            send();
          }}
          rows={1}
          aria-label={editing ? "Change your message" : "Message"}
          placeholder="Message"
          data-testid="chat-box"
          // 16px: a smaller box makes an iPhone zoom in.
          className="max-h-[132px] min-h-11 min-w-0 flex-1 resize-none rounded-lg border border-line bg-background px-3 py-2.5 text-base leading-[1.35] text-foreground placeholder:text-fg-muted focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-signal"
        />
        <Button
          type="submit"
          size="icon"
          className="size-11"
          disabled={!text || tooLong || busy || warning !== null}
          aria-label={editing ? "Save the change" : "Send"}
          data-testid="chat-send"
          // Keeps the phone's keyboard open.
          onPointerDown={(event) => event.preventDefault()}
        >
          <SendHorizontal strokeWidth={1.75} className="size-5" aria-hidden />
        </Button>
      </div>
      {length > CHAT_LIMITS.messageChars - 200 ? (
        <span role="status" className="type-caption text-fg-muted tabular-nums">
          {tooLong
            ? `${(length - CHAT_LIMITS.messageChars).toLocaleString("en-NG")} characters too many. Split it in two.`
            : `${(CHAT_LIMITS.messageChars - length).toLocaleString("en-NG")} characters left`}
        </span>
      ) : null}
    </form>
  );
}
