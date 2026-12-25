/**
 * Slice L2.12, decision 41: the accountant pack's files. Every Total row is the sum of its rows
 * in kobo; the golden October 2026 invoices and payroll (fixtures/october-2026-golden.json) come
 * out to the kobo; the VAT report has 12 months and a Total, nets credit-note VAT and counts only
 * cash from payments; voided remittances are left out of their Total; no file holds a personal
 * number; the README lists the files and what was left out.
 */
import { describe, expect, it } from "vitest";

import golden from "../../../fixtures/october-2026-golden.json";
import { parseNairaToKobo, type Kobo } from "@/lib/money";
import {
  accountantPackFileName,
  accountantPackFiles,
  bpsPercent,
  collectionsByMonthFile,
  costSplitFile,
  creditNotesFile,
  invoicesFile,
  packCreditNote,
  paymentsFile,
  payrollPerWorkerFile,
  remittancesFile,
  salesByMonthFile,
  type AccountantPackInput,
  type PackAllocation,
  type PackCreditNote,
  type PackInvoice,
  type PackPayslip,
  type PackRemittance,
  vatByMonthFile,
} from "@/server/reports/accountant-pack-files";

const kobo = (naira: number): Kobo => parseNairaToKobo(String(naira));

/** The CSV's rows as cells (no cell in these fixtures holds a comma or a quote). */
function table(content: string): string[][] {
  expect(content.startsWith("﻿")).toBe(true);
  expect(content.endsWith("\r\n")).toBe(true);
  return content
    .slice(1, -2)
    .split("\r\n")
    .map((line) => line.split(","));
}

function lastRow(content: string): string[] {
  return table(content).at(-1)!;
}

const CLIENTS: Record<string, string> = {
  Coastline: "Coastline Logistics Ltd",
  Marina: "Marina Foods Ltd",
  Greenfield: "Greenfield Estates Ltd",
};

function goldenInvoices(): PackInvoice[] {
  return golden.invoices.map((g, i) => ({
    number: g.number,
    issueDate: "2026-10-31",
    dueDate: "2026-11-30",
    clientName: CLIENTS[g.client]!,
    contractReference: `CTR-000${i + 1}`,
    periodFrom: "2026-10-01",
    periodTo: "2026-10-31",
    subtotalKobo: kobo(g.subtotal),
    vatRateBps: 750,
    vatKobo: kobo(g.vat),
    totalKobo: kobo(g.total),
    expectedWhtKobo: 0n,
    paidKobo: 0n,
    whtRecordedKobo: 0n,
    vatWithheldKobo: 0n,
    creditedKobo: 0n,
    releasedKobo: 0n,
    outstandingKobo: kobo(g.total),
  }));
}

const INVOICE_IDS = new Map([
  ["inv-0412", "INV-0412"],
  ["inv-0413", "INV-0413"],
]);
const CLIENT_IDS = new Map([
  ["c-coast", "Coastline Logistics Ltd"],
  ["c-marina", "Marina Foods Ltd"],
]);

/** A credit note as the database stores it (negative), through the loader's own mapping. */
function creditNote(
  number: string,
  issueDate: string,
  invoiceId: string,
  clientId: string,
  subtotal: string,
  vat: string,
): PackCreditNote {
  return packCreditNote(
    {
      number,
      issue_date: issueDate,
      invoice_id: invoiceId,
      client_id: clientId,
      subtotal_kobo: subtotal,
      vat_kobo: vat,
      total_kobo: String(BigInt(subtotal) + BigInt(vat)),
    },
    INVOICE_IDS,
    CLIENT_IDS,
  );
}

// N10,000 + N750 VAT credited on INV-0413, stored negative.
const CREDIT = creditNote("CN-0001", "2026-11-05", "inv-0413", "c-marina", "-1000000", "-75000");

