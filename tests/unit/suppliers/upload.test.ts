/**
 * Slice 6.3c: what each row of an uploaded supplier list becomes. The lists are made up.
 */
import { describe, expect, it } from "vitest";

import { guessColumns, type RowChoice, type UploadFileRow } from "@/lib/suppliers/upload";
import { planUpload, type UploadContext } from "@/server/revenue/upload-rows";

const HEADERS = [
  "Vendor",
  "Invoice No",
  "Amount",
  "VAT",
  "Due date",
  "Invoice date",
  "Bank",
  "Account number",
  "Kind of work",
];
const columns = guessColumns(HEADERS, null);
const dates = { invoiceDate: "", dueDate: "" };
const acme = {
  id: "s1",
  name: "Acme Test Supplies Ltd",
  resident: true,
  hasTin: true,
  archived: false,
};

const context = (over: Partial<UploadContext> = {}): UploadContext => ({
  today: "2026-12-26",
  suppliers: [acme],
  bills: [],
  requireRequest: false,
  requestIds: new Set(),
  canSetAccounts: true,
  compareAccount: () => "changed",
  ...over,
});

const row = (line: number, over: Record<number, string> = {}): UploadFileRow => ({
  line,
  cells: [
    "Acme Test Supplies Ltd",
    `A-${line}`,
    "₦100,000.05",
    "7,500",
    "31/01/2027",
    "2026-12-01",
    "GTBank",
    "0123456789",
    "Rent of land or buildings",
  ].map((v, i) => over[i] ?? v),
});

const plan = (
  rows: UploadFileRow[],
  over: Partial<UploadContext> = {},
  choices: Record<string, RowChoice> = {},
) => planUpload(rows, columns, dates, choices, context(over));

describe("supplier list rows", () => {
  it("matches the usual column titles, and the company's remembered ones first", () => {
    expect(columns).toMatchObject({ supplier: 0, invoiceNumber: 1, amount: 2, work: 8 });
    expect(guessColumns(["Amount", "Net"], { amount: "net" })).toMatchObject({ amount: 1 });
  });

  it("reads money as kobo and takes the accountant's rate", () => {
    const [p] = plan([row(2)]);
    expect(p!.view.status).toBe("ready");
    expect(p!.plan).toMatchObject({ amountKobo: 10_000_005n, vatKobo: 750_000n, taxKobo: null });
    expect(p!.view.taxKobo).toBe("1000001");
    expect(p!.view.dueDate).toBe("2027-01-31");
  });

  it("never guesses the kind of work", () => {
    const [p] = plan([row(2, { 8: "rent stuff" })]);
    expect(p!.view).toMatchObject({
      status: "fix",
      billFor: "",
      taxKobo: "",
      fileWork: "rent stuff",
    });
    expect(plan([row(2, { 8: "" })], {}, { "2": { billFor: "rent" } })[0]!.view.status).toBe(
      "ready",
    );
  });

  it("asks about a new supplier, and about a name that only resembles one", () => {
    const [fresh, like] = plan([row(2, { 0: "Bolt Test Traders" }), row(3, { 0: "Acme Test" })]);
    expect(fresh!.view).toMatchObject({ status: "fix", isNewSupplier: true });
    expect(like!.view.supplierOptions).toEqual([{ id: "s1", name: acme.name }]);
    const chosen = plan(
      [row(2, { 0: "Bolt Test Traders" })],
      {},
      {
        "2": { kind: "company", resident: "yes" },
      },
    );
    expect(chosen[0]!.plan?.newSupplier).toMatchObject({ name: "Bolt Test Traders" });
    // No tax number: doubled.
    expect(chosen[0]!.view.taxKobo).toBe("2000001");
  });

  it("warns of repeats on record and in the file", () => {
    const [onRecord] = plan([row(2, { 1: "OLD/1" })], {
      bills: [
        {
          id: "b",
          supplierId: "s1",
          invoiceNumber: "old-1",
          invoiceDate: "2026-11-01",
          totalKobo: 1n,
          status: "waiting",
        },
      ],
    });
    expect(onRecord!.view.status).toBe("repeat");
    const [first, second] = plan([row(2, { 1: "X1" }), row(3, { 1: "x-1" })]);
    expect([first!.view.status, second!.view.status]).toEqual(["ready", "repeat"]);
  });

  it("says a changed account goes to a second person, and drops one that is the same", () => {
    const [changed] = plan([row(2)]);
    expect(changed!.view.notes.join()).toContain("is not applied");
    expect(changed!.view.notes.join()).not.toContain("0123456789");
    expect(changed!.plan?.account).toMatchObject({ bankCode: "058", number: "0123456789" });
    expect(plan([row(2)], { compareAccount: () => "same" })[0]!.plan?.account).toBeNull();
    expect(plan([row(2)], { compareAccount: () => "blocked" })[0]!.plan?.account).toBeNull();
  });

  it("saves and compares no account for someone who may not enter one", () => {
    const [p] = plan([row(2, { 7: "not a number" })], {
      canSetAccounts: false,
      compareAccount: () => {
        throw new Error("never asked");
      },
    });
    expect(p!.view.status).toBe("ready");
    expect(p!.plan?.account).toBeNull();
  });

  it("refuses a lost leading zero, and two accounts for one supplier", () => {
    const short = { ...row(2, { 7: "123456789" }), numeric: HEADERS.map((_, i) => i === 7) };
    expect(plan([short])[0]!.view.problems.join()).toContain("leading zero");
    const two = plan([row(2), row(3, { 7: "1111111111" })]);
    expect(two.map((p) => p.view.status)).toEqual(["fix", "fix"]);
  });
});
