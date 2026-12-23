import "server-only";

import type { z } from "zod";

import { INDUSTRIES, invoiceNumberPreview, ordinal, paymentTermsLabel } from "@/lib/company";
import { formatDate } from "@/lib/dates";
import type { saveBusinessSpec, saveInvoicesSpec } from "@/server/identity/company-mutations";
import type { saveAttendanceSpec } from "@/server/identity/attendance-settings";

import {
  loadCompanySettings,
  loadInvoiceNumbered,
  loadOpenTimesheetDays,
  type CompanySettings,
  type OpenTimesheetDays,
} from "./owner-card-data";
import type { CapabilityPreview, PreviewFn } from "./types";

/**
 * Previews for the company settings cards of role parity owner and admin (docs/LIRA.md "What
 * role parity owner and admin built"): each compares the form's input with the company as it is
 * now and says what the change does, money effects included, before the person confirms. The
 * same functions answer the registry's `preview` for these capabilities.
 *
 * The company's phone and invoice email are never shown: a change to either reads "Changed".
 */

type Row = CapabilityPreview["changes"][number];

const NOT_SET = "Not set";
const shown = (v: string | null | undefined) => (v && v.trim() ? v : NOT_SET);
const industryName = (id: string | null) =>
  id ? (INDUSTRIES.find((i) => i.id === id)?.name ?? id) : NOT_SET;
const minutes = (n: number) => `${n} ${n === 1 ? "minute" : "minutes"}`;

type BusinessInput = z.output<(typeof saveBusinessSpec)["schema"]>;
type InvoicesInput = z.output<(typeof saveInvoicesSpec)["schema"]>;
type AttendanceInput = z.output<(typeof saveAttendanceSpec)["schema"]>;

/** Printed on every invoice when it is posted (invoices.supplier_*), so posted ones keep theirs. */
const PRINTED = new Set(["legalName", "tradingName", "rcNumber", "tin", "address"]);

export const INVOICES_KEEP =
  "Invoices posted from now print the new details; posted invoices keep the ones they were posted with.";

/** What saving the business details changes, field by field, with what it does. */
export function describeBusinessChange(
  before: CompanySettings,
  data: Omit<BusinessInput, "advance">,
): CapabilityPreview {
  const rows: Row[] = [];
  const changed: string[] = [];
  const text = (key: string, label: string, was: string | null, now: string | null) => {
    if ((was ?? "") === (now ?? "")) return;
    changed.push(key);
    rows.push({ label, before: shown(was), after: shown(now) });
  };
  text("legalName", "Registered name", before.legalName, data.legalName);
  text("tradingName", "Trading name", before.tradingName, data.tradingName);
  text("rcNumber", "RC number", before.rcNumber, data.rcNumber);
  text("tin", "Company TIN", before.tin, data.tin);
  if (before.industry !== data.industry) {
    changed.push("industry");
    rows.push({
      label: "Kind of organisation",
      before: industryName(before.industry),
      after: industryName(data.industry),
    });
  }
  text("headOfficeState", "Head office state", before.headOfficeState, data.headOfficeState);
  text("address", "Address", before.address, data.address);
  // Never set by Lira's card (refused at propose), shown in case anything else sends them.
  if ((before.phone ?? "") !== (data.phone ?? "")) {
    changed.push("phone");
    rows.push({ label: "Company phone", after: "Changed" });
  }
  if (before.businessType !== data.businessType) {
    changed.push("businessType");
    rows.push({
      label: "What the business does",
      before: before.businessType,
      after: data.businessType,
    });
  }
  if (data.payCycleStartDay !== undefined && data.payCycleStartDay !== before.payCycleStartDay) {
    changed.push("payCycleStartDay");
    rows.push({
      label: "Pay cycle starts",
      before: ordinal(before.payCycleStartDay),
      after: ordinal(data.payCycleStartDay),
    });
  }
  if (data.payDay !== undefined && data.payDay !== before.payDay) {
    changed.push("payDay");
    rows.push({ label: "Pay day", before: ordinal(before.payDay), after: ordinal(data.payDay) });
  }
  if (rows.length === 0)
    return { summary: "Nothing to change: the company details are already so.", changes: [] };
  // The form sets the name the app shows to the trading name on every save, as the screen does:
  // shown whenever that changes it, even when the trading name itself was already so.
  if (data.tradingName && data.tradingName !== before.name) {
    rows.push({ label: "Name the app shows", before: before.name, after: data.tradingName });
  }
  if (changed.some((k) => PRINTED.has(k))) rows.push({ label: "Invoices", after: INVOICES_KEEP });
  const n = changed.length;
  return {
    summary: `Changes ${n} company ${n === 1 ? "detail" : "details"} on Settings > Company details.`,
    changes: rows,
  };
}

