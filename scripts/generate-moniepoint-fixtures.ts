/**
 * Writes the slice 6.4b fixtures: a made-up Moniepoint business account statement in the
 * export's layout (docs/PHASE_6.md 6.4b), its zip written with data descriptors as the bank's is.
 * Slice 6.4c: most transfers out carry a charge, one salary transfer is ₦745,250 with a ₦50
 * charge, and one credit (an invoice paid in full) carries a ₦50 charge; each such row is
 * expected as two lines, the transaction at its own amount and a bank charge.
 *
 * - fixtures/statements/moniepoint-business-sample.xlsx: 31 rows, 1 to 30 November 2026.
 * - fixtures/statements/moniepoint-business-sample.expected.json: every line as it must be stored,
 *   worked out here from the transactions themselves (not by the parser), and the summary.
 * - fixtures/statements/moniepoint-business-overlap.xlsx: a later export repeating the last four
 *   lines, a near-duplicate (same day, amount and narration, another reference) and three new
 *   lines. Its counts are in the expected file under `overlap`.
 *
 * Every name, number and account is made up (account numbers start 000). Two pairs of lines share
 * a second and sit in the file in the opposite order to their balances, one at each end, as the
 * bank's export does. Money cells are floats, some printed with 17 significant digits.
 *
 * Run: pnpm exec tsx scripts/generate-moniepoint-fixtures.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { streamingXlsx, type StreamingCell } from "../tests/unit/helpers/streaming-xlsx";

const COMPANY = "PILOT FACILITY SERVICES LTD";
const ACCOUNT_NUMBER = "0004564410";
const OPENING_KOBO = 50_000_000n; // ₦500,000.00

type Kind = "TRANSFER" | "AIRTIME" | "BILL_PAYMENT" | "DATA_PURCHASE" | "";

interface Tx {
  /** Lagos time, as the export writes it. */
  at: string; // YYYY-MM-DD HH:MM:SS
  kind: Kind;
  direction: "debit" | "credit";
  amountKobo: bigint; // Transaction Amount (L)
  chargeKobo: bigint; // Charge (R)
  ref: string;
  rrn: string;
  narration: string;
  beneficiary?: [string, string];
  source?: [string, string];
  /** Position in the file, when it differs from time order (same-second pairs). */
  swapWithNext?: boolean;
}

const out = (
  at: string,
  amount: bigint,
  charge: bigint,
  ref: string,
  name: string,
  account: string,
  extra: Partial<Tx> = {},
): Tx => ({
  at,
  kind: "TRANSFER",
  direction: "debit",
  amountKobo: amount,
  chargeKobo: charge,
  ref,
  rrn: `0000${ref.slice(-8)}`,
  narration: `TRANSFER TO ${name.toUpperCase()}/${account}/FAKE MICROFINANCE BANK`,
  beneficiary: [name, "Fake Microfinance Bank"],
  ...extra,
});

const credit = (
  at: string,
  amount: bigint,
  ref: string,
  from: string,
  narration: string,
  extra: Partial<Tx> = {},
): Tx => ({
  at,
  kind: "TRANSFER",
  direction: "credit",
  amountKobo: amount,
  chargeKobo: 0n,
  ref,
  rrn: `0000${ref.slice(-8)}`,
  narration,
  source: [from, "Fake Commercial Bank"],
  ...extra,
});

const bill = (at: string, kind: Kind, amount: bigint, ref: string, narration: string): Tx => ({
  at,
  kind,
  direction: "debit",
  amountKobo: amount,
  chargeKobo: 0n,
  ref,
  rrn: "",
  narration,
});

