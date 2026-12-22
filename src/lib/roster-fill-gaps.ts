/**
 * "Fill tomorrow's gaps" (Lira stage 2, decision 28; docs/LIRA.md "What decision 28 built"). Pure
 * and isomorphic: the server loads the day's open shifts, who could cover them and their week, and
 * these functions pick one person per open place and check the picks again at Confirm.
 *
 * Picking (`selectGapRows`) is the roster's own suggestion rule (`rankCandidates`, the same one
 * `roster.suggestions` and the Uncovered tray use), one open place at a time, in the order the
 * roster lists uncovered shifts (day, start time, post). Each pick is booked on paper before the
 * next place is ranked, so one person is never offered for two overlapping places and their hours
 * this week include the earlier picks. A place nobody is free for, or a shift that has started,
 * is left open with the reason; it is never a row.
 *
 * Checking (`checkGapRows`) works the stored rows out again in the same order, with the same paper
 * bookings, against the day as it is now. A row's fingerprint is everything the card showed for
 * it: the shift (post, times, people required, who is on it) and the person (eligible or not, why,
 * flags and their week). Confirm assigns a ticked row only when its fingerprint is unchanged; the
 * database then checks it again as `roster.assign` does on the screen.
 */

import type { LeaveSpan } from "./leave/roster";
import {
  rankCandidates,
  type BookedShift,
  type CandidateWorker,
  type Suggestion,
} from "./roster-suggestions";

/** The most rows (people to assign) one card shows. */
export const FILL_GAPS_MAX_ROWS = 30;
/** The most sites one card covers. */
export const FILL_GAPS_MAX_SITES = 5;
/** How far ahead a card may look, in days from today. */
export const FILL_GAPS_MAX_DAYS_AHEAD = 14;

/** One post's shift on the day, with who is already on it. */
export interface GapSlot {
  siteId: string;
  postId: string;
  postName: string;
  date: string;
  startsAt: string;
  endsAt: string;
  required: number;
  /** Worker ids assigned now. */
  assigned: readonly string[];
}

export interface GapSiteCandidates {
  /** Everyone the person may roster at this site (a line manager: their reportees). */
  workers: readonly CandidateWorker[];
  /** Approved and pending leave the person may read for this site. */
  leave: readonly LeaveSpan[];
}

export interface GapState {
  /** The day the card is for. */
  date: string;
  /** The Monday of its week. */
  weekStart: string;
  /** Every required shift that day at the card's sites. */
  slots: readonly GapSlot[];
  /** By site id. */
  candidates: Readonly<Record<string, GapSiteCandidates>>;
  /** Every assignment in the week (and a day either side), any site, for overlaps and hours. */
  booked: readonly BookedShift[];
  weeklyStandardMinutes: number;
  timeZone: string;
  /** The person asking: never suggested. */
  excludeWorkerIds: readonly string[];
  /** Now, as an ISO timestamp: a shift that has started is never filled. */
  now: string;
}

/** What a card stores per row: which place, which person, and the fingerprint it showed. */
export interface GapRow {
  /** "r1", "r2", … in the card's order. */
  key: string;
  postId: string;
  workerId: string;
  pin: string;
}

/** A row picked, before its fingerprint is hashed. */
export interface PickedRow {
  key: string;
  postId: string;
  workerId: string;
  slot: GapSlot;
  suggestion: Suggestion;
  fingerprint: GapFingerprint;
}

export type LeftReason = "nobody_free" | "started";

/** Open places the card leaves for the roster screen. */
export interface LeftSlot {
  slot: GapSlot;
  places: number;
  reason: LeftReason;
}

export interface GapSelection {
  rows: PickedRow[];
  left: LeftSlot[];
  /** Open places in all (rows plus left). */
  open: number;
}

export interface GapFingerprint {
  shift: {
    postId: string;
    date: string;
    startsAt: string;
    endsAt: string;
    required: number;
    assigned: string[];
  };
  person: {
    workerId: string;
    eligible: boolean;
    blocked: string | null;
    flags: string[];
    weekMinutes: number;
    reason: string;
  };
}

/** Open places on a slot now. */
export function openPlaces(slot: Pick<GapSlot, "required" | "assigned">): number {
  return Math.max(0, slot.required - slot.assigned.length);
}

/** The roster's order for uncovered shifts: day, start time, post name, then post id. */
export function sortSlots(slots: readonly GapSlot[]): GapSlot[] {
  return [...slots].sort(
    (a, b) =>
      a.date.localeCompare(b.date) ||
      Date.parse(a.startsAt) - Date.parse(b.startsAt) ||
      a.postName.localeCompare(b.postName) ||
      a.postId.localeCompare(b.postId),
  );
}

function started(slot: GapSlot, now: string): boolean {
  return Date.parse(slot.startsAt) <= Date.parse(now);
}

function paperBooking(slot: GapSlot, workerId: string): BookedShift {
  return {
    workerId,
    shiftId: `card:${slot.postId}:${slot.date}`,
    postName: slot.postName,
    date: slot.date,
    startsAt: slot.startsAt,
    endsAt: slot.endsAt,
  };
}

function rank(
  state: GapState,
  slot: GapSlot,
  workers: readonly CandidateWorker[],
  booked: readonly BookedShift[],
): Suggestion[] {
  return rankCandidates(
    {
      postId: slot.postId,
      siteId: slot.siteId,
      date: slot.date,
      startsAt: slot.startsAt,
      endsAt: slot.endsAt,
      weekStart: state.weekStart,
    },
    workers,
    booked,
    {
      weeklyStandardMinutes: state.weeklyStandardMinutes,
      timeZone: state.timeZone,
      leave: state.candidates[slot.siteId]?.leave ?? [],
    },
  );
}

