import "server-only";

import { z } from "zod";

import type { LiraLink } from "@/lib/lira";
import type { ReadContext } from "@/server/capabilities/types";
import type { loadAgeingSummary } from "@/server/business/collections/ageing-data";
import {
  MONTH_PATTERN,
  type loadPaymentsSummary,
} from "@/server/business/collections/payments-data";
import type { loadInvoiceSummary } from "@/server/business/invoicing/invoices-data";
import type { summariseQueue } from "@/server/business/invoicing/unbilled";

import {
  distinctLinks,
  readSection,
  registryLookup,
  screenFor,
  withViewer,
  type CapabilityLookup,
  type CompositeContext,
} from "./context";

/**
 * `billing.cash_pipeline`: where cash is stuck, in money order (docs/LIRA.md stage 2
 * decision 9), and what came in during a month (decision 40):
 *
 * 1. work not yet billed (`unbilled.summary`),
 * 2. draft invoices (`invoices.summary`),
 * 3. posted invoices not paid, by age (`ageing.summary`),
 * 4. payments waiting in the suggested-match queue (`payments.summary`),
 * 5. what came in during the month, by bank value date (`payments.summary` with the month).
 *
 * Each stage appears only when the person's role can run its read. Every total is the reused
 * read's own, as whole-kobo text; nothing is added up here (the dispatcher formats it once).
 */

export const cashPipelineInput = z.object({
  month: z.string().regex(MONTH_PATTERN, "Choose a month like 2026-12").optional(),
});

type Loaded<F extends (...args: never[]) => unknown> = Awaited<ReturnType<F>>;

export type CashStage =
  | {
      key: "unbilled";
      label: string;
      upTo: string;
      invoicesToCreate: number;
      totalKobo: string;
      heldOutWorkUnits: number;
      pendingTimesheetDays: number;
      /** Slice 13.7: work whose price isn't agreed yet, in days: it isn't in `totalKobo`. */
      noRateAgreedYet?: ReturnType<typeof summariseQueue>["noRateAgreedYet"];
    }
  | { key: "drafts"; label: string; drafts: number; totalKobo: string }
  | {
      key: "unpaid";
      label: string;
      invoices: number;
      totalKobo: string;
      overdueInvoices: number;
      overdueKobo: string;
      byAge: { label: string; invoices: number; totalKobo: string }[];
    }
  | { key: "matches"; label: string; waiting: number; byLevel: Record<string, number> }
  | {
      key: "came_in";
      label: string;
      month: string;
      payments: number;
      confirmedAutomatically: number;
      totalKobo: string;
    }
  | { key: string; label: string; unavailable: true };

export interface CashPipeline {
  stages: CashStage[];
  links: LiraLink[];
}

export async function cashPipeline(
  readCtx: ReadContext,
  input: z.input<typeof cashPipelineInput>,
  deps: { lookup?: CapabilityLookup } = {},
): Promise<CashPipeline> {
  const ctx: CompositeContext = withViewer(readCtx);
  const lookup = deps.lookup ?? (await registryLookup());
  const { month } = cashPipelineInput.parse(input ?? {});

  const [unbilled, invoices, ageing, payments] = await Promise.all([
    readSection<ReturnType<typeof summariseQueue>>(ctx, lookup, "unbilled.summary"),
    readSection<Loaded<typeof loadInvoiceSummary>>(ctx, lookup, "invoices.summary"),
    readSection<Loaded<typeof loadAgeingSummary>>(ctx, lookup, "ageing.summary"),
    // With no month asked, payments.summary takes this month in the company's own calendar day
    // (organisationToday), so "this month" has one source.
    readSection<Loaded<typeof loadPaymentsSummary>>(
      ctx,
      lookup,
      "payments.summary",
      month ? { month } : {},
    ),
  ]);

  const stages: CashStage[] = [];
  const links: (LiraLink | null)[] = [];
  const failed = (key: string, label: string) => stages.push({ key, label, unavailable: true });

  if (unbilled.status === "ok") {
    const d = unbilled.data;
    stages.push({
      key: "unbilled",
      label: "Work not yet billed",
      upTo: d.upTo,
      invoicesToCreate: d.invoicesToCreate,
      totalKobo: d.totalKobo,
      heldOutWorkUnits: d.heldOutWorkUnits,
      pendingTimesheetDays: d.pendingDays,
      ...(d.noRateAgreedYet?.length ? { noRateAgreedYet: d.noRateAgreedYet } : {}),
    });
    links.push(screenFor(ctx, "unbilled.summary"));
  } else if (unbilled.status === "failed") failed("unbilled", "Work not yet billed");

  if (invoices.status === "ok") {
    stages.push({
      key: "drafts",
      label: "Draft invoices",
      drafts: invoices.data.drafts,
      totalKobo: invoices.data.draftTotalKobo,
    });
    links.push(screenFor(ctx, "invoices.summary"));
  } else if (invoices.status === "failed") failed("drafts", "Draft invoices");

  if (ageing.status === "ok") {
    const d = ageing.data;
    stages.push({
      key: "unpaid",
      label: "Posted invoices not paid",
      invoices: d.outstandingInvoices,
      totalKobo: d.outstandingKobo,
      overdueInvoices: d.overdueInvoices,
      overdueKobo: d.overdueKobo,
      byAge: Object.values(d.buckets).map((b) => ({
        label: b.label,
        invoices: b.invoices,
        totalKobo: b.totalKobo,
      })),
    });
    links.push(screenFor(ctx, "ageing.summary"));
  } else if (ageing.status === "failed") failed("unpaid", "Posted invoices not paid");

  if (payments.status === "ok") {
    const d = payments.data;
    const byLevel = { ...d.waitingByLevel } as Record<string, number>;
    stages.push({
      key: "matches",
      label: "Payments waiting to be matched",
      waiting: Object.values(byLevel).reduce((s, n) => s + n, 0),
      byLevel,
    });
    stages.push({
      key: "came_in",
      label: "Came in",
      month: d.cameIn.month,
      payments: d.cameIn.paymentsConfirmed,
      confirmedAutomatically: d.cameIn.paymentsConfirmedAutomatically,
      totalKobo: d.cameIn.paymentsKobo,
    });
    links.push(screenFor(ctx, "payments.summary"));
  } else if (payments.status === "failed") {
    failed("matches", "Payments waiting to be matched");
    failed("came_in", "Came in");
  }

  return { stages, links: distinctLinks(links) };
}