export const TERMS_EFFECT =
  "Invoices posted from now, for clients and contracts with no payment terms of their own. Posted invoices keep their due dates.";

/** What saving the invoice settings changes. */
export function describeInvoicesChange(
  before: CompanySettings,
  data: Omit<InvoicesInput, "advance">,
): CapabilityPreview {
  const rows: Row[] = [];
  if (data.paymentTermsDays !== before.paymentTermsDays) {
    rows.push({
      label: "Company payment terms",
      before: paymentTermsLabel(before.paymentTermsDays),
      after: paymentTermsLabel(data.paymentTermsDays),
    });
    rows.push({ label: "Due dates", after: TERMS_EFFECT });
  }
  if (data.invoiceNumberStart !== before.invoiceNumberStart) {
    rows.push({
      label: "First invoice number",
      before: invoiceNumberPreview(before.invoiceNumberStart),
      after: invoiceNumberPreview(data.invoiceNumberStart),
    });
  }
  // Never set by Lira's card (refused at propose), shown in case anything else sends them.
  const registered = data.vatRegistered === "yes";
  if (registered !== before.vatRegistered) {
    rows.push({
      label: "VAT registered",
      before: before.vatRegistered ? "Yes" : "No",
      after: registered ? "Yes" : "No",
    });
  }
  if (registered && (data.vatRegisteredFrom ?? null) !== (before.vatRegisteredFrom ?? null)) {
    rows.push({
      label: "VAT registered from",
      before: before.vatRegisteredFrom ? formatDate(before.vatRegisteredFrom) : NOT_SET,
      after: data.vatRegisteredFrom ? formatDate(data.vatRegisteredFrom) : NOT_SET,
    });
  }
  if (data.autoEmailReceipts !== before.autoEmailReceipts) {
    rows.push({
      label: "Email receipts to clients",
      before: before.autoEmailReceipts ? "On" : "Off",
      after: data.autoEmailReceipts ? "On" : "Off",
    });
  }
  if ((data.invoiceEmail ?? "") !== (before.invoiceEmail ?? "")) {
    rows.push({ label: "Invoice email", after: "Changed" });
  }
  if (rows.length === 0)
    return { summary: "Nothing to change: the invoice settings are already so.", changes: [] };
  const terms = data.paymentTermsDays !== before.paymentTermsDays;
  return {
    summary: terms
      ? `Sets the company's payment terms to ${paymentTermsLabel(data.paymentTermsDays)} for invoices posted from now.`
      : "Changes the company's invoice settings.",
    changes: rows,
  };
}

const KEPT = "Approved and rejected days stay as they are.";

/** The open days the change works out again, with those in paid pay periods (money review L1). */
function timesheetDaysText(open: OpenTimesheetDays | null): string {
  if (open === null) {
    return `Pending and disputed days are worked out again when timesheets refresh; those in paid pay periods are paid as arrears when approved. ${KEPT}`;
  }
  const n = open.total;
  const days = `${n} pending or disputed ${n === 1 ? "day is" : "days are"} worked out again when timesheets refresh`;
  const paid =
    open.inPaidPeriods === null
      ? "; Lira couldn't check how many are in paid pay periods, and those are paid as arrears when approved"
      : open.inPaidPeriods > 0
        ? `, including ${open.inPaidPeriods} in paid pay periods; those are paid as arrears when approved`
        : "";
  return `${days}${paid}. ${KEPT}`;
}

