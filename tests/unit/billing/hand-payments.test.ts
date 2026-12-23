import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  bankFigures,
  byHandNote,
  byHandText,
  lookText,
  near,
  NO_HAND,
  sameMoney,
  type HandEntry,
} from "@/lib/billing/hand-payments";
import { moneyInCards, moneyInFigures } from "@/lib/billing/money-in-dashboard";
import { receiptMethod } from "@/lib/billing/receipt-document";

const entry = (over: Partial<HandEntry> = {}): HandEntry => ({
  id: "a",
  clientId: "c1",
  method: "transfer",
  amountKobo: 51_250_000n,
  paidOn: "2026-12-03",
  ...over,
});
const credit = (amountKobo: bigint, valueDate = "2026-12-04") => ({
  id: "l",
  amountKobo,
  valueDate,
});

describe("sameMoney", () => {
  it("finds one entry of the amount, the nearest in its usual days first", () => {
    const far = entry({ id: "far", paidOn: "2026-10-20" });
    const close = entry({ id: "close", paidOn: "2026-12-01" });
    expect(sameMoney(credit(51_250_000n), [far, close])?.map((e) => e.id)).toEqual(["close"]);
    expect(sameMoney(credit(51_249_999n), [far, close])).toBeNull();
  });

  it("adds up a few entries of one client only, to the kobo", () => {
    const list = [
      entry({ id: "a", amountKobo: 100n }),
      entry({ id: "b", amountKobo: 250n, method: "cash" }),
      entry({ id: "c", amountKobo: 250n, clientId: "c2" }),
      entry({ id: "d", amountKobo: 7n }),
    ];
    expect(
      sameMoney(credit(350n), list)
        ?.map((e) => e.id)
        .sort(),
    ).toEqual(["a", "b"]);
    expect(
      sameMoney(credit(357n), list)
        ?.map((e) => e.id)
        .sort(),
    ).toEqual(["a", "b", "d"]);
    expect(sameMoney(credit(500n), list)).toBeNull();
  });

  it("leaves out a credit too early; money of the same amount has no end", () => {
    expect(sameMoney(credit(51_250_000n, "2026-10-03"), [entry()])).toBeNull();
    expect(sameMoney(credit(51_250_000n, "2026-10-04"), [entry()])).not.toBeNull();
    const cash = entry({ method: "cash" });
    expect(sameMoney(credit(51_250_000n, "2027-06-01"), [cash])).not.toBeNull();
    // Cash of another amount is asked about for 45 days; a transfer or cheque with no end.
    expect(near(cash, "2027-01-17")).toBe(true);
    expect(near(cash, "2027-01-18")).toBe(false);
    expect(near(entry(), "2027-06-01")).toBe(true);
    expect(sameMoney(credit(51_250_000n, "2027-06-01"), [entry()])).not.toBeNull();
  });
});

describe("bankFigures", () => {
  const row = (invoiceId: string, amountKobo: bigint, whtKobo = 0n) => ({
    invoiceId,
    amountKobo,
    whtKobo,
    vatWithheldKobo: 0n,
  });
  it("puts a smaller amount on the entry's invoice, with its WHT", () => {
    expect(bankFigures(50_000_000n, [row("i", 51_250_000n, 2_500_000n)], new Map())).toEqual({
      allocations: [row("i", 50_000_000n, 2_500_000n)],
      creditKeptKobo: 0n,
    });
  });
  it("lets the last invoice take what it still owes, and keeps the rest as credit", () => {
    expect(bankFigures(1_000n, [row("i", 300n), row("j", 400n)], new Map([["j", 100n]]))).toEqual({
      allocations: [row("i", 300n), row("j", 500n)],
      creditKeptKobo: 200n,
    });
  });
  it("adds two entries on one invoice together", () => {
    expect(bankFigures(500n, [row("i", 300n), row("i", 400n)], new Map())).toEqual({
      allocations: [row("i", 500n)],
      creditKeptKobo: 0n,
    });
  });
});

describe("the words", () => {
  const by = (transferKobo: bigint, cashKobo = 0n) => ({ transferKobo, cashKobo });
  it("reads as the owner asked", () => {
    expect(byHandText({ status: "paid" }, by(100n), 100n)).toBe(
      "Paid, entered by hand, not yet seen on a statement",
    );
    expect(byHandText({ status: "paid" }, by(0n, 100n), 100n)).toBe(
      "Paid in cash, entered by hand",
    );
    expect(byHandText({ status: "part_paid" }, by(20_000_000n), 20_000_000n)).toBe(
      "Part paid, with ₦200,000.00 entered by hand, not yet seen on a statement",
    );
    expect(byHandText({ status: "paid" }, by(100n, 200n), 300n)).toBe(
      "Paid, with ₦1.00 entered by hand, not yet seen on a statement and ₦2.00 in cash, entered by hand",
    );
    expect(byHandText({ status: "paid" }, NO_HAND, 300n)).toBeNull();
    expect(byHandNote(NO_HAND)).toBeNull();
    expect(lookText("again", entry())).toBe("Entered again after being reversed.");
    expect(lookText("days", entry())).toBe("No bank statement has shown it after 7 days.");
  });
  it("says how the money came on a receipt", () => {
    expect(receiptMethod("GTBank", "4410")).toMatch(/^Bank transfer to GTBank/);
    expect(receiptMethod("GTBank", "4410", "cheque")).toMatch(/^Cheque paid into GTBank/);
    expect(receiptMethod(null, null, "cash")).toBe("Cash");
  });
});

describe("the dashboard", () => {
  const figures = (byHand?: { transferKobo: bigint; cashKobo: bigint }) =>
    moneyInFigures({
      balances: [
        {
          invoiceId: "i",
          clientId: "c",
          issueDate: "2026-12-01",
          dueDate: "2026-12-31",
          outstandingKobo: 0n,
          ...(byHand ? { byHand } : {}),
        },
      ],
      received: { hidden: null, months: [{ month: "2026-12-01", kobo: 700n, payments: 1 }] },
      toBill: { hidden: "role" },
      clientId: null,
      clientName: null,
      month: null,
      thisMonth: "2026-12-01",
      today: "2026-12-23",
    });
  it("shows a card of its own only when there is some, and never adds it to Received", () => {
    expect(moneyInCards(figures()).map((c) => c.id)).not.toContain("by-hand");
    const cards = moneyInCards(figures({ transferKobo: 20_000_000n, cashKobo: 5_000_000n }));
    expect(cards.find((c) => c.id === "received")!.value).toBe("₦7.00");
    expect(cards.find((c) => c.id === "by-hand")).toMatchObject({
      value: "₦250,000.00",
      note: "Not on a bank statement yet, not in Received · ₦50,000.00 of it cash · invoices of every month",
    });
  });
});

/**
 * Every reader of payments says whether it counts money entered by hand: they read `payment_facts`,
 * never the bare table, where an entry nobody has seen looks like money in.
 */
it("no code reads the payments table directly", () => {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((n) => {
      const p = path.join(dir, n);
      return statSync(p).isDirectory() ? walk(p) : /\.tsx?$/.test(n) ? [p] : [];
    });
  const wrong = walk("src").filter((f) =>
    /\.from\(\s*["']payments["']/.test(readFileSync(f, "utf8")),
  );
  expect(wrong).toEqual([]);
});
