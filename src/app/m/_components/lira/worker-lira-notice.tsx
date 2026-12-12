import { WORKER_LIRA_NOTICE } from "@/lib/messages/worker-lira";

/** The worker Lira notice's words (slice 9.6), as the worker reads them before first use. */
export function WorkerLiraNoticeText() {
  return (
    <div className="flex flex-col gap-2.5" data-testid="worker-lira-notice">
      {WORKER_LIRA_NOTICE.paragraphs.map((p) => (
        <p key={p.slice(0, 32)} className="m-0 text-[15px] leading-relaxed">
          {p}
        </p>
      ))}
    </div>
  );
}
