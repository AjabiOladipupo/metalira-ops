/**
 * Slice 8.5: project milestones on invoices (src/lib/billing/milestones.ts and its use by the
 * queue, drafts and credit notes).
 * - A milestone is one VAT-able line at the amount a person entered, quantity 1, WHT on the
 *   amount before VAT, half up once (the database's billing_div_half_up twin).
 * - It goes in the period holding its bill date; a milestone waiting for its contract never.
 * - Drafts without milestones keep their hash; with one the hash and the payload carry it.
 * - A milestone line credited in full goes back to the queue; a part credit keeps it billed.
 */
import { createHash } from "node:crypto";

import { describe, expect, it } from "vitest";

import { composeCreditNote, type CreditableInvoice } from "@/lib/billing/credit-notes";
import {
  computeDraft,
  draftCanonicalText,
  draftPayload,
  type DraftInputs,
} from "@/lib/billing/drafts";
import {
  milestoneKey,
  milestoneLine,
  milestoneLinesFor,
  milestonesInPeriod,
  type BillableMilestone,
} from "@/lib/billing/milestones";
import { buildUnbilledQueue } from "@/lib/billing/unbilled";

import { goldenInputs, IDS } from "./golden-unbilled";

const OCTOBER = { from: "2026-10-01", to: "2026-10-31" };
const ISSUE = "2026-10-31";
const R1 = "00000000-0000-4000-8000-000000000a01";
const R2 = "00000000-0000-4000-8000-000000000a02";

function milestone(over: Partial<BillableMilestone> = {}): BillableMilestone {
  return {
    reviewId: R1,
    milestoneId: "00000000-0000-4000-8000-000000000b01",
    projectId: "00000000-0000-4000-8000-000000000c01",
    phaseId: "00000000-0000-4000-8000-000000000d01",
    approvedOn: "2026-10-20",
    route: "manager",
    billDate: "2026-10-20",
    contractId: IDS.cContract,
    siteId: IDS.cSite,
    amountKobo: 150_000_001n,
    description: "Milestone: Phase 1 strip-out, Warehouse fit-out",
    serviceType: "services",
    whtRateBps: 250,
    waitingReason: null,
    ...over,
  };
}

function draftInputs(over: Partial<DraftInputs> = {}): DraftInputs {
  const golden = goldenInputs();
  return {
    ...golden,
    vat: { ...golden.vat, registered: true, registeredFrom: "2026-01-01" },
    vatRateFound: true,
    vatReference: null,
    posting: {
      hasTin: true,
      supplierName: "Adebayo Facility Services Ltd",
      billingContacts: 1,
      opsContacts: 0,
      termsDays: 30,
      bankKnown: true,
      bankName: "GTBank",
      bankLast4: "4410",
      latestIssueDate: null,
      nextNumber: 412,
    },
    ...over,
  };
}

const sha = (canonical: unknown) =>
  createHash("sha256").update(draftCanonicalText(canonical)).digest("hex");

describe("milestone lines", () => {
  it("are one VAT-able line at the amount entered, WHT half up on the amount before VAT", () => {
    const line = milestoneLine(milestone());
    expect(line).toMatchObject({
      description: "Milestone: Phase 1 strip-out, Warehouse fit-out",
      unit: "milestone",
      quantity: "1",
      unitRateKobo: 150_000_001n,
      amountKobo: 150_000_001n,
      vatable: true,
      serviceType: "services",
      whtRateBps: 250,
      // 2.5% of ₦1,500,000.01 = 3,750,000.025 kobo, half up.
      expectedWhtKobo: 3_750_000n,
    });
    expect(line.sourceSummary).toBe("Phase signed off, approved 20 Oct 2026");
    expect(milestoneLine(milestone({ route: "client_link" })).sourceSummary).toBe(
      "Phase signed off, accepted by the client 20 Oct 2026",
    );
    expect(
      milestoneLine(milestone({ route: "client_link", linkMadeByName: "Tunde Ops" })).sourceSummary,
    ).toBe(
      "Phase signed off, accepted by the client through a link made by Tunde Ops, 20 Oct 2026",
    );
    // Exactly half a kobo rounds up.
    expect(milestoneLine(milestone({ amountKobo: 20n, whtRateBps: 250 })).expectedWhtKobo).toBe(1n);
    expect(milestoneLine(milestone({ whtRateBps: 0 })).expectedWhtKobo).toBe(0n);
    expect(() => milestoneLine(milestone({ amountKobo: 0n }))).toThrow(RangeError);
    expect(() => milestoneLine(milestone({ whtRateBps: 2001 }))).toThrow(RangeError);
  });

  it("go in the period holding their bill date, in approval order, never while waiting", () => {
    const list = [
      milestone({ reviewId: R2, approvedOn: "2026-10-25", billDate: "2026-10-25" }),
      milestone(),
      milestone({
        reviewId: "00000000-0000-4000-8000-000000000a03",
        billDate: "2026-11-02",
        approvedOn: "2026-11-02",
      }),
      milestone({
        reviewId: "00000000-0000-4000-8000-000000000a04",
        billDate: null,
        waitingReason: "contract_not_live",
      }),
      milestone({ reviewId: "00000000-0000-4000-8000-000000000a05", contractId: IDS.mContract }),
    ];
    expect(milestonesInPeriod(list, IDS.cContract, OCTOBER).map(milestoneKey)).toEqual([
      `project_milestone:${R1}`,
      `project_milestone:${R2}`,
    ]);
    expect(milestoneLinesFor(list, IDS.cContract, OCTOBER)).toHaveLength(2);
  });

  it("join the queue's draft for the period; waiting ones are listed apart", () => {
    const base = goldenInputs();
    const plain = buildUnbilledQueue(base, { upTo: "2026-10-31", billToToday: false });
    const withMilestones = buildUnbilledQueue(
      {
        ...base,
        milestones: [
          milestone(),
          milestone({ reviewId: R2, billDate: null, waitingReason: "contract_not_live" }),
        ],
      },
      { upTo: "2026-10-31", billToToday: false },
    );
    expect(withMilestones.subtotalKobo - plain.subtotalKobo).toBe(150_000_001n);
    expect(withMilestones.waitingMilestones.map((m) => m.reviewId)).toEqual([R2]);
    expect(plain.waitingMilestones).toEqual([]);
  });
});

