/**
 * Lira's import card (slice L2.5, money review L1): `planImportCommit` runs the same fresh check
 * commit runs, from the stored rows, and gives the card's counts, pay totals and pin. A changed
 * pay cell changes the pin (Confirm refuses); a changed bank account number doesn't (it counts
 * only as filled, and the number itself waits for a second approver anyway).
 */
import { randomBytes } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

vi.mock("@/server/people/imports/context", () => ({ loadImportContext: async () => ({}) }));

import { validatePeopleImport } from "@/server/people/import";
import { TEMPLATE_COLUMNS } from "@/server/people/import/columns";
import { planImportCommit } from "@/server/people/imports/batches";
import { toRowDoc } from "@/server/people/imports/rows";

const ORG = "6f0c1f51-3c2b-4c5e-9d38-0d6a3b2f4a11";
const BATCH = "00000000-0000-4000-8000-0000000000e5";
const rowId = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

beforeAll(() => {
  // A throwaway key: never a real one.
  vi.stubEnv("PII_ENCRYPTION_KEY", randomBytes(32).toString("base64"));
});

afterAll(() => {
  vi.unstubAllEnvs();
});

type Cells = Partial<Record<(typeof TEMPLATE_COLUMNS)[number], string>>;

const BASE: Cells[] = [
  {
    employee_id: "PC-0001",
    first_name: "Bisi",
    job_title: "Guard",
    last_name: "Ade",
    phone: "08034000001",
    employment_type: "Permanent",
    start_date: "2026-01-05",
    department: "Security",
    pay_type: "Monthly",
    basic_monthly: "450000",
    bank_name: "GTBank",
    bank_account_number: "2000001234",
    account_name: "Bisi Ade",
  },
  {
    employee_id: "PC-0002",
    first_name: "Tunde",
    job_title: "Guard",
    last_name: "Bakare",
    phone: "08034000002",
    employment_type: "Casual",
    start_date: "2026-01-05",
    department: "Security",
    pay_type: "Daily",
    daily_rate: "15000",
  },
  {
    // Held back: the phone isn't a Nigerian mobile number.
    employee_id: "PC-0003",
    first_name: "Kola",
    job_title: "Guard",
    last_name: "Adebayo",
    phone: "12",
    employment_type: "Permanent",
    start_date: "2026-01-05",
    pay_type: "Monthly",
    basic_monthly: "900000",
  },
];

function csv(rows: Cells[]): Uint8Array {
  const lines = [
    TEMPLATE_COLUMNS.join(","),
    ...rows.map((r) => TEMPLATE_COLUMNS.map((c) => r[c] ?? "").join(",")),
  ];
  return new TextEncoder().encode(`${lines.join("\n")}\n`);
}

/** A Supabase stand-in over one stored batch. */
function fakeDb(columns: string[], stored: Record<string, unknown>[]) {
  return {
    from(table: string) {
      const builder: Record<string, unknown> = {};
      let head = false;
      builder.select = (_: string, options?: { head?: boolean }) => {
        head = options?.head === true;
        return builder;
      };
      for (const m of ["eq", "neq", "order", "is"]) builder[m] = () => builder;
      builder.maybeSingle = async () => ({
        data:
          table === "import_batches"
            ? {
                id: BATCH,
                status: "validated",
                file_name: "staff.csv",
                file_format: "csv",
                file_path: `${ORG}/${BATCH}.csv`,
                file_removed_at: null,
                columns,
                file_notes: [],
                file_problems: [],
                created_by: null,
              }
            : null,
        error: null,
      });
      builder.range = async () => ({ data: stored, error: null });
      builder.then = (resolve: (v: unknown) => unknown) =>
        Promise.resolve(head ? { count: 0, error: null } : { data: stored, error: null }).then(
          resolve,
        );
      return builder;
    },
  };
}

async function planFor(rows: Cells[]) {
  const checked = await validatePeopleImport({ name: "staff.csv", bytes: csv(rows) }, {});
  if (!checked.ok) throw new Error("the sample file did not validate");
  const stored = checked.rows.map((r) => {
    const doc = toRowDoc(ORG, rowId(r.rowNumber), r, []);
    return {
      id: doc.id,
      row_number: doc.row_number,
      raw: doc.raw,
      nin_enc: doc.nin_enc,
      bank_account_enc: doc.bank_account_enc,
      rsa_pin_enc: doc.rsa_pin_enc,
      numeric_columns: doc.numeric_columns,
      extra_values: doc.extra_values,
      fixes: doc.fixes,
    };
  });
  return planImportCommit(fakeDb(checked.columns.present, stored) as never, ORG, BATCH);
}

const withCell = (row: number, cells: Cells) =>
  BASE.map((r, i) => (i === row ? { ...r, ...cells } : r));

describe("planImportCommit", () => {
  it("counts what imports now, and sums pay in kobo", async () => {
    const plan = await planFor(BASE);
    expect(plan).toMatchObject({
      batchId: BATCH,
      fileName: "staff.csv",
      importable: 2,
      held: 1,
      alreadyImported: 0,
      withPayRate: 2,
      withBankDetails: 1,
      // ₦450,000 monthly basic; ₦15,000 a day. The held row's ₦900,000 is not counted.
      totalMonthlyBasicKobo: 45_000_000n,
      totalDailyRateKobo: 1_500_000n,
    });
    expect(plan.newNames.departments).toEqual(["Security"]);
    expect(plan.pin).toMatch(/^[0-9a-f]{64}$/);
  });

  it("gives the same pin for the same rows", async () => {
    expect((await planFor(BASE)).pin).toBe((await planFor(BASE)).pin);
  });

  it("changes the pin when a pay cell changes", async () => {
    const before = await planFor(BASE);
    const raised = await planFor(withCell(0, { basic_monthly: "460000" }));
    expect(raised.pin).not.toBe(before.pin);
    expect(raised.totalMonthlyBasicKobo).toBe(46_000_000n);
    const daily = await planFor(withCell(1, { daily_rate: "16000" }));
    expect(daily.pin).not.toBe(before.pin);
  });

  it("keeps the pin when only a bank account number changes", async () => {
    const before = await planFor(BASE);
    const other = await planFor(withCell(0, { bank_account_number: "2000009999" }));
    expect(other.pin).toBe(before.pin);
    // Adding or removing one is a change.
    const none = await planFor(
      withCell(0, { bank_account_number: "", bank_name: "", account_name: "" }),
    );
    expect(none.pin).not.toBe(before.pin);
    expect(none.withBankDetails).toBe(0);
  });
});
