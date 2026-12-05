/**
 * Leavers and offboarding presets (slice L2.14; docs/RULES_NIGERIA.md "Leavers and offboarding
 * presets"; docs/LIRA.md "What L2.14 built"). Pure: shared by the screens, Lira's card, the
 * database's twin (private.offboarding_notice_days) and the tests.
 *
 * The owner kept preset A, "Labour Act minimum notice" (3 Dec 2026); B and C were dropped. The
 * employment lawyer confirmed its notice bands (4 Dec 2026, payroll answer 6), the final-pay
 * timing and the property rule (Lira work answer 1), and 1 day during probation unless the
 * contract sets more (follow-up answer 8). Notice days stay editable by HR with a reason.
 */

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;

export type OffboardingPresetId = "labour_act";

/** Labour Act s.11(2) notice by length of continuous service, as preset A pre-fills it. */
export interface NoticeBand {
  /** Complete months of service from which the band applies. */
  fromMonths: number;
  /** The first month count outside the band; null for the last band. */
  toMonths: number | null;
  /** The band as docs/RULES_NIGERIA.md words it. */
  service: string;
  /** The notice the Act gives, in its own unit. */
  notice: string;
  /** Working days the app pre-fills (1 week is 5, 1 month is 20). */
  days: number;
}

/**
 * Preset A's bands, exactly as docs/RULES_NIGERIA.md's table ("1 day under 3 months; 1 week from 3
 * months to under 2 years; 2 weeks from 2 years to under 5 years; 1 month from 5 years", pre-filled
 * as 1, 5, 10 and 20 working days). tests/unit/offboarding/presets.test.ts compares them with the
 * docs, and tests/rls/offboarding.test.ts with the database's `offboarding_preset_rows`. The first
 * band's 1 day is the probation notice: a company whose contracts set a longer one stores it on
 * its offboarding policy (`probationNoticeDays`).
 */
export const NOTICE_BANDS: readonly NoticeBand[] = [
  { fromMonths: 0, toMonths: 3, service: "Under 3 months", notice: "1 day", days: 1 },
  {
    fromMonths: 3,
    toMonths: 24,
    service: "3 months to under 2 years",
    notice: "1 week",
    days: 5,
  },
  { fromMonths: 24, toMonths: 60, service: "2 to under 5 years", notice: "2 weeks", days: 10 },
  { fromMonths: 60, toMonths: null, service: "5 years or more", notice: "1 month", days: 20 },
] as const;

export const OFFBOARDING_PRESET = {
  id: "labour_act" as OffboardingPresetId,
  letter: "A" as const,
  label: "Labour Act minimum notice",
} as const;

/** Notice during probation when the company hasn't set its contracts' longer one. */
export const DEFAULT_PROBATION_NOTICE_DAYS = 1;
/** The longest probation notice a company may store (6 weeks of working days). */
export const MAX_PROBATION_NOTICE_DAYS = 30;
/** The most notice days HR may type for one leaver (a year of working days). */
export const MAX_NOTICE_DAYS = 260;

/** The note on every offboarding screen and card (owner rule: presets say so). */
export const OFFBOARDING_ADVISER_NOTE =
  "Preset A, Labour Act minimum notice: confirmed by the employment lawyer (4 Dec 2026). Confirm with an adviser for managers and professionals, whose contracts set their notice. HR can change the notice days with a reason.";

/** Why someone leaves (the NICN expects a valid reason; the app records it, never judges it). */
export const LEAVER_CATEGORIES = [
  "resigned",
  "dismissed",
  "redundancy",
  "contract_ended",
  "end_of_season",
  "other",
] as const;
export type LeaverCategory = (typeof LEAVER_CATEGORIES)[number];

export const LEAVER_CATEGORY_LABELS: Record<LeaverCategory, string> = {
  resigned: "Resigned",
  dismissed: "Dismissed",
  redundancy: "Redundancy",
  contract_ended: "Contract ended",
  end_of_season: "End of season",
  other: "Other",
};

export function isLeaverCategory(value: unknown): value is LeaverCategory {
  return typeof value === "string" && (LEAVER_CATEGORIES as readonly string[]).includes(value);
}

