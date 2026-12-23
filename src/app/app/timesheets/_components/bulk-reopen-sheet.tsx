"use client";

import type { Say } from "@/lib/words";
import { useSay } from "@/components/words";
import { useState, useTransition } from "react";

import { ItemList, type BulkItem } from "@/components/bulk-preview-sheet";
import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetHeader,
  SheetTitle,
} from "@/components/ui/sheet";
import { bulkSummary } from "@/lib/bulk-approve";
import { formatShortDay } from "@/lib/roster";
import { formatMinutes } from "@/lib/timesheets/minutes";
import {
  REOPEN_SKIP_TEXT,
  daysText,
  decidedText,
  reopenDigest,
  type DigestRow,
  type ReopenDigest,
} from "@/lib/timesheets/reopen";
import type { BulkReopenResult } from "@/server/workforce/timesheet-reopen";
import {
  bulkReopenTimesheetAction,
  previewBulkReopenTimesheetAction,
} from "@/server/workforce/timesheet-reopen-actions";

interface Plan {
  passing: BulkItem[];
  skipped: BulkItem[];
  summary: string;
  digest: ReopenDigest;
  signed: { expectedDigest: string; actIds: string[]; pins: Record<string, string> };
}

function hours(worked: number, ot: number): string {
  return ot > 0
    ? `${formatMinutes(worked)} + ${formatMinutes(ot)} overtime`
    : formatMinutes(worked);
}

function plan(value: BulkReopenResult, say: Say): Plan {
  return {
    passing: value.done.map((d) => ({
      id: d.lineId,
      title: d.workerName ?? "Unnamed",
      detail: `${formatShortDay(d.workDate)} · ${d.siteName ?? say("No {site}")} · ${d.was === "rejected" ? "rejected" : `${hours(d.before.workedMinutes, d.before.otMinutes)} approved`}${d.workUnit ? " · approved work cancelled" : ""}`,
    })),
    skipped: value.skipped.map((s) => ({
      id: s.lineId,
      title: s.workerName ?? "A day you can't see",
      detail: s.workDate ? formatShortDay(s.workDate) : undefined,
      reason: REOPEN_SKIP_TEXT[s.code],
    })),
    summary: bulkSummary(
      value.done.length,
      value.skipped.map((s) => REOPEN_SKIP_TEXT[s.code]),
      { verb: "reopened" },
    ),
    digest: reopenDigest(value.done),
    signed: {
      expectedDigest: value.selection.digest,
      actIds: value.selection.act,
      pins: value.pins,
    },
  };
}

/** At most this many workers or sites are named in the preview's counts; the rest are counted. */
const DIGEST_ROWS = 8;

function Counts({ label, rows }: { label: string; rows: readonly DigestRow[] }) {
  const shown = rows.slice(0, DIGEST_ROWS);
  const rest = rows.slice(DIGEST_ROWS).reduce((n, r) => n + r.days, 0);
  return (
    <div className="flex min-w-0 flex-col gap-1">
      <h3 className="m-0 text-[13px] font-medium text-fg-muted">{label}</h3>
      <ul className="m-0 flex list-none flex-col gap-0.5 p-0 text-sm">
        {shown.map((r) => (
          <li key={r.label} className="flex min-w-0 justify-between gap-3">
            <span className="truncate">{r.label}</span>
            <span className="shrink-0 tabular-nums">{daysText(r.days)}</span>
          </li>
        ))}
        {rest > 0 ? (
          <li className="text-fg-muted">
            and {daysText(rest)} for {rows.length - shown.length} more
          </li>
        ) : null}
      </ul>
    </div>
  );
}

/**
 * "Reopen selected" for the ticked days (slice TS.3): one reason for all. "Check the days"
 * previews the days it reopens, counted by worker and by site, the Work Units it cancels, a
 * "recalculate the run" line when a draft payroll run holds any, and the days skipped with why;
 * Confirm reopens only the days the preview showed, each still as the preview saw it.
 */
