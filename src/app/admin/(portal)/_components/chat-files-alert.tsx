import Link from "next/link";

import { fileSize } from "@/lib/chat-files";
import type { ChatFilesHealth } from "@/server/admin/platform";

/** Slice 14.7: today's live signals are 80% used, before new messages come slower. */
export function ChatSignalsAlert({ c, link = false }: { c: ChatFilesHealth; link?: boolean }) {
  return (
    <p
      role="alert"
      data-testid="admin-chat-signals-alert"
      className="m-0 rounded-xl border border-foreground p-4 text-sm"
    >
      Chat&apos;s live signals are nearly used up for today:{" "}
      {c.signals_today.toLocaleString("en-NG")} of {c.signals_most.toLocaleString("en-NG")} for
      every company, and {c.signals_company_today.toLocaleString("en-NG")} of{" "}
      {c.signals_company_most.toLocaleString("en-NG")} for the busiest one. Past either, new
      messages show within 2 minutes instead of at once, until midnight UTC (docs/OPERATIONS.md,
      &ldquo;Team chat: what to watch&rdquo;).{" "}
      {link ? <Link href="/admin/system#chat-files">See them</Link> : null}
    </p>
  );
}

/** Slice 14.4a: chat files are 80% full, before anyone is refused. On the overview and on System. */
export function ChatFilesAlert({ c, link = false }: { c: ChatFilesHealth; link?: boolean }) {
  return (
    <p
      role="alert"
      data-testid="admin-chat-files-alert"
      className="m-0 rounded-xl border border-foreground p-4 text-sm"
    >
      Chat files are nearly full: {fileSize(c.bytes)} of {fileSize(c.most_bytes)}, and{" "}
      {fileSize(c.all_bytes)} of {fileSize(c.all_stop_bytes)} for every file of the app. At either,
      new files in chats are refused. Raise the limits, or move to a larger plan first
      (docs/OPERATIONS.md, &ldquo;Chat files&rdquo;).{" "}
      {link ? <Link href="/admin/system#chat-files">See them</Link> : null}
    </p>
  );
}
