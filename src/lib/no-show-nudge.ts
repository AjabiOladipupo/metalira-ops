import { LAGOS_TIME_ZONE } from "@/lib/dates";

/**
 * The no-show nudge's fixed message (slice L2.8, docs/LIRA.md stage 2 decision 34). The database
 * writes the item itself (private.no_show_nudge, migration 20261204150000) with the same words;
 * this is what the card shows the person before they press Confirm, and the tests hold the two
 * together. No free text: only the site's name and the shift's start time are filled in.
 */

export const NO_SHOW_NUDGE_TITLE = "You haven't clocked in";

/** "07:00": the shift's start on the company's clock, 24-hour, as SQL's `HH24:MI`. */
export function nudgeTime(startsAt: string, timeZone: string): string {
  const date = new Date(startsAt);
  if (Number.isNaN(date.getTime())) throw new RangeError("Not a date and time");
  const format = (zone: string) =>
    new Intl.DateTimeFormat("en-GB", {
      timeZone: zone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(date);
  try {
    return format(timeZone);
  } catch {
    return format(LAGOS_TIME_ZONE);
  }
}

/** "You were due at Apapa Warehouse 1 at 07:00. Clock in or tell your line manager." */
export function noShowNudgeBody(siteName: string, startsAt: string, timeZone: string): string {
  return `You were due at ${siteName} at ${nudgeTime(startsAt, timeZone)}. Clock in or tell your line manager.`;
}