/** Everything the card shows for a row, in a fixed shape (hashed into the row's pin). */
export function fingerprintOf(slot: GapSlot, suggestion: Suggestion): GapFingerprint {
  return {
    shift: {
      postId: slot.postId,
      date: slot.date,
      startsAt: new Date(Date.parse(slot.startsAt)).toISOString(),
      endsAt: new Date(Date.parse(slot.endsAt)).toISOString(),
      required: slot.required,
      assigned: [...slot.assigned].sort(),
    },
    person: {
      workerId: suggestion.workerId,
      eligible: suggestion.eligible,
      blocked: suggestion.blocked,
      flags: [...suggestion.flags].sort(),
      weekMinutes: suggestion.weekMinutes,
      reason: suggestion.reason,
    },
  };
}

function workersFor(state: GapState, siteId: string): CandidateWorker[] {
  const own = new Set(state.excludeWorkerIds);
  return (state.candidates[siteId]?.workers ?? []).filter((w) => !own.has(w.id));
}

/**
 * One person per open place: the top eligible suggestion, with the earlier picks booked on paper.
 * Rows are keyed r1, r2, … in order.
 */
export function selectGapRows(state: GapState): GapSelection {
  const rows: PickedRow[] = [];
  const left: LeftSlot[] = [];
  const paper: BookedShift[] = [];
  let open = 0;
  for (const slot of sortSlots(state.slots)) {
    const places = openPlaces(slot);
    if (places === 0) continue;
    open += places;
    if (started(slot, state.now)) {
      left.push({ slot, places, reason: "started" });
      continue;
    }
    const workers = workersFor(state, slot.siteId);
    let unfilled = 0;
    for (let i = 0; i < places; i += 1) {
      const pick = rank(state, slot, workers, [...state.booked, ...paper]).find((s) => s.eligible);
      if (!pick) {
        unfilled += 1;
        continue;
      }
      rows.push({
        key: `r${rows.length + 1}`,
        postId: slot.postId,
        workerId: pick.workerId,
        slot,
        suggestion: pick,
        fingerprint: fingerprintOf(slot, pick),
      });
      paper.push(paperBooking(slot, pick.workerId));
    }
    if (unfilled > 0) left.push({ slot, places: unfilled, reason: "nobody_free" });
  }
  return { rows, left, open };
}

/** A stored row worked out again now. */
export type CheckedRow =
  | {
      key: string;
      status: "found";
      slot: GapSlot;
      suggestion: Suggestion;
      fingerprint: GapFingerprint;
    }
  | {
      key: string;
      status: "gone";
      /** Why the row can't be shown or assigned now, in plain words. */
      reason: string;
    };

/**
 * The stored rows, in their order, against the day as it is now: the same ranking for the same
 * person, with every earlier row booked on paper as when the card was made (ticked or not, so a
 * row's fingerprint never depends on which other rows were unticked).
 */
export function checkGapRows(
  state: GapState,
  rows: readonly Pick<GapRow, "key" | "postId" | "workerId">[],
): CheckedRow[] {
  const paper: BookedShift[] = [];
  const out: CheckedRow[] = [];
  for (const row of rows) {
    const slot = state.slots.find((s) => s.postId === row.postId && s.date === state.date);
    if (!slot) {
      out.push({ key: row.key, status: "gone", reason: "That shift is no longer on the rota." });
      continue;
    }
    // Booked on paper as when the card was made, whatever happens to this row now.
    const booked = [...state.booked, ...paper];
    paper.push(paperBooking(slot, row.workerId));
    if (started(slot, state.now)) {
      out.push({ key: row.key, status: "gone", reason: "That shift has started." });
      continue;
    }
    if (openPlaces(slot) === 0) {
      out.push({ key: row.key, status: "gone", reason: "The shift is covered now." });
      continue;
    }
    const worker = workersFor(state, slot.siteId).find((w) => w.id === row.workerId);
    if (!worker) {
      out.push({
        key: row.key,
        status: "gone",
        reason: "That person can no longer be put on the rota here.",
      });
      continue;
    }
    const [suggestion] = rank(state, slot, [worker], booked);
    out.push({
      key: row.key,
      status: "found",
      slot,
      suggestion: suggestion!,
      fingerprint: fingerprintOf(slot, suggestion!),
    });
  }
  return out;
}

/**
 * Why a ticked row is not assigned at Confirm, or null when it may go to the database: its pin
 * must match the fingerprint now, and the person must still be free for it.
 */
export function changedReason(
  checked: CheckedRow,
  stored: Pick<GapRow, "pin">,
  pinOf: (fingerprint: GapFingerprint) => string,
): string | null {
  if (checked.status === "gone") return checked.reason;
  if (!checked.suggestion.eligible) return checked.suggestion.blocked ?? "Not free now.";
  if (pinOf(checked.fingerprint) === stored.pin) return null;
  if (openPlaces(checked.slot) === 0) return "The shift is covered now.";
  return `The shift or their week changed since the card (now: ${checked.suggestion.reason}).`;
}

/** "Gate A · Night, Apapa Warehouse 3": the place a row fills. */
export function rowPlace(slot: Pick<GapSlot, "postName">, siteName: string): string {
  return `${slot.postName}, ${siteName}`;
}
