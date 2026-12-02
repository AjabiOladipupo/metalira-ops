/**
 * Slice 6.9: the payout matching rule (docs/PHASE_6.md decision 26), pure. The SQL twin
 * (`private.payout_exact_target`) is checked against the database in tests/rls/payout-matches.test.ts.
 * - The October statement's ₦745,250 salary debit (fixtures/statements) is an exact match for the
 *   golden October bank file made two days before; the ₦1,500 SMS charge matches nothing.
 * - A batch total counts within 10 days after the file was made, never before it or after.
 * - Two files with the same total are never exact; nor two debits of one import on one file.
 * - A worker's item is exact by staff ID (with or without its dash) or the file's reference, never
 *   when two items share the amount and the narration names neither, and never as part of a longer
 *   ID. A left-out payslip is only ever suggested.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import {
  PAYOUT_WINDOW_DAYS,
  fileReferenceIn,
  inPayoutWindow,
  narrationKey,
  proposePayoutMatches,
  scorePayoutDebit,
  staffIdIn,
  type PayoutCandidate,
  type PayoutDebit,
} from "@/lib/billing/payout-matching";

const expected = JSON.parse(
  readFileSync(
    path.join(process.cwd(), "fixtures", "statements", "generic-october-2026.expected.json"),
    "utf8",
  ),
) as {
  lines: {
    direction: string;
    value_date: string;
    narration: string;
    amount_kobo: string;
    expected_payout: { level: string; total_kobo: string } | null;
  }[];
};

const goldenNet = BigInt(golden.totals.net) * 100n;

const batch = (over: Partial<PayoutCandidate> = {}): PayoutCandidate => ({
  basis: "batch_total",
  targetId: "batch-oct",
  fileId: "batch-oct",
  runId: "run-oct",
  amountKobo: goldenNet,
  madeOn: "2026-10-21",
  periodEnd: "2026-10-19",
  offCycle: false,
  staffId: null,
  workerName: null,
  itemCount: 6,
  ...over,
});

const item = (over: Partial<PayoutCandidate> = {}): PayoutCandidate => ({
  basis: "item",
  targetId: "item-1",
  fileId: "batch-oct",
  runId: "run-oct",
  amountKobo: 10_474_000n,
  madeOn: "2026-10-21",
  periodEnd: "2026-10-19",
  offCycle: false,
  staffId: "MLS-0001",
  workerName: "Musa Ibrahim",
  itemCount: 1,
  ...over,
});

const debit = (over: Partial<PayoutDebit> = {}): PayoutDebit => ({
  id: "line-1",
  valueDate: "2026-10-23",
  amountKobo: goldenNet,
  narration: "BULK TRF SALARY OCT 2026 AFS",
  ...over,
});

describe("the October statement", () => {
  const debits = expected.lines
    .filter((l) => l.direction === "debit")
    .map((l, i) => ({
      line: l,
      debit: {
        id: `line-${i}`,
        valueDate: l.value_date,
        amountKobo: BigInt(l.amount_kobo),
        narration: l.narration,
      },
    }));

  it("matches the ₦745,250 salary debit to the October bank file without a person", () => {
    expect(goldenNet).toBe(74_525_000n);
    const salary = debits.find((d) => d.line.expected_payout !== null)!;
    expect(salary.line.expected_payout).toMatchObject({ level: "exact", total_kobo: "74525000" });
    const p = scorePayoutDebit(salary.debit, [batch()]);
    expect(p.level).toBe("exact");
    if (p.level === "exact") {
      expect(p.target.targetId).toBe("batch-oct");
      expect(p.reason).toContain("2 days after the file was made");
    }
  });

  it("leaves the SMS charge unmatched", () => {
    const charge = debits.find((d) => d.line.expected_payout === null)!;
    expect(scorePayoutDebit(charge.debit, [batch()]).level).toBe("none");
  });

  it("matches the whole import the same way", () => {
    const proposals = proposePayoutMatches(
      debits.map((d) => d.debit),
      [batch()],
    );
    expect([...proposals.values()].map((p) => p.level).sort()).toEqual(["exact", "none"]);
  });
});

describe("the window", () => {
  it("is the day the file was made to 10 days after", () => {
    expect(PAYOUT_WINDOW_DAYS).toBe(10);
    expect(inPayoutWindow("2026-10-21", "2026-10-21")).toBe(true);
    expect(inPayoutWindow("2026-10-31", "2026-10-21")).toBe(true);
    expect(inPayoutWindow("2026-11-01", "2026-10-21")).toBe(false);
    expect(inPayoutWindow("2026-10-20", "2026-10-21")).toBe(false);
    // Across a month and a year end.
    expect(inPayoutWindow("2027-01-04", "2026-12-25")).toBe(true);
    expect(inPayoutWindow("2027-01-05", "2026-12-25")).toBe(false);
    expect(inPayoutWindow("2026-12-24", "2026-12-25")).toBe(false);
  });

  it("suggests a file total outside it", () => {
    const late = scorePayoutDebit(debit({ valueDate: "2026-11-05" }), [batch()]);
    expect(late.level).toBe("suggested");
    expect(late.reason).toContain("15 days after the file was made");
    const early = scorePayoutDebit(debit({ valueDate: "2026-10-20" }), [batch()]);
    expect(early.level).toBe("suggested");
    expect(early.reason).toContain("1 day before the file was made");
  });
});

describe("ambiguity is never automatic", () => {
  it("suggests a debit equal to two bank files, listing both", () => {
    const two = [batch(), batch({ targetId: "batch-x", fileId: "batch-x", runId: "run-x" })];
    const p = scorePayoutDebit(debit(), two);
    expect(p.level).toBe("suggested");
    if (p.level === "suggested")
      expect(p.candidates.map((c) => c.targetId)).toEqual(["batch-oct", "batch-x"]);
  });

  it("suggests a bank file and a supplementary file with the same total", () => {
    const p = scorePayoutDebit(debit(), [
      batch(),
      batch({ basis: "supplement_total", targetId: "sup", fileId: "sup", itemCount: 1 }),
    ]);
    expect(p.level).toBe("suggested");
  });

  it("matches a one-worker file by its total even though its item has the same amount", () => {
    const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n }), [
      batch({ amountKobo: 10_474_000n, itemCount: 1 }),
      item(),
    ]);
    expect(p.level).toBe("exact");
    if (p.level === "exact") expect(p.target.basis).toBe("batch_total");
  });

  it("suggests a file total when another file's worker has the same amount", () => {
    const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n }), [
      batch({ amountKobo: 10_474_000n, itemCount: 1 }),
      item({ fileId: "batch-y", targetId: "item-y" }),
    ]);
    expect(p.level).toBe("suggested");
  });

  it("suggests a file total when a left-out payslip has the same amount", () => {
    const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n }), [
      batch({ amountKobo: 10_474_000n, itemCount: 1 }),
      item({ basis: "outside_file", targetId: "left" }),
    ]);
    expect(p.level).toBe("suggested");
  });

  it("demotes two debits of one import that would pay the same file", () => {
    const proposals = proposePayoutMatches(
      [debit({ id: "a" }), debit({ id: "b", valueDate: "2026-10-24" })],
      [batch()],
    );
    expect(proposals.get("a")!.level).toBe("suggested");
    expect(proposals.get("b")!.level).toBe("suggested");
  });

  it("demotes a worker's debit and the file total of the same file", () => {
    const proposals = proposePayoutMatches(
      [
        debit({ id: "a" }),
        debit({ id: "b", amountKobo: 10_474_000n, narration: "SALARY OCT 2026 MLS-0001" }),
      ],
      [batch(), item({ amountKobo: 10_474_000n })],
    );
    // The item and the batch total share the file: both wait for a person.
    expect(proposals.get("a")!.level).toBe("suggested");
    expect(proposals.get("b")!.level).toBe("suggested");
  });
});

describe("a worker's item", () => {
  const twins = [
    item(),
    item({ targetId: "item-2", staffId: "MLS-0002", workerName: "Ibrahim Sani" }),
  ];

  it("is exact by staff ID, with or without the dash", () => {
    for (const narration of ["SALARY OCT 2026 MLS-0001", "TRF MLS0001 OCT", "mls 0001/salary"]) {
      const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n, narration }), twins);
      expect(p.level, narration).toBe("exact");
      if (p.level === "exact") expect(p.target.targetId).toBe("item-1");
    }
  });

  it("never matches a staff ID inside a longer one", () => {
    expect(staffIdIn("SALARY MLS-00012", "MLS-0001")).toBe(false);
    expect(staffIdIn("SALARY XMLS-0001", "MLS-0001")).toBe(false);
    expect(staffIdIn("SALARY MLS-0001", "MLS-0001")).toBe(true);
  });

  it("is suggested when two items share the amount and the narration names neither", () => {
    const p = scorePayoutDebit(
      debit({ amountKobo: 10_474_000n, narration: "SALARY OCT 2026" }),
      twins,
    );
    expect(p.level).toBe("suggested");
  });

  it("is exact by the file's reference when only one item has the amount", () => {
    const p = scorePayoutDebit(
      debit({ amountKobo: 10_474_000n, narration: "TRF SALARY OCTOBER 2026" }),
      [item()],
    );
    expect(p.level).toBe("exact");
  });

  it("is suggested with no staff ID or reference", () => {
    const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n, narration: "TRANSFER" }), [item()]);
    expect(p.level).toBe("suggested");
  });

  it("is suggested outside the window", () => {
    const p = scorePayoutDebit(
      debit({ amountKobo: 10_474_000n, narration: "MLS-0001", valueDate: "2026-12-01" }),
      [item()],
    );
    expect(p.level).toBe("suggested");
  });

  it("only ever suggests a left-out payslip, even named by its staff ID", () => {
    const p = scorePayoutDebit(debit({ amountKobo: 10_474_000n, narration: "MLS-0001" }), [
      item({ basis: "outside_file" }),
    ]);
    expect(p.level).toBe("suggested");
    expect(p.reason).toContain("paid outside the file");
  });
});

describe("narrations", () => {
  it("fold case, spaces, slashes and dashes as the database does", () => {
    expect(narrationKey("  trf/Salary--Oct\t2026 ")).toBe("TRF SALARY OCT 2026");
  });

  it("find the file's reference by short or long month, and off-cycle files apart", () => {
    expect(fileReferenceIn("BULK TRF SALARY OCT 2026 AFS", "2026-10-19", false)).toBe(true);
    expect(fileReferenceIn("SALARY-OCTOBER-2026", "2026-10-19", false)).toBe(true);
    expect(fileReferenceIn("SALARY OCT 2026", "2026-10-19", true)).toBe(false);
    expect(fileReferenceIn("OFF-CYCLE OCT 2026", "2026-10-19", true)).toBe(true);
    expect(fileReferenceIn("SALARY OCT 20261", "2026-10-19", false)).toBe(false);
  });

  it("never come back in a reason", () => {
    const secret = "SALARY OCT 2026 ADA OBI 0123456789";
    for (const c of [[batch()], [item({ amountKobo: goldenNet })], []]) {
      const p = scorePayoutDebit(debit({ narration: secret }), c);
      expect(p.reason).not.toContain("0123456789");
      expect(p.reason).not.toContain("ADA OBI");
    }
  });
});
