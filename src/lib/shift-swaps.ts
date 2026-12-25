import { z } from "zod";

import { formatShiftHours, formatShortDay } from "@/lib/roster";

/**
 * Shift swaps and open shifts (slice 3.1, docs/PHASE_12_WAVE_3.md). Isomorphic: what the database's
 * reads answer, and the words the screens, notices and emails share. The database decides everything.
 */

export const DEFAULT_NOTICE_HOURS = 12;
export const MAX_NOTICE_HOURS = 336;

const shift = z.object({
  date: z.string(),
  starts_at: z.string(),
  ends_at: z.string(),
  post_name: z.string(),
  site_name: z.string(),
});
export type SwapShift = z.output<typeof shift>;

const claim = z.object({
  id: z.string(),
  status: z.enum([
    "proposed",
    "waiting",
    "approved",
    "declined",
    "refused",
    "withdrawn",
    "not_chosen",
  ]),
  reason: z.string().nullable(),
  worker_name: z.string(),
  swap: shift.nullable(),
  /** When it was asked (slice 4.1b, the inbox's oldest first). */
  created_at: z.string().optional(),
});
export type SwapClaim = z.output<typeof claim>;

const kind = z.enum(["give", "swap", "open"]);
export type OfferKind = z.output<typeof kind>;

export const mySwapsSchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }),
  z.object({
    enabled: z.literal(true),
    notice_hours: z.number(),
    time_zone: z.string(),
    mine: z.array(
      z.object({
        assignment_id: z.string(),
        shift,
        can_offer: z.boolean(),
        offer: z.object({ id: z.string(), kind, claims: z.array(claim) }).nullable(),
      }),
    ),
    available: z.array(
      z.object({
        id: z.string(),
        kind,
        from_name: z.string().nullable(),
        shift,
        claim: claim.nullable(),
      }),
    ),
  }),
]);
export type MySwaps = z.output<typeof mySwapsSchema>;

export const swapChoicesSchema = z.array(z.object({ assignment_id: z.string(), shift }));
export type SwapChoice = z.output<typeof swapChoicesSchema>[number];

const namedExtra = z.object({
  /** extra_day: a day beyond the working week; paid_day: a monthly shift given to daily or hourly pay. */
  kind: z.enum(["extra_day", "paid_day"]),
  w: z.string(),
  name: z.string(),
  date: z.string(),
  from_name: z.string().nullable(),
  minutes: z.number().nullable(),
  /** A public holiday falls there, so the amount is at least this. */
  holiday: z.boolean(),
});
/** For someone who may not be told who is salaried (slice 12.9): only that it costs more. */
const neutralExtra = z.object({ neutral: z.literal(true) });
const extra = z.union([namedExtra, neutralExtra]);
export type ExtraShift = z.output<typeof extra>;
export type NamedExtraShift = z.output<typeof namedExtra>;

export const boardSchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false), notice_hours: z.number() }),
  z.object({
    enabled: z.literal(true),
    notice_hours: z.number(),
    time_zone: z.string(),
    offers: z.array(
      z.object({
        id: z.string(),
        kind,
        from_worker_id: z.string().nullable(),
        from_name: z.string().nullable(),
        shift,
        claims: z.array(
          claim.extend({
            worker_id: z.string(),
            can_decide: z.boolean(),
            check: z.object({ problem: z.string().nullable(), extra: z.array(extra) }).nullable(),
          }),
        ),
      }),
    ),
  }),
]);
export type SwapBoard = z.output<typeof boardSchema>;
export type BoardOffer = Extract<SwapBoard, { enabled: true }>["offers"][number];

/** The "Costs more" line. `amount` only for someone who may see pay. */
export function extraLine(e: ExtraShift, amount: string | undefined): string {
  if ("neutral" in e) return "Costs more: this change adds pay that week.";
  const about = e.holiday ? "at least" : "about";
  if (e.kind === "paid_day") {
    return `Costs more: ${e.name} is paid for this day and ${e.from_name}'s salary stays the same${
      amount ? `, ${about} ${amount}` : ""
    }.`;
  }
  return `Costs more: an extra shift for ${e.name} that week${
    amount ? `, ${about} ${amount} more pay` : ""
  }.`;
}

/** "Fri 8 Jan · 18:00 to 06:00 · Gate A, Apapa Warehouse". */
export function shiftLine(s: SwapShift, timeZone: string): string {
  return `${formatShortDay(s.date)} · ${formatShiftHours(s.starts_at, s.ends_at, timeZone)} · ${s.post_name}, ${s.site_name}`;
}

export const OFFER_KIND_LABEL: Record<OfferKind, string> = {
  give: "Giving it away",
  swap: "Wants to swap",
  open: "Open shift",
};

/** What a person who asked reads about their request. */
export function claimStatusLine(c: Pick<SwapClaim, "status" | "reason">): string {
  switch (c.status) {
    case "proposed":
      return "Waiting for your colleague to say yes";
    case "waiting":
      return "Waiting for a manager";
    case "approved":
      return "Approved. It is on your rota.";
    case "declined":
      return c.reason ? `Declined: ${c.reason}` : "Declined by a manager";
    case "refused":
      return "Your colleague said no";
    case "withdrawn":
      return "You took this request back";
    case "not_chosen":
      return "Closed. It went another way.";
  }
}

export const noticeHoursSchema = z.coerce
  .number("Give the notice in hours")
  .int("Whole hours only")
  .min(0, "0 or more")
  .max(MAX_NOTICE_HOURS, `${MAX_NOTICE_HOURS} hours at most`);

export const swapSettingsSchema = z.object({
  enabled: z.enum(["on", "off"]),
  noticeHours: noticeHoursSchema,
});

export const postOpenShiftSchema = z.object({
  postId: z.uuid("Choose a post"),
  date: z.iso.date("Choose a day"),
});

export const decideClaimSchema = z.object({
  claimId: z.uuid(),
  decision: z.enum(["approve", "decline"]),
  reason: z
    .string()
    .max(2000)
    .optional()
    .transform((v) => (v ?? "").replace(/\s+/g, " ").trim())
    .refine((v) => v.length <= 200, "200 characters or fewer")
    .refine((v) => /^[^\p{Cc}<>]*$/u.test(v), "Plain text only")
    .refine((v) => !/:\/\/|www\./i.test(v), "Leave out web addresses")
    .refine((v) => !/[0-9]([ -]*[0-9]){9,}/.test(v), "Leave out long numbers"),
});

export const offerIdSchema = z.object({ offerId: z.uuid() });
export const claimIdSchema = z.object({ claimId: z.uuid() });
export const offerShiftSchema = z.object({
  assignmentId: z.uuid("Choose a shift"),
  kind: z.enum(["give", "swap"]),
});
export const claimShiftSchema = z.object({
  offerId: z.uuid(),
  swapAssignmentId: z.uuid().optional(),
});
export const answerSwapSchema = z.object({ claimId: z.uuid(), answer: z.enum(["yes", "no"]) });

/** Each "Costs more" line, with its amount for someone who may see pay (keyed `worker:date`). */
export function extraLines(extra: readonly ExtraShift[], costs: Record<string, string>): string[] {
  return extra.map((e) => extraLine(e, "neutral" in e ? undefined : costs[`${e.w}:${e.date}`]));
}
