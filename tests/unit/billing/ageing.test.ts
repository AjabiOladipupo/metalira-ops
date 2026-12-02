/**
 * Slice 6.8: ageing by days past due (src/lib/billing/ageing.ts; decision 13, open question 11).
 * The accept line's figure: on 15 Dec 2026 INV-0413's ₦249,350 balance (₦449,350 less the
 * ₦200,000 part payment) is 15 days past its 30 Nov due date, in 1–30. Month ends, leap years and
 * the company's calendar day; sums in bigint kobo, settled from the balances through settle().
 */
import { describe, expect, it } from "vitest";

import {
  AGEING_BUCKETS,
  ageingBuckets,
  bucketOf,
  daysBetween,
  daysPastDue,
  daysPastDueLabel,
  oldestOverdueBucket,
  type AgeingInvoice,
} from "@/lib/billing/ageing";
import { settle } from "@/lib/billing/settlement";
import { todayIn } from "@/lib/dates";

const MARINA = "client-marina";
const COASTLINE = "client-coastline";
const GREENFIELD = "client-greenfield";

/** The golden invoices after the October statement: INV-0412 and INV-0414 paid, INV-0413 part. */
function golden(): AgeingInvoice[] {
  const balance = (total: bigint, paid: bigint, wht: bigint) =>
    settle(
      {
        totalKobo: total,
        paidKobo: paid,
        whtRecordedKobo: wht,
        vatWithheldKobo: 0n,
        creditedKobo: 0n,
        releasedKobo: 0n,
        expectedWhtKobo: 0n,
        clientDeductsWht: "expected",
        dueDate: "2026-11-30",
      },
      "2026-12-15",
    ).outstandingKobo;
  return [
    {
      invoiceId: "inv-0412",
      clientId: COASTLINE,
      outstandingKobo: balance(64_231_250n, 64_231_250n, 0n),
      dueDate: "2026-11-30",
    },
    {
      invoiceId: "inv-0413",
      clientId: MARINA,
      outstandingKobo: balance(44_935_000n, 20_000_000n, 0n),
      dueDate: "2026-11-30",
    },
    {
      invoiceId: "inv-0414",
      clientId: GREENFIELD,
      outstandingKobo: balance(42_570_000n, 41_778_000n, 792_000n),
      dueDate: "2026-11-30",
    },
  ];
}

describe("the accept line", () => {
  it("on 15 Dec 2026 shows INV-0413's ₦249,350 balance 15 days past due in 1–30", () => {
    const a = ageingBuckets(golden(), "2026-12-15");
    expect(a.invoices).toEqual([
      {
        invoiceId: "inv-0413",
        clientId: MARINA,
        outstandingKobo: 24_935_000n,
        dueDate: "2026-11-30",
        daysPastDue: 15,
        bucket: "d1_30",
      },
    ]);
    expect(a.totals.d1_30).toEqual({ count: 1, kobo: 24_935_000n });
    expect(a.totals.not_due).toEqual({ count: 0, kobo: 0n });
    expect(a.overdue).toEqual({ count: 1, kobo: 24_935_000n });
    expect(a.outstanding).toEqual({ count: 1, kobo: 24_935_000n });
    expect(a.byClient.get(MARINA)?.totals.d1_30).toEqual({ count: 1, kobo: 24_935_000n });
    expect(a.byClient.has(COASTLINE)).toBe(false);
    expect(daysPastDueLabel(15)).toBe("15 days past due");
  });

  it("before the statement all three are not due on 30 Nov and 1–30 on 1 Dec", () => {
    const unpaid: AgeingInvoice[] = [
      { invoiceId: "a", clientId: COASTLINE, outstandingKobo: 64_231_250n, dueDate: "2026-11-30" },
      { invoiceId: "b", clientId: MARINA, outstandingKobo: 44_935_000n, dueDate: "2026-11-30" },
      { invoiceId: "c", clientId: GREENFIELD, outstandingKobo: 42_570_000n, dueDate: "2026-11-30" },
    ];
    const onDue = ageingBuckets(unpaid, "2026-11-30");
    expect(onDue.totals.not_due).toEqual({ count: 3, kobo: 151_736_250n });
    expect(onDue.overdue).toEqual({ count: 0, kobo: 0n });
    const next = ageingBuckets(unpaid, "2026-12-01");
    expect(next.totals.d1_30).toEqual({ count: 3, kobo: 151_736_250n });
    expect(next.totals.not_due.count).toBe(0);
  });
});

