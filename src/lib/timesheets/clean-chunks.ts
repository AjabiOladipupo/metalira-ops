/**
 * "Approve N clean" with more days than one request takes (slice 13.10): the days go in requests of
 * at most CLEAN_BATCH_MAX, one after another. A request that is refused stops the run: the days of
 * the requests before it stay approved and are counted, and the rest are not sent.
 */

/** At most this many days in one request. */
export const CLEAN_BATCH_MAX = 500;

export interface CleanAnswer<A, R> {
  approved: A[];
  refused: R[];
}

export interface CleanRun<A, R> extends CleanAnswer<A, R> {
  /** Days in the refused request and after it: not approved by this run. */
  notDone: number;
  /** Why it stopped, in the words of the refusal; null when every request went through. */
  error: string | null;
}

export async function cleanInChunks<A, R>(
  ids: readonly string[],
  send: (chunk: string[]) => Promise<CleanAnswer<A, R> | { error: string }>,
  size = CLEAN_BATCH_MAX,
): Promise<CleanRun<A, R>> {
  const run: CleanRun<A, R> = { approved: [], refused: [], notDone: 0, error: null };
  for (let start = 0; start < ids.length; start += size) {
    const answer = await send(ids.slice(start, start + size));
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

/** What a run that stopped says: how many went, how many didn't, and why. */
export function cleanStoppedText(run: {
  approved: number;
  notDone: number;
  error: string;
}): string {
  if (run.approved === 0) return run.error;
  return `${days(run.approved)} approved, then it stopped. ${days(run.notDone)} not approved: ${run.error}`;
}
