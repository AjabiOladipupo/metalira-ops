/**
 * Slice L2.12, decision 31: the client's monthly service report. Coverage counts a post-day up
 * to its requirement; attendance counts rostered days up to the day before the report is made;
 * staff are named in full with the shifts they worked, and nothing else about them; invoice and
 * payment totals add in kobo and print with formatNaira; a section the role can't see is left
 * out and the note says why. The PDF prints the same words, and no personal number.
 */
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

import { formatDate } from "@/lib/dates";
import { formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";
import {
  buildServiceReport,
  monthBounds,
  monthLabel,
  percentText,
  previousMonth,
  reportInvoiceFromBalance,
  serviceReportFileName,
  serviceReportView,
  type ReportInvoiceBalance,
  type ServiceReportInput,
} from "@/lib/reports/service-report";
import { renderServiceReportPdf } from "@/server/reports/service-report-pdf";

const kobo = (naira: number): Kobo => parseNairaToKobo(String(naira));

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

function input(over: Partial<ServiceReportInput> = {}): ServiceReportInput {
  return {
    companyName: "Adebayo FS",
    clientName: "Coastline Logistics Ltd",
    month: "2026-11",
    through: "2026-11-30",
    madeOn: "2026-12-04",
    sites: [
      { id: A, name: "Apapa Warehouse 3" },
      { id: B, name: "Ikeja Office" },
    ],
    required: [
      { siteId: A, postId: "p1", date: "2026-11-01", requiredCount: 2 },
      { siteId: A, postId: "p1", date: "2026-11-02", requiredCount: 2 },
      { siteId: B, postId: "p2", date: "2026-11-01", requiredCount: 1 },
      // Another client's site: never counted here.
      { siteId: "other", postId: "p9", date: "2026-11-01", requiredCount: 5 },
    ],
    assigned: [
      // Three people on a post that needs two: two count.
      { siteId: A, postId: "p1", date: "2026-11-01", workerId: "w1" },
      { siteId: A, postId: "p1", date: "2026-11-01", workerId: "w2" },
      { siteId: A, postId: "p1", date: "2026-11-01", workerId: "w3" },
      { siteId: A, postId: "p1", date: "2026-11-02", workerId: "w1" },
      { siteId: B, postId: "p2", date: "2026-11-01", workerId: "w4" },
    ],
    days: [
      { siteId: A, workerId: "w1", date: "2026-11-01", rostered: true, worked: true },
      { siteId: A, workerId: "w2", date: "2026-11-01", rostered: true, worked: false },
      { siteId: A, workerId: "w1", date: "2026-11-02", rostered: true, worked: true },
      // Worked without a roster: staff yes, attendance no.
      { siteId: A, workerId: "w3", date: "2026-11-03", rostered: false, worked: true },
      { siteId: B, workerId: "w4", date: "2026-11-01", rostered: true, worked: true },
    ],
    workers: new Map([
      ["w1", { firstName: "Musa", lastName: "Ibrahim" }],
      ["w2", { firstName: "Chiamaka", lastName: "Okafor" }],
      ["w3", { firstName: "Tunde", lastName: "Bello" }],
      ["w4", { firstName: "Aisha", lastName: "Yusuf" }],
    ]),
    patrols: [
      {
        siteId: A,
        rule: "Every 2 hours, 22:00 to 06:00",
        nights: 30,
        counts: { done: 110, part: 5, missed: 5, open: 0, upcoming: 0, flagged: 2 },
      },
    ],
    invoices: [
      {
        number: "INV-0420",
        issueDate: "2026-11-30",
        periodFrom: "2026-11-01",
        periodTo: "2026-11-30",
        totalKobo: kobo(642312.5),
        paidKobo: 0n,
        creditedKobo: 0n,
        releasedKobo: 0n,
        outstandingKobo: kobo(642312.5),
      },
      {
        number: "INV-0419",
        issueDate: "2026-11-02",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        totalKobo: kobo(10000.25),
        paidKobo: kobo(8000.25),
        creditedKobo: kobo(2000),
        releasedKobo: 0n,
        outstandingKobo: 0n,
      },
    ],
    payments: [{ valueDate: "2026-11-20", amountKobo: kobo(10000.25) }],
    notes: ["Incidents shared with the client will be added when the incident log is live."],
    ...over,
  };
}

describe("month helpers", () => {
  it("works out bounds, labels and the month before", () => {
    expect(monthBounds("2026-02")).toEqual({ from: "2026-02-01", to: "2026-02-28" });
    expect(monthBounds("2028-02")).toEqual({ from: "2028-02-01", to: "2028-02-29" });
    expect(() => monthBounds("2026-13")).toThrow(RangeError);
    expect(monthLabel("2026-11")).toBe("November 2026");
    expect(previousMonth("2026-12-04")).toBe("2026-11");
    expect(previousMonth("2027-01-01")).toBe("2026-12");
  });

  it("rounds a percentage half up to one decimal, never by floats", () => {
    expect(percentText(1, 3)).toBe("33.3%");
    expect(percentText(2, 3)).toBe("66.7%");
    expect(percentText(1, 8)).toBe("12.5%");
    expect(percentText(1, 16)).toBe("6.3%"); // 6.25 rounds up
    expect(percentText(5, 5)).toBe("100.0%");
    expect(percentText(0, 0)).toBeNull();
  });
});

describe("buildServiceReport", () => {
  it("counts coverage up to the requirement, per site, leaving other sites out", () => {
    const r = buildServiceReport(input());
    expect(r.coverage!.rows).toEqual([
      { site: "Apapa Warehouse 3", required: 4, covered: 3, open: 1 },
      { site: "Ikeja Office", required: 1, covered: 1, open: 0 },
    ]);
    expect(r.coverage!.totals).toEqual({ required: 5, covered: 4, open: 1 });
  });

  it("counts attendance on rostered days only, and names staff in full", () => {
    const r = buildServiceReport(input());
    expect(r.attendance!.rows).toEqual([
      { site: "Apapa Warehouse 3", rostered: 3, worked: 2, rate: "66.7%" },
      { site: "Ikeja Office", rostered: 1, worked: 1, rate: "100.0%" },
    ]);
    expect(r.attendance!.totals).toEqual({ rostered: 4, worked: 3, rate: "75.0%" });
    expect(r.staff).toEqual([
      {
        site: "Apapa Warehouse 3",
        people: [
          { name: "Musa Ibrahim", shifts: 2 },
          { name: "Tunde Bello", shifts: 1 },
        ],
      },
      { site: "Ikeja Office", people: [{ name: "Aisha Yusuf", shifts: 1 }] },
    ]);
  });

  it("stops attendance at `through` for this month so far", () => {
    const r = buildServiceReport(input({ through: "2026-11-01" }));
    expect(r.through).toBe("2026-11-01");
    expect(r.attendance!.totals).toEqual({ rostered: 3, worked: 2, rate: "66.7%" });
  });

  it("adds invoice and payment totals in kobo and sorts by date", () => {
    const r = buildServiceReport(input());
    expect(r.invoices!.rows.map((i) => i.number)).toEqual(["INV-0419", "INV-0420"]);
    expect(r.invoices!.totalKobo).toBe(65231275n);
    expect(r.invoices!.outstandingKobo).toBe(64231250n);
    expect(r.invoices!.creditedKobo).toBe(200000n);
    expect(r.invoices!.paidKobo).toBe(800025n);
    expect(r.invoices!.releasedKobo).toBe(0n);
    expect(r.payments!.totalKobo).toBe(1000025n);
  });

  it("adds up money its bank doesn't show apart from what it does (slice 13.8)", () => {
    const r = buildServiceReport(
      input({
        payments: [
          { valueDate: "2026-11-20", amountKobo: kobo(10000.25) },
          { valueDate: "2026-11-21", amountKobo: kobo(500), byHand: "transfer" },
          { valueDate: "2026-11-22", amountKobo: kobo(70), byHand: "cash" },
        ],
      }),
    );
    expect(r.payments!.totalKobo).toBe(1000025n);
    expect(r.payments!.byHandKobo).toBe(57000n);
    const table = serviceReportView(r, { naira: formatNaira, date: formatDate }).tables.find((t) =>
      t.heading.startsWith("Payments"),
    )!;
    expect(table.intro).toContain("our bank statement doesn't show yet");
    expect(table.rows.map((x) => x[0])).toEqual([
      expect.not.stringContaining("("),
      expect.stringContaining("(transfer, not on our bank statement yet)"),
      expect.stringContaining("(cash)"),
    ]);
    expect(table.total).toEqual([
      "Total on our bank statement. Recorded, not on it yet: ₦570.00",
      "₦10,000.25",
    ]);
    const plain = serviceReportView(buildServiceReport(input()), {
      naira: formatNaira,
      date: formatDate,
    }).tables.find((t) => t.heading.startsWith("Payments"))!;
    expect(plain.intro).toBe("Bank transfers received from you, by the date the bank shows.");
    expect(plain.total![0]).toBe("Total");
  });

  it("scores patrols with the done rate over judged rounds", () => {
    const r = buildServiceReport(input());
    expect(r.patrols!.rows[0]).toMatchObject({ done: 110, part: 5, missed: 5, rate: "91.7%" });
  });

  it("leaves out sections the role can't read", () => {
    const r = buildServiceReport(
      input({ payments: null, patrols: null, required: null, assigned: null }),
    );
    const v = serviceReportView(r, { naira: formatNaira, date: formatDate });
    expect(v.tables.map((t) => t.heading)).toEqual(["Attendance", "Invoices issued this month"]);
  });
});

describe("serviceReportView", () => {
  it("prints the sections in order, money with formatNaira", () => {
    const v = serviceReportView(buildServiceReport(input()), {
      naira: formatNaira,
      date: formatDate,
    });
    expect(v.tables.map((t) => t.heading)).toEqual([
      "Shift coverage",
      "Attendance",
      "Patrol rounds",
      "Invoices issued this month",
      "Payments received this month",
    ]);
    const invoices = v.tables[3]!;
    // Money re-review M1: Total − Paid − Credited = Outstanding (nothing returned as credit).
    expect(invoices.columns).toEqual(["Invoice", "Total", "Paid", "Credited", "Outstanding"]);
    expect(invoices.rows[0]![0]).toBe(
      `INV-0419\nIssued ${formatDate("2026-11-02")}\nWork ${formatDate("2026-10-01")} to ${formatDate("2026-10-31")}`,
    );
    expect(invoices.total).toEqual([
      "Total",
      formatNaira(65231275n),
      formatNaira(800025n),
      formatNaira(200000n),
      formatNaira(64231250n),
    ]);
    expect(invoices.intro).toContain("Total − Paid − Credited.");
    expect(invoices.intro).not.toContain("the rest of the total was paid");
    expect(v.staff!.sites[0]!.people).toEqual(["Musa Ibrahim · 2 shifts", "Tunde Bello · 1 shift"]);
    expect(v.fileName).toBe("coastline-logistics-ltd-service-report-2026-11.pdf");
  });

  it("makes a safe file name from any client name", () => {
    expect(serviceReportFileName("Ọ̀dúnlá & Sons / Lekki", "2026-11")).toBe(
      "odunla-sons-lekki-service-report-2026-11.pdf",
    );
    expect(serviceReportFileName("***", "2026-11")).toBe("client-service-report-2026-11.pdf");
  });
});

/** An invoice's balance, outstanding worked out exactly as invoice_balances does. */
function balance(
  number: string,
  b: Omit<ReportInvoiceBalance, "number" | "issueDate" | "outstandingKobo">,
): ReportInvoiceBalance {
  return {
    number,
    issueDate: "2026-11-03",
    ...b,
    // total − paid − WHT − VAT withheld − credited + released (20261127190000_credit_notes.sql).
    outstandingKobo:
      b.totalKobo -
      b.paidKobo -
      b.whtRecordedKobo -
      b.vatWithheldKobo -
      b.creditedKobo +
      b.releasedKobo,
  };
}

describe("invoices: paid, credited and returned as credit add up (money re-review M1)", () => {
  // Paid in full by transfer, then credited in full: the credit note's whole total went back
  // as client credit (to_credit), so released = credited.
  const paidThenCredited = balance("INV-0501", {
    totalKobo: kobo(107500),
    paidKobo: kobo(107500),
    whtRecordedKobo: 0n,
    vatWithheldKobo: 0n,
    creditedKobo: kobo(107500),
    releasedKobo: kobo(107500),
  });
  // Settled with ₦95,000 cash, ₦5,000 WHT and ₦7,500 VAT withheld, then a ₦21,500 credit note
  // (₦20,000 + ₦1,500 VAT) on the settled invoice: it keeps ₦1,000 WHT and ₦1,500 VAT withheld
  // and gives ₦19,000 back as client credit.
  const keepsTax = balance("INV-0502", {
    totalKobo: kobo(107500),
    paidKobo: kobo(95000),
    whtRecordedKobo: kobo(5000),
    vatWithheldKobo: kobo(7500),
    creditedKobo: kobo(21500),
    releasedKobo: kobo(1000 + 1500 + 19000),
  });
  // Part paid, part credited, nothing returned.
  const partPaid = balance("INV-0503", {
    totalKobo: kobo(50000),
    paidKobo: kobo(20000),
    whtRecordedKobo: kobo(1000),
    vatWithheldKobo: 0n,
    creditedKobo: kobo(5000),
    releasedKobo: 0n,
  });

  const rows = [paidThenCredited, keepsTax, partPaid].map((b) =>
    reportInvoiceFromBalance(b, { from: "2026-10-01", to: "2026-10-31" }),
  );

  it("counts WHT and VAT withheld in Paid and keeps what was returned", () => {
    expect(rows[0]).toMatchObject({
      paidKobo: kobo(107500),
      creditedKobo: kobo(107500),
      releasedKobo: kobo(107500),
      outstandingKobo: 0n,
    });
    expect(rows[1]).toMatchObject({
      paidKobo: kobo(107500),
      creditedKobo: kobo(21500),
      releasedKobo: kobo(21500),
      outstandingKobo: 0n,
    });
    expect(rows[2]).toMatchObject({ paidKobo: kobo(21000), outstandingKobo: kobo(24000) });
    for (const r of rows) {
      expect(r.totalKobo - r.paidKobo - r.creditedKobo + r.releasedKobo).toBe(r.outstandingKobo);
    }
  });

  it("prints Paid and Returned as credit, and every row and the total add up", () => {
    const report = buildServiceReport(input({ invoices: rows }));
    const v = serviceReportView(report, { naira: formatNaira, date: formatDate });
    const t = v.tables.find((x) => x.heading === "Invoices issued this month")!;
    expect(t.columns).toEqual([
      "Invoice",
      "Total",
      "Paid",
      "Credited",
      "Returned as credit",
      "Outstanding",
    ]);
    expect(t.intro).toContain("Total − Paid − Credited + Returned as credit");
    expect(t.intro).not.toContain("the rest of the total was paid");
    // A paid-then-credited invoice no longer reads as if nothing was paid.
    expect(t.rows[0]!.slice(1)).toEqual([
      formatNaira(kobo(107500)),
      formatNaira(kobo(107500)),
      formatNaira(kobo(107500)),
      formatNaira(kobo(107500)),
      formatNaira(0n),
    ]);
    const inv = report.invoices!;
    expect(inv.totalKobo - inv.paidKobo - inv.creditedKobo + inv.releasedKobo).toBe(
      inv.outstandingKobo,
    );
    expect(t.total).toEqual([
      "Total",
      formatNaira(inv.totalKobo),
      formatNaira(inv.paidKobo),
      formatNaira(inv.creditedKobo),
      formatNaira(inv.releasedKobo),
      formatNaira(inv.outstandingKobo),
    ]);
  });

  it("prints the new columns in the PDF", async () => {
    const v = serviceReportView(buildServiceReport(input({ invoices: rows })), {
      naira: formatNaira,
      date: formatDate,
    });
    const text = await pdfText(
      await renderServiceReportPdf(v, { logoPng: null, madeOn: "2026-12-04" }),
    );
    expect(text).toContain("Paid");
    expect(text).toContain("Returned as credit");
    expect(text).toContain("INV-0502");
  }, 30_000);
});

async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const page = await doc.getPage(n);
    const content = await page.getTextContent();
    parts.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  await doc.destroy();
  return parts.join(" ").replace(/\s+/g, " ").replace(/ ,/g, ",");
}

describe("the PDF", () => {
  it("prints the client, the month, the totals and full names, and no personal number", async () => {
    const v = serviceReportView(buildServiceReport(input()), {
      naira: formatNaira,
      date: formatDate,
    });
    const bytes = await renderServiceReportPdf(v, { logoPng: null, madeOn: "2026-12-04" });
    expect(Buffer.from(bytes.subarray(0, 5)).toString("latin1")).toBe("%PDF-");
    const text = await pdfText(bytes);
    expect(text).toContain("Service report");
    expect(text).toContain("Coastline Logistics Ltd");
    expect(text).toContain("November 2026");
    expect(text).toContain("Shift coverage");
    expect(text).toContain("Musa Ibrahim");
    expect(text).toContain("Aisha Yusuf");
    expect(text).toContain("75.0%");
    expect(text).toContain("Incidents shared with the client");
    expect(text).not.toMatch(/\b\d{10,11}\b/);
  }, 30_000);
});
