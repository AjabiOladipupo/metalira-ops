/**
 * Slice 4.5: the ready-made reminders (docs/PHASE_12_WAVE_4.md). Isomorphic. All are off until an
 * owner or an admin switches them on (public.set_reminder; organisations.reminders_on). The first
 * five show managers on Home (and under "Also needs you" on the inbox page) and in the morning email;
 * the last goes to the person.
 */
export const REMINDERS = [
  {
    id: "rota_unpublished",
    name: "Next week's rota isn't published",
    body: "From Thursday, for each place in use with no published rota for next week.",
  },
  {
    id: "hours_before_payday",
    name: "Hours still need approval before pay day",
    body: "In the 7 days before pay day, while days of that pay period are waiting.",
  },
  {
    id: "leave_waiting",
    name: "Leave has waited over 2 days",
    body: "For whoever has to decide the request.",
  },
  {
    id: "contract_ending",
    name: "A client contract ends in 30 days",
    body: "Contracts that are active and have an end date.",
  },
  {
    id: "pay_details_missing",
    name: "No pay rate or bank details before payroll",
    body: "In the 7 days before pay day.",
  },
  {
    id: "document_expiring",
    name: "A person's own document expires soon",
    body: "Sent to that person in the app, once for each document. Needs Documents switched on.",
  },
] as const;

export type ReminderId = (typeof REMINDERS)[number]["id"];

export const REMINDER_IDS = REMINDERS.map((r) => r.id) as [ReminderId, ...ReminderId[]];

export const REMINDER_SETTERS = ["owner", "super_admin", "admin"] as const;

/** Leave asked for longer ago than this is "waiting over 2 days". */
export const LEAVE_WAITING_DAYS = 2;

/** A contract ending within this many days is reminded. */
export const CONTRACT_ENDING_DAYS = 30;

export function remindersFrom(value: unknown): ReadonlySet<ReminderId> {
  const list = Array.isArray(value) ? value : [];
  return new Set(REMINDER_IDS.filter((id) => list.includes(id)));
}
