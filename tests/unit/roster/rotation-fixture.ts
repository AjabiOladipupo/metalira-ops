import { addDays } from "@/lib/dates";

/**
 * A `public.rotation_plan_context` answer for the rotation tests (slice L2.19): two workers on
 * "5 on, 2 off" at one post, day shifts 06:00 to 18:00 Lagos, one place a day. Bisi's cycle starts
 * on `from`; Musa's two days later. Dates follow `from` so the fixture works on any day.
 */
export const ROT = {
  org: "00000000-0000-4000-8000-0000000000f0",
  site: "00000000-0000-4000-8000-0000000000a2",
  post: "00000000-0000-4000-8000-0000000000a1",
  pattern: "00000000-0000-4000-8000-0000000000b9",
  bisi: "00000000-0000-4000-8000-0000000000a5",
  musa: "00000000-0000-4000-8000-0000000000a6",
  bisiRotation: "00000000-0000-4000-8000-0000000000c5",
  musaRotation: "00000000-0000-4000-8000-0000000000c6",
} as const;

/** Tomorrow in Lagos, as the card and the page start their window. */
export function lagosTomorrow(now = new Date()): string {
  const today = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Africa/Lagos",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
  return addDays(today, 1);
}

export interface ContextOptions {
  from: string;
  days: number;
  /** Approved leave for Bisi, both days included. */
  bisiLeave?: { start: string; end: string };
  /** Post-days with someone else on already (date -> worker ids). */
  assigned?: Record<string, string[]>;
  /** Places a day (default 2, so both workers fit). */
  required?: number;
}

export function planContextJson(o: ContextOptions) {
  const postDays = Array.from({ length: o.days }, (_, i) => {
    const date = addDays(o.from, i);
    return {
      post_id: ROT.post,
      site_id: ROT.site,
      date,
      starts_at: `${date}T05:00:00+00:00`,
      ends_at: `${date}T17:00:00+00:00`,
      required: o.required ?? 2,
      assigned: o.assigned?.[date] ?? [],
    };
  });
  const version = (id: string, worker: string, anchor: string) => ({
    id,
    worker_id: worker,
    pattern_id: ROT.pattern,
    pattern_name: "5 on, 2 off",
    cycle: "DDDDDOO",
    post_id: ROT.post,
    night_post_id: null,
    anchor_date: anchor,
    effective_from: o.from,
    effective_to: null,
  });
  return {
    today: addDays(o.from, -1),
    versions: [
      version(ROT.bisiRotation, ROT.bisi, o.from),
      version(ROT.musaRotation, ROT.musa, addDays(o.from, 2)),
    ],
    workers: [
      {
        id: ROT.bisi,
        first_name: "Bisi",
        last_name: "Ade",
        staff_id: "EMP-7",
        start_date: "2025-01-06",
        end_date: null,
        ended: false,
      },
      {
        id: ROT.musa,
        first_name: "Musa",
        last_name: "Bello",
        staff_id: "EMP-1",
        start_date: "2025-01-06",
        end_date: null,
        ended: false,
      },
    ],
    posts: [
      { id: ROT.post, name: "Gate A · Day", site_id: ROT.site, site_name: "Apapa Warehouse 1" },
    ],
    post_days: postDays,
    booked: [],
    leave: o.bisiLeave
      ? [{ worker_id: ROT.bisi, start_date: o.bisiLeave.start, end_date: o.bisiLeave.end }]
      : [],
  };
}