const ALLOCATIONS: PackAllocation[] = [
  {
    date: "2026-11-20",
    clientName: "Coastline Logistics Ltd",
    fromPayment: true,
    amountKobo: kobo(612437.5),
    whtKobo: kobo(29875),
    vatWithheldKobo: 0n,
    // 61,243,750 x 4,481,250 / 64,231,250 = 4,272,819.77 kobo, rounded per payment (AC.1).
    vatCollectedKobo: 4272820n,
  },
  {
    date: "2026-11-21",
    clientName: "Marina Foods Ltd",
    fromPayment: false,
    amountKobo: kobo(10750),
    whtKobo: 0n,
    vatWithheldKobo: 0n,
    vatCollectedKobo: 0n,
  },
  {
    date: "2026-12-02",
    clientName: "Greenfield Estates Ltd",
    fromPayment: true,
    amountKobo: kobo(396000),
    whtKobo: 0n,
    vatWithheldKobo: kobo(29700),
    // A client that withholds VAT pays none of it in cash.
    vatCollectedKobo: 0n,
  },
];

function goldenPayslips(): PackPayslip[] {
  return golden.workers.map((w, i) => ({
    payDate: "2026-10-31",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    runKind: "regular",
    workerName: w.name,
    staffId: `MLR-00${i + 1}`,
    grossKobo: kobo(w.gross),
    payeKobo: kobo(w.paye),
    pensionEmployeeKobo: kobo(w.pension_employee),
    pensionEmployerKobo: 0n,
    nhfKobo: 0n,
    nsitfKobo: 0n,
    itfKobo: 0n,
    otherDeductionsKobo: 0n,
    netKobo: kobo(w.net),
    employerCostKobo: kobo(w.employer_cost),
  }));
}

describe("bpsPercent", () => {
  it("prints basis points as a short percentage", () => {
    expect(bpsPercent(750)).toBe("7.5%");
    expect(bpsPercent(500)).toBe("5%");
    expect(bpsPercent(1)).toBe("0.01%");
    expect(bpsPercent(0)).toBe("0%");
  });
});

describe("invoices.csv", () => {
  it("totals the golden October invoices to the kobo", () => {
    const file = invoicesFile(goldenInvoices());
    expect(file.name).toBe("invoices.csv");
    expect(file.rows).toBe(3);
    const rows = table(file.content);
    expect(rows[0]![0]).toBe("Invoice");
    expect(rows[1]).toContain("INV-0412");
    expect(rows[1]).toContain("597500.00");
    expect(rows[1]).toContain("44812.50");
    expect(rows[1]).toContain("642312.50");
    expect(rows[1]).toContain("7.5%");
    const total = lastRow(file.content);
    expect(total[0]).toBe("Total");
    // 597500 + 418000 + 396000 and 44812.50 + 31350 + 29700.
    expect(total[7]).toBe("1411500.00");
    expect(total[9]).toBe("105862.50");
    expect(total[10]).toBe("1517362.50");
    expect(total[17]).toBe("1517362.50");
  });

  it("prints amounts taken off as positive, with Released, and each row adds up (money re-review L-a)", () => {
    const base = goldenInvoices()[0]!;
    // Paid in full (₦95,000 cash, ₦5,000 WHT, ₦7,500 VAT withheld), then a ₦21,500 credit note
    // that keeps ₦1,000 WHT and ₦1,500 VAT withheld and returns ₦19,000 as client credit.
    const settled: PackInvoice = {
      ...base,
      number: "INV-0600",
      subtotalKobo: kobo(100000),
      vatKobo: kobo(7500),
      totalKobo: kobo(107500),
      paidKobo: kobo(95000),
      whtRecordedKobo: kobo(5000),
      vatWithheldKobo: kobo(7500),
      creditedKobo: kobo(21500),
      releasedKobo: kobo(21500),
      outstandingKobo: 0n,
    };
    // Part paid and part credited, nothing returned.
    const partPaid: PackInvoice = {
      ...base,
      number: "INV-0601",
      subtotalKobo: kobo(50000),
      vatKobo: 0n,
      vatRateBps: 0,
      totalKobo: kobo(50000),
      paidKobo: kobo(20000),
      whtRecordedKobo: kobo(1000),
      vatWithheldKobo: 0n,
      creditedKobo: kobo(5000),
      releasedKobo: 0n,
      outstandingKobo: kobo(24000),
    };
    const file = invoicesFile([settled, partPaid]);
    const rows = table(file.content);
    const col = (name: string) => rows[0]!.indexOf(name);
    expect(col("Released (returned as credit)")).toBe(col("Credited") + 1);
    const k = (cell: string) => parseNairaToKobo(cell);
    for (const r of rows.slice(1)) {
      // Total = Paid + WHT + VAT withheld + Credited − Released + Outstanding, as
      // invoice_balances works out outstanding (20261127190000_credit_notes.sql).
      expect(k(r[col("Credited")]!) >= 0n).toBe(true);
      expect(k(r[col("Total")]!)).toBe(
        k(r[col("Paid")]!) +
          k(r[col("WHT recorded")]!) +
          k(r[col("VAT withheld")]!) +
          k(r[col("Credited")]!) -
          k(r[col("Released (returned as credit)")]!) +
          k(r[col("Outstanding")]!),
      );
    }
    expect(rows[1]![col("Credited")]).toBe("21500.00");
    expect(rows[1]![col("Released (returned as credit)")]).toBe("21500.00");
    expect(rows.at(-1)![col("Released (returned as credit)")]).toBe("21500.00");
  });
});

