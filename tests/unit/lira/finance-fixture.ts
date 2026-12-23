/**
 * Sample rows for the role-parity Finance cards (docs/LIRA.md "What role parity Finance built"),
 * from fixtures/october-2026-golden.json: INV-0414 to Greenfield is ₦396,000 + ₦29,700 VAT =
 * ₦425,700, with 2% WHT of ₦7,920 the client deducts, so the bank credit is ₦417,780. Shared by
 * tests/unit/lira/cards.test.ts and tests/unit/lira/finance-cards.test.ts, which mock the
 * loaders in src/server/capabilities/finance-card-data.ts with `financeDataMock`. The plans are
 * built with the real preview functions (finance-card-previews.ts) from these rows.
 */
import { readFileSync } from "node:fs";

import { DEFAULT_REMINDER_POLICY } from "@/lib/billing/reminders";
import { settle } from "@/lib/billing/settlement";
import { toKobo, type Kobo } from "@/lib/money";
import {
  describeAdjustment,
  describeAllocate,
  describeConfirm,
  describePost,
  describePublish,
  describeRecalc,
  describeRemoveAdjustment,
  type RunRef,
} from "@/server/capabilities/finance-card-previews";
import type { AllocationInput } from "@/server/business/collections/payments";
import type {
  InvoiceBalance,
  PaymentView,
  StoredProposal,
} from "@/server/business/collections/payments-data";

interface Golden {
  totals: Record<string, number>;
  invoices: { number: string; client: string; subtotal: number; vat: number; total: number }[];
}

export const GOLDEN = JSON.parse(
  readFileSync(new URL("../../../fixtures/october-2026-golden.json", import.meta.url), "utf8"),
) as Golden;

/** Naira in the golden file (two decimals at most) to kobo, exactly. */
export function nairaToKobo(naira: number): Kobo {
  return toKobo(Math.round(naira * 100).toString());
}

const inv0414 = GOLDEN.invoices.find((i) => i.number === "INV-0414")!;

export const FIN = {
  client: "00000000-0000-4000-8000-0000000000c1",
  draft: "00000000-0000-4000-8000-0000000000f7",
  invoice: "00000000-0000-4000-8000-0000000000f8",
  line: "00000000-0000-4000-8000-0000000000f9",
  proposal: "00000000-0000-4000-8000-0000000000fa",
  payment: "00000000-0000-4000-8000-0000000000fb",
  run: "00000000-0000-4000-8000-0000000000f1",
  released: "00000000-0000-4000-8000-0000000000fc",
  adjustment: "00000000-0000-4000-8000-0000000000fd",
  draftSha: "d".repeat(64),
  subtotal: nairaToKobo(inv0414.subtotal),
  vat: nairaToKobo(inv0414.vat),
  total: nairaToKobo(inv0414.total),
  /** 2% WHT on the ₦396,000 services subtotal. */
  wht: nairaToKobo(7920),
  /** What the client transfers: the total less the WHT it deducts. */
  credit: nairaToKobo(417780),
  today: "2026-12-04",
};

export const RUN_REF: RunRef = {
  kind: "regular",
  periodStart: "2026-11-20",
  periodEnd: "2026-12-19",
  offCycleReason: null,
};

/** INV-0414 as Collections reads it: posted, nothing paid yet. */
export function balance0414(over: Partial<InvoiceBalance> = {}): InvoiceBalance {
  const base = {
    totalKobo: FIN.total,
    paidKobo: 0n,
    whtRecordedKobo: 0n,
    vatWithheldKobo: 0n,
    creditedKobo: 0n,
    releasedKobo: 0n,
    expectedWhtKobo: FIN.wht,
    clientDeductsWht: "expected" as const,
    dueDate: "2026-11-30",
    ...over,
  };
  const settlement = settle(base, FIN.today);
  return {
    invoiceId: FIN.invoice,
    clientId: FIN.client,
    number: "INV-0414",
    numberValue: 414,
    issueDate: "2026-11-01",
    expectedVatWithheldKobo: 0n,
    clientWithholdsVat: false,
    cashPaidKobo: base.paidKobo,
    outstandingKobo: settlement.outstandingKobo,
    settlement,
    ...base,
    ...over,
  } as InvoiceBalance;
}

/** The engine's suggestion for the ₦417,780 credit: INV-0414 in full, with the WHT. */
export const SUGGESTED: AllocationInput = {
  invoiceId: FIN.invoice,
  amountKobo: FIN.credit,
  whtKobo: FIN.wht,
  vatWithheldKobo: 0n,
};

