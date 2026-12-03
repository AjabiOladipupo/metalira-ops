import type { RosterWeek } from "./roster";

/**
 * Coverage against contract (docs/LIRA.md stage 2 decision 27): the people the contracts'
 * posts require each day against the people rostered on them, per site, from the same week grid
 * the Roster screen draws (`buildRosterWeek`). Counts only, no names.
 *
 * A post-day counts as covered up to the number required (an extra person doesn't cover another
 * post), the same rule as the roster's own totals.
 */

export interface CoverageDay {
  date: string;
  required: number;
  covered: number;
  open: number;
}

export interface SiteCoverage {
  site: string;
  /** Posts the contracts require at the site this week. */
  posts: number;
  required: number;
  covered: number;
  open: number;
  /** Only the days with places still open, earliest first. */
  gaps: CoverageDay[];
}

export interface Coverage {
  weekStart: string;
  required: number;
  covered: number;
  open: number;
  sites: SiteCoverage[];
  /** Sites beyond the first `limit`. */
  more: number;
}

/** Each day of one site's week: required, covered and open person-shifts. */
export function coverageByDay(week: Pick<RosterWeek, "posts">): CoverageDay[] {
  const days = new Map<string, CoverageDay>();
  for (const post of week.posts) {
    for (const cell of post.cells) {
      if (cell.required === null) continue;
      const day = days.get(cell.date) ?? { date: cell.date, required: 0, covered: 0, open: 0 };
      day.required += cell.required;
      day.covered += Math.min(cell.assigned.length, cell.required);
      day.open += cell.open;
      days.set(cell.date, day);
    }
  }
  return [...days.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** At most this many sites are listed; the most open first. */
export const COVERAGE_SITE_LIMIT = 30;

export function siteCoverage(
  weekStart: string,
  sites: readonly { siteName: string; week: Pick<RosterWeek, "posts" | "totals"> }[],
  limit = COVERAGE_SITE_LIMIT,
): Coverage {
  const rows: SiteCoverage[] = sites.map(({ siteName, week }) => ({
    site: siteName || "Site",
    posts: week.posts.filter((p) => p.cells.some((c) => c.required !== null)).length,
    required: week.totals.required,
    covered: week.totals.covered,
    open: week.totals.open,
    gaps: coverageByDay(week).filter((d) => d.open > 0),
  }));
  rows.sort((a, b) => b.open - a.open || a.site.localeCompare(b.site, "en"));
  return {
    weekStart,
    required: rows.reduce((s, r) => s + r.required, 0),
    covered: rows.reduce((s, r) => s + r.covered, 0),
    open: rows.reduce((s, r) => s + r.open, 0),
    sites: rows.slice(0, limit),
    more: Math.max(0, rows.length - limit),
  };
}