describe("sales-by-month-and-client.csv", () => {
  it("groups by month and client and nets credit notes", () => {
    const file = salesByMonthFile(goldenInvoices(), [CREDIT]);
    const rows = table(file.content);
    expect(file.rows).toBe(4);
    expect(rows.slice(1, -1).map((r) => `${r[0]} ${r[1]}`)).toEqual([
      "2026-10 Coastline Logistics Ltd",
      "2026-10 Greenfield Estates Ltd",
      "2026-10 Marina Foods Ltd",
      "2026-11 Marina Foods Ltd",
    ]);
    const total = lastRow(file.content);
    expect(total[0]).toBe("Total");
    expect(total.at(-1)).toBe("1506612.50");
  });

  it("leaves the credit-note and net columns out when the role can't read credit notes (money re-review L-b)", () => {
    const file = salesByMonthFile(goldenInvoices(), null);
    const rows = table(file.content);
    expect(rows[0]).toEqual([
      "Month",
      "Client",
      "Invoices",
      "Invoiced before VAT",
      "Invoiced VAT",
      "Invoiced total",
    ]);
    expect(rows.every((r) => r.length === 6)).toBe(true);
    expect(file.content).not.toContain("Net total");
    expect(lastRow(file.content)).toEqual([
      "Total",
      "",
      "3",
      "1411500.00",
      "105862.50",
      "1517362.50",
    ]);
  });
});

describe("vat-by-month.csv", () => {
  it("has 12 months and a Total; nets credit-note VAT; counts cash from payments only", () => {
    const file = vatByMonthFile("2026", goldenInvoices(), [CREDIT], ALLOCATIONS);
    const rows = table(file.content);
    expect(file.rows).toBe(12);
    expect(rows).toHaveLength(14);
    const byMonth = new Map(rows.slice(1).map((r) => [r[0], r]));
    expect(byMonth.get("2026-10")).toEqual([
      "2026-10",
      "105862.50",
      "0.00",
      "105862.50",
      "0.00",
      "0.00",
      "0.00",
    ]);
    // The credit applied on 21 Nov is not cash; the payment on 20 Nov is.
    expect(byMonth.get("2026-11")).toEqual([
      "2026-11",
      "0.00",
      "-750.00",
      "-750.00",
      "42728.20",
      "0.00",
      "612437.50",
    ]);
    expect(byMonth.get("2026-12")![4]).toBe("0.00");
    expect(byMonth.get("2026-12")![5]).toBe("29700.00");
    expect(byMonth.get("Total")).toEqual([
      "Total",
      "105862.50",
      "-750.00",
      "105112.50",
      "42728.20",
      "29700.00",
      "1008437.50",
    ]);
  });
});

