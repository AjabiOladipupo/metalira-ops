import type { Kobo } from "@/lib/money";

/**
 * The made-up company every picture on the landing shows (slice LP.4): Palmgrove Services, on
 * Monday 23 November 2026. One set of figures, so the pay run on one tab, the invoices on the next
 * and the profit by site agree, and everything that is a sum is worked out here. Money is kobo.
 */

export const COMPANY = "Palmgrove Services";

const naira = (n: number): Kobo => BigInt(n) * 100n;
export const sum = (values: readonly Kobo[]) => values.reduce((a, b) => a + b, 0n);

/* ------------------------------------------------------------------ pay run */

const GROSS = naira(21_800_000);
const PAYE = naira(1_593_700);
const PENSION_WORKER = (GROSS * 8n) / 100n;

export const PAY_RUN = {
  people: 142,
  net: GROSS - PAYE - PENSION_WORKER,
  paye: PAYE,
  pension: PENSION_WORKER + GROSS / 10n,
  nsitf: GROSS / 100n,
  joined: { people: 4, kobo: naira(486_200) },
  left: { people: 1, kobo: -naira(129_400) },
  changed: { people: 9, kobo: naira(94_000) },
};
export const PAY_DIFFERENCE = sum([
  PAY_RUN.joined.kobo,
  PAY_RUN.left.kobo,
  PAY_RUN.changed.kobo,
]);
export const LAST_RUN = {
  people: PAY_RUN.people - PAY_RUN.joined.people + PAY_RUN.left.people,
  net: PAY_RUN.net - PAY_DIFFERENCE,
};

/* -------------------------------------------------- October, site by site */

export type SiteMonth = {
  site: string;
  client: string;
  billed: Kobo;
  wages: Kobo;
  other: Kobo;
};

export const SITES: readonly SiteMonth[] = [
  { site: "Apapa Warehouse", client: "Coastline Foods", billed: naira(12_400_000), wages: naira(8_420_000), other: naira(1_310_000) },
  { site: "Lekki Estate", client: "Greenfield Estates", billed: naira(8_600_000), wages: naira(5_980_000), other: naira(940_000) },
  { site: "Ikeja Retail Park", client: "Marina Retail", billed: naira(5_900_000), wages: naira(4_210_000), other: naira(720_000) },
  { site: "Tin Can Yard", client: "Harbour Freight", billed: naira(4_300_000), wages: naira(3_950_000), other: naira(610_000) },
];
export const leftOver = (s: SiteMonth): Kobo => s.billed - s.wages - s.other;
export const MONTH: SiteMonth = {
  site: "Total",
  client: "",
  billed: sum(SITES.map((s) => s.billed)),
  wages: sum(SITES.map((s) => s.wages)),
  other: sum(SITES.map((s) => s.other)),
};
/** Billed in September, for "Up ₦… on September 2026". */
export const BILLED_BEFORE = naira(29_800_000);
export const LEFT_OVER_BY_MONTH: readonly { key: string; kobo: Kobo }[] = [
  { key: "May", kobo: naira(3_910_000) },
  { key: "Jun", kobo: naira(4_240_000) },
  { key: "Jul", kobo: naira(3_640_000) },
  { key: "Aug", kobo: naira(4_380_000) },
  { key: "Sep", kobo: naira(4_720_000) },
  { key: "Oct", kobo: leftOver(MONTH) },
];

/* ------------------------------------------------------------------ invoices */

export type SampleInvoice = {
  number: string;
  client: string;
  period: string;
  total: Kobo;
  paid: Kobo;
  due: string;
  status: "Unpaid" | "Part paid" | "Paid" | "Overdue";
};

/** An invoice's total: its work before tax plus 7.5% VAT. */
const withVat = (kobo: Kobo) => kobo + (kobo * 75n) / 1000n;
const billedAt = (site: number) => withVat(SITES[site]?.billed ?? 0n);

export const INVOICES: readonly SampleInvoice[] = [
  { number: "INV-0421", client: "Coastline Foods", period: "1–31 Oct 2026", total: billedAt(0), paid: 0n, due: "5 Dec 2026", status: "Unpaid" },
  { number: "INV-0420", client: "Greenfield Estates", period: "1–31 Oct 2026", total: billedAt(1), paid: naira(5_000_000), due: "5 Dec 2026", status: "Part paid" },
  { number: "INV-0419", client: "Marina Retail", period: "1–31 Oct 2026", total: billedAt(2), paid: billedAt(2), due: "5 Dec 2026", status: "Paid" },
  { number: "INV-0418", client: "Harbour Freight", period: "1–31 Oct 2026", total: billedAt(3), paid: 0n, due: "5 Dec 2026", status: "Unpaid" },
  { number: "INV-0417", client: "Harbour Freight", period: "1–30 Sep 2026", total: withVat(naira(4_200_000)), paid: 0n, due: "5 Nov 2026", status: "Overdue" },
  { number: "INV-0416", client: "Coastline Foods", period: "1–30 Sep 2026", total: withVat(naira(12_000_000)), paid: withVat(naira(12_000_000)), due: "5 Nov 2026", status: "Paid" },
];
export const outstanding = (i: SampleInvoice): Kobo => i.total - i.paid;
const unpaid = INVOICES.filter((i) => outstanding(i) > 0n);
const late = INVOICES.filter((i) => i.status === "Overdue");
export const OWED = { count: unpaid.length, kobo: sum(unpaid.map(outstanding)) };
export const OVERDUE = { count: late.length, kobo: sum(late.map(outstanding)) };
/** Received in November: the paid October invoice and the part payment. */
export const RECEIVED = { count: 2, kobo: naira(5_000_000) + billedAt(2) };
export const TO_BILL = naira(21_850_000);

/* ------------------------------------------------ one person's month, in full */

export const PAYSLIP = {
  name: "Ibrahim Musa",
  staffId: "PGS-0114",
  job: "Security guard",
  earned: [
    ["Basic", naira(60_000)],
    ["Housing", naira(36_000)],
    ["Transport", naira(24_000)],
  ],
  // NTA 2025: (gross - pension - rent relief, less the tax-free band) at 15%.
  takenOut: [
    ["Income tax (PAYE)", naira(5_660)],
    ["Your pension, 8%", naira(9_600)],
  ],
} as const satisfies {
  name: string;
  staffId: string;
  job: string;
  earned: readonly (readonly [string, Kobo])[];
  takenOut: readonly (readonly [string, Kobo])[];
};