export function proposal(over: Partial<StoredProposal> = {}): StoredProposal {
  return {
    id: FIN.proposal,
    lineId: FIN.line,
    level: "exact",
    reason: "Amount and reference match INV-0414",
    candidateInvoiceIds: [FIN.invoice],
    allocations: [{ ...SUGGESTED }],
    creditKeptKobo: 0n,
    clientId: FIN.client,
    madeAt: "2026-12-03T09:00:00Z",
    ...over,
  } as StoredProposal;
}

/** A payment with ₦100,000 put back by a reversal. */
export function payment(over: Partial<PaymentView> = {}): PaymentView {
  return {
    id: FIN.payment,
    clientId: FIN.client,
    statementLineId: FIN.line,
    amountKobo: FIN.credit,
    valueDate: "2026-11-28",
    source: "statement",
    method: null,
    paidOn: "2026-11-28",
    seen: true,
    reversed: false,
    cashChecked: false,
    linkNote: null,
    confirmation: "person",
    ruleVersion: null,
    confirmedBy: null,
    reason: null,
    createdAt: "2026-11-28T10:00:00Z",
    allocations: [],
    creditKeptKobo: 0n,
    unallocatedKobo: nairaToKobo(100000),
    ...over,
  };
}

/** The draft INV-0414 is posted from: one line, the golden figures. */
export function draft0414() {
  return {
    lines: [{ description: "Manned guarding, November 2026", amountKobo: FIN.subtotal }],
    totals: {
      subtotalKobo: FIN.subtotal,
      vatKobo: FIN.vat,
      totalKobo: FIN.total,
      expectedWhtKobo: FIN.wht,
      expectedVatWithheldKobo: 0n,
    },
    dueDate: "2027-01-03",
    termsDays: 30,
    vatTreatment: "standard",
    vatRateBps: 750,
    heldOut: [],
  } as unknown as Parameters<typeof describePost>[0]["draft"];
}

type Data = Record<string, unknown>;
const ok = <F>(preview: ReturnType<typeof describePost>, facts: F) => ({
  preview,
  pin: `pin:${preview.summary}`,
  facts,
});

/**
 * The loaders and plans of finance-card-data.ts, from the rows above. The plans build the card
 * with the real preview functions from the stored input, as the module's own plans do.
 */
/** The company's reminder schedule at its defaults, the client not paused. */
export const REMINDERS_ON = { state: "on" as const, policy: DEFAULT_REMINDER_POLICY };