describe("payments entered by hand (slice 13.8)", () => {
  const paid = (amountKobo: bigint, byHand?: "transfer" | "cash") => ({
    valueDate: "2026-11-20",
    clientName: "Marina",
    amountKobo,
    confirmation: "person" as const,
    ...(byHand ? { byHand } : {}),
  });
  const alloc = (amountKobo: bigint, vatCollectedKobo: bigint, byHand = false) => ({
    date: "2026-11-20",
    clientName: "Marina",
    fromPayment: true,
    amountKobo,
    whtKobo: 0n,
    vatWithheldKobo: 0n,
    vatCollectedKobo,
    ...(byHand ? { byHand } : {}),
  });
  const list = [paid(100_000n), paid(20_000n, "transfer"), paid(3_000n, "cash")];
  const allocs = [alloc(100_000n, 6_977n), alloc(20_000n, 1_395n, true), alloc(3_000n, 209n, true)];

  it("keeps them out of the bank's columns and gives them their own", () => {
    const payments = table(paymentsFile(list).content);
    expect(payments[0]!.at(-1)).toBe("Entered by hand (not on a statement)");
    expect(payments.at(-1)).toEqual(["Total", "", "1000.00", "", "230.00"]);
    const months = table(collectionsByMonthFile(list, allocs).content);
    expect(months.at(-1)).toEqual([
      "Total",
      "",
      "1",
      "1000.00",
      "1000.00",
      "0.00",
      "0.00",
      "230.00",
    ]);
    const vat = table(vatByMonthFile("2026", [], [], allocs).content);
    expect(vat.at(-1)).toEqual([
      "Total",
      "0.00",
      "0.00",
      "0.00",
      "69.77",
      "0.00",
      "1000.00",
      "16.04",
      "230.00",
    ]);
  });

  it("changes no column for a company that has none", () => {
    expect(table(paymentsFile([paid(1n)]).content)[0]).toHaveLength(4);
    expect(table(vatByMonthFile("2026", [], [], [alloc(1n, 0n)]).content)[0]).toHaveLength(7);
  });
});

describe("credit notes keep the database's sign (money review H1)", () => {
  it("maps a stored credit note and refuses a positive one", () => {
    expect(CREDIT).toMatchObject({
      invoiceNumber: "INV-0413",
      clientName: "Marina Foods Ltd",
      subtotalKobo: -1000000n,
      vatKobo: -75000n,
      totalKobo: -1075000n,
    });
    expect(() =>
      creditNote("CN-0009", "2026-11-05", "inv-0413", "c-marina", "1000000", "75000"),
    ).toThrow(RangeError);
  });

  it("keeps a note of nothing that reverses a final invoice a 100% deposit paid (FP.5 M3)", () => {
    expect(creditNote("CN-0010", "2026-11-05", "inv-0413", "c-marina", "0", "0")).toMatchObject({
      subtotalKobo: 0n,
      vatKobo: 0n,
      totalKobo: 0n,
    });
  });

  it("nets a fully credited invoice to 0.00 in sales and VAT", () => {
    const invoice: PackInvoice = {
      ...goldenInvoices()[0]!,
      number: "INV-0500",
      issueDate: "2026-11-02",
      subtotalKobo: 1000000n,
      vatKobo: 75000n,
      totalKobo: 1075000n,
    };
    const full = creditNote("CN-0002", "2026-11-20", "inv-0412", "c-coast", "-1000000", "-75000");
    const sales = salesByMonthFile([invoice], [full]);
    const total = lastRow(sales.content);
    expect(total[5]).toBe("10750.00"); // invoiced total
    expect(total[9]).toBe("-10750.00"); // credited total, negative
    expect(total[10]).toBe("0.00"); // net
    const vat = table(vatByMonthFile("2026", [invoice], [full], []).content);
    expect(vat.find((r) => r[0] === "2026-11")!.slice(1, 4)).toEqual(["750.00", "-750.00", "0.00"]);
    expect(lastRow(creditNotesFile([full]).content).slice(4, 7)).toEqual([
      "-10000.00",
      "-750.00",
      "-10750.00",
    ]);
  });

  it("reports a deposit paid before its invoice in the month of payment (FP.5, review L1)", () => {
    const deposit: PackInvoice = {
      ...goldenInvoices()[0]!,
      number: "INV-0501",
      issueDate: "2026-12-02",
      subtotalKobo: 1000000n,
      vatKobo: 75000n,
      totalKobo: 1075000n,
      vatPointDate: "2026-11-28",
    };
    const vat = table(vatByMonthFile("2026", [deposit], [], []).content);
    expect(vat.find((r) => r[0] === "2026-11")![1]).toBe("750.00");
    expect(vat.find((r) => r[0] === "2026-12")![1]).toBe("0.00");
    expect(lastRow(vatByMonthFile("2026", [deposit], [], []).content)[1]).toBe("750.00");
  });
});