/** What saving the attendance minutes changes, with its effect on pay, billing and timesheets. */
export function describeAttendanceChange(
  before: Pick<CompanySettings, "lateGraceMinutes" | "noShowAfterMinutes">,
  data: AttendanceInput,
  openDays: OpenTimesheetDays | null,
): CapabilityPreview {
  const rows: Row[] = [];
  const grace = data.lateGraceMinutes !== before.lateGraceMinutes;
  const noShow = data.noShowAfterMinutes !== before.noShowAfterMinutes;
  if (grace) {
    rows.push({
      label: "Late after",
      before: minutes(before.lateGraceMinutes),
      after: minutes(data.lateGraceMinutes),
    });
    rows.push({
      label: "Pay and billing",
      after: `A clock-in up to ${minutes(data.lateGraceMinutes)} late counts from the shift's start; later, from the clock-in, flagged late.`,
    });
  }
  if (noShow) {
    rows.push({
      label: "No-show after",
      before: minutes(before.noShowAfterMinutes),
      after: minutes(data.noShowAfterMinutes),
    });
    rows.push({
      label: "No-shows",
      after: `No clock-in ${minutes(data.noShowAfterMinutes)} after the start: 0 minutes, flagged no-show.`,
    });
  }
  if (rows.length === 0) {
    return { summary: "Nothing to change: the attendance minutes are already so.", changes: [] };
  }
  rows.push({ label: "Timesheet days", after: timesheetDaysText(openDays) });
  // Money review L2: the late days a longer grace now pays from the shift's start.
  if (grace && data.lateGraceMinutes > before.lateGraceMinutes) {
    const n = openDays?.lateNowFromStart ?? null;
    rows.push({
      label: "Late days paid from the start",
      after:
        n === null
          ? `Lira couldn't count the pending days flagged late by ${before.lateGraceMinutes + 1} to ${minutes(data.lateGraceMinutes)}; they would now be paid from the shift's start.`
          : `${n} pending or disputed ${n === 1 ? "day" : "days"} flagged late by ${before.lateGraceMinutes + 1} to ${minutes(data.lateGraceMinutes)} would now be paid from the shift's start, no longer flagged late.`,
    });
  }
  const parts = [
    grace ? `late after ${minutes(data.lateGraceMinutes)}` : null,
    noShow ? `no-show after ${minutes(data.noShowAfterMinutes)}` : null,
  ].filter(Boolean);
  return { summary: `Sets ${parts.join(" and ")}.`, changes: rows };
}

export const previewSaveBusiness: PreviewFn<(typeof saveBusinessSpec)["schema"]> = async (ctx) =>
  describeBusinessChange(await loadCompanySettings(ctx), ctx.data);

export const previewSaveInvoices: PreviewFn<(typeof saveInvoicesSpec)["schema"]> = async (ctx) => {
  const before = await loadCompanySettings(ctx);
  const preview = describeInvoicesChange(before, ctx.data);
  if (ctx.data.invoiceNumberStart !== before.invoiceNumberStart) {
    const numbered = await loadInvoiceNumbered(ctx);
    if (numbered !== false) {
      return {
        summary:
          numbered === null
            ? "Lira couldn't check whether an invoice has a number yet. Change where numbers start on Settings > Company details."
            : "An invoice already has a number, so where numbers start can't change.",
        changes: [],
      };
    }
  }
  return preview;
};

export const previewSaveAttendance: PreviewFn<(typeof saveAttendanceSpec)["schema"]> = async (
  ctx,
) => {
  const before = await loadCompanySettings(ctx);
  const grace = ctx.data.lateGraceMinutes !== before.lateGraceMinutes;
  const noShow = ctx.data.noShowAfterMinutes !== before.noShowAfterMinutes;
  const openDays =
    grace || noShow
      ? await loadOpenTimesheetDays(ctx, {
          before: before.lateGraceMinutes,
          after: ctx.data.lateGraceMinutes,
        })
      : null;
  return describeAttendanceChange(before, ctx.data, openDays);
};