/**
 * Labour Act s.20(1)(a) to (c), shown as statements the person confirms for a redundancy. The app
 * never judges them (docs/RULES_NIGERIA.md, preset A's redundancy row; confirm with an adviser).
 */
export const REDUNDANCY_CHECKS = [
  "The union or workers' representatives were told the reasons for and the scale of the redundancy.",
  "Last in, first out was applied within each category, weighing skill, ability and reliability.",
  "Redundancy pay was negotiated in good faith.",
] as const;

/** How a leaver's notice is met. */
export type NoticeOutcome = "worked" | "in_lieu" | "not_owed";

export const NOTICE_OUTCOME_LABELS: Record<NoticeOutcome, string> = {
  worked: "Notice worked",
  in_lieu: "Pay in lieu of notice",
  not_owed: "No notice",
};

function parse(iso: string): [number, number, number] {
  const m = ISO_DATE.exec(iso);
  if (!m) throw new RangeError(`Not a date: ${iso}`);
  return [Number(m[1]), Number(m[2]), Number(m[3])];
}

function isoOf(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, "0")}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}

function addDaysIso(iso: string, days: number): string {
  const [y, m, d] = parse(iso);
  return new Date(Date.UTC(y, m - 1, d + days)).toISOString().slice(0, 10);
}