describe("payroll-per-worker.csv", () => {
  it("totals the golden October payroll to the kobo, names and staff IDs only", () => {
    const file = payrollPerWorkerFile(goldenPayslips());
    expect(file.rows).toBe(6);
    const rows = table(file.content);
    expect(rows[0]).toEqual([
      "Pay date",
      "Period from",
      "Period to",
      "Run",
      "Worker",
      "Staff ID",
      "Gross",
      "PAYE",
      "Pension (employee)",
      "Pension (employer)",
      "NHF",
      "NSITF",
      "ITF",
      "Other deductions",
      "Net pay",
      "Employer cost",
    ]);
    const total = lastRow(file.content);
    expect(total[6]).toBe(`${golden.totals.gross}.00`);
    expect(total[7]).toBe(`${golden.totals.paye}.00`);
    expect(total[8]).toBe(`${golden.totals.pension_employee}.00`);
    expect(total[14]).toBe(`${golden.totals.net}.00`);
    expect(total[15]).toBe(`${golden.totals.employer_cost}.00`);
  });
});

describe("remittances.csv", () => {
  const base: PackRemittance = {
    payDate: "2026-10-31",
    periodStart: "2026-10-01",
    periodEnd: "2026-10-31",
    kind: "paye",
    authorityName: null,
    workerCount: 6,
    amountKobo: kobo(55150),
    dueDate: "2026-11-10",
    status: "paid",
    voided: false,
    paidOn: "2026-11-08",
    paidAmountKobo: kobo(55150),
  };

  it("lists a voided remittance but leaves it out of the Total", () => {
    const file = remittancesFile([
      base,
      { ...base, payDate: "2026-11-30", voided: true, paidOn: null, paidAmountKobo: null },
    ]);
    expect(file.rows).toBe(2);
    const rows = table(file.content);
    expect(rows[2]).toContain("Voided");
    const total = lastRow(file.content);
    expect(total[0]).toBe("Total (not voided)");
    expect(total[6]).toBe("55150.00");
    expect(total[10]).toBe("55150.00");
  });
});

