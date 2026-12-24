/**
 * Where somebody writes about a job offer that looks fake (owner, 24 Dec 2026). Server-only, set in the
 * hosting settings and never written in the repo. Unset or not an address: nothing is shown.
 */
export function offerReportEmail(raw = process.env.OFFER_REPORT_EMAIL): string | undefined {
  const value = raw?.trim();
  return value && /^[^\s@<>"']+@[^\s@<>"']+\.[^\s@<>"']+$/.test(value) ? value : undefined;
}
