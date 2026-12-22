/**
 * "Approve N clean" with more days than one request takes (slice 13.10): the days go in requests of
 * at most CLEAN_BATCH_MAX, one after another. A request that is refused stops the run: the days of
 * the requests before it stay approved and are counted, and the rest are not sent. A request whose
 * answer never came back (it threw) may have been saved, so its days are neither approved nor
 * refused: they are counted apart and the person is told to reload.
 */

/** At most this many days in one request. */
export const CLEAN_BATCH_MAX = 500;

export interface CleanAnswer<A, R> {
  approved: A[];
  refused: R[];
}

export interface CleanRun<A, R> extends CleanAnswer<A, R> {
  /** Days known not to be approved by this run: the refused request's, and every one not sent. */
  notDone: number;
  /** Days of the request whose answer never came back: they may or may not be approved. */
  unconfirmed: number;
  /** Why it stopped, in the words of the refusal; null when it wasn't refused. */
  error: string | null;
}

export async function cleanInChunks<A, R>(
  ids: readonly string[],
  send: (chunk: string[]) => Promise<CleanAnswer<A, R> | { error: string }>,
  size = CLEAN_BATCH_MAX,
): Promise<CleanRun<A, R>> {
  const run: CleanRun<A, R> = {
    approved: [],
    refused: [],
    notDone: 0,
    unconfirmed: 0,
    error: null,
  };
  for (let start = 0; start < ids.length; start += size) {
    const chunk = ids.slice(start, start + size);
    let answer;
    try {
      answer = await send(chunk);
    } catch {
      return {
        ...run,
        unconfirmed: chunk.length,
        notDone: ids.length - start - chunk.length,
      };
    }
    if ("error" in answer) return { ...run, notDone: ids.length - start, error: answer.error };
    run.approved.push(...answer.approved);
    run.refused.push(...answer.refused);
  }
  return run;
}

const days = (n: number) => `${n.toLocaleString("en-NG")} ${n === 1 ? "day" : "days"}`;

/** "500 days approved · 2 left for you to decide". */
export function cleanRunText(run: { approved: number; refused: number }): string {
  return `${days(run.approved)} approved${run.refused > 0 ? ` · ${run.refused} left for you to decide` : ""}`;
}

/** What a run whose request was refused says: how many went, how many didn't, and why. */
export function cleanStoppedText(run: {
  approved: number;
  notDone: number;
  error: string;
}): string {
  if (run.approved === 0) return run.error;
  return `${days(run.approved)} approved, then it stopped. ${days(run.notDone)} not approved: ${run.error}`;
}

/** What a run whose answer was lost says: only the days it knows about, and to reload. */
export function cleanUnconfirmedText(run: {
  approved: number;
  unconfirmed: number;
  notDone: number;
}): string {
  return [
    run.approved > 0 ? `${days(run.approved)} approved.` : null,
    `We couldn't confirm the last ${days(run.unconfirmed)}. Reload to check.`,
    run.notDone > 0 ? `${days(run.notDone)} not sent.` : null,
  ]
    .filter((t) => t !== null)
    .join(" ");
}
