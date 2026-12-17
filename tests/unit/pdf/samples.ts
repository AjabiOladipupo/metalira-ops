/**
 * Slice PDF.1: one sample of every company PDF (client invoices, a final invoice with a deposit
 * deducted, a VAT-withholding client, a withheld account, a long invoice over two pages, a credit
 * note, a receipt and its cancelled copy, Musa Ibrahim's golden payslip and a service report),
 * shared by the style tests and the baseline in `baseline-text.json` (the text each PDF printed
 * before PDF.1, with the footer the earlier PDFs dropped). Fake data only.
 */
import golden from "../../../fixtures/october-2026-golden.json";
import type { InvoiceDocumentInput, InvoiceDocumentLine } from "@/lib/billing/invoice-document";
import type { ReceiptDocumentInput } from "@/lib/billing/receipt-document";
import { formatDate } from "@/lib/dates";
import { allocateKobo, formatNaira, parseNairaToKobo, type Kobo } from "@/lib/money";
import type { EarningLine } from "@/lib/payroll/contract";
import { grossToNet } from "@/lib/payroll/gross-to-net";
import { parsePayslipView, type PayslipView } from "@/lib/payroll/payslip-view";
import { NTA_2025_V1 } from "@/lib/payroll/rule-set";
import { storedTrace } from "@/lib/payroll/trace";
import {
  buildServiceReport,
  serviceReportView,
  type ServiceReportView,
} from "@/lib/reports/service-report";
import type { CreditNoteDocument } from "@/server/business/collections/credit-note-documents";

const kobo = (naira: number): Kobo => parseNairaToKobo(String(naira));
const inv0412 = golden.invoices.find((i) => i.number === "INV-0412")!;
const musa = golden.workers.find((w) => w.name === "Musa Ibrahim")!;

export const MADE_ON = "2026-10-31";

const supplier = {
  legalName: "Adebayo Facility Services Ltd",
  tradingName: "Adebayo FS",
  rcNumber: "1234567",
  tin: "12345678-0001",
  address: "12 Admiralty Way, Lekki Phase 1, Lagos",
};

const work = (
  description: string,
  sourceSummary: string,
  quantity: string,
  rate: number,
  amount: number,
): InvoiceDocumentLine => ({
  description,
  sourceSummary,
  kind: "work",
  unit: "shift",
  quantity,
  unitRateKobo: kobo(rate),
  amountKobo: kobo(amount),
  vatable: true,
  disbursement: false,
  manualReason: null,
});

export function coastline(overrides: Partial<InvoiceDocumentInput> = {}): InvoiceDocumentInput {
  return {
    number: "INV-0412",
    issueDate: "2026-10-31",
    dueDate: "2026-11-30",
    termsDays: 30,
    periodFrom: "2026-10-01",
    periodTo: "2026-10-31",
    supplier,
    billTo: {
      legalName: "Coastline Logistics Nigeria Ltd",
      address: "4 Wharf Road, Apapa, Lagos",
      tin: "98765432-0001",
    },
    contract: { reference: "CTR-0007", name: "Apapa Warehouse 3 guarding" },
    lines: [
      work(
        "Guard · Day shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        "22 approved shifts",
        "22",
        12500,
        275000,
      ),
      work(
        "Guard · Night shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        "20 approved shifts",
        "20",
        15000,
        300000,
      ),
      {
        description: "Guard · Night overtime, 1–31 Oct 2026 · Apapa Warehouse 3",
        sourceSummary: "12 h overtime",
        kind: "overtime",
        unit: "overtime_hour",
        quantity: "720 min",
        unitRateKobo: kobo(1875),
        amountKobo: kobo(22500),
        vatable: true,
        disbursement: false,
        manualReason: null,
      },
    ],
    vatTreatment: "standard",
    vatRateBps: 750,
    vatReference: null,
    subtotalKobo: kobo(inv0412.subtotal),
    vatKobo: kobo(inv0412.vat),
    totalKobo: kobo(inv0412.total),
    expectedWhtKobo: kobo(11950),
    expectedVatWithheldKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    bank: {
      bankName: "GTBank",
      accountName: "Adebayo Facility Services Ltd",
      accountNumber: "0123454410",
    },
    ...overrides,
  };
}