/** The sample's transactions in time order. */
const SAMPLE: Tx[] = [
  // Two lines in the same second, written in the opposite order to their balances.
  out("2026-11-02 08:15:42", 4_500_000n, 1_000n, "MPT2611020001", "Ada Pilot", "0001112223", {
    swapWithNext: true,
  }),
  out("2026-11-02 08:15:42", 3_250_050n, 1_000n, "MPT2611020002", "Bayo Sample", "0002223334"),
  bill(
    "2026-11-02 09:01:10",
    "AIRTIME",
    100_000n,
    "MPT2611020003",
    "AIRTIME PURCHASE MTN 0000000001",
  ),
  credit(
    "2026-11-03 10:22:05",
    64_231_250n,
    "MPT2611030004",
    "Coastline Pilot Ltd",
    "TRANSFER FROM COASTLINE PILOT LTD/INV-0412 PART PAYMENT",
  ),
  out("2026-11-03 11:40:00", 1_234_556n, 2_500n, "MPT2611030005", "Chidi Test", "0003334445"),
  bill(
    "2026-11-04 07:30:30",
    "BILL_PAYMENT",
    2_500_000n,
    "MPT2611040006",
    "BILL PAYMENT FAKE DISCO PREPAID METER 00000000011",
  ),
  out("2026-11-04 12:05:19", 15_000_000n, 5_000n, "MPT2611040007", "Ngozi Example", "0004445556"),
  bill(
    "2026-11-05 08:00:01",
    "DATA_PURCHASE",
    350_000n,
    "MPT2611050008",
    "DATA PURCHASE 10GB 0000000002",
  ),
  credit(
    "2026-11-05 14:18:44",
    41_778_000n,
    "MPT2611050009",
    "Greenfield Pilot Estates",
    "TRANSFER FROM GREENFIELD PILOT ESTATES INV-0412 BALANCE",
  ),
  out("2026-11-06 09:45:12", 7_500_000n, 1_000n, "MPT2611060010", "Emeka Mock", "0005556667"),
  out("2026-11-06 16:20:59", 2_000_000n, 1_000n, "MPT2611060011", "Funke Dummy", "0006667778"),
  bill(
    "2026-11-07 10:10:10",
    "AIRTIME",
    50_000n,
    "MPT2611070012",
    "AIRTIME PURCHASE GLO 0000000003",
  ),
  out("2026-11-09 08:30:00", 12_345_600n, 5_000n, "MPT2611090013", "Gbenga Fake", "0007778889"),
  // An invoice paid in full (₦100,000) with a ₦50 charge on the way in: ₦99,950 settles.
  credit(
    "2026-11-10 11:11:11",
    10_000_000n,
    "MPT2611100014",
    "Harbour Pilot Services",
    "TRANSFER FROM HARBOUR PILOT SERVICES INV-0420 OCT RETAINER",
    { chargeKobo: 5_000n },
  ),
  out("2026-11-10 15:45:30", 980_075n, 1_000n, "MPT2611100015", "Ifeoma Trial", "0008889990"),
  bill(
    "2026-11-11 09:09:09",
    "BILL_PAYMENT",
    1_800_000n,
    "MPT2611110016",
    "BILL PAYMENT FAKE CABLE TV MONTHLY 0000000004",
  ),
  out("2026-11-12 13:00:45", 5_000_000n, 1_000n, "MPT2611120017", "Ada Pilot", "0001112223"),
  bill(
    "2026-11-13 08:45:00",
    "DATA_PURCHASE",
    150_000n,
    "MPT2611130018",
    "DATA PURCHASE 2GB 0000000005",
  ),
  out(
    "2026-11-14 10:30:20",
    25_000_000n,
    5_000n,
    "MPT2611140019",
    "Jide Placeholder",
    "0009990001",
  ),
  credit(
    "2026-11-16 09:20:00",
    5_000_000n,
    "MPT2611160020",
    "Kemi Pilot",
    "TRANSFER FROM KEMI PILOT REFUND OF ADVANCE",
  ),
  out("2026-11-17 11:59:59", 3_333_333n, 1_000n, "MPT2611170021", "Lola Specimen", "0001231231"),
  bill(
    "2026-11-18 07:07:07",
    "AIRTIME",
    200_000n,
    "MPT2611180022",
    "AIRTIME PURCHASE AIRTEL 0000000006",
  ),
  out("2026-11-19 14:14:14", 6_000_000n, 1_000n, "MPT2611190023", "Musa Sample", "0004564564"),
  {
    ...bill("2026-11-20 10:00:00", "", 5_375n, "MPT2611200024", "SMS ALERT CHARGES NOVEMBER"),
  },
  out("2026-11-23 09:30:00", 8_750_000n, 1_000n, "MPT2611230025", "Ada Pilot", "0001112223"),
  credit(
    "2026-11-24 16:40:00",
    22_500_000n,
    "MPT2611240026",
    "Coastline Pilot Ltd",
    "TRANSFER FROM COASTLINE PILOT LTD INV-0415",
  ),
  out("2026-11-25 12:00:00", 4_000_000n, 1_000n, "MPT2611250027", "Bayo Sample", "0002223334"),
  bill(
    "2026-11-26 08:20:00",
    "BILL_PAYMENT",
    1_000_000n,
    "MPT2611260028",
    "BILL PAYMENT FAKE WATER BOARD 0000000007",
  ),
  // A salary transfer of ₦745,250 with a ₦50 charge: Settlement Debit ₦745,300.
  {
    ...out(
      "2026-11-27 09:00:00",
      74_525_000n,
      5_000n,
      "MPT2611270035",
      "Pilot Staff",
      "0000000035",
    ),
    narration: "BULK TRF SALARY OCT 2026 PILOT FACILITY SERVICES",
  },
  // The last two lines share a second, written in the opposite order to their balances.
  out("2026-11-28 17:45:03", 1_500_000n, 1_000n, "MPT2611280029", "Chidi Test", "0003334445", {
    swapWithNext: true,
  }),
  out("2026-11-28 17:45:03", 2_250_000n, 1_000n, "MPT2611280030", "Ngozi Example", "0004445556"),
];

