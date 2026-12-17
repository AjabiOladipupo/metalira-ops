import "server-only";

import type { InvoiceDocumentInput } from "@/lib/billing/invoice-document";
import { lagosToday } from "@/lib/dates";
import { parsePayslipView, type PayslipView } from "@/lib/payroll/payslip-view";

/**
 * Slice PDF.1: the made-up invoice and payslip Settings > Documents and PDFs prints in the chosen
 * style and colours. Only the company's own name and logo are real; every other name, figure and
 * the account number are samples, and the documents say so.
 */

const SAMPLE_ACCOUNT = "0000000000";

function monthBounds(today: string): { from: string; to: string } {
  const [y, m] = today.split("-").map(Number) as [number, number];
  const last = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const mm = String(m).padStart(2, "0");
  return { from: `${y}-${mm}-01`, to: `${y}-${mm}-${String(last).padStart(2, "0")}` };
}

export function sampleInvoice(companyName: string): InvoiceDocumentInput {
  const today = lagosToday();
  const { from, to } = monthBounds(today);
  const line = (description: string, source: string, qty: number, rateKobo: bigint) => ({
    description,
    sourceSummary: source,
    kind: "work" as const,
    unit: "shift" as const,
    quantity: String(qty),
    unitRateKobo: rateKobo,
    amountKobo: rateKobo * BigInt(qty),
    vatable: true,
    disbursement: false,
    manualReason: null,
  });
  const lines = [
    line("Guard · Day shifts · Sample site", "22 approved shifts", 22, 1_250_000n),
    line("Guard · Night shifts · Sample site", "20 approved shifts", 20, 1_500_000n),
  ];
  const subtotal = lines.reduce((s, l) => s + l.amountKobo, 0n);
  const vat = (subtotal * 75n) / 1000n;
  return {
    number: "SAMPLE-0001",
    issueDate: today,
    dueDate: today,
    termsDays: 0,
    periodFrom: from,
    periodTo: to,
    supplier: {
      legalName: companyName,
      tradingName: null,
      rcNumber: null,
      tin: null,
      address: null,
    },
    billTo: { legalName: "Sample Client Ltd", address: "Sample address", tin: null },
    contract: { reference: "SAMPLE", name: "Sample contract" },
    lines,
    vatTreatment: "standard",
    vatRateBps: 750,
    vatReference: null,
    subtotalKobo: subtotal,
    vatKobo: vat,
    totalKobo: subtotal + vat,
    expectedWhtKobo: subtotal / 50n,
    expectedVatWithheldKobo: 0n,
    clientDeductsWht: "expected",
    clientWithholdsVat: false,
    bank: { bankName: "Sample Bank", accountName: companyName, accountNumber: SAMPLE_ACCOUNT },
  };
}

export function samplePayslip(companyName: string): PayslipView {
  const today = lagosToday();
  const { from, to } = monthBounds(today);
  const line = (position: number, code: string, kind: string, label: string, kobo: string) => ({
    position,
    code,
    kind,
    label,
    amount_kobo: kobo,
  });
  return parsePayslipView({
    payslip_id: "00000000-0000-4000-8000-000000000001",
    run_id: "00000000-0000-4000-8000-000000000002",
    worker_id: "00000000-0000-4000-8000-000000000003",
    run_status: "released",
    period_start: from,
    period_end: to,
    pay_date: to,
    currency: "NGN",
    gross_kobo: "12000000",
    paye_kobo: "566000",
    pension_employee_kobo: "960000",
    pension_employer_kobo: "1200000",
    nhf_kobo: "0",
    other_deductions_kobo: "0",
    net_kobo: "10474000",
    carried_forward_kobo: "0",
    nsitf_kobo: "120000",
    itf_kobo: "120000",
    employment_type: "permanent",
    tax_state: "Lagos",
    pfa_name: "Sample Pension",
    rule_set_name: null,
    organisation: { name: companyName, legal_name: null, address: null, logo_path: null },
    worker: {
      first_name: "Sample",
      last_name: "Worker",
      staff_id: "SAMPLE-1",
      job_title: "Guard",
      bank_name: "Sample Bank",
      bank_account_last4: "0000",
      rsa_pin_last4: null,
    },
    annual_rent_kobo: null,
    lines: [
      line(1, "basic", "earning", "Basic", "6000000"),
      line(2, "housing", "earning", "Housing", "3600000"),
      line(3, "transport", "earning", "Transport", "2400000"),
      line(4, "paye", "statutory", "Income tax (PAYE)", "566000"),
      line(5, "pension_employee", "statutory", "Your pension, 8%", "960000"),
      line(6, "pension_employer", "employer", "Pension, 10%", "1200000"),
      line(7, "nsitf", "employer", "NSITF, 1%", "120000"),
      line(8, "itf", "employer", "ITF, 1%", "120000"),
    ],
    year_to_date: {
      year: Number(today.slice(0, 4)),
      payslips: 1,
      gross_kobo: "12000000",
      paye_kobo: "566000",
      pension_employee_kobo: "960000",
      nhf_kobo: "0",
      net_kobo: "10474000",
    },
    document: null,
  });
}
