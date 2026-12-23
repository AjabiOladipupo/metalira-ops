/**
 * The small-business VAT test of the Nigeria Tax Act 2025 (slice AC.2; docs/RULES_NIGERIA.md
 * "Accountant's follow-up answers (4 Dec 2026)", answer 1). Pure: no database, no clock.
 *
 * The VAT Act was repealed from 1 Jan 2026 and its N25m threshold no longer exists. A business is
 * exempt from VAT registration, charging and filing only if all three hold: annual gross
 * turnover of N100m or less, total fixed assets of N250m or less, and it provides no professional
 * services. A company that isn't VAT registered records whether it meets each condition as a
 * dated declaration (`small_business_declarations`, insert-only; on a day, the latest made by then counts). Its
 * invoices print "VAT Exempt – Small Business (NTA 2025)" only while the declaration in force on its issue date says
 * yes to all three; otherwise no exemption wording at all.
 *
 * The app knows one figure itself: what the company invoiced in the last 12 months, before VAT
 * and net of credit notes (posted documents only). Above N100m, Settings > Invoice settings and the draft
 * warn. Fixed assets aren't known to the app, so they stay a declaration. Money stays in kobo.
 */
import { addDays } from "@/lib/dates";
import { formatNaira, type Kobo } from "@/lib/money";

import { SMALL_BUSINESS_FOOTER } from "./vat";

/** N100m annual gross turnover, in kobo. */
export const SMALL_BUSINESS_TURNOVER_LIMIT_KOBO: Kobo = 100_000_000n * 100n;
/** N250m total fixed assets, in kobo (declared only; the app doesn't know fixed assets). */
export const SMALL_BUSINESS_FIXED_ASSETS_LIMIT_KOBO: Kobo = 250_000_000n * 100n;

/** The three conditions, in the order the form and the declaration show them. */
export const SMALL_BUSINESS_CONDITIONS = [
  {
    key: "turnoverWithinLimit",
    field: "turnover",
    label: "Annual gross turnover is ₦100m or less",
  },
  {
    key: "fixedAssetsWithinLimit",
    field: "fixedAssets",
    label: "Total fixed assets are ₦250m or less",
  },
  {
    key: "noProfessionalServices",
    field: "noProfessional",
    label: "The company provides no professional services",
  },
] as const;

/** One declaration as stored (`small_business_declarations`). */
export interface SmallBusinessDeclaration {
  id: string;
  turnoverWithinLimit: boolean;
  fixedAssetsWithinLimit: boolean;
  noProfessionalServices: boolean;
  /** ISO timestamp. */
  declaredAt: string;
}

/** Whether a declaration says yes to all three conditions. */
export function declarationQualifies(d: SmallBusinessDeclaration | null): boolean {
  return (
    d !== null && d.turnoverWithinLimit && d.fixedAssetsWithinLimit && d.noProfessionalServices
  );
}

/**
 * The footer a not_registered invoice prints with this declaration, or null for none. Any other
 * treatment never prints it. The database works out the same when it posts
 * (`private.invoices_small_business_copy`).
 */
export function smallBusinessFooterFor(
  treatment: string,
  declaration: SmallBusinessDeclaration | null,
): string | null {
  return treatment === "not_registered" && declarationQualifies(declaration)
    ? SMALL_BUSINESS_FOOTER
    : null;
}

/** The same day a year before (29 Feb goes to 28 Feb). */
function yearBefore(iso: string): string {
  const year = Number(iso.slice(0, 4)) - 1;
  const rest = iso.slice(4);
  if (rest === "-02-29") return `${String(year).padStart(4, "0")}-02-28`;
  return `${String(year).padStart(4, "0")}${rest}`;
}

/**
 * The last 12 months up to and including `today`: from the day after the same date a year
 * before. 4 Dec 2026 gives 5 Dec 2025 to 4 Dec 2026.
 */
export function turnoverWindow(today: string): { from: string; to: string } {
  return { from: addDays(yearBefore(today), 1), to: today };
}

/** One day's net invoiced, before VAT (invoices less credit notes), as the database sums it. */
export interface TurnoverDay {
  day: string;
  netKobo: Kobo;
}

/** What was invoiced in the window: the days inside it, summed exactly in kobo. */
export function sumTurnover(
  days: readonly TurnoverDay[],
  window: { from: string; to: string },
): Kobo {
  let total = 0n;
  for (const d of days) {
    if (d.day >= window.from && d.day <= window.to) total += d.netKobo;
  }
  return total;
}

/** Whether what was invoiced is above the N100m limit (N100m itself is within it). */
export function turnoverAboveLimit(kobo: Kobo): boolean {
  return kobo > SMALL_BUSINESS_TURNOVER_LIMIT_KOBO;
}

/** "Invoiced in the last 12 months: ₦X, above the ₦100m small-business limit." */
export function turnoverWarning(kobo: Kobo): string {
  return `Invoiced in the last 12 months: ${formatNaira(kobo)}, above the ₦100m small-business limit.`;
}

export const SMALL_BUSINESS_UNCONFIRMED =
  "Not VAT registered: confirm the small-business conditions in Settings, or register for VAT.";

export const SMALL_BUSINESS_NOT_MET =
  "Not VAT registered, but the company's small-business declaration doesn't meet every condition: it appears to need VAT registration under NTA 2025. Speak to your accountant.";

export type SmallBusinessCheckCode =
  "small_business_unconfirmed" | "small_business_not_met" | "small_business_turnover";

export interface SmallBusinessCheck {
  code: SmallBusinessCheckCode;
  message: string;
}

/**
 * The checks for a company that isn't VAT registered (none for a registered one). Never a
 * blocker: the owner decided "not VAT registered counts as ready" (3 Dec 2026).
 */
export function smallBusinessChecks(input: {
  registered: boolean;
  declaration: SmallBusinessDeclaration | null;
  /** Null when it couldn't be read. */
  invoicedLast12MonthsKobo: Kobo | null;
}): SmallBusinessCheck[] {
  if (input.registered) return [];
  const checks: SmallBusinessCheck[] = [];
  if (input.declaration === null) {
    checks.push({ code: "small_business_unconfirmed", message: SMALL_BUSINESS_UNCONFIRMED });
  } else if (!declarationQualifies(input.declaration)) {
    checks.push({ code: "small_business_not_met", message: SMALL_BUSINESS_NOT_MET });
  }
  if (
    input.invoicedLast12MonthsKobo !== null &&
    turnoverAboveLimit(input.invoicedLast12MonthsKobo)
  ) {
    checks.push({
      code: "small_business_turnover",
      message: turnoverWarning(input.invoicedLast12MonthsKobo),
    });
  }
  return checks;
}

/** "Yes" or "No" per condition, for the Settings screen and the audit summary. */
export function declarationAnswers(d: SmallBusinessDeclaration): { label: string; yes: boolean }[] {
  return SMALL_BUSINESS_CONDITIONS.map((c) => ({ label: c.label, yes: d[c.key] }));
}