/** INV-0412 less a ₦200,000.00 deposit with ₦15,000.00 VAT already invoiced (FP.5). */
export function finalInvoice(): InvoiceDocumentInput {
  const base = coastline();
  return coastline({
    lines: [
      ...base.lines,
      {
        description: "Less: Advance Deposit for Office cleaning (INV-0401)",
        sourceSummary: "Deposit INV-0401",
        kind: "deposit_deduction",
        unit: "deposit_deduction",
        quantity: "1",
        unitRateKobo: -kobo(200000),
        amountKobo: -kobo(200000),
        vatable: true,
        disbursement: false,
        manualReason: null,
        deductionVatKobo: -kobo(15000),
      },
    ],
    subtotalKobo: kobo(397500),
    vatKobo: kobo(inv0412.vat) - kobo(15000),
    totalKobo: kobo(397500) + kobo(inv0412.vat) - kobo(15000),
    bankTrust: {
      kind: "verified",
      verifiedOn: "2026-10-02",
      businessType: "registered",
      bankNameChecked: true,
    },
  });
}

/** A client that withholds VAT at source, so the invoice prints its payment breakdown. */
export function vatWithholding(): InvoiceDocumentInput {
  return coastline({
    clientWithholdsVat: true,
    expectedVatWithheldKobo: kobo(inv0412.vat),
  });
}

/** Verification required and the account not verified: the account is left off (9.5). */
export function withheldBank(): InvoiceDocumentInput {
  return coastline({ bankTrust: { kind: "withheld" } });
}

/** 45 lines, so the invoice runs over two pages with the table head and footer on each. */
export function longInvoice(): InvoiceDocumentInput {
  const lines = Array.from({ length: 45 }, (_, i) =>
    work(
      `Guard · Day shifts, 1–31 Oct 2026 · Site ${i + 1} with a longer name to wrap the column`,
      "10 approved shifts",
      "10",
      1000,
      10000,
    ),
  );
  const subtotal = kobo(450000);
  const vat = kobo(33750);
  return coastline({
    lines,
    subtotalKobo: subtotal,
    vatKobo: vat,
    totalKobo: subtotal + vat,
    expectedWhtKobo: kobo(9000),
  });
}

export const INVOICES: Record<string, () => InvoiceDocumentInput> = {
  golden: () => coastline(),
  final: finalInvoice,
  vatWithholding,
  withheldBank,
  long: longInvoice,
};

export function creditNote(): CreditNoteDocument {
  return {
    id: "44444444-4444-4444-8444-444444444444",
    number: "CN-0003",
    issueDate: "2026-11-05",
    postedAt: "2026-11-05T09:00:00Z",
    reason: "Two night shifts were billed twice",
    invoiceId: "55555555-5555-4555-8555-555555555555",
    invoiceNumber: "INV-0412",
    clientId: "66666666-6666-4666-8666-666666666666",
    supplier,
    billTo: {
      legalName: "Coastline Logistics Nigeria Ltd",
      address: "4 Wharf Road, Apapa, Lagos",
      tin: "98765432-0001",
    },
    vatTreatment: "standard",
    vatRateBps: 750,
    clientWithholdsVat: true,
    lines: [
      {
        description: "Guard · Night shifts, 1–31 Oct 2026 · Apapa Warehouse 3",
        amountKobo: kobo(30000),
        billAgain: false,
      },
    ],
    subtotalKobo: kobo(30000),
    vatKobo: kobo(2250),
    totalKobo: kobo(32250),
    whtKeptKobo: kobo(600),
    toCreditKobo: kobo(31650),
  };
}

export function receipt(over: Partial<ReceiptDocumentInput> = {}): ReceiptDocumentInput {
  return {
    number: "RCT-0001",
    issuedOn: "2026-11-02",
    valueDate: "2026-10-30",
    amountKobo: 64_231_250n,
    allocatedKobo: 63_000_000n,
    creditKeptKobo: 1_231_250n,
    supplier: { ...supplier, tradingName: null },
    receivedFrom: "Coastline Logistics Nigeria Ltd",
    bankName: "GTBank",
    accountLast4: "4410",
    lines: [
      {
        invoiceNumber: "INV-0412",
        amountKobo: 63_000_000n,
        whtKobo: 1_195_000n,
        vatWithheldKobo: 0n,
        outstandingAfterKobo: 36_250n,
      },
    ],
    ...over,
  };
}

export function cancelledReceipt(): ReceiptDocumentInput {
  return receipt({ number: "RCT-0002", replacesNumber: "RCT-0001", cancelledOn: "2026-11-09" });
}

