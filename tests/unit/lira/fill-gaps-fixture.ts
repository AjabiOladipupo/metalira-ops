/**
 * A day's open shifts for Lira decision 28 ("Fill tomorrow's gaps") as the server would load it,
 * for unit tests: Kola Guarding at Apapa Warehouse 1 (Greenfield Foods) on Mon 7 Dec 2026, with
 * Gate A · Day (06:00 to 18:00, two guards) and Gate A · Night (18:00 to 06:00, one guard).
 */
import type { CandidateWorker, BookedShift } from "@/lib/roster-suggestions";
import type { GapSlot, GapState } from "@/lib/roster-fill-gaps";
import type { RosterSite } from "@/server/workforce/roster-data";

export const GAP_DATE = "2026-12-07";
export const GAP_SITE = "00000000-0000-4000-8000-0000000000b1";
export const GAP_OFFICE = "00000000-0000-4000-8000-0000000000b2";
export const GAP_POST_DAY = "00000000-0000-4000-8000-0000000000c1";
export const GAP_POST_NIGHT = "00000000-0000-4000-8000-0000000000c2";
export const GAP_POST_DESK = "00000000-0000-4000-8000-0000000000c3";

export const GAP_WORKERS = {
  musa: "00000000-0000-4000-8000-0000000000d1",
  yusuf: "00000000-0000-4000-8000-0000000000d2",
  daniel: "00000000-0000-4000-8000-0000000000d3",
  ada: "00000000-0000-4000-8000-0000000000d4",
} as const;

export function worker(
  id: string,
  first: string,
  last: string,
  staffId: string,
  mappedTo: string | null = GAP_SITE,
  over: Partial<CandidateWorker> = {},
): CandidateWorker {
  return {
    id,
    staffId,
    firstName: first,
    lastName: last,
    startDate: "2025-01-06",
    endDate: null,
    ended: false,
    mappings: mappedTo ? [{ siteId: mappedTo, from: "2025-01-06", to: null }] : [],
    ...over,
  };
}

/** Wall-clock Lagos (UTC+1) times on the day, as ISO timestamps. */
export const lagos = (date: string, time: string) =>
  new Date(`${date}T${time}:00+01:00`).toISOString();

export function slot(over: Partial<GapSlot> & Pick<GapSlot, "postId" | "postName">): GapSlot {
  return {
    siteId: GAP_SITE,
    date: GAP_DATE,
    startsAt: lagos(GAP_DATE, "06:00"),
    endsAt: lagos(GAP_DATE, "18:00"),
    required: 1,
    assigned: [],
    ...over,
  };
}

export const DAY_SLOT = slot({ postId: GAP_POST_DAY, postName: "Gate A · Day", required: 2 });
export const NIGHT_SLOT = slot({
  postId: GAP_POST_NIGHT,
  postName: "Gate A · Night",
  startsAt: lagos(GAP_DATE, "18:00"),
  endsAt: lagos("2026-12-08", "06:00"),
});

export const GAP_PEOPLE: CandidateWorker[] = [
  worker(GAP_WORKERS.musa, "Musa", "Ibrahim", "EMP-0001"),
  worker(GAP_WORKERS.yusuf, "Yusuf", "Bello", "EMP-0002"),
  worker(GAP_WORKERS.daniel, "Daniel", "Okafor", "EMP-0003", null),
];

export function gapState(over: Partial<GapState> = {}): GapState {
  return {
    date: GAP_DATE,
    weekStart: GAP_DATE,
    slots: [DAY_SLOT, NIGHT_SLOT],
    candidates: { [GAP_SITE]: { workers: GAP_PEOPLE, leave: [] } },
    booked: [] as BookedShift[],
    weeklyStandardMinutes: 2400,
    timeZone: "Africa/Lagos",
    excludeWorkerIds: [],
    now: lagos("2026-12-06", "12:00"),
    ...over,
  };
}

export const GAP_SITE_ROW: RosterSite = {
  id: GAP_SITE,
  name: "Apapa Warehouse 1",
  clientName: "Greenfield Foods",
  archived: false,
  kind: "client",
  scope: "all",
};

/** The same day at another site id (a test whose site is found by name elsewhere). */
export function gapContextAt(siteId: string) {
  const at = (s: GapSlot): GapSlot => ({ ...s, siteId });
  const people = GAP_PEOPLE.map((w) => ({
    ...w,
    mappings: w.mappings.map((m) => ({ ...m, siteId })),
  }));
  return gapContext(
    gapState({
      slots: [at(DAY_SLOT), at(NIGHT_SLOT)],
      candidates: { [siteId]: { workers: people, leave: [] } },
    }),
    [{ ...GAP_SITE_ROW, id: siteId }],
  );
}

/** The context loadGapContext would return for `state`. */
export function gapContext(state: GapState = gapState(), sites: RosterSite[] = [GAP_SITE_ROW]) {
  const names = new Map<string, string>();
  for (const c of Object.values(state.candidates)) {
    for (const w of c.workers) names.set(w.id, `${w.firstName} ${w.lastName} (${w.staffId})`);
  }
  const open = [
    ...new Set(state.slots.filter((s) => s.required > s.assigned.length).map((s) => s.siteId)),
  ];
  return { state, sites: new Map(sites.map((s) => [s.id, s])), names, openSiteIds: open };
}