describe("drafts with milestones", () => {
  const args = { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE };

  it("keep the hash of a draft with none", () => {
    const before = computeDraft(draftInputs(), args);
    const empty = computeDraft(draftInputs({ milestones: [] }), args);
    expect(sha(empty.canonical)).toBe(sha(before.canonical));
  });

  it("add the milestone line after the work, in the totals, the hash and the payload", () => {
    const inputs = draftInputs({ milestones: [milestone()] });
    const d = computeDraft(inputs, args);
    expect(d.lines.map((l) => [l.kind, l.amountKobo])).toEqual([
      ["work", 27_500_000n],
      ["work", 30_000_000n],
      ["overtime", 2_250_000n],
      ["milestone", 150_000_001n],
    ]);
    expect(d.totals.subtotalKobo).toBe(59_750_000n + 150_000_001n);
    // VAT once on the VAT-able lines, half up: 7.5% of ₦2,097,500.01.
    expect(d.totals.vatKobo).toBe(15_731_250n);
    expect(d.totals.expectedWhtKobo).toBe(1_195_000n + 3_750_000n);

    const before = computeDraft(draftInputs(), args);
    expect(sha(d.canonical)).not.toBe(sha(before.canonical));
    const changed = computeDraft(
      draftInputs({ milestones: [milestone({ amountKobo: 150_000_002n })] }),
      args,
    );
    expect(sha(changed.canonical)).not.toBe(sha(d.canonical));

    const payload = draftPayload(d, inputs, "a".repeat(64), null);
    expect(payload.lines[3]).toMatchObject({
      kind: "milestone",
      unit: "milestone",
      amount_kobo: "150000001",
      expected_wht_kobo: "3750000",
    });
    expect(payload.lines[3]!.sources).toEqual([{ kind: "project_milestone", phase_review_id: R1 }]);
  });
});

describe("8.7 review: unusual WHT and returned milestones", () => {
  const args = { contractId: IDS.cContract, period: OCTOBER, issueDate: ISSUE };

  it("warns (never blocks) on a milestone whose WHT isn't its service type's usual rate", () => {
    const warned = computeDraft(
      draftInputs({ milestones: [milestone({ whtRateBps: 1000 })] }),
      args,
    );
    const unusual = warned.warnings.filter((w) => w.code === "milestone_wht_unusual");
    expect(unusual).toEqual([
      {
        code: "milestone_wht_unusual",
        blocksPosting: false,
        message:
          "Line 4 is a milestone with WHT at 10%, not the usual 2% for services. Check the tax with your accountant before posting.",
      },
    ]);
    const usual = computeDraft(draftInputs({ milestones: [milestone({ whtRateBps: 200 })] }), args);
    expect(usual.warnings.some((w) => w.code === "milestone_wht_unusual")).toBe(false);
  });

  it("lists returned milestones apart on Unbilled, still billable", () => {
    const queue = buildUnbilledQueue(
      {
        ...goldenInputs(),
        milestones: [milestone({ returned: true }), milestone({ reviewId: R2 })],
      },
      { upTo: "2026-10-31", billToToday: false },
    );
    expect(queue.returnedMilestones.map((m) => m.reviewId)).toEqual([R1]);
  });
});

describe("credit notes on a milestone line", () => {
  const invoice: CreditableInvoice = {
    vatTreatment: "standard",
    vatRateBps: 750,
    vatKobo: 11_250_000n,
    expectedWhtKobo: 3_000_000n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    creditedVatKobo: 0n,
    creditedWhtKobo: 0n,
    lines: [
      {
        id: "ms",
        position: 1,
        kind: "milestone",
        description: "Milestone: Phase 1",
        amountKobo: 150_000_000n,
        expectedWhtKobo: 3_000_000n,
        whtRateBps: 200,
        vatable: true,
        creditedKobo: 0n,
        creditedWhtKobo: 0n,
      },
    ],
  };

  it("return it to the queue when credited in full, whatever was ticked", () => {
    const full = composeCreditNote(invoice, [{ lineId: "ms", billAgain: false }]);
    expect(full.lines[0]).toMatchObject({ billAgain: true, clearsLine: true });
  });

  it("keep it billed on a part credit", () => {
    const part = composeCreditNote(invoice, [
      { lineId: "ms", amountKobo: 10_000_000n, billAgain: false },
    ]);
    expect(part.lines[0]).toMatchObject({ billAgain: false, clearsLine: false });
  });
});