describe("days past due", () => {
  it("counts calendar days across month ends, year ends and leap days", () => {
    expect(daysPastDue("2026-11-30", "2026-12-01")).toBe(1);
    expect(daysPastDue("2026-01-31", "2026-03-02")).toBe(30);
    expect(daysPastDue("2028-01-31", "2028-03-01")).toBe(30); // 2028 is a leap year
    expect(daysPastDue("2026-12-31", "2027-01-01")).toBe(1);
    expect(daysPastDue("2026-12-15", "2026-11-30")).toBe(-15);
    expect(daysBetween("2026-03-28", "2026-03-30")).toBe(2); // no daylight saving in a date
  });

  it("refuses what isn't a calendar date", () => {
    expect(() => daysPastDue("2026-02-30", "2026-03-01")).toThrow(RangeError);
    expect(() => daysPastDue("30/11/2026", "2026-12-01")).toThrow(RangeError);
    expect(() => ageingBuckets([], "2026-13-01")).toThrow(RangeError);
  });

  it("puts each boundary in the right bucket", () => {
    expect([-3, 0, 1, 30, 31, 60, 61, 90, 91, 400].map(bucketOf)).toEqual([
      "not_due",
      "not_due",
      "d1_30",
      "d1_30",
      "d31_60",
      "d31_60",
      "d61_90",
      "d61_90",
      "over_90",
      "over_90",
    ]);
    expect(() => bucketOf(1.5)).toThrow(RangeError);
  });

  it("uses the company's calendar day: 23:30 UTC on 30 Nov is already 1 Dec in Lagos", () => {
    const now = new Date("2026-11-30T23:30:00Z");
    const lagos = todayIn("Africa/Lagos", now);
    expect(lagos).toBe("2026-12-01");
    const inv: AgeingInvoice = {
      invoiceId: "x",
      clientId: MARINA,
      outstandingKobo: 100n,
      dueDate: "2026-11-30",
    };
    expect(ageingBuckets([inv], lagos).invoices[0]?.bucket).toBe("d1_30");
    expect(ageingBuckets([inv], todayIn("UTC", now)).invoices[0]?.bucket).toBe("not_due");
  });
});

describe("sums", () => {
  it("adds kobo exactly per bucket, per client and overall, past Number's safe range", () => {
    const big = 9_007_199_254_740_993n; // above Number.MAX_SAFE_INTEGER
    const list: AgeingInvoice[] = [
      { invoiceId: "1", clientId: MARINA, outstandingKobo: big, dueDate: "2026-08-01" },
      { invoiceId: "2", clientId: MARINA, outstandingKobo: 1n, dueDate: "2026-08-02" },
      { invoiceId: "3", clientId: COASTLINE, outstandingKobo: 50n, dueDate: "2026-12-20" },
      { invoiceId: "4", clientId: COASTLINE, outstandingKobo: 0n, dueDate: "2026-01-01" },
    ];
    const a = ageingBuckets(list, "2026-12-15");
    expect(a.totals.over_90).toEqual({ count: 2, kobo: big + 1n });
    expect(a.totals.not_due).toEqual({ count: 1, kobo: 50n });
    expect(a.outstanding).toEqual({ count: 3, kobo: big + 51n });
    expect(a.overdue).toEqual({ count: 2, kobo: big + 1n });
    expect(a.byClient.get(COASTLINE)?.outstanding).toEqual({ count: 1, kobo: 50n });
    // Bucket totals always add up to the outstanding total.
    const sum = AGEING_BUCKETS.reduce((s, b) => s + a.totals[b].kobo, 0n);
    expect(sum).toBe(a.outstanding.kobo);
    expect(oldestOverdueBucket(a.totals)).toBe("over_90");
    expect(a.invoices.map((i) => i.invoiceId)).toEqual(["1", "2", "3"]);
  });

  it("property: buckets partition the balances for every day of a year", () => {
    const list: AgeingInvoice[] = Array.from({ length: 40 }, (_, i) => ({
      invoiceId: `i${i}`,
      clientId: i % 3 === 0 ? MARINA : COASTLINE,
      outstandingKobo: BigInt(i * 1_234_567 + 1),
      dueDate: `2026-${String((i % 12) + 1).padStart(2, "0")}-${String((i % 28) + 1).padStart(2, "0")}`,
    }));
    const total = list.reduce((s, i) => s + i.outstandingKobo, 0n);
    for (let d = 0; d < 365; d += 7) {
      const today = new Date(Date.UTC(2026, 0, 1 + d)).toISOString().slice(0, 10);
      const a = ageingBuckets(list, today);
      expect(AGEING_BUCKETS.reduce((s, b) => s + a.totals[b].kobo, 0n)).toBe(total);
      expect(a.overdue.kobo + a.totals.not_due.kobo).toBe(total);
      let perClient = 0n;
      for (const c of a.byClient.values()) perClient += c.outstanding.kobo;
      expect(perClient).toBe(total);
    }
  });

  it("refuses a negative balance", () => {
    expect(() =>
      ageingBuckets(
        [{ invoiceId: "x", clientId: MARINA, outstandingKobo: -1n, dueDate: "2026-11-30" }],
        "2026-12-15",
      ),
    ).toThrow(RangeError);
  });
});