function salary(grossKobo: Kobo): EarningLine[] {
  const [basic, housing, transport] = allocateKobo(grossKobo, [5n, 3n, 2n]);
  const line = (code: "basic" | "housing" | "transport", label: string, amount: Kobo) => ({
    code,
    label,
    amountKobo: amount,
    pensionable: true,
    nhfBase: code === "basic",
    taxable: true,
    sources: [],
  });
  return [
    line("basic", "Basic", basic!),
    line("housing", "Housing", housing!),
    line("transport", "Transport", transport!),
  ];
}

/** Musa Ibrahim's golden October payslip, as private.payslip_view returns it. */
export function payslip(): PayslipView {
  const result = grossToNet(
    {
      employmentType: "permanent",
      earnings: salary(kobo(musa.gross)),
      nhfOptIn: false,
      annualRentKobo: kobo(musa.annual_rent),
      deductions: [],
      carriedDeductionKobo: 0n,
    },
    NTA_2025_V1,
    { itfApplies: true },
  );
  const trace = storedTrace(result.trace);
  const rent = trace.steps.find((st) => st.step === "rent_relief")?.inputs.annual_rent_kobo;
  return parsePayslipView({
    payslip_id: "11111111-1111-4111-8111-111111111111",
    run_id: "22222222-2222-4222-8222-222222222222",
    worker_id: "33333333-3333-4333-8333-333333333333",
    run_status: "released",
    period_start: "2026-09-20",
    period_end: "2026-10-19",
    pay_date: "2026-10-25",
    currency: "NGN",
    gross_kobo: result.grossKobo.toString(),
    paye_kobo: result.payeKobo.toString(),
    pension_employee_kobo: result.pensionEmployeeKobo.toString(),
    pension_employer_kobo: result.pensionEmployerKobo.toString(),
    nhf_kobo: result.nhfKobo.toString(),
    other_deductions_kobo: result.otherDeductionsKobo.toString(),
    net_kobo: result.netKobo.toString(),
    carried_forward_kobo: result.carriedForwardKobo.toString(),
    nsitf_kobo: result.nsitfKobo.toString(),
    itf_kobo: result.itfKobo.toString(),
    employment_type: "permanent",
    tax_state: "Lagos",
    pfa_name: "Stanbic IBTC Pension",
    rule_set_name: NTA_2025_V1.name,
    organisation: {
      name: "Coastline Guards",
      legal_name: "Coastline Guards Limited",
      address: "12 Marina, Lagos",
      logo_path: null,
    },
    worker: {
      first_name: "Musa",
      last_name: "Ibrahim",
      staff_id: "MLS-0001",
      job_title: "Guard",
      bank_name: "GTBank",
      bank_account_last4: "7712",
      rsa_pin_last4: "4421",
    },
    annual_rent_kobo: typeof rent === "string" ? rent : null,
    lines: result.lines.map((l, i) => ({
      position: i + 1,
      code: l.code,
      kind: l.kind,
      label: l.label,
      amount_kobo: l.amountKobo.toString(),
    })),
    year_to_date: {
      year: 2026,
      payslips: 10,
      gross_kobo: "1200000000",
      paye_kobo: "56600000",
      pension_employee_kobo: "96000000",
      nhf_kobo: "0",
      net_kobo: "1047400000",
    },
    document: null,
  });
}

const A = "00000000-0000-4000-8000-00000000000a";
const B = "00000000-0000-4000-8000-00000000000b";

export function serviceReport(): ServiceReportView {
  const report = buildServiceReport({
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
    ],
    assigned: [
      { siteId: A, postId: "p1", date: "2026-11-01", workerId: "w1" },
      { siteId: A, postId: "p1", date: "2026-11-01", workerId: "w2" },
      { siteId: A, postId: "p1", date: "2026-11-02", workerId: "w1" },
      { siteId: B, postId: "p2", date: "2026-11-01", workerId: "w4" },
    ],
    days: [
      { siteId: A, workerId: "w1", date: "2026-11-01", rostered: true, worked: true },
      { siteId: A, workerId: "w2", date: "2026-11-01", rostered: true, worked: false },
      { siteId: A, workerId: "w1", date: "2026-11-02", rostered: true, worked: true },
      { siteId: B, workerId: "w4", date: "2026-11-01", rostered: true, worked: true },
    ],
    workers: new Map([
      ["w1", { firstName: "Musa", lastName: "Ibrahim" }],
      ["w2", { firstName: "Chiamaka", lastName: "Okafor" }],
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
    ],
    payments: [{ valueDate: "2026-11-20", amountKobo: kobo(10000.25) }],
    notes: ["Incidents shared with the client will be added when the incident log is live."],
  });
  return serviceReportView(report, { naira: formatNaira, date: formatDate });
}
