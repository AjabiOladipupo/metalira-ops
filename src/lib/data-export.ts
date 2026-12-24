import type { ManagerRole } from "@/lib/roles";

/**
 * Slice 9.2 (docs/PHASE_9.md "What 9.2 built"): who exports what, the limits and the closure's
 * retention. Shared by the server and the screens; the database checks the same rules
 * (private.data_export_begin, private.close_company).
 */

/** The company's full export: owner and super admin (owner's brief, 11 Dec 2026). */
export const COMPANY_EXPORTERS = ["owner", "super_admin"] as const satisfies readonly ManagerRole[];

/** A person's data request export (NDPA): HR, owner and super admin. */
export const WORKER_EXPORTERS = [
  "owner",
  "super_admin",
  "hr",
] as const satisfies readonly ManagerRole[];

/** Close or reopen the company's account: owners only, after typing their password. */
export const ACCOUNT_CLOSERS = ["owner"] as const satisfies readonly ManagerRole[];

/** Who sees the closure and its deletion date (every manager of the company). */
export const CLOSURE_READERS = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
] as const satisfies readonly ManagerRole[];

/** Limits (Claude defaults under the owner's delegation, 11 Dec 2026), as the database counts. */
export const COMPANY_EXPORTS_PER_HOUR = 2;
export const COMPANY_EXPORTS_PER_DAY = 5;
export const WORKER_EXPORTS_PER_HOUR = 10;
export const WORKER_EXPORTS_PER_DAY = 30;

/** Slice 2.1: the company's files in parts, for one whose files are more than one export carries. */
export const EXPORT_PARTS_PER_HOUR = 30;
export const EXPORT_PARTS_PER_DAY = 100;

/** Months between closing the account and deleting its data (owner decision 13, 11 Dec 2026). */
export const RETENTION_MONTHS = 12;

/** A company export carries Storage files up to this much (bytes) and this many files. */
export const EXPORT_FILE_BYTES_CAP = 2 * 1024 ** 3;
export const EXPORT_FILE_COUNT_CAP = 50_000;

/** "2.3 GB", "640 MB", "12 KB". */
export function formatBytes(bytes: number): string {
  if (bytes >= 1024 ** 3) return `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  if (bytes >= 1024 ** 2) return `${Math.max(1, Math.round(bytes / 1024 ** 2))} MB`;
  return `${Math.max(1, Math.round(bytes / 1024))} KB`;
}

/** The date `months` calendar months after an ISO date (as Postgres's date + interval). */
export function addMonthsIso(iso: string, months: number): string {
  const [y, m, d] = iso.split("-").map(Number) as [number, number, number];
  const total = m - 1 + months;
  const year = y + Math.floor(total / 12);
  const month = (total % 12) + 1;
  const last = new Date(Date.UTC(year, month, 0)).getUTCDate();
  const day = Math.min(d, last);
  return `${year}-${String(month).padStart(2, "0")}-${String(day).padStart(2, "0")}`;
}
