import Link from "next/link";

import { LiraAvatar } from "@/components/lira-avatar";
import { chatListText, type BriefOn } from "@/lib/brief";
import { cn } from "@/lib/utils";

/**
 * Lira's own line, pinned above the chats (slice ML.1): a link to the brief's page, not a chat. Lira
 * is in no conversation and reads none; nobody can write to her here.
 */
export function BriefRow({ state, href }: { state: BriefOn; href: "/app/brief" | "/m/brief" }) {
  const fresh = state.ready && !state.seen && !state.stopped;
  return (
    <Link
      href={href}
      data-testid="brief-row"
      className="flex min-h-[72px] items-center gap-3 border-y border-line px-4 py-2 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <span className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-full border border-line bg-background">
        <LiraAvatar size={40} />
      </span>
      <span className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-baseline gap-2">
          <span className="min-w-0 flex-1 truncate text-[15px] font-semibold">
            Lira&apos;s morning brief
          </span>
          {state.ready && !state.stopped ? (
            <span className="shrink-0 text-xs text-fg-muted tabular-nums">{state.time}</span>
          ) : null}
        </span>
        <span
          className={cn(
            "truncate text-sm",
            fresh ? "font-medium text-foreground" : "text-fg-muted",
          )}
        >
          {chatListText(state)}
        </span>
      </span>
    </Link>
  );
}
