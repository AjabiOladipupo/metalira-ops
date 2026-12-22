/**
 * Where each payroll problem is put right (slice 13.1, docs/PHASE_13.md): the person's page at the
 * section that fixes it, or the edit form for what is changed there. Pure. The caller offers a link
 * only to someone who can open People.
 */
export type WorkerFix = "pay" | "bank" | "reliefs" | "tax" | "job";

const PATH: Record<WorkerFix, string> = {
  pay: "#pay",
  bank: "#bank",
  // Opening balance, rent relief and the NHF number.
  reliefs: "#tax",
  // Tax state, pension fund, RSA PIN and the working week are changed on the edit form, which
  // sends someone who has left to their page instead.
  tax: "/edit#tax",
  job: "/edit#job",
};

const LABEL: Record<WorkerFix, string> = {
  pay: "Open their pay",
  bank: "Open their bank details",
  reliefs: "Open their tax records",
  tax: "Open their tax and pension",
  job: "Open their working week",
};

export interface FixLink {
  label: string;
  href: string;
}

export function workerFixHref(workerId: string, fix: WorkerFix): string {
  return `/app/people/${workerId}${PATH[fix]}`;
}

const ANOMALY_FIX: Record<string, WorkerFix> = {
  no_pay_rate: "pay",
  no_rostered_days: "job",
  no_tax_state: "tax",
  no_pension_details: "tax",
  bank_missing: "bank",
  bank_in_hold: "bank",
  bank_not_checked: "bank",
  bank_unreadable: "bank",
  no_opening_balance: "reliefs",
  rent_relief_unverified: "reliefs",
  nhf_not_deducted: "reliefs",
};

/** Anomalies the last safe day for bank details matters to. */
export const BANK_CUTOFF_ANOMALIES: ReadonlySet<string> = new Set([
  "bank_missing",
  "bank_in_hold",
  "bank_unreadable",
]);

/** Whether an anomaly is put right in the tax records that count as changing the run. */
export function isTaxRecordAnomaly(code: string): boolean {
  return ANOMALY_FIX[code] === "reliefs";
}

/**
 * The links for a run's anomaly: the one person's section, or each person of a shared account.
 * Empty when it isn't put right on a person's page. The tax records (opening balance, rent relief,
 * NHF number) are offered only when `offerTaxRecords`: recording one stops that person approving the
 * run (`payroll_run_touchers`), so they are for whoever prepares it, while it is still a draft.
 */
export function anomalyFixLinks(
  anomaly: { code: string; workerId: string | null; detail: Record<string, unknown> },
  names: (workerId: string) => string,
  offerTaxRecords: boolean,
): FixLink[] {
  if (anomaly.code === "bank_shared") {
    const ids = Array.isArray(anomaly.detail.worker_ids)
      ? (anomaly.detail.worker_ids as unknown[]).filter((v): v is string => typeof v === "string")
      : [];
    return ids.map((id) => ({
      label: `Open ${names(id)}'s bank details`,
      href: workerFixHref(id, "bank"),
    }));
  }
  const fix = ANOMALY_FIX[anomaly.code];
  if (fix === "reliefs" && !offerTaxRecords) return [];
  return anomaly.workerId && fix
    ? [{ label: LABEL[fix], href: workerFixHref(anomaly.workerId, fix) }]
    : [];
}