/** The overlap export's own new transactions (after the sample's last four). */
const OVERLAP_NEW: Tx[] = [
  // Same day, amount and narration as the sample's line MPT2611280030, another reference.
  out("2026-11-28 18:02:10", 2_250_000n, 1_000n, "MPT2611280031", "Ngozi Example", "0004445556"),
  credit(
    "2026-11-29 10:00:00",
    15_000_000n,
    "MPT2611290032",
    "Harbour Pilot Services",
    "TRANSFER FROM HARBOUR PILOT SERVICES NOV RETAINER",
  ),
  bill(
    "2026-11-30 09:00:00",
    "AIRTIME",
    100_000n,
    "MPT2611300033",
    "AIRTIME PURCHASE MTN 0000000001",
  ),
  out("2026-11-30 15:30:00", 3_000_000n, 1_000n, "MPT2611300034", "Emeka Mock", "0005556667"),
];

interface Line extends Tx {
  debitKobo: bigint; // N = L + R
  creditKobo: bigint; // O = L − R
  beforeKobo: bigint;
  afterKobo: bigint;
}

/** Balances in time order. */
function withBalances(txs: readonly Tx[], opening: bigint): Line[] {
  let balance = opening;
  return txs.map((tx) => {
    const debitKobo = tx.direction === "debit" ? tx.amountKobo + tx.chargeKobo : 0n;
    const creditKobo = tx.direction === "credit" ? tx.amountKobo - tx.chargeKobo : 0n;
    const beforeKobo = balance;
    balance = balance - debitKobo + creditKobo;
    return { ...tx, debitKobo, creditKobo, beforeKobo, afterKobo: balance };
  });
}

/** File order: same-second pairs marked `swapWithNext` change places. */
function fileOrder(lines: readonly Line[]): Line[] {
  const order = [...lines];
  for (let i = 0; i < order.length - 1; i += 1) {
    if (order[i]!.swapWithNext) {
      [order[i], order[i + 1]] = [order[i + 1]!, order[i]!];
      i += 1;
    }
  }
  return order;
}

/** Excel's 1900 date system: days since 1899-12-30, the time as a fraction. */
function serial(at: string): string {
  const [date, time] = at.split(" ") as [string, string];
  const [y, mo, d] = date.split("-").map(Number) as [number, number, number];
  const [h, mi, s] = time.split(":").map(Number) as [number, number, number];
  const days = (Date.UTC(y, mo - 1, d) - Date.UTC(1899, 11, 30)) / 86_400_000;
  return String(days + (h * 3600 + mi * 60 + s) / 86_400);
}

/** A money cell as the export stores it: a float; every third one with 17 digits. */
let printed = 0;
function money(kobo: bigint): StreamingCell {
  const value = Number(kobo) / 100;
  printed += 1;
  return { n: printed % 3 === 0 ? value.toPrecision(17) : String(value) };
}

const naira = (kobo: bigint) => ({ n: String(Number(kobo) / 100) });