export function BulkReopenSheet({
  period,
  ids,
  onDone,
}: {
  period: string;
  ids: readonly string[];
  /** `partly`: it stopped part way, so the days stay ticked for another press. */
  onDone: (message: string, partly: boolean) => void;
}) {
  const say = useSay();
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState("");
  const [current, setCurrent] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  const [pending, start] = useTransition();

  const input = () => ({ period, lineIds: [...ids], reason });

  const preview = () =>
    start(async () => {
      setError(null);
      setReasonError(undefined);
      const result = await previewBulkReopenTimesheetAction(input());
      if (!result.ok) {
        setCurrent(null);
        setError(result.message);
        setReasonError(result.fieldErrors?.reason);
        return;
      }
      setCurrent(plan(result.value, say));
    });

  const close = () => {
    setOpen(false);
    setCurrent(null);
    setError(null);
    setReasonError(undefined);
  };

  return (
    <>
      <Button
        type="button"
        variant="outline"
        className="h-11 rounded-lg lg:h-9"
        onClick={() => setOpen(true)}
        data-testid="bulk-reopen"
      >
        Reopen selected
      </Button>
      <Sheet open={open} onOpenChange={(o) => (o ? setOpen(true) : close())}>
        <SheetContent side="right" className="w-full overflow-y-auto sm:max-w-lg">
          <SheetHeader className="pr-12">
            <SheetTitle className="type-h3">Reopen {daysText(ids.length)}</SheetTitle>
            <SheetDescription>
              Each day gets the same checks as reopening it on its own, and goes back to Needs
              decision; an approved day&apos;s work is cancelled. Approved and rejected days are
              reopened. Days not decided yet, your own days, days on an invoice and days in a posted
              pay period or a payroll run are skipped and listed. Up to 500 at a time.
            </SheetDescription>
          </SheetHeader>
          <form
            className="flex flex-col gap-4 px-4 pb-6"
            aria-label="Reopen the selected days"
            onSubmit={(e) => {
              e.preventDefault();
              preview();
            }}
          >
            <label className="flex flex-col gap-1.5 text-[13px] font-medium">
              Why reopen these days?
              <textarea
                data-kept
                name="reason"
                required
                maxLength={500}
                rows={2}
                value={reason}
                onChange={(e) => {
                  setReason(e.target.value);
                  // A new reason makes the preview stale.
                  setCurrent(null);
                }}
                aria-invalid={reasonError ? true : undefined}
                className="rounded-lg border border-line bg-background px-3 py-2 text-[15px] font-normal"
              />
              {reasonError ? <span className="text-xs font-normal">{reasonError}</span> : null}
            </label>

            <FormAlert message={error ?? undefined} />

            {current ? (
              <>
                <p className="m-0 text-sm font-medium" data-testid="bulk-summary" role="status">
                  {current.summary}
                </p>
                {current.passing.length > 0 ? (
                  <div
                    className="grid grid-cols-1 gap-3 rounded-xl border border-line p-3 min-[420px]:grid-cols-2"
                    data-testid="bulk-reopen-digest"
                  >
                    <p
                      className="m-0 text-sm font-medium min-[420px]:col-span-2"
                      data-testid="bulk-reopen-decided"
                    >
                      {decidedText(current.digest)}
                    </p>
                    <Counts label={say("By {worker}")} rows={current.digest.byWorker} />
                    <Counts label={say("By {site}")} rows={current.digest.bySite} />
                    <p className="m-0 text-sm min-[420px]:col-span-2">
                      {current.digest.workUnits > 0
                        ? `${daysText(current.digest.workUnits)} with approved work: it is cancelled; approving again records it anew.`
                        : "No approved work to cancel."}
                    </p>
                  </div>
                ) : null}
                {current.digest.inDraftRun > 0 ? (
                  <p className="m-0 text-sm" data-testid="bulk-reopen-recalculate">
                    {daysText(current.digest.inDraftRun)}{" "}
                    {current.digest.inDraftRun === 1 ? "is" : "are"} in a payroll run still in
                    draft. Recalculate the run after this.
                  </p>
                ) : null}
                {current.passing.length > 0 ? (
                  <ItemList label="Goes ahead" items={current.passing} />
                ) : null}
                {current.skipped.length > 0 ? (
                  <ItemList label="Skipped" items={current.skipped} />
                ) : null}
              </>
            ) : (
              <p className="m-0 text-sm text-fg-muted" role="status">
                {pending ? "Checking each one…" : ""}
              </p>
            )}

            <div className="flex flex-wrap gap-3">
              <Button
                type="button"
                variant="outline"
                className="h-11 rounded-lg"
                disabled={pending}
                onClick={close}
              >
                Cancel
              </Button>
              {current ? (
                <Button
                  type="button"
                  className="h-11 rounded-lg"
                  data-testid="bulk-reopen-confirm"
                  disabled={pending || current.passing.length === 0}
                  onClick={() =>
                    start(async () => {
                      setError(null);
                      const result = await bulkReopenTimesheetAction({
                        ...input(),
                        ...current.signed,
                      });
                      if (!result.ok) {
                        setError(result.message);
                        if (result.changed) {
                          const again = await previewBulkReopenTimesheetAction(input());
                          setCurrent(again.ok ? plan(again.value, say) : null);
                          if (!again.ok) setError(again.message);
                        }
                        return;
                      }
                      close();
                      setReason("");
                      onDone(result.message ?? "Done.", result.value.notDone.length > 0);
                    })
                  }
                >
                  {pending ? "Reopening…" : `Reopen ${daysText(current.passing.length)}`}
                </Button>
              ) : (
                <Button
                  type="submit"
                  className="h-11 rounded-lg"
                  data-testid="bulk-reopen-check"
                  disabled={pending}
                >
                  {pending ? "Checking…" : "Check the days"}
                </Button>
              )}
            </div>
          </form>
        </SheetContent>
      </Sheet>
    </>
  );
}
