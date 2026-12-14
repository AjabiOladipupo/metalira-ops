import { AT_RISK_LABELS, HEALTH_BAND_LABELS } from "@/lib/admin/health";
import { BUSINESS_TYPE_LABELS, PLAN_NAMES, subscriptionStatusLabel } from "@/lib/admin/labels";
import { companyLabelName } from "@/lib/admin/modules";
import { exportCell } from "@/server/exports/csv";

import type { CustomerRow } from "./customers";

/**
 * Slice AP.4: the customer list as CSV (`/admin/customers/export`). The list's own columns:
 * company details, plan, subscription, counts and health. No person's name, address or anything
 * personal (the owner's contact stays on the customer page). Pure, so the unit tests check the
 * columns and the escaping: every cell but a plain number goes through `exportCell`, so a value
 * starting with =, +, -, @, tab or carriage return opens as text, never as a formula.
 */

export const CUSTOMER_CSV_HEADER = [
  "Company",
  "Business type",
  "Plan",
  "Cycle",
  "Subscription",
  "Trial ends",
  "Period ends",
  "Customer since",
  "Owners",
  "Managers",
  "Managers signed in, 30 days",
  "Active workers",
  "Clock-ins, 7 days",
  "Last activity",
  "Health score",
  "Health",
  "At risk",
  "Suspended or banned",
  "Labels",
] as const;

function day(at: string | null): string {
  return at ? at.slice(0, 10) : "";
}

export function customerCsvRow(r: CustomerRow): string[] {
  return [
    r.name,
    BUSINESS_TYPE_LABELS[r.businessType] ?? r.businessType,
    PLAN_NAMES[r.planCode ?? ""] ?? "",
    r.cycle ?? "",
    subscriptionStatusLabel(r.status, r.closing),
    day(r.trialEndsOn),
    day(r.periodEnd),
    day(r.createdAt),
    String(r.owners),
    String(r.managers),
    String(r.managersSignedIn30),
    String(r.activeWorkers),
    String(r.clockIns7),
    day(r.lastActivityAt),
    String(r.health.score),
    HEALTH_BAND_LABELS[r.health.band],
    r.health.atRisk ? r.health.reasons.map((c) => AT_RISK_LABELS[c]).join("; ") : "No",
    r.hold === "ban" ? "Banned" : r.hold === "suspend" ? "Suspended" : "",
    r.labels.map((l) => companyLabelName(l, l)).join("; "),
  ];
}

/** One CSV line (CRLF), every cell escaped. */
export function csvLineOf(cells: readonly string[]): string {
  return `${cells.map(exportCell).join(",")}\r\n`;
}

/** The file's first bytes: a byte order mark (Excel reads accents) and the header. */
export function customerCsvStart(): string {
  return `﻿${csvLineOf(CUSTOMER_CSV_HEADER)}`;
}

/** `metalira-customers-2026-12-13.csv`. */
export function customerCsvFileName(today: string): string {
  return `metalira-customers-${today}.csv`;
}

/**
 * Review L4: the export is a GET, so a cross-site page could start one in an admin's browser
 * (spending the hourly limit, the file landing in their downloads). A browser says where the
 * request came from in Sec-Fetch-Site: a link on our own pages is `same-origin`, and a download
 * the browser starts itself (typed, a bookmark, some download managers) is `none`; both go on.
 * `cross-site` and `same-site` are refused. A request without the header (older browsers,
 * scripts holding the admin's session) goes on; the database still checks the admin.
 */
export function exportFetchAllowed(secFetchSite: string | null): boolean {
  return secFetchSite === null || secFetchSite === "same-origin" || secFetchSite === "none";
}
