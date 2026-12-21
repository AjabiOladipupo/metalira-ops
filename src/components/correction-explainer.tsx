import type { CorrectionExplainer as Explainer } from "@/lib/corrections/explainer";
import { cn } from "@/lib/utils";

/**
 * Slice 11.13: the three plain lines at the top of a screen where someone fixes a mistake.
 * What happened, what this changes, the one next step; then the existing form. Server-safe (no
 * hooks, no URL reads), stacks at 390px. Lines come from the pure builders in
 * `src/lib/corrections/`; refusals the page already knows about follow as "Before you start".
 */
export function CorrectionExplainer({
  happened,
  changes,
  next,
  notes,
  className,
}: Explainer & { className?: string }) {
  return (
    <section
      aria-label="What this does"
      data-testid="correction-explainer"
      className={cn(
        "flex min-w-0 flex-col gap-3 rounded-lg border border-line bg-surface px-4 py-3.5",
        className,
      )}
    >
      <dl className="m-0 flex flex-col gap-3 text-sm">
        <div className="flex min-w-0 flex-col gap-0.5" data-testid="correction-happened">
          <dt className="type-label text-fg-muted">What happened</dt>
          <dd className="m-0 break-words">{happened}</dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5" data-testid="correction-changes">
          <dt className="type-label text-fg-muted">What this changes</dt>
          <dd className="m-0 flex flex-col gap-1 break-words">
            {changes.map((line) => (
              <span key={line}>{line}</span>
            ))}
          </dd>
        </div>
        <div className="flex min-w-0 flex-col gap-0.5" data-testid="correction-next">
          <dt className="type-label text-fg-muted">The next step</dt>
          <dd className="m-0 font-medium break-words">{next}</dd>
        </div>
      </dl>
      {notes && notes.length > 0 ? (
        <div className="flex min-w-0 flex-col gap-1 border-t border-line pt-3 text-[13px] text-fg-muted">
          <span className="type-label">Before you start</span>
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5" data-testid="correction-notes">
            {notes.map((line) => (
              <li key={line} className="break-words">
                {line}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
    </section>
  );
}
