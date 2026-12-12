import { ChevronRight, Sparkles } from "lucide-react";
import Link from "next/link";

import { workerLiraMessages as copy, type WorkerLiraTopic } from "@/lib/messages/worker-lira";
import { loadWorkerLiraStatus } from "@/server/lira/worker/status";

/**
 * Worker Lira's entry on Pay, Leave, Hours and Shifts (slice 9.7): a row that opens the Ask box on
 * Help with that screen's questions. Nothing unless the server says worker Lira is available to this
 * worker (the gate, the owner's switch, the plan) and they haven't switched it off.
 */
export async function WorkerLiraEntry({ topic }: { topic: Exclude<WorkerLiraTopic, "help"> }) {
  const status = await loadWorkerLiraStatus().catch(() => null);
  if (!status || status.entry === "off" || !status.connected) return null;
  return (
    <Link
      href={`/m/help?topic=${topic}`}
      data-testid={`worker-lira-entry-${topic}`}
      className="flex min-h-14 items-center gap-3.5 rounded-xl border border-line px-4 text-foreground no-underline hover:bg-surface hover:text-foreground"
    >
      <Sparkles strokeWidth={1.75} className="size-[22px] shrink-0" aria-hidden />
      <span className="flex min-w-0 flex-1 flex-col">
        <span className="text-base font-medium">{copy.ask}</span>
        <span className="text-[13px] text-fg-muted">{copy.entryLine[topic]}</span>
      </span>
      <ChevronRight strokeWidth={1.75} className="size-4 shrink-0 text-fg-muted" aria-hidden />
    </Link>
  );
}
