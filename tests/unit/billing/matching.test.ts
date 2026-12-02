/**
 * Slice 6.5: matching credits to invoices (src/lib/billing/matching.ts) against the October
 * statement fixture's expected file (fixtures/statements/generic-october-2026.expected.json) and
 * the golden invoices INV-0412 (Coastline, ₦642,312.50), INV-0413 (Marina, ₦449,350) and INV-0414
 * (Greenfield, ₦425,700; WHT 2% ₦7,920), plus the rules that keep auto-confirmation safe.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  expectedReceipts,
  proposeCredits,
  scoreCredit,
  type MatchClient,
  type OpenInvoice,
} from "@/lib/billing/matching";

const FIXTURE = path.join(process.cwd(), "fixtures/statements/generic-october-2026.expected.json");

interface ExpectedLine {
  row: number;
  narration: string;
  direction: "credit" | "debit";
  amount_kobo: string;
  expected_match: { level: string; invoice: string | null; wht_kobo?: string } | null;
}

const expected = JSON.parse(readFileSync(FIXTURE, "utf8")) as { lines: ExpectedLine[] };

function invoice(
  over: Partial<OpenInvoice> & Pick<OpenInvoice, "id" | "numberValue">,
): OpenInvoice {
  return {
    clientId: `client-${over.numberValue}`,
    clientName: "Client",
    totalKobo: 0n,
    outstandingKobo: 0n,
    expectedWhtKobo: 0n,
    expectedVatWithheldKobo: 0n,
    whtRecordedKobo: 0n,
    vatWithheldKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    ...over,
  };
}

const GOLDEN: OpenInvoice[] = [
  invoice({
    id: "inv-412",
    numberValue: 412,
    clientId: "coastline",
    clientName: "Coastline Logistics",
    totalKobo: 64_231_250n,
    outstandingKobo: 64_231_250n,
    expectedWhtKobo: 1_195_000n,
    expectedVatWithheldKobo: 4_481_250n,
  }),
  invoice({
    id: "inv-413",
    numberValue: 413,
    clientId: "marina",
    clientName: "Marina Towers",
    totalKobo: 44_935_000n,
    outstandingKobo: 44_935_000n,
    expectedWhtKobo: 836_000n,
  }),
  invoice({
    id: "inv-414",
    numberValue: 414,
    clientId: "greenfield",
    clientName: "Greenfield Estates",
    totalKobo: 42_570_000n,
    outstandingKobo: 42_570_000n,
    expectedWhtKobo: 792_000n,
  }),
];

const CLIENTS: MatchClient[] = [
  { id: "coastline", name: "Coastline Logistics", legalName: "Coastline Logistics Nigeria Ltd" },
  { id: "marina", name: "Marina Towers", legalName: "Marina Holdings Ltd" },
  { id: "greenfield", name: "Greenfield Estates", legalName: "Greenfield Estates Ltd" },
];

const ID_OF: Record<string, string> = {
  "INV-0412": "inv-412",
  "INV-0413": "inv-413",
  "INV-0414": "inv-414",
};

describe("the October statement fixture", () => {
  const credits = expected.lines
    .filter((l) => l.direction === "credit")
    .map((l) => ({
      id: `row-${l.row}`,
      amountKobo: BigInt(l.amount_kobo),
      narration: l.narration,
    }));
  const proposals = proposeCredits(credits, GOLDEN, CLIENTS);

  it.each(expected.lines.filter((l) => l.direction === "credit"))(
    "row $row ($narration) is $expected_match.level",
    (line) => {
      const p = proposals.get(`row-${line.row}`)!;
      expect(p.level).toBe(line.expected_match!.level);
      const inv = line.expected_match!.invoice;
      if (inv) expect(p.candidates.map((c) => c.invoiceId)).toEqual([ID_OF[inv]]);
      else expect(p.allocations).toBeNull();
    },
  );

  it("INV-0412 is exact: the whole amount, no WHT", () => {
    const p = proposals.get("row-9")!;
    expect(p.allocations).toEqual([
      { invoiceId: "inv-412", amountKobo: 64_231_250n, whtKobo: 0n, vatWithheldKobo: 0n },
    ]);
    expect(p.reason).toBe(
      "Exact match: ₦642,312.50 is the balance of INV-0412, the only invoice number in the narration.",
    );
  });

  it("INV-0414 is high: ₦417,780 with ₦7,920 WHT filled in, settling ₦425,700", () => {
    const p = proposals.get("row-10")!;
    expect(p.allocations).toEqual([
      { invoiceId: "inv-414", amountKobo: 41_778_000n, whtKobo: 792_000n, vatWithheldKobo: 0n },
    ]);
    expect(p.reason).toBe("Matches INV-0414 after ₦7,920.00 withholding tax.");
  });

  it("INV-0413 is a part payment leaving ₦249,350 outstanding", () => {
    const p = proposals.get("row-12")!;
    expect(p.reason).toBe("Part payment of INV-0413. ₦249,350.00 stays outstanding.");
    expect(p.allocations).toEqual([
      { invoiceId: "inv-413", amountKobo: 20_000_000n, whtKobo: 0n, vatWithheldKobo: 0n },
    ]);
  });

  it("the unknown payer and the POS settlements match nothing", () => {
    for (const row of [13, 14, 15]) {
      const p = proposals.get(`row-${row}`)!;
      expect(p.level).toBe("none");
      expect(p.candidates).toEqual([]);
      expect(p.clientId).toBeNull();
    }
  });
});

describe("rules that keep auto-confirmation safe", () => {
  it("never auto-confirms when two open invoices share the outstanding amount", () => {
    const twin = invoice({
      id: "inv-415",
      numberValue: 415,
      totalKobo: 64_231_250n,
      outstandingKobo: 64_231_250n,
    });
    const p = scoreCredit(
      { id: "l", amountKobo: 64_231_250n, narration: "TRF COASTLINE INV-0412" },
      [...GOLDEN, twin],
      CLIENTS,
    );
    expect(p.level).toBe("high");
    expect(p.reason).toContain("INV-0415 has the same balance");
  });

  it("never auto-confirms a narration naming two invoice numbers", () => {
    const p = scoreCredit(
      { id: "l", amountKobo: 64_231_250n, narration: "INV 0412/0413" },
      GOLDEN,
      CLIENTS,
    );
    expect(p.level).not.toBe("exact");
    const two = scoreCredit(
      { id: "l", amountKobo: 64_231_250n, narration: "INV-0412 INV-0499" },
      GOLDEN,
      CLIENTS,
    );
    expect(two.level).toBe("high");
    expect(two.reason).toContain("1 other invoice number with nothing outstanding");
    expect(two.reason).not.toContain("499");
  });

  it("demotes an exact match when another waiting credit names the same invoice", () => {
    const ps = proposeCredits(
      [
        { id: "a", amountKobo: 64_231_250n, narration: "COASTLINE INV-0412" },
        { id: "b", amountKobo: 1_000_000n, narration: "COASTLINE INV0412 BAL" },
      ],
      GOLDEN,
      CLIENTS,
    );
    expect(ps.get("a")!.level).toBe("high");
    expect(ps.get("a")!.reason).toContain("another payment waiting names it too");
  });

  it("an invoice already paid is not open: its number matches nothing", () => {
    const paid = GOLDEN.map((i) => (i.id === "inv-412" ? { ...i, outstandingKobo: 0n } : i));
    const p = scoreCredit(
      { id: "l", amountKobo: 64_231_250n, narration: "INV-0412" },
      paid,
      CLIENTS,
    );
    expect(p.level).toBe("none");
    expect(p.reason).toBe(
      "The narration names an invoice number with nothing outstanding. Allocate it or keep it as credit.",
    );
  });
});

describe("the other levels", () => {
  it("several invoices in one transfer whose balances add up are high", () => {
    const sameClient = GOLDEN.map((i) => ({ ...i, clientId: "coastline" }));
    const p = scoreCredit(
      { id: "l", amountKobo: 64_231_250n + 44_935_000n, narration: "INV 0412/0413" },
      sameClient,
      CLIENTS,
    );
    expect(p.level).toBe("high");
    expect(p.allocations?.map((a) => a.amountKobo)).toEqual([64_231_250n, 44_935_000n]);
    expect(p.reason).toBe("Pays INV-0412 and INV-0413 together.");
  });

  it("several numbers that don't add up wait for a person to split", () => {
    const sameClient = GOLDEN.map((i) => ({ ...i, clientId: "coastline" }));
    const p = scoreCredit(
      { id: "l", amountKobo: 1_000_000n, narration: "INV 0412 & 0413" },
      sameClient,
      CLIENTS,
    );
    expect(p.level).toBe("medium");
    expect(p.allocations).toBeNull();
    expect(p.candidates).toHaveLength(2);
  });

  it("an overpayment pays the invoice and keeps the rest as credit", () => {
    const p = scoreCredit(
      { id: "l", amountKobo: 44_935_000n + 5_000_000n, narration: "MARINA INV-0413" },
      GOLDEN,
      CLIENTS,
    );
    expect(p.level).toBe("medium");
    expect(p.creditKeptKobo).toBe(5_000_000n);
    expect(p.reason).toBe("Pays INV-0413 in full; ₦50,000.00 over: kept as credit.");
  });

  it("net of WHT and VAT for a VAT-withholding client", () => {
    const vat = GOLDEN.map((i) => (i.id === "inv-412" ? { ...i, clientWithholdsVat: true } : i));
    // ₦642,312.50 − ₦11,950 − ₦44,812.50 = ₦585,550
    const p = scoreCredit(
      { id: "l", amountKobo: 58_555_000n, narration: "COASTLINE INV0412" },
      vat,
      CLIENTS,
    );
    expect(p.level).toBe("high");
    expect(p.allocations).toEqual([
      {
        invoiceId: "inv-412",
        amountKobo: 58_555_000n,
        whtKobo: 1_195_000n,
        vatWithheldKobo: 4_481_250n,
      },
    ]);
  });

  it("low: no number, the payer's name and an expected receipt of its invoice", () => {
    const p = scoreCredit(
      { id: "l", amountKobo: 41_778_000n, narration: "TRF FROM GREENFIELD ESTATES LTD" },
      GOLDEN,
      CLIENTS,
    );
    expect(p.level).toBe("low");
    expect(p.reason).toBe(
      "Amount and payer match INV-0414 after ₦7,920.00 withholding tax; no invoice number in the narration.",
    );
  });

  it("amount only: one candidate is filled in; several are listed and never pre-picked", () => {
    const one = scoreCredit(
      { id: "l", amountKobo: 44_935_000n, narration: "TRANSFER 0099" },
      GOLDEN,
      CLIENTS,
    );
    expect(one.level).toBe("amount_only");
    expect(one.allocations).not.toBeNull();
    const twin = invoice({
      id: "inv-420",
      numberValue: 420,
      clientName: "Other",
      totalKobo: 44_935_000n,
      outstandingKobo: 44_935_000n,
    });
    const several = scoreCredit(
      { id: "l", amountKobo: 44_935_000n, narration: "TRANSFER 0099" },
      [...GOLDEN, twin],
      CLIENTS,
    );
    expect(several.level).toBe("amount_only");
    expect(several.allocations).toBeNull();
    expect(several.candidates).toHaveLength(2);
  });

  it("a payer with no matching amount is Not matched but names the client for Keep as credit", () => {
    const p = scoreCredit(
      { id: "l", amountKobo: 12_345n, narration: "COASTLINE LOGISTICS DEPOSIT" },
      GOLDEN,
      CLIENTS,
    );
    expect(p.level).toBe("none");
    expect(p.clientId).toBe("coastline");
  });
});

describe("expected receipts", () => {
  it("lists the full balance, less WHT and less WHT and VAT", () => {
    const inv = { ...GOLDEN[0]!, clientWithholdsVat: true };
    expect(expectedReceipts(inv).map((r) => [r.pattern, r.amountKobo])).toEqual([
      ["full", 64_231_250n],
      ["less_wht", 63_036_250n],
      ["less_wht_and_vat", 58_555_000n],
    ]);
  });

  it("a client that doesn't deduct WHT expects the total only", () => {
    const inv = { ...GOLDEN[2]!, clientDeductsWht: "not_deducted" as const };
    expect(expectedReceipts(inv).map((r) => r.pattern)).toEqual(["full"]);
  });

  it("no net receipt once WHT is recorded", () => {
    const inv = { ...GOLDEN[2]!, whtRecordedKobo: 100n, outstandingKobo: 1_000n };
    expect(expectedReceipts(inv).map((r) => r.pattern)).toEqual(["full"]);
  });
});
