import { addDays } from "@/lib/dates";
import { daysBetween } from "@/lib/billing/ageing";

/**
 * Contracts ending soon (docs/LIRA.md L2.10, decision 12): live contracts whose last day falls
 * in the next `days` days, soonest first. Pure: the loader passes the contracts it read under the
 * person's own RLS and the company's today.
 *
 * "Live" is status `active` (a draft hasn't started; an ended contract is over). A contract with
 * no end date is rolling and never listed. Today counts: a contract ending today has 0 days left.
 */

/** The window Lira uses when the person names none, and the longest it allows. */
export const ENDING_SOON_DEFAULT_DAYS = 60;
export const ENDING_SOON_MAX_DAYS = 180;
/** At most this many contracts are listed; `more` counts the rest. */
export const ENDING_SOON_LIMIT = 30;

export interface EndingContractInput {
  id: string;
  clientId: string;
  reference: string;
  name: string;
  status: "draft" | "active" | "ended";
  endDate: string | null;
}

export interface EndingContract {
  contractId: string;
  clientId: string;
  client: string;
  reference: string;
  name: string;
  endDate: string;
  /** Whole days from today to the last day (0 when it ends today). */
  daysLeft: number;
}

export interface ContractsEnding {
  today: string;
  days: number;
  /** The last day of the window (today + days). */
  until: string;
  count: number;
  contracts: EndingContract[];
  more: number;
}

export function contractsEndingSoon(
  rows: readonly EndingContractInput[],
  clientName: (clientId: string) => string,
  today: string,
  days: number = ENDING_SOON_DEFAULT_DAYS,
  options: { clientId?: string; limit?: number } = {},
): ContractsEnding {
  if (!Number.isInteger(days) || days < 1 || days > ENDING_SOON_MAX_DAYS) {
    throw new RangeError(`Choose 1 to ${ENDING_SOON_MAX_DAYS} days`);
  }
  const until = addDays(today, days);
  const ending = rows
    .filter((r) => r.status === "active" && r.endDate !== null)
    .filter((r) => options.clientId === undefined || r.clientId === options.clientId)
    .filter((r) => r.endDate! >= today && r.endDate! <= until)
    .map((r) => ({
      contractId: r.id,
      clientId: r.clientId,
      client: clientName(r.clientId),
      reference: r.reference,
      name: r.name,
      endDate: r.endDate!,
      daysLeft: daysBetween(today, r.endDate!),
    }))
    .sort(
      (a, b) =>
        a.endDate.localeCompare(b.endDate) ||
        a.client.localeCompare(b.client, "en") ||
        a.reference.localeCompare(b.reference, "en"),
    );
  const limit = options.limit ?? ENDING_SOON_LIMIT;
  return {
    today,
    days,
    until,
    count: ending.length,
    contracts: ending.slice(0, limit),
    more: Math.max(0, ending.length - limit),
  };
}