/** `timeOrder` is the lines in time and balance order; the sheet holds them in file order. */
function sheet(timeOrder: readonly Line[], period: string): StreamingCell[][] {
  const lines = fileOrder(timeOrder);
  const openingKobo = timeOrder[0]!.beforeKobo;
  const closingKobo = timeOrder[timeOrder.length - 1]!.afterKobo;
  const totalDebit = lines.reduce((s, l) => s + l.debitKobo, 0n);
  const totalCredit = lines.reduce((s, l) => s + l.creditKobo, 0n);
  const blank = (n: number): StreamingCell[] => Array.from({ length: n }, () => null);
  const titleRow = (a: string, c: string | null, v: string | null, x: StreamingCell) => [
    a,
    null,
    c,
    ...blank(18),
    v,
    null,
    x,
  ];
  const rows: StreamingCell[][] = [
    ["Account Statement"],
    ["Account Details", ...blank(21), "Account Summary"],
    titleRow("Account Name:", COMPANY, "Opening Balance:", naira(openingKobo)),
    titleRow("Account Number:", ACCOUNT_NUMBER, "Closing Balance:", naira(closingKobo)),
    titleRow("Currency:", "NGN", "Total Debit:", naira(totalDebit)),
    titleRow("Date:", period, "Total Credit:", naira(totalCredit)),
    ["Address:", null, "12 Fake Close, Ikeja, Lagos"],
    [
      "Date",
      "Account Name",
      "Transaction Type",
      "Transaction Status",
      null,
      null,
      "Terminal ID",
      "RRN",
      "Transaction Ref",
      null,
      "Reversal Status",
      "Transaction Amount (NGN)",
      null,
      "Settlement Debit (NGN)",
      "Settlement Credit (NGN)",
      "Balance Before (NGN)",
      "Balance After (NGN)",
      "Charge (NGN)",
      "Beneficiary",
      "Beneficiary Institution",
      "Source",
      "Source Institution",
      "Narration",
    ],
  ];
  for (const [i, l] of lines.entries()) {
    rows.push([
      { n: serial(l.at) },
      COMPANY,
      l.kind === "" ? null : l.kind,
      "COMPLETED",
      null,
      null,
      l.kind === "TRANSFER" ? null : "FAKETERM01",
      l.rrn === "" ? null : l.rrn,
      l.ref,
      null,
      i % 2 === 0 ? "N/A" : null,
      money(l.amountKobo),
      null,
      money(l.debitKobo),
      money(l.creditKobo),
      money(l.beforeKobo),
      money(l.afterKobo),
      money(l.chargeKobo),
      l.beneficiary?.[0] ?? null,
      l.beneficiary?.[1] ?? null,
      l.source?.[0] ?? null,
      l.source?.[1] ?? null,
      l.narration,
    ]);
  }
  rows.push([]); // the export's empty last row
  return rows;
}

interface ExpectedLine {
  row: number;
  part: "whole" | "main" | "charge";
  kind: "transaction" | "bank_charge";
  value_date: string;
  value_time: string;
  narration: string;
  direction: "debit" | "credit";
  amount_kobo: string;
  balance_kobo: string;
  balance_before_kobo: string;
  bank_reference: string;
  occurrence: number;
}

/**
 * The lines a row must become (slice 6.4c): one line when it has no charge; else the transaction
 * at its own amount (L), running from the balance before to before ∓ L, then a bank charge debit
 * (R) running on to the balance after.
 */
function expectedLines(lines: readonly Line[]): ExpectedLine[] {
  return lines.flatMap<ExpectedLine>((l, i) => {
    const base = {
      row: 9 + i,
      value_date: l.at.slice(0, 10),
      value_time: l.at.slice(11),
      bank_reference: l.ref,
      occurrence: 1,
    };
    if (l.chargeKobo === 0n) {
      return [
        {
          ...base,
          part: "whole" as const,
          kind: "transaction" as const,
          narration: l.narration,
          direction: l.direction,
          amount_kobo: (l.direction === "debit" ? l.debitKobo : l.creditKobo).toString(),
          balance_kobo: l.afterKobo.toString(),
          balance_before_kobo: l.beforeKobo.toString(),
        },
      ];
    }
    const between =
      l.direction === "debit" ? l.beforeKobo - l.amountKobo : l.beforeKobo + l.amountKobo;
    return [
      {
        ...base,
        part: "main" as const,
        kind: "transaction" as const,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amountKobo.toString(),
        balance_kobo: between.toString(),
        balance_before_kobo: l.beforeKobo.toString(),
      },
      {
        ...base,
        part: "charge" as const,
        kind: "bank_charge" as const,
        narration: `Bank charge ${l.ref}`,
        direction: "debit" as const,
        amount_kobo: l.chargeKobo.toString(),
        balance_kobo: l.afterKobo.toString(),
        balance_before_kobo: between.toString(),
      },
    ];
  });
}

const dir = resolve(import.meta.dirname, "../fixtures/statements");
mkdirSync(dir, { recursive: true });

