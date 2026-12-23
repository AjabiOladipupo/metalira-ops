/**
 * "Approve N clean" goes in parts of 100 days, one request after another (slice 13.10; 100 since 23 Dec
 * 2026, so that no part meets the database's 8 seconds). A part that fails stops the run: the days of
 * the parts before it stay approved and are counted, and the rest are not sent. Pressing again checks
 * the list afresh and does only what is left: the database refuses a day that is already decided.
 */

/** Days in one part, here and in "Approve selected". */
export const CLEAN_PART = 100;

export interface CleanAnswer<A, R> {
  approved: A[];
  refused: R[];
}

/** Why a part failed; `again` when nothing about it stops a second try. */
export interface CleanFailure {
  error: string;
  again: boolean;
}

export interface CleanRun<A, R> extends CleanAnswer<A, R> {
  /** Why it stopped; null when every part went. */
  failure: CleanFailure | null;
  /** The answer to the last part never came back: its days may or may not be approved. */
  lost: boolean;
}

export async function cleanInChunks<A, R>(
  ids: readonly string[],
  send: (part: string[], last: boolean) => Promise<CleanAnswer<A, R> | CleanFailure>,
  sent: (days: number) => void = () => {},
  size = CLEAN_PART,
): Promise<CleanRun<A, R>> {
  const run: CleanRun<A, R> = { approved: [], refused: [], failure: null, lost: false };
  for (let start = 0; start < ids.length; start += size) {
    let answer;
    try {
      answer = await send(ids.slice(start, start + size), start + size >= ids.length);
    } catch {
      return { ...run, lost: true };
    }
    if ("error" in answer) return { ...run, failure: answer };
    run.approved.push(...answer.approved);
    run.refused.push(...answer.refused);
    sent(Math.min(start + size, ids.length));
  }
  return run;
}

const count = (n: number) => n.toLocaleString("en-NG");
const days = (n: number) => `${count(n)} ${n === 1 ? "day" : "days"}`;

/** "500 days approved · 2 left for you to decide". */
export function cleanRunText(run: { approved: number; refused: number }): string {
  return `${days(run.approved)} approved${run.refused > 0 ? ` · ${count(run.refused)} left for you to decide` : ""}`;
}

/** "300 of 500 days approved. Press again to finish." */
export function partDoneText(done: number, total: number, verb: string): string {
  return `${count(done)} of ${days(total)} ${verb}. Press again to finish.`;
}

/** What a run that stopped part way says, or null when it didn't. */
export function cleanStoppedText(
  run: Pick<CleanRun<unknown, unknown>, "approved" | "failure" | "lost">,
  total: number,
): string | null {
  const done = run.approved.length;
  if (run.lost) {
    return done > 0
      ? `At least ${partDoneText(done, total, "approved")}`
      : "We couldn't confirm that. Press again to finish.";
  }
  if (!run.failure) return null;
  if (done === 0) return run.failure.error;
  return run.failure.again
    ? partDoneText(done, total, "approved")
    : `${count(done)} of ${days(total)} approved, then it stopped: ${run.failure.error}`;
}