/** `iso` + `months` calendar months, the day clamped to the month's end (31 Jan + 1 = 28 Feb). */
function addMonthsClamped(iso: string, months: number): string {
  const [y, m, d] = parse(iso);
  const index = y * 12 + (m - 1) + months;
  const year = Math.floor(index / 12);
  const month = (index % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  return isoOf(year, month, Math.min(d, last));
}

/**
 * Complete months of continuous service on `day`: the largest N with `start` + N months (the day
 * clamped to the month's end) on or before `day`. 1 Jan to 1 Apr is 3 (exactly 3 months, the
 * 1-week band, employment lawyer's follow-up answer 8); to 31 Mar is 2. Before the start, 0. The
 * database works it out the same way (private.payroll_complete_months(start, day - 1)).
 */
export function serviceMonthsOn(start: string, day: string): number {
  if (day <= start) return 0;
  const [sy, sm] = parse(start);
  const [dy, dm] = parse(day);
  let n = (dy - sy) * 12 + (dm - sm);
  while (n > 0 && addMonthsClamped(start, n) > day) n -= 1;
  return Math.max(0, n);
}

/** The band for `months` of service. */
export function noticeBand(months: number): NoticeBand {
  const band = NOTICE_BANDS.find(
    (b) => months >= b.fromMonths && (b.toMonths === null || months < b.toMonths),
  );
  return band ?? NOTICE_BANDS[0]!;
}

export interface NoticePrefill {
  months: number;
  band: NoticeBand;
  /** The days preset A pre-fills: the band's, or the probation notice in the first band. */
  days: number;
}

/**
 * Preset A's notice for someone who started on `start`, given notice on `noticeOn`: the s.11 band
 * of their complete months of service, and in the first 3 months (probation, under preset A) the
 * company's probation notice (1 day unless its contracts set more).
 */
export function noticePrefill(
  start: string,
  noticeOn: string,
  probationNoticeDays: number = DEFAULT_PROBATION_NOTICE_DAYS,
): NoticePrefill {
  const months = serviceMonthsOn(start, noticeOn);
  const band = noticeBand(months);
  const days =
    band.fromMonths === 0
      ? Math.min(Math.max(probationNoticeDays, 1), MAX_PROBATION_NOTICE_DAYS)
      : band.days;
  return { months, band, days };
}

/** ISO day of the week, 1 Monday to 7 Sunday. */
function isoDow(iso: string): number {
  const [y, m, d] = parse(iso);
  const day = new Date(Date.UTC(y, m - 1, d)).getUTCDay();
  return day === 0 ? 7 : day;
}

/** `iso` + `days` weekdays (Monday to Friday): Friday + 1 is Monday. */
function addWeekdays(iso: string, days: number): string {
  let out = iso;
  let left = days;
  while (left > 0) {
    out = addDaysIso(out, 1);
    if (isoDow(out) <= 5) left -= 1;
  }
  return out;
}

/**
 * The last day of notice given on `noticeOn` for `days` working days (money review L1, so a longer
 * notice never ends earlier): each 20 days are a calendar month from the notice day (the day
 * clamped to the month's end), each further 5 a calendar week, and the rest weekdays, Monday to
 * Friday (1 day given on a Friday ends on the Monday). 5 is a week, 10 two weeks, 20 a month, 21 a
 * month and a weekday. 0 days is no notice (the notice day itself). The database works it out the
 * same way (private.offboarding_notice_ends_on). Claude default under the owner's delegation,
 * 5 Dec 2026 (confirm with an adviser).
 */
export function noticeEndsOn(noticeOn: string, days: number): string {
  if (!Number.isInteger(days) || days < 0 || days > MAX_NOTICE_DAYS) {
    throw new RangeError(`Not notice days: ${days}`);
  }
  const months = addMonthsClamped(noticeOn, Math.floor(days / 20));
  const weeks = addDaysIso(months, Math.floor((days % 20) / 5) * 7);
  return addWeekdays(weeks, days % 5);
}

/**
 * The days of `days` notice given on `noticeOn` that are worked by `lastDay`, in the notice's own
 * unit (money re-review N-H1): the most k from 0 to `days` whose notice end
 * (`noticeEndsOn(noticeOn, k)`: 20 a month, 5 a week, then weekdays) is on or before the last day.
 * Notice given on the last day works 0; a last day on or after the notice end works all of it.
 * Measured on a Monday-to-Friday week whatever the roster, holidays not removed, because the
 * ÷ 20 basis takes 20 working days a month. Claude default under the owner's delegation,
 * 5 Dec 2026 (confirm with an adviser). The database counts the same way
 * (private.offboarding_notice_days_worked).
 */
export function noticeDaysWorked(noticeOn: string, lastDay: string, days: number): number {
  if (!Number.isInteger(days) || days < 0 || days > MAX_NOTICE_DAYS) {
    throw new RangeError(`Not notice days: ${days}`);
  }
  let k = 0;
  while (k < days && noticeEndsOn(noticeOn, k + 1) <= lastDay) k += 1;
  return k;
}

/**
 * The days of notice not worked by the last day, paid in lieu when owed: `days` less the days
 * worked, between 0 and `days` (money re-review N-H1). Notice given on the last day leaves exactly
 * `days`; a last day on or after the notice end leaves 0.
 */
export function unworkedNoticeDays(noticeOn: string, lastDay: string, days: number): number {
  return Math.min(days, Math.max(0, days - noticeDaysWorked(noticeOn, lastDay, days)));
}

/**
 * Whether the unworked notice is paid in lieu by default (money review M1): not when the employee
 * resigned or a fixed-term or seasonal contract ended (docs/RULES_NIGERIA.md adviser gap list,
 * confirm with an adviser); yes otherwise. HR changes it with a reason. Claude default under the
 * owner's delegation, 5 Dec 2026.
 */
export function inLieuByDefault(category: LeaverCategory): boolean {
  return !(
    category === "resigned" ||
    category === "contract_ended" ||
    category === "end_of_season"
  );
}

/**
 * How the notice is met: no notice days, not owed; no working day of notice left after the last
 * day, worked; otherwise paid in lieu, or not owed when `inLieu` is false (the leaving reason's
 * default, or HR's choice with a reason).
 */
export function noticeOutcome(days: number, unworkedDays: number, inLieu: boolean): NoticeOutcome {
  if (days === 0) return "not_owed";
  if (unworkedDays === 0) return "worked";
  return inLieu ? "in_lieu" : "not_owed";
}

/** The notice day the form and the card start from: today, or the last day once it has passed. */
export function defaultNoticeOn(today: string, lastDay: string): string {
  return lastDay < today ? lastDay : today;
}

/** "1 year 4 months", "3 months", "Under a month". */
export function serviceText(months: number): string {
  const years = Math.floor(months / 12);
  const rest = months % 12;
  const parts: string[] = [];
  if (years > 0) parts.push(`${years} ${years === 1 ? "year" : "years"}`);
  if (rest > 0) parts.push(`${rest} ${rest === 1 ? "month" : "months"}`);
  return parts.length > 0 ? parts.join(" ") : "Under a month";
}

/** "1 day", "5 days". */
export function daysText(days: number): string {
  return `${days} ${days === 1 ? "day" : "days"}`;
}
