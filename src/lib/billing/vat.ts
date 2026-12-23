/**
 * VAT for invoices (slice 6.0; docs/PHASE_6.md decision 9 and "Accountant's answers (1 Dec 2026)",
 * docs/RULES_NIGERIA.md "Invoicing" and "Accountant's answers on VAT, WHT and records"). Pure.
 *
 * - The rate is a dated version (`vat_rates`, rule 3). `VAT_RATE_V1` is every company's first
 *   version and must equal docs/RULES_NIGERIA.md (tests/unit/billing/vat.test.ts reads the doc)
 *   and the database's `private.vat_rate_template()` (tests/rls/billing-engine.test.ts).
 * - The rate used is the version in force on the invoice's issue date (the accountant: the app
 *   applies the rate in force on the issue date).
 * - What an invoice does about VAT is its treatment, resolved from the company's registration on
 *   the issue date and the contract's VAT treatment (`resolveVatTreatment`).
 */

import { isWithin } from "@/lib/dates";

export interface VatRateVersion {
  /** Null for the starting version a company has before it is saved. */
  id: string | null;
  rateBps: number;
  effectiveFrom: string;
  /** Null means until a later version starts. */
  effectiveTo: string | null;
}

/** 7.5% from 1 Jan 2026 (RULES_NIGERIA.md "Invoicing"; the accountant: unchanged into 2027). */
export const VAT_RATE_V1 = {
  rateBps: 750,
  effectiveFrom: "2026-01-01",
  sourceLabel: "RULES_NIGERIA.md",
} as const;

/** The highest rate a version takes (25%), as the database checks. */
export const MAX_VAT_RATE_BPS = 2500;

/** Shown on Settings > Invoice settings until the owner records the accountant's confirmation. */
export const ACCOUNTANT_LINE =
  "Confirm VAT and WHT handling with your accountant before the first live invoice.";

/**
 * A contract's VAT treatment (the accountant, 1 Dec 2026). Standard is 7.5%. Exempt (a diplomatic
 * mission) and zero-rated (a qualifying donor-funded humanitarian project) need a reference
 * number and print their wording.
 */
export const CONTRACT_VAT_TREATMENTS = ["standard", "exempt", "zero_rated"] as const;
export type ContractVatTreatment = (typeof CONTRACT_VAT_TREATMENTS)[number];

export const CONTRACT_VAT_TREATMENT_LABELS: Record<ContractVatTreatment, string> = {
  standard: "Standard, 7.5%",
  exempt: "Exempt (diplomatic mission)",
  zero_rated: "Zero-rated (humanitarian project)",
};

/** What the reference number is, per treatment that needs one. */
export const VAT_REFERENCE_LABELS: Record<Exclude<ContractVatTreatment, "standard">, string> = {
  exempt: "Mission ID reference",
  zero_rated: "Exemption reference (NRS or donor document)",
};

/**
 * What one invoice does about VAT:
 * - `standard`: a VAT line at the rate in force on the issue date;
 * - `exempt`: no VAT, prints "Exempt supply (diplomatic mission)" and the reference;
 * - `zero_rated`: VAT at 0.00%, prints "0.00% (zero-rated, humanitarian project)" and the reference;
 * - `not_registered`: the company isn't VAT registered on the issue date: no VAT line at all, and
 *   the small-business footer only while its latest declaration meets the NTA 2025 test (AC.2);
 * - `not_charged`: the company is registered and the contract is standard, but the contract was
 *   set up not to charge VAT (`contracts.vat_applies` off, before the accountant's answers). No VAT
 *   line. The accountant says these services are standard-rated, so 6.2 warns on the draft.
 */
export type InvoiceVatTreatment = ContractVatTreatment | "not_registered" | "not_charged";

export interface InvoiceVat {
  treatment: InvoiceVatTreatment;
  /** The version in force on the issue date. Used only when the treatment is `standard`. */
  rateBps: number;
}

/** The wording the accountant gave (docs/RULES_NIGERIA.md "Accountant's answers"). */
export const EXEMPT_WORDING = "Exempt supply (diplomatic mission)";
export const ZERO_RATED_WORDING = "0.00% (zero-rated, humanitarian project)";

/**
 * The small-business footer (the accountant's follow-up answer 1, 4 Dec 2026; slice AC.2). A
 * not_registered invoice prints it only while the company's latest small-business declaration
 * says yes to all three NTA 2025 conditions; the invoice keeps it from posting
 * (`invoices.small_business_footer`, set by the database).
 */
