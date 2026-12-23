"use client";

import { useRef, useState } from "react";

import { endChat, unsentChatMessages } from "@/components/chat/chat-session";
import { forgetOthersAlerts } from "@/components/alerts/this-device";
import { Button } from "@/components/ui/button";
import { clearIncidentFormChoices } from "@/lib/incidents-form-cache";
import { workerMessages } from "@/lib/messages/worker";
import { clearQueue, getActiveQueue } from "@/lib/offline/active-queue";
import { chatPhoneOwner, deleteChatPhone, readUnsent } from "@/lib/offline/chat-store";
import { countUnsent } from "@/lib/offline/queue";
import { cn } from "@/lib/utils";

const copy = workerMessages.offline;

/** Chat messages the phone still holds from before the app was closed (slice 14.2). */
async function unsentOnPhone(): Promise<number> {
  const owner = chatPhoneOwner();
  return owner ? (await readUnsent(owner).catch(() => [])).length : 0;
}

const NONE = { punches: 0, messages: 0 };

/**
 * The worker's sign-out button. Signing out deletes the worker's offline queue from the phone
 * (the next person on a shared phone must not send it), so when punches are still unsent it
 * or chat messages (slice 14.1) are still unsent it
 * warns first and only deletes them if the worker insists. The incident form's cached site and
 * kind names are cleared as well. With no network it refuses: the
 * sign-out request itself needs the network, and the queue must not be lost for nothing.
 */
export function WorkerSignOutForm({
  action,
  label,
  variant = "ghost",
  className,
  buttonClassName,
}: {
  action: () => Promise<void>;
  label: string;
  variant?: "ghost" | "outline";
  className?: string;
  buttonClassName?: string;
}) {
  const formRef = useRef<HTMLFormElement>(null);
  const confirmed = useRef(false);
  const [unsent, setUnsent] = useState(NONE);
  const [offline, setOffline] = useState(false);
  const [busy, setBusy] = useState(false);

  async function clearAndSubmit() {
    setBusy(true);
    endChat();
    const chatOwner = chatPhoneOwner();
    if (chatOwner) await deleteChatPhone(chatOwner).catch(() => {});
    // Slice 14.5: no alert of theirs shows here again. A slow push service holds nobody up: the
    // sign-in page does it once more.
    await Promise.race([forgetOthersAlerts(null), new Promise((done) => setTimeout(done, 2_000))]);
    const queue = getActiveQueue();
    try {
      if (queue) await clearQueue(queue.owner);
    } catch {
      // The queue could not be deleted; sign out anyway (the next sign-in opens its own queue).
    }
    // The incident form's cached site and kind names go too (security review L7).
    clearIncidentFormChoices();
    confirmed.current = true;
    formRef.current?.requestSubmit();
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    if (confirmed.current) return;
    event.preventDefault();
    if (navigator.onLine === false) {
      setOffline(true);
      return;
    }
    setOffline(false);
    const queue = getActiveQueue();
    const waiting = {
      punches: queue ? await countUnsent(queue.db).catch(() => 0) : 0,
      messages: Math.max(unsentChatMessages(), await unsentOnPhone()),
    };
    if (waiting.punches + waiting.messages > 0) {
      setUnsent(waiting);
      return;
    }
    await clearAndSubmit();
  }

  return (
    <form
      ref={formRef}
      action={action}
      onSubmit={onSubmit}
      className={cn("flex flex-col gap-3", className)}
    >
      {unsent !== NONE ? (
        <div
          role="alert"
          className="flex flex-col gap-3 rounded-xl border-[1.5px] border-foreground p-4"
        >
          <p className="m-0 font-display text-[17px] font-bold">
            {copy.signOutTitle(unsent.punches, unsent.messages)}
          </p>
          <p className="m-0 text-[15px]">
            {unsent.punches > 0 ? copy.signOutBody : copy.signOutMessages}
          </p>
          <Button
            type="button"
            className="h-11 rounded-lg"
            onClick={() => setUnsent(NONE)}
            disabled={busy}
          >
            {copy.signOutStay}
          </Button>
          <Button
            type="button"
            variant="outline"
            className="h-11 rounded-lg"
            onClick={() => void clearAndSubmit()}
            disabled={busy}
          >
            {copy.signOutAnyway}
          </Button>
        </div>
      ) : (
        <Button type="submit" variant={variant} className={buttonClassName} disabled={busy}>
          {label}
        </Button>
      )}
      {offline ? (
        <p role="alert" className="m-0 text-[13px] text-fg-muted">
          {copy.signOutOffline}
        </p>
      ) : null}
    </form>
  );
}