export function financeDataMock() {
  return {
    loadClientList: async () => [{ id: FIN.client, name: "Greenfield Foods" }],
    loadClientDrafts: async () => [
      {
        id: FIN.draft,
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        inputsSha256: FIN.draftSha,
      },
    ],
    organisationTodayOf: async () => FIN.today,
    loadEmailsReceipts: async () => false,
    loadWaitingCreditRefs: async () => [
      { id: FIN.line, valueDate: "2026-12-02", amountKobo: FIN.credit },
    ],
    loadProposal: async () => proposal(),
    loadPostedByNumber: async (_ctx: unknown, numbers: readonly string[]) =>
      numbers.includes("INV-0414")
        ? [{ id: FIN.invoice, number: "INV-0414", clientId: FIN.client }]
        : [],
    loadBalances: async () => ({ today: FIN.today, balances: [balance0414()] }),
    loadPaymentsToAllocate: async () => [payment()],
    loadRegularRuns: async (_ctx: unknown, status: string) =>
      status === "draft"
        ? [{ id: FIN.run, periodStart: "2026-11-20", periodEnd: "2026-12-19" }]
        : [{ id: FIN.released, periodStart: "2026-10-20", periodEnd: "2026-11-19" }],
    loadWorkerAdjustments: async () => [
      {
        id: FIN.adjustment,
        runId: FIN.run,
        workerId: "00000000-0000-4000-8000-0000000000b1",
        kind: "earning" as const,
        label: "Transport",
        amountKobo: nairaToKobo(5000),
        finalPayItemId: null,
        correctsPayslipId: null,
      },
    ],
    planPostCard: async (_ctx: unknown, data: Data) =>
      ok(
        describePost({
          clientName: "Greenfield Foods",
          number: "INV-0414",
          issueDate: String(data.issueDate),
          today: FIN.today,
          periodFrom: "2026-11-01",
          periodTo: "2026-11-30",
          draft: draft0414(),
          bank: { name: "Moniepoint", last4: "4321" },
          bankKnown: true,
          reminders: REMINDERS_ON,
        }),
        { invoiceId: data.invoiceId },
      ),
    planConfirmCard: async (_ctx: unknown, data: Data) =>
      ok(
        describeConfirm({
          clientName: "Greenfield Foods",
          credit: { valueDate: "2026-12-02", amountKobo: FIN.credit },
          level: "exact",
          allocations: data.allocations as AllocationInput[],
          creditKeptKobo: data.creditKeptKobo as Kobo,
          balances: new Map([[FIN.invoice, balance0414()]]),
          today: FIN.today,
        }),
        { lineId: data.lineId },
      ),
    planAllocateCard: async (_ctx: unknown, data: Data) =>
      ok(
        describeAllocate({
          clientName: "Greenfield Foods",
          payment: payment(),
          allocation: (data.allocations as AllocationInput[])[0]!,
          balances: new Map([
            [
              FIN.invoice,
              balance0414({ paidKobo: FIN.credit - nairaToKobo(100000), whtRecordedKobo: FIN.wht }),
            ],
          ]),
          today: FIN.today,
        }),
        { paymentId: data.paymentId },
      ),
    planAdjustmentCard: async (_ctx: unknown, data: Data) =>
      ok(
        describeAdjustment({
          run: RUN_REF,
          worker: { name: "Bisi Ade", staffId: "CS-0001" },
          kind: data.kind as "earning" | "deduction",
          label: String(data.label),
          amountKobo: data.amount as Kobo,
          instalments: Number(data.instalments),
          pensionable: data.kind === "earning" && data.pensionable === true,
          regular: data.regular === true,
          reason: String(data.reason),
          netBefore: nairaToKobo(104740),
          netAfter: nairaToKobo(109740),
        }),
        { runId: data.runId },
      ),
    planRemoveAdjustmentCard: async (_ctx: unknown, data: Data) =>
      ok(
        describeRemoveAdjustment({
          run: RUN_REF,
          worker: { name: "Bisi Ade", staffId: "CS-0001" },
          kind: "earning",
          label: "Transport",
          amountKobo: nairaToKobo(5000),
          reason: String(data.reason),
          netBefore: nairaToKobo(109740),
          netAfter: nairaToKobo(104740),
        }),
        { runId: FIN.run },
      ),
    planRecalcCard: async (_ctx: unknown, data: Data) => {
      const t = GOLDEN.totals;
      const totals = {
        workerCount: 8,
        grossKobo: nairaToKobo(t.gross!),
        payeKobo: nairaToKobo(t.paye!),
        pensionEmployeeKobo: nairaToKobo(t.pension_employee!),
        netKobo: nairaToKobo(t.net!),
        employerCostKobo: nairaToKobo(t.employer_cost!),
      } as unknown as Parameters<typeof describeRecalc>[0]["after"];
      return ok(
        describeRecalc({
          run: RUN_REF,
          before: null,
          after: totals,
          inputsChanged: true,
          anomalies: 0,
          blocking: 0,
        }),
        { run: { id: data.runId }, calc: null },
      );
    },
    planPublishCard: async (_ctx: unknown, data: Data) =>
      ok(
        describePublish({
          run: {
            kind: "regular",
            periodStart: "2026-10-20",
            periodEnd: "2026-11-19",
            offCycleReason: null,
            status: "released",
            payDate: "2026-11-28",
          },
          payslips: 8,
          made: 5,
        }),
        { runId: data.runId },
      ),
    planPauseCard: async (_ctx: unknown, data: Data, pause: boolean) => {
      // As the screen's preview words it (reminders.ts previewPause).
      const what = data.invoiceId === FIN.invoice ? "INV-0414" : "Greenfield Foods";
      return ok(
        {
          summary: pause
            ? `Pauses payment reminders for ${what} (1 open invoice, ₦425,700.00 owed) until you resume them. No email is sent and no balance changes.`
            : `Resumes payment reminders for ${what}: the daily job sends the next one when it falls due. No balance changes.`,
          changes: [
            { label: "Client", after: "Greenfield Foods" },
            {
              label: `Reminders for ${what}`,
              before: pause ? "On" : "Paused",
              after: pause ? `Paused${data.reason ? `: ${String(data.reason)}` : ""}` : "On",
            },
          ],
        },
        null,
      );
    },
  };
}