export const SMALL_BUSINESS_FOOTER = "VAT Exempt – Small Business (NTA 2025)";

/**
 * The 1 Dec 2026 footer. Invoices posted before AC.2 printed it and keep printing it (their
 * `small_business_footer` is null); nothing new prints it.
 */
export const SMALL_BUSINESS_FOOTER_V1 =
  "Supplier is a small business exempt from VAT registration under the Nigeria Tax Act 2025.";

/**
 * What a not_registered invoice prints from its stored footer: null (last written before AC.2)
 * prints the 1 Dec 2026 footer it was posted with, "" prints nothing, else the stored wording.
 */
export function printedSmallBusinessFooter(stored: string | null): string | null {
  if (stored === null) return SMALL_BUSINESS_FOOTER_V1;
  return stored === "" ? null : stored;
}

/**
 * Why a standard contract of a VAT-registered company charges no VAT (`not_charged`; slice AC.1,
 * the accountant's answer 9). `exempt_supply` prints "VAT Exempt Supply"; `other` prints the
 * reason as written. A company that isn't VAT registered prints the small-business footer
 * instead, when its declaration meets the NTA 2025 test (AC.2).
 */
export const VAT_OFF_BASES = ["exempt_supply", "other"] as const;
export type VatOffBasis = (typeof VAT_OFF_BASES)[number];

export const VAT_OFF_BASIS_LABELS: Record<VatOffBasis, string> = {
  exempt_supply: "Exempt supply",
  other: "Another reason",
};

export const EXEMPT_SUPPLY_WORDING = "VAT Exempt Supply";

/** The line a not_charged invoice prints, or null when no reason is recorded. */
export function vatOffWording(basis: VatOffBasis | null, note: string | null): string | null {
  if (basis === "exempt_supply") {
    return note ? `${EXEMPT_SUPPLY_WORDING}: ${note}` : `${EXEMPT_SUPPLY_WORDING}.`;
  }
  if (basis === "other" && note) return `VAT not charged: ${note}`;
  return null;
}

/** The version in force on `date`, or null (before the first version). */
export function vatRateInForce<T extends Pick<VatRateVersion, "effectiveFrom" | "effectiveTo">>(
  versions: readonly T[],
  date: string,
): T | null {
  return versions.find((v) => isWithin(date, v.effectiveFrom, v.effectiveTo)) ?? null;
}

export interface VatRegistration {
  /** `organisations.vat_registered`. */
  registered: boolean;
  /** `organisations.vat_registered_from`; null for a registration recorded without a date. */
  registeredFrom: string | null;
}

/** Whether the company is VAT registered on `date`. */
export function isVatRegisteredOn(registration: VatRegistration, date: string): boolean {
  if (!registration.registered) return false;
  return registration.registeredFrom === null || registration.registeredFrom <= date;
}

/**
 * The treatment of one invoice, from the company's registration on the issue date and the
 * contract's VAT settings.
 */
export function resolveVatTreatment(input: {
  registration: VatRegistration;
  issueDate: string;
  contractTreatment: ContractVatTreatment;
  /** `contracts.vat_applies`. */
  contractVatApplies: boolean;
}): InvoiceVatTreatment {
  if (!isVatRegisteredOn(input.registration, input.issueDate)) return "not_registered";
  if (input.contractTreatment !== "standard") return input.contractTreatment;
  return input.contractVatApplies ? "standard" : "not_charged";
}

/** Whether an invoice with this treatment prints a VAT line ("VAT 7.5%" or "VAT 0.00%"). */
export function showsVatLine(treatment: InvoiceVatTreatment): boolean {
  return treatment === "standard" || treatment === "zero_rated";
}

/** "7.5%", "0%", "12.25%". */
export function formatVatRate(bps: number): string {
  const whole = Math.trunc(bps / 100);
  const fraction = bps % 100;
  if (fraction === 0) return `${whole}%`;
  return `${whole}.${String(fraction).padStart(2, "0").replace(/0$/, "")}%`;
}

/**
 * The line an invoice prints for its treatment, or null for none. A not_registered invoice's
 * footer depends on the company's declaration and is kept on the invoice
 * (`printedSmallBusinessFooter`); a not_charged invoice's reason is the contract's
 * (`vatOffWording`).
 */
export function vatWording(treatment: InvoiceVatTreatment): string | null {
  switch (treatment) {
    case "exempt":
      return EXEMPT_WORDING;
    case "zero_rated":
      return ZERO_RATED_WORDING;
    default:
      return null;
  }
}
