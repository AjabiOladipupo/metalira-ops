/** Slice 3.10, contractor payments. Pure words and dates; the database works out the tax. */

export const CONTRACTOR_SERVICES = ["professional", "other"] as const;
export type ContractorService = (typeof CONTRACTOR_SERVICES)[number];

export const SERVICE_LABELS: Record<ContractorService, string> = {
  professional: "Consultancy, professional, technical, management, commission, agency or brokerage",
  other: "Construction, supply of goods (not as the manufacturer) or other services",
};

export const PAYMENT_STATUS_LABELS: Record<string, string> = {
  waiting: "Waiting for approval",
  approved: "Approved, not in a bank file",
  rejected: "Rejected",
  cancelled: "Cancelled",
  in_file: "In a bank file",
  paid: "Paid",
};

/** "5%", "2.5%". */
export function rateText(bps: number): string {
  return `${bps / 100}%`;
}

/** WHT is due by the 21st of the month after the month it was paid in (`YYYY-MM`). */
export function whtDueDate(month: string): string {
  const [year, m] = month.split("-").map(Number) as [number, number];
  return m === 12 ? `${year + 1}-01-21` : `${year}-${String(m + 1).padStart(2, "0")}-21`;
}
