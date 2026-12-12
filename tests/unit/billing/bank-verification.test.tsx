/**
 * Slice 9.5: company bank-details verification, the pure rules (src/lib/bank-verification.ts).
 * How names are compared (the documented rule: case, punctuation, LTD/LIMITED and the other
 * company suffixes for a registered business; any word order and titles set aside for an identity
 * document), when a submission may be sent and approved, a verification's status (the database's
 * rule, compared in tests/rls/bank-verification.test.ts too), when an invoice withholds the account,
 * and the line the invoice PDF, its email and reminders print.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { describe, expect, it } from "vitest";

import {
  bankTrustFor,
  bankTrustLine,
  bankWithheldLine,
  compareNames,
  matchBusinessNames,
  matchPersonFullNames,
  namesAcceptable,
  parseRequiredFrom,
  verificationOpen,
  verificationStatus,
  type DecisionRow,
} from "@/lib/bank-verification";
import { invoiceDocumentView, type InvoiceDocumentInput } from "@/lib/billing/invoice-document";
import { reminderWithheldPayLine } from "@/lib/billing/reminders";
import { parseNairaToKobo } from "@/lib/money";
import { renderInvoicePdf } from "@/server/business/invoicing/invoice-pdf";
import { InvoiceEmail } from "@/server/email/templates/invoice";
import { ReminderEmail } from "@/server/email/templates/reminder";

describe("comparing names", () => {
  it("a registered business: case, punctuation and LTD/LIMITED don't matter", () => {
    expect(
      matchBusinessNames("ADEBAYO FACILITY SERVICES LIMITED", "Adebayo Facility Services Ltd."),
    ).toBe("match");
    expect(matchBusinessNames("SHIELD-GUARD SECURITY LTD", "Shield Guard Security Limited")).toBe(
      "match",
    );
    expect(matchBusinessNames("A & B CLEANING NIG LTD", "A and B Cleaning Nigeria Limited")).toBe(
      "match",
    );
  });

  it("a registered business: a cut-short word is close, another business doesn't match", () => {
    expect(
      matchBusinessNames("ADEBAY FACILITY SERVICES LIMITED", "Adebayo Facility Services Ltd"),
    ).toBe("partial");
    expect(matchBusinessNames("OKONKWO CHIDINMA BLESSING", "Adebayo Facility Services Ltd")).toBe(
      "mismatch",
    );
  });

  it("a person: any word order, titles and punctuation set aside", () => {
    expect(matchPersonFullNames("Adaeze Okafor", "OKAFOR ADAEZE")).toBe("match");
    expect(matchPersonFullNames("Mrs. Adaeze Okafor", "okafor, adaeze")).toBe("match");
    expect(matchPersonFullNames("Adaeze Ngozi Okafor", "OKAFOR NGOZI ADAEZE")).toBe("match");
  });

  it("a person: a middle name on one side only, or one small misspelling, is close", () => {
    expect(matchPersonFullNames("Adaeze Okafor", "OKAFOR ADAEZE NGOZI")).toBe("partial");
    expect(matchPersonFullNames("Adaeze Okafor", "OKAFOR ADAZE")).toBe("partial");
  });

  it("a person: another name, or a single shared word, doesn't match", () => {
    expect(matchPersonFullNames("Adaeze Okafor", "OKONKWO CHIDINMA BLESSING")).toBe("mismatch");
    expect(matchPersonFullNames("Adaeze Okafor", "ADAEZE BELLO")).toBe("mismatch");
    expect(matchPersonFullNames("Adaeze", "ADAEZE OKAFOR")).toBe("mismatch");
    expect(matchPersonFullNames("", "ADAEZE OKAFOR")).toBe("mismatch");
  });

  it("compareNames uses the business rule or the person rule, and the company's own names", () => {
    expect(
      compareNames({
        businessType: "registered",
        documentName: "Adebayo Facility Services Ltd",
        accountName: "ADEBAYO FACILITY SERVICES LIMITED",
        companyNames: ["Adebayo Facility Services Ltd", null],
      }),
    ).toEqual({ documentMatch: "match", companyMatch: "match", documentCompanyMatch: "match" });
    expect(
      compareNames({
        businessType: "unregistered",
        documentName: "Adaeze Okafor",
        accountName: "OKAFOR ADAEZE",
        companyNames: [null, ""],
      }),
    ).toEqual({ documentMatch: "match", companyMatch: null, documentCompanyMatch: null });
  });

  it("only an exact match for an identity document; a close match for CAC needs a reason later", () => {
    expect(namesAcceptable("unregistered", "match")).toBe(true);
    expect(namesAcceptable("unregistered", "partial")).toBe(false);
    expect(namesAcceptable("registered", "partial")).toBe(true);
    expect(namesAcceptable("registered", "mismatch")).toBe(false);
  });
});

const at = (iso: string) => new Date(iso);
const row = (
  o: Partial<DecisionRow> & Pick<DecisionRow, "decision" | "createdAt">,
): DecisionRow => ({
  id: `${o.decision}-${o.createdAt}`,
  holdEndsAt: null,
  notifiedAt: null,
  ...o,
});

describe("a verification's status", () => {
  it("waits with no decision, and after a second approver joined during a solo hold", () => {
    expect(verificationStatus([], at("2026-12-12T10:00:00Z")).status).toBe("pending");
    const solo = row({
      decision: "solo_approved",
      createdAt: "2026-12-01T10:00:00Z",
      holdEndsAt: "2026-12-08T10:00:00Z",
      notifiedAt: "2026-12-01T10:05:00Z",
    });
    const reverted = row({ decision: "reverted", createdAt: "2026-12-03T10:00:00Z" });
    expect(verificationStatus([solo, reverted], at("2026-12-12T10:00:00Z")).status).toBe("pending");
  });

  it("is verified at once when a second person approves", () => {
    const s = verificationStatus(
      [row({ decision: "approved", createdAt: "2026-12-10T09:00:00Z" })],
      at("2026-12-12T10:00:00Z"),
    );
    expect(s).toMatchObject({ status: "verified", verifiedAt: "2026-12-10T09:00:00Z" });
  });

  it("a solo approval is on hold for 7 days, then verified only if its email went", () => {
    const solo = row({
      decision: "solo_approved",
      createdAt: "2026-12-01T10:00:00Z",
      holdEndsAt: "2026-12-08T10:00:00Z",
      notifiedAt: "2026-12-01T10:05:00Z",
    });
    expect(verificationStatus([solo], at("2026-12-05T10:00:00Z")).status).toBe("on_hold");
    expect(verificationStatus([solo], at("2026-12-08T10:00:00Z"))).toMatchObject({
      status: "verified",
      verifiedAt: "2026-12-08T10:00:00Z",
    });
    const silent = { ...solo, notifiedAt: null };
    expect(verificationStatus([silent], at("2026-12-09T10:00:00Z")).status).toBe("lapsed");
  });

  it("ignores decisions after the moment asked about (an invoice posted before approval)", () => {
    const decisions = [row({ decision: "approved", createdAt: "2026-12-10T09:00:00Z" })];
    expect(verificationStatus(decisions, at("2026-12-10T08:59:59Z")).status).toBe("pending");
  });

  it("rejected, withdrawn and cancelled close it; a new submission may follow", () => {
    for (const decision of ["rejected", "withdrawn", "cancelled"] as const) {
      const s = verificationStatus([row({ decision, createdAt: "2026-12-10T09:00:00Z" })]);
      expect(s.status).toBe(decision);
      expect(verificationOpen(s.status)).toBe(false);
    }
    expect(verificationOpen("verified")).toBe(true);
    expect(verificationOpen("lapsed")).toBe(true);
  });
});

describe("when invoices withhold the account", () => {
  it("reads the date, and refuses anything that isn't a real date", () => {
    expect(parseRequiredFrom("2027-01-15")).toBe("2027-01-15");
    expect(parseRequiredFrom(" 2027-01-15 ")).toBe("2027-01-15");
    expect(parseRequiredFrom(undefined)).toBeNull();
    expect(parseRequiredFrom("")).toBeNull();
    expect(parseRequiredFrom("2027-02-30")).toBeNull();
    expect(parseRequiredFrom("15/01/2027")).toBeNull();
  });

  const verified = {
    verifiedAt: "2026-12-10T23:30:00Z",
    businessType: "registered" as const,
    lookupStatus: "checked",
    lookupSource: "bank",
    documentMatch: "match" as const,
  };

  it("an unverified account prints, with the old line, until the required date", () => {
    expect(
      bankTrustFor({ verification: null, postedOn: "2026-12-12", requiredFrom: null }),
    ).toEqual({
      kind: "unverified",
    });
    expect(
      bankTrustFor({ verification: null, postedOn: "2027-01-14", requiredFrom: "2027-01-15" }),
    ).toEqual({ kind: "unverified" });
    expect(
      bankTrustFor({ verification: null, postedOn: "2027-01-15", requiredFrom: "2027-01-15" }),
    ).toEqual({ kind: "withheld" });
  });

  it("a verified account prints with the Lagos date it counted from, whatever the date", () => {
    expect(
      bankTrustFor({ verification: verified, postedOn: "2027-02-01", requiredFrom: "2027-01-15" }),
    ).toEqual({
      kind: "verified",
      verifiedOn: "2026-12-11",
      businessType: "registered",
      bankNameChecked: true,
    });
    expect(
      bankTrustFor({
        verification: { ...verified, lookupStatus: "not_available", lookupSource: null },
        postedOn: "2027-02-01",
        requiredFrom: null,
      }),
    ).toMatchObject({ kind: "verified", bankNameChecked: false });
    // A test or sandbox answer never counts as the bank's.
    expect(
      bankTrustFor({
        verification: { ...verified, lookupSource: "sandbox" },
        postedOn: "2027-02-01",
        requiredFrom: null,
      }),
    ).toMatchObject({ bankNameChecked: false });
  });

  it("the lines, word for word", () => {
    expect(
      bankTrustLine(
        {
          kind: "verified",
          verifiedOn: "2026-12-11",
          businessType: "registered",
          bankNameChecked: true,
        },
        "Adebayo FS",
      ),
    ).toBe(
      "Account name checked against Adebayo FS's registration documents on 11 Dec 2026, and it matched the bank's own name for the account. Metalira Ops doesn't check the documents itself, and never holds or moves your money. If this isn't the account you usually pay Adebayo FS into, confirm it with them by phone before paying.",
    );
    expect(
      bankTrustLine(
        {
          kind: "verified",
          verifiedOn: "2026-12-11",
          businessType: "unregistered",
          bankNameChecked: false,
        },
        "Ada Cleaning",
      ),
    ).toContain(
      "Account name checked against the identity document Ada Cleaning gave on 11 Dec 2026.",
    );
    expect(bankTrustLine({ kind: "unverified" }, "Adebayo FS")).toBe(
      "Metalira Ops doesn't check bank details. If the account above isn't the one you usually pay Adebayo FS into, confirm it with them by phone before paying.",
    );
    expect(bankTrustLine({ kind: "withheld" }, "Adebayo FS")).toBe(bankWithheldLine("Adebayo FS"));
    expect(bankWithheldLine("Adebayo FS")).toBe(
      "Bank details not yet verified. Contact Adebayo FS for the account to pay into.",
    );
    expect(reminderWithheldPayLine("Adebayo FS", ["INV-0413"])).toBe(
      "please contact Adebayo FS for the account to pay into, and use INV-0413 as the narration.",
    );
  });
});

const ACCOUNT = "0123454410";
const kobo = (n: number) => parseNairaToKobo(String(n));

function invoice(overrides: Partial<InvoiceDocumentInput> = {}): InvoiceDocumentInput {
  return {
    number: "INV-0412",
    issueDate: "2026-12-12",
    dueDate: "2027-01-11",
    termsDays: 30,
    periodFrom: "2026-11-01",
    periodTo: "2026-11-30",
    supplier: {
      legalName: "Adebayo Facility Services Ltd",
      tradingName: "Adebayo FS",
      rcNumber: "1234567",
      tin: "12345678-0001",
      address: null,
    },
    billTo: { legalName: "Coastline Logistics Nigeria Ltd", address: null, tin: null },
    contract: { reference: "CTR-0007", name: "Guarding" },
    lines: [
      {
        description: "Guard · Day shifts",
        sourceSummary: "2 approved shifts",
        kind: "work",
        unit: "shift",
        quantity: "2",
        unitRateKobo: kobo(10000),
        amountKobo: kobo(20000),
        vatable: true,
        disbursement: false,
        manualReason: null,
      },
    ],
    vatTreatment: "standard",
    vatRateBps: 750,
    vatReference: null,
    subtotalKobo: kobo(20000),
    vatKobo: kobo(1500),
    totalKobo: kobo(21500),
    expectedWhtKobo: 0n,
    expectedVatWithheldKobo: 0n,
    clientDeductsWht: "not_deducted",
    clientWithholdsVat: false,
    bank: {
      bankName: "GTBank",
      accountName: "Adebayo Facility Services Ltd",
      accountNumber: ACCOUNT,
    },
    ...overrides,
  };
}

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

const verifiedTrust = {
  kind: "verified" as const,
  verifiedOn: "2026-12-11",
  businessType: "registered" as const,
  bankNameChecked: true,
};

describe("the invoice's line about the account", () => {
  it("an invoice from before 9.5 prints the old line (no trust given)", () => {
    const view = invoiceDocumentView(invoice());
    expect(view.bankWithheld).toBe(false);
    expect(view.accountNumber).toBe("0123 454 410");
    expect(view.bankTrustLine).toMatch(/^Metalira Ops doesn't check bank details\./);
  });

  it("a verified account says what was checked, in the PDF too", async () => {
    const view = invoiceDocumentView(invoice({ bankTrust: verifiedTrust }));
    expect(view.bankTrustLine).toMatch(
      /^Account name checked against Adebayo FS's registration documents/,
    );
    const text = await pdfText(
      await renderInvoicePdf(invoice({ bankTrust: verifiedTrust }), { madeOn: "2026-12-12" }),
    );
    expect(text).toContain("0123 454 410");
    expect(text).toContain(
      "Account name checked against Adebayo FS's registration documents on 11 Dec 2026",
    );
    expect(text).not.toContain("doesn't check bank details");
  }, 30_000);

  it("a withheld account prints no bank, name or number, in the PDF and the email", async () => {
    const view = invoiceDocumentView(invoice({ bankTrust: { kind: "withheld" } }));
    expect(view).toMatchObject({
      bankWithheld: true,
      bankName: "",
      accountName: "",
      accountNumber: "",
    });
    const text = await pdfText(
      await renderInvoicePdf(invoice({ bankTrust: { kind: "withheld" } }), {
        madeOn: "2026-12-12",
      }),
    );
    expect(text).toContain(
      "Bank details not yet verified. Contact Adebayo FS for the account to pay into.",
    );
    expect(text).not.toContain("454 410");
    expect(text).not.toContain("GTBank");
    expect(text).toContain("Use INV-0412 as the transfer narration");

    const html = renderToStaticMarkup(
      InvoiceEmail({
        appUrl: "https://app.example.test",
        companyName: "Adebayo FS",
        clientName: "Coastline",
        number: "INV-0412",
        amount: "₦21,500.00",
        amountToTransfer: null,
        dueLine: view.dueLine,
        period: view.workPeriod,
        bankName: view.bankName,
        accountName: view.accountName,
        accountNumber: view.accountNumber,
        bankTrustLine: view.bankTrustLine,
        bankWithheld: view.bankWithheld,
      }),
    );
    expect(html).toContain("Bank details not yet verified");
    expect(html).not.toContain("454 410");
    expect(html).not.toContain("doesn&#x27;t check bank details");
  }, 30_000);

  it("the email prints the verified line once, in place of the old one", () => {
    const view = invoiceDocumentView(invoice({ bankTrust: verifiedTrust }));
    const html = renderToStaticMarkup(
      InvoiceEmail({
        appUrl: "https://app.example.test",
        companyName: "Adebayo FS",
        clientName: null,
        number: "INV-0412",
        amount: "₦21,500.00",
        amountToTransfer: null,
        dueLine: view.dueLine,
        period: view.workPeriod,
        bankName: view.bankName,
        accountName: view.accountName,
        accountNumber: view.accountNumber,
        bankTrustLine: view.bankTrustLine,
        bankWithheld: view.bankWithheld,
      }),
    );
    expect(html).toContain("0123 454 410");
    expect(html.split("Account name checked against").length - 1).toBe(1);
    expect(html).not.toContain("check bank details.");
  });

  it("a reminder lists a withheld account's invoices apart, without the account", () => {
    const html = renderToStaticMarkup(
      ReminderEmail({
        appUrl: "https://app.example.test",
        companyName: "Adebayo FS",
        clientName: null,
        lines: ["INV-0412 was due.", "INV-0413 was due."],
        attached: false,
        accounts: [
          {
            bankName: "GTBank",
            accountName: "Adebayo Facility Services Ltd",
            accountNumber: "0123 454 410",
            numbers: ["INV-0412"],
            payLine: "please pay into GTBank 0123 454 410 with INV-0412 as the narration.",
            trustLine: bankTrustLine(verifiedTrust, "Adebayo FS"),
            withheld: false,
          },
          {
            bankName: "",
            accountName: "",
            accountNumber: "",
            numbers: ["INV-0413"],
            payLine: reminderWithheldPayLine("Adebayo FS", ["INV-0413"]),
            trustLine: bankWithheldLine("Adebayo FS"),
            withheld: true,
          },
        ],
      }),
    );
    expect(html).toContain("Bank details not yet verified");
    expect(html.split("0123 454 410").length - 1).toBe(1);
    expect(html).toContain("Account name checked against");
    expect(html).not.toContain("check bank details.");
  });
});