describe("the pack", () => {
  function input(over: Partial<AccountantPackInput> = {}): AccountantPackInput {
    return {
      companyName: "Adebayo FS",
      year: "2026",
      madeOn: "2026-12-04",
      invoices: goldenInvoices(),
      creditNotes: [CREDIT],
      payments: [
        {
          valueDate: "2026-11-20",
          clientName: "Coastline Logistics Ltd",
          amountKobo: kobo(612437.5),
          confirmation: "person",
        },
      ],
      allocations: ALLOCATIONS,
      receipts: [],
      runs: [],
      payslips: goldenPayslips(),
      remittances: [],
      leftOut: [],
      ...over,
    };
  }

  it("puts the README first, then every file the role may see", () => {
    const files = accountantPackFiles(input());
    expect(files.map((f) => f.name)).toEqual([
      "README.txt",
      "invoices.csv",
      "credit-notes.csv",
      "sales-by-month-and-client.csv",
      "payments.csv",
      "receipts.csv",
      "collections-by-month-and-client.csv",
      "vat-by-month.csv",
      "payroll-by-month.csv",
      "payroll-per-worker.csv",
      "remittances.csv",
    ]);
    const readme = files[0]!.content;
    expect(readme).toContain("Accountant pack for 2026");
    expect(readme).toContain("- invoices.csv: 3 rows");
    expect(readme).toContain("VAT collected (cash basis), from your accountant's answer");
    expect(readme).toContain("treat the WHT a client deducts as consideration received");
    // AC.2: the accountant's follow-up answers 2 and 4 (4 Dec 2026) confirmed the method.
    expect(readme).toContain("- Confirmed by your accountant (4 Dec 2026):");
    expect(readme).not.toContain("not yet confirmed");
    expect(readme).not.toContain("Left out");
  });

  it("dates credit applied by Lagos time and says credit notes are negative", () => {
    const readme = accountantPackFiles(input())[0]!.content;
    expect(readme).toContain("count in the month the credit was applied, by Lagos time");
    expect(readme).toContain("Credit notes are shown as negative amounts");
  });

  it("leaves out what the role hides and says so", () => {
    const files = accountantPackFiles(
      input({
        payments: null,
        allocations: null,
        receipts: null,
        creditNotes: null,
        runs: null,
        payslips: null,
        remittances: null,
        leftOut: ["Payroll: your role doesn't show Payroll."],
      }),
    );
    expect(files.map((f) => f.name)).toEqual([
      "README.txt",
      "invoices.csv",
      "sales-by-month-and-client.csv",
    ]);
    expect(files[0]!.content).toContain("Left out\r\n- Payroll: your role doesn't show Payroll.");
    // Money re-review L-b: no credit-note columns printed as 0.00.
    expect(files[2]!.content).not.toContain("Credited total");
  });

  it("says invoice columns are positive amounts taken off (money re-review L-a)", () => {
    const readme = accountantPackFiles(input())[0]!.content;
    expect(readme).toContain(
      "Total = Paid + WHT recorded + VAT withheld + Credited − Released + Outstanding",
    );
    expect(readme).toContain("positive amounts taken off the invoice's total");
  });

  it("holds no personal numbers or contact details", () => {
    const all = accountantPackFiles(input())
      .map((f) => f.content)
      .join("\n");
    expect(all).not.toMatch(/\b\d{10}\b/); // a NUBAN or a phone number
    expect(all).not.toMatch(/\b\d{11}\b/); // a NIN or a BVN
    expect(all).not.toMatch(/PEN\d{12}/); // an RSA PIN
    expect(all).not.toMatch(/@/);
  });

  it("names the ZIP by year", () => {
    expect(accountantPackFileName("2026")).toBe("accountant-pack-2026.zip");
  });
});

describe("labour-cost-by-split.csv (slice 3.11)", () => {
  it("adds up, by month worked and name", () => {
    const row = (name: string, amountKobo: bigint) => ({
      month: "2027-01",
      workerName: "Ada Obi",
      staffId: "S1",
      kind: "Grant",
      name,
      percent: "50%",
      amountKobo,
    });
    const file = costSplitFile([row("Water", 150n), row("Food", 151n)]);
    const lines = file.content.trim().split("\r\n");
    expect(lines[1]).toContain("Food");
    expect(lines.at(-1)).toContain("3.01");
    expect(file.rows).toBe(2);
  });
});
