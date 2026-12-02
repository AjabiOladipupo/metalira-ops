/**
 * Writes the synthetic bank statement fixtures of slice 6.4 (docs/PHASE_6.md "Fixtures"):
 * fixtures/statements/generic-october-2026.csv and .xlsx (the same lines) and
 * fixtures/statements/overlap-november-2026.csv. Names, numbers and accounts are made up.
 *
 * The CSVs are byte-for-byte deterministic (tests/unit/billing/statement-fixtures.test.ts checks
 * the lines against generic-october-2026.expected.json). The .xlsx cells are deterministic too,
 * but the zip writer stamps the time on each entry, so commit a new .xlsx only when the data
 * changes.
 *
 * Run: pnpm exec tsx scripts/generate-statement-fixtures.ts
 */
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import writeXlsxFile from "write-excel-file/node";

type Row = {
  date: string; // DD/MM/YYYY
  ref: string;
  narration: string;
  debit: string;
  credit: string;
  balance: string;
};

const TITLE_ROWS = [
  ["Account Name", "ADEBAYO FACILITY SERVICES LTD"],
  ["Account Number", "0123454410"],
  ["Currency", "NGN"],
];
const HEADER = ["Trans Date", "Value Date", "Reference", "Narration", "Debit", "Credit", "Balance"];

const OCTOBER: Row[] = [
  {
    date: "23/10/2026",
    ref: "FT26296SAL01",
    narration: "BULK TRF SALARY OCT 2026 AFS",
    debit: "745,250.00",
    credit: "",
    balance: "504,750.00",
  },
  {
    date: "30/10/2026",
    ref: "FT26303CST12",
    narration: "TRF/COASTLINE LOGISTICS NIG LTD/INV-0412",
    debit: "",
    credit: "642,312.50",
    balance: "1,147,062.50",
  },
  {
    date: "31/10/2026",
    ref: "FT26304GRN07",
    narration: "GREENFIELD ESTATES LTD INV 0414 OCT",
    debit: "",
    credit: "417,780.00",
    balance: "1,564,842.50",
  },
  {
    date: "31/10/2026",
    ref: "CHG26304SMS",
    narration: "SMS ALERT CHARGES",
    debit: "1,500.00",
    credit: "",
    balance: "1,563,342.50",
  },
  {
    date: "02/11/2026",
    ref: "FT26306MRN03",
    narration: "MARINA HOLDINGS PART PYMT INV0413",
    debit: "",
    credit: "200,000.00",
    balance: "1,763,342.50",
  },
  {
    date: "02/11/2026",
    ref: "FT26306ADB44",
    narration: "ADEBOLA T. PAYMENT",
    debit: "",
    credit: "450,000.00",
    balance: "2,213,342.50",
  },
  {
    date: "03/11/2026",
    ref: "",
    narration: "POS SETTLEMENT 0031",
    debit: "",
    credit: "50,000.00",
    balance: "2,263,342.50",
  },
  {
    date: "03/11/2026",
    ref: "",
    narration: "POS SETTLEMENT 0031",
    debit: "",
    credit: "50,000.00",
    balance: "2,313,342.50",
  },
];

const OVERLAP: Row[] = [
  OCTOBER[1]!,
  OCTOBER[2]!,
  // Row 3 again from another channel: same date, amount and narration, another balance and
  // reference. Held as a suspected duplicate.
  {
    date: "02/11/2026",
    ref: "MOB26306MRN9",
    narration: "MARINA HOLDINGS PART PYMT INV0413",
    debit: "",
    credit: "200,000.00",
    balance: "1,764,842.50",
  },
  OCTOBER[5]!,
  {
    date: "04/11/2026",
    ref: "FT26308CST20",
    narration: "TRF/COASTLINE LOGISTICS NIG LTD/ADVANCE NOV",
    debit: "",
    credit: "100,000.00",
    balance: "2,313,342.50",
  },
];

function csvCell(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

function statementCsv(period: string, opening: string, rows: Row[], closing: string): string {
  const lines: string[][] = [
    ...TITLE_ROWS,
    ["Period", period],
    [],
    HEADER,
    ["", "", "", "Opening balance", "", "", opening],
    ...rows.map((r) => [r.date, r.date, r.ref, r.narration, r.debit, r.credit, r.balance]),
    ["", "", "", "Closing balance", "", "", closing],
  ];
  return `${lines.map((l) => l.map(csvCell).join(",")).join("\r\n")}\r\n`;
}

type Cell = {
  value: string | number | Date;
  type?: typeof String | typeof Number | typeof Date;
  format?: string;
} | null;

const text = (value: string): Cell => (value === "" ? null : { value, type: String });
// Test tooling only: Excel stores amounts as numbers, so the fixture does too. The reader takes
// them back as the exact digits stored, never as floats.
const amount = (value: string): Cell =>
  value === ""
    ? null
    : { value: Number(value.replace(/,/g, "")), type: Number, format: "#,##0.00" };
const date = (value: string): Cell => {
  const [d, m, y] = value.split("/");
  return { value: new Date(`${y}-${m}-${d}T00:00:00Z`), type: Date, format: "dd/mm/yyyy" };
};

async function main() {
  const dir = resolve("fixtures/statements");
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    resolve(dir, "generic-october-2026.csv"),
    statementCsv("23-Oct-2026 to 03-Nov-2026", "1,250,000.00", OCTOBER, "2,313,342.50"),
  );
  writeFileSync(
    resolve(dir, "overlap-november-2026.csv"),
    statementCsv("30-Oct-2026 to 04-Nov-2026", "504,750.00", OVERLAP, "2,313,342.50"),
  );

  const sheet: Cell[][] = [
    ...TITLE_ROWS.map((r) => r.map(text)),
    [text("Period"), text("23-Oct-2026 to 03-Nov-2026")],
    [null],
    HEADER.map(text),
    [null, null, null, text("Opening balance"), null, null, amount("1,250,000.00")],
    ...OCTOBER.map((r) => [
      date(r.date),
      date(r.date),
      text(r.ref),
      text(r.narration),
      amount(r.debit),
      amount(r.credit),
      amount(r.balance),
    ]),
    [null, null, null, text("Closing balance"), null, null, amount("2,313,342.50")],
  ];
  const bytes = await writeXlsxFile(sheet, { sheet: "Statement" }).toBuffer();
  writeFileSync(resolve(dir, "generic-october-2026.xlsx"), bytes);
  console.log(`Wrote the statement fixtures to ${dir}`);
}

void main();