const sampleLines = withBalances(SAMPLE, OPENING_KOBO);
const sampleFile = fileOrder(sampleLines);
const MERGES = ["E8:F8", "J8:J8", "M8:M8"];
writeFileSync(
  resolve(dir, "moniepoint-business-sample.xlsx"),
  streamingXlsx(sheet(sampleLines, "01/11/2026 - 30/11/2026"), { merges: MERGES }),
);

const closing = sampleLines[sampleLines.length - 1]!.afterKobo;
const repeated = sampleLines.slice(-4);
const overlapLines = [...repeated, ...withBalances(OVERLAP_NEW, closing)];
const overlapFile = fileOrder(overlapLines);
writeFileSync(
  resolve(dir, "moniepoint-business-overlap.xlsx"),
  streamingXlsx(sheet(overlapLines, "26/11/2026 - 30/11/2026"), { merges: MERGES }),
);

const sum = (lines: readonly Line[], key: "debitKobo" | "creditKobo") =>
  lines.reduce((s, l) => s + l[key], 0n).toString();
const total = (lines: readonly ExpectedLine[], pick: (l: ExpectedLine) => boolean) =>
  lines
    .filter(pick)
    .reduce((s, l) => s + BigInt(l.amount_kobo), 0n)
    .toString();
const sampleExpected = expectedLines(sampleFile);
const overlapExpected = expectedLines(overlapFile);
const isCredit = (l: ExpectedLine) => l.direction === "credit";
const isDebit = (l: ExpectedLine) => l.direction === "debit";
const isCharge = (l: ExpectedLine) => l.kind === "bank_charge";
const swapped = sampleFile
  .map((l, i) => (l.swapWithNext ? `${9 + i}-${10 + i}` : null))
  .filter((r): r is string => r !== null);
const repeatedRefs = new Set(repeated.map((l) => l.ref));
const expected = {
  description: `Made-up Moniepoint business account statement (slice 6.4b, charges split in 6.4c) in the export's layout; every name, number and account is fake. Written by scripts/generate-moniepoint-fixtures.ts from the transactions themselves. Amounts are kobo as strings; 'row' is the row in the file (header on row 8). A row with a charge is two lines: the transaction at its Transaction Amount (part main) and a bank charge debit of its Charge (part charge), the balances running on inside the row; together they equal its Settlement Debit (or Credit). Rows ${swapped.join(" and ")} share a second and sit in the file in the opposite order to their balances, so only the per-row balance check (before - debit + credit = after) holds for every row. The file's own Total Debit and Total Credit (X5, X6) are the settlement sums in 'settlement'.`,
  template_id: "moniepoint_business_v1",
  account_number_last4: ACCOUNT_NUMBER.slice(-4),
  summary: {
    rows: sampleFile.length,
    lines_read: sampleExpected.length,
    credit_count: sampleExpected.filter(isCredit).length,
    credit_total_kobo: total(sampleExpected, isCredit),
    debit_count: sampleExpected.filter(isDebit).length,
    debit_total_kobo: total(sampleExpected, isDebit),
    charge_count: sampleExpected.filter(isCharge).length,
    charge_total_kobo: total(sampleExpected, isCharge),
    settlement: {
      debit_total_kobo: sum(sampleFile, "debitKobo"),
      credit_total_kobo: sum(sampleFile, "creditKobo"),
    },
    period_from: "2026-11-02",
    period_to: "2026-11-28",
    opening_balance_kobo: OPENING_KOBO.toString(),
    closing_balance_kobo: closing.toString(),
    balance_check: "ok",
    refused: 0,
    invoice_0412_credits: sampleFile.filter((l) => l.narration.includes("INV-0412")).length,
  },
  lines: sampleExpected,
  overlap: {
    rows: overlapFile.length,
    lines_read: overlapExpected.length,
    skipped: overlapExpected.filter((l) => repeatedRefs.has(l.bank_reference)).length,
    suspected: 1,
    inserted: overlapExpected.filter((l) => !repeatedRefs.has(l.bank_reference)).length,
    opening_balance_kobo: repeated[0]!.beforeKobo.toString(),
    closing_balance_kobo: overlapLines[overlapLines.length - 1]!.afterKobo.toString(),
  },
};
writeFileSync(
  resolve(dir, "moniepoint-business-sample.expected.json"),
  `${JSON.stringify(expected, null, 2)}\n`,
);
console.log(
  `wrote ${sampleFile.length} + ${overlapFile.length} rows (${sampleExpected.length} + ${overlapExpected.length} lines)`,
);
