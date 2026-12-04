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
  serviceReportFileName,
  serviceReportView,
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
        creditedKobo: 0n,
        outstandingKobo: kobo(642312.5),
      },
      {
        number: "INV-0419",
        issueDate: "2026-11-02",
        periodFrom: "2026-10-01",
        periodTo: "2026-10-31",
        totalKobo: kobo(10000.25),
        creditedKobo: kobo(2000),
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
    expect(r.payments!.totalKobo).toBe(1000025n);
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
    // Money review L4: total less credited less outstanding is what was paid.
    expect(invoices.columns).toEqual([
      "Invoice",
      "Issued",
      "Work period",
      "Total",
      "Credited",
      "Outstanding",
    ]);
    expect(invoices.total).toEqual([
      "Total",
      "",
      "",
      formatNaira(65231275n),
      formatNaira(200000n),
      formatNaira(64231250n),
    ]);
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
