import { addDays } from "@/lib/dates";

/**
 * Work done but not logged (docs/LIRA.md L2.10, decision 32; owner's answer 4, 3 Dec 2026):
 *
 * (a) days where workers clocked in at a site of a live per_job contract and no job is recorded
 *     for that contract and day;
 * (b) per_visit days with punches whose timesheet day is still pending more than 3 days later.
 *
 * Counts by client and site only; no worker names. Pure: the loader passes the timesheet days,
 * contracts and recorded jobs it read under the person's own RLS.
 */

/** How long a per_visit day may stay pending before it counts (owner's answer 4). */
export const VISIT_PENDING_DAYS = 3;
export const UNLOGGED_DEFAULT_DAYS = 30;
export const UNLOGGED_MAX_DAYS = 90;
export const UNLOGGED_ROW_LIMIT = 30;

export interface UnloggedLine {
  workerId: string;
  workDate: string;
  siteId: string | null;
  /** The contract of the line's post, when it was on a rostered shift. */
  postContractId: string | null;
  status: "pending" | "approved" | "rejected" | "disputed";
  /** A clock-in or clock-out is on the day. */
  punched: boolean;
  /** A clock-in is on the day. */
  clockedIn: boolean;
}

export interface UnloggedContract {
  id: string;
  clientName: string;
  type: "manned_post" | "per_visit" | "fixed_monthly" | "per_job";
  /** Live from this day (go-live, else start). */
  from: string;
  /** Null when rolling. */
  to: string | null;
  siteIds: readonly string[];
}

export interface UnloggedRow {
  client: string;
  site: string;
  /** (a) per_job contract days with clock-ins and no recorded job. */
  jobDaysNotLogged: number;
  /** (a) worker-days behind them. */
  workerDays: number;
  /** (b) per_visit days with punches still pending after 3 days. */
  visitDaysPending: number;
  oldestDate: string;
}

export interface WorkUnlogged {
  today: string;
  from: string;
  /** Per_visit days on or before this day count for (b). */
  pendingBefore: string;
  jobDaysNotLogged: number;
  workerDays: number;
  visitDaysPending: number;
  /** False when (b) was not looked at (a services company without Shifts). */
  visitsChecked: boolean;
  rows: UnloggedRow[];
  more: number;
}

function liveOn(c: UnloggedContract, date: string): boolean {
  return c.from <= date && (c.to === null || date <= c.to);
}

export function workUnlogged(input: {
  today: string;
  days?: number;
  lines: readonly UnloggedLine[];
  contracts: readonly UnloggedContract[];
  siteName: (siteId: string) => string;
  /** `${contractId}|${workDate}` for every recorded job that isn't cancelled. */
  jobDays: ReadonlySet<string>;
  checkVisits: boolean;
  limit?: number;
}): WorkUnlogged {
  const days = input.days ?? UNLOGGED_DEFAULT_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > UNLOGGED_MAX_DAYS) {
    throw new RangeError(`Choose 1 to ${UNLOGGED_MAX_DAYS} days`);
  }
  // Exactly `days` days, today included.
  const from = addDays(input.today, -(days - 1));
  const pendingBefore = addDays(input.today, -VISIT_PENDING_DAYS);
  const byId = new Map(input.contracts.map((c) => [c.id, c]));
  const perJobAt = new Map<string, UnloggedContract[]>();
  for (const c of input.contracts) {
    if (c.type !== "per_job") continue;
    for (const siteId of c.siteIds) perJobAt.set(siteId, [...(perJobAt.get(siteId) ?? []), c]);
  }

  type Acc = {
    client: string;
    site: string;
    jobDays: Set<string>;
    workerDays: Set<string>;
    visitDays: Set<string>;
    oldest: string;
  };
  const rows = new Map<string, Acc>();
  const acc = (c: UnloggedContract, siteId: string, date: string): Acc => {
    const key = `${c.clientName}|${siteId}`;
    const a = rows.get(key) ?? {
      client: c.clientName,
      site: input.siteName(siteId),
      jobDays: new Set(),
      workerDays: new Set(),
      visitDays: new Set(),
      oldest: date,
    };
    if (date < a.oldest) a.oldest = date;
    rows.set(key, a);
    return a;
  };

  for (const line of input.lines) {
    if (!line.siteId || line.workDate < from || line.workDate > input.today) continue;
    if (line.status === "rejected") continue;
    // (a) A clock-in at a per_job contract's site: the post's contract when on a shift, else every
    // live per_job contract at the site.
    if (line.clockedIn) {
      const own = line.postContractId ? byId.get(line.postContractId) : undefined;
      const candidates = line.postContractId
        ? own && own.type === "per_job"
          ? [own]
          : []
        : (perJobAt.get(line.siteId) ?? []);
      for (const c of candidates) {
        if (!liveOn(c, line.workDate)) continue;
        if (input.jobDays.has(`${c.id}|${line.workDate}`)) continue;
        const a = acc(c, line.siteId, line.workDate);
        a.jobDays.add(`${c.id}|${line.workDate}`);
        a.workerDays.add(`${line.workerId}|${line.workDate}`);
      }
    }
    // (b) A per_visit day with punches, still pending after 3 days.
    if (input.checkVisits && line.punched && line.status === "pending" && line.postContractId) {
      const c = byId.get(line.postContractId);
      if (
        c &&
        c.type === "per_visit" &&
        liveOn(c, line.workDate) &&
        line.workDate <= pendingBefore
      ) {
        acc(c, line.siteId, line.workDate).visitDays.add(`${line.workerId}|${line.workDate}`);
      }
    }
  }

  const list: UnloggedRow[] = [...rows.values()].map((a) => ({
    client: a.client,
    site: a.site,
    jobDaysNotLogged: a.jobDays.size,
    workerDays: a.workerDays.size,
    visitDaysPending: a.visitDays.size,
    oldestDate: a.oldest,
  }));
  list.sort(
    (a, b) =>
      b.jobDaysNotLogged + b.visitDaysPending - (a.jobDaysNotLogged + a.visitDaysPending) ||
      a.client.localeCompare(b.client, "en") ||
      a.site.localeCompare(b.site, "en"),
  );
  const limit = input.limit ?? UNLOGGED_ROW_LIMIT;
  return {
    today: input.today,
    from,
    pendingBefore,
    jobDaysNotLogged: list.reduce((s, r) => s + r.jobDaysNotLogged, 0),
    workerDays: list.reduce((s, r) => s + r.workerDays, 0),
    visitDaysPending: list.reduce((s, r) => s + r.visitDaysPending, 0),
    visitsChecked: input.checkVisits,
    rows: list.slice(0, limit),
    more: Math.max(0, list.length - limit),
  };
}
