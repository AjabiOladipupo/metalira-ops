/**
 * Slice 6.4b: the Moniepoint business account template against the real database, through the
 * same server specs the screen uses (upload token, upload, read, preview, import).
 * - The sample, an .xlsx written with data descriptors, uploads and reads; the template is
 *   suggested; every line is stored exactly to the kobo with the per-row balance check passing.
 * - The format is saved as kind 'template' with template_id moniepoint_business_v1.
 * - The overlap export skips the four repeats and holds the near-duplicate for review.
 * - Slice 6.4c: a row with a charge is stored as its transaction and a bank charge line (part
 *   main and charge, kind transaction and bank_charge) at the row's position; the overlap export
 *   skips both parts of a repeated row; the stored balance check and failed rows are the
 *   preview's.
 * - Beneficiary and source names, narrations, references and the account number reach neither a
 *   log nor audit_log; another company sees none of it.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { runMutation } from "@/server/identity/mutate";
import {
  importStatementSpec,
  previewStatementSpec,
  readStatementSpec,
  startStatementUploadSpec,
} from "@/server/business/collections/statements";
import type { Database } from "@/types/db";

import { STATEMENTS_BUCKET, addActiveAccount, fixtureBytes } from "./helpers/statements";
import {
  adminClient,
  anonClient,
  createTenantUser,
  loadLocalEnv,
  type Client,
  type TenantUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const SAMPLE = "moniepoint-business-sample.xlsx";
const OVERLAP = "moniepoint-business-overlap.xlsx";
const expected = JSON.parse(
  fixtureBytes("moniepoint-business-sample.expected.json").toString("utf8"),
) as {
  summary: {
    lines_read: number;
    credit_count: number;
    credit_total_kobo: string;
    debit_count: number;
    debit_total_kobo: string;
    opening_balance_kobo: string;
    closing_balance_kobo: string;
    period_from: string;
    period_to: string;
  };
  lines: {
    row: number;
    part: string;
    kind: string;
    value_date: string;
    narration: string;
    direction: string;
    amount_kobo: string;
    balance_kobo: string;
    bank_reference: string;
    occurrence: number;
  }[];
  overlap: { lines_read: number; skipped: number; suspected: number; inserted: number };
};

/** Fake personal values in the fixtures that must never reach a log or audit_log. */
const PERSONAL = [
  "Ada Pilot",
  "ADA PILOT",
  "Coastline Pilot",
  "COASTLINE",
  "Ngozi Example",
  "Fake Microfinance Bank",
  "0001112223",
  "0004564410",
  "MPT2611030004",
  "INV-0412",
  "12 Fake Close",
  "Bayo Sample",
  "Chidi Test",
  "Emeka Mock",
  "Funke Dummy",
  "Gbenga Fake",
  "Greenfield Pilot",
  "Harbour Pilot",
  "Kemi Pilot",
  "0002223334",
  "0005556667",
  "0007778889",
];

/** Columns S to V of the fixture (beneficiary and source): never stored anywhere. */
const BENEFICIARY_COLUMNS = ["Fake Microfinance Bank", "Fake Commercial Bank", "Kemi Pilot"];

let admin: Client;
let owner: TenantUser;
let other: TenantUser;
let accountId: string;
let sampleImportId: string;

async function importThroughScreen(user: TenantUser, role: Role, file: string) {
  const ctx = { supabase: user.client, userId: user.id, organisationId: user.orgId, role };
  const bytes = fixtureBytes(file);
  const started = await runMutation(ctx, startStatementUploadSpec, {
    accountId,
    fileName: file,
    size: bytes.length,
  });
  expect(started.fileExt).toBe("xlsx");
  const uploaded = await anonClient()
    .storage.from(STATEMENTS_BUCKET)
    .uploadToSignedUrl(started.path, started.token, bytes, { contentType: started.contentType });
  expect(uploaded.error).toBeNull();
  const ref = { accountId, importId: started.importId, fileExt: started.fileExt };
  const view = await runMutation(ctx, readStatementSpec, ref);
  const columnMap = view.start.columnMap!;
  const templateId = view.start.templateId;
  const preview = await runMutation(ctx, previewStatementSpec, { ...ref, columnMap, templateId });
  const run = () => runMutation(ctx, importStatementSpec, { ...ref, columnMap, templateId });
  return { view, preview, run };
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  owner = await createTenantUser("mpt-owner", "Moniepoint Statement Org");
  other = await createTenantUser("mpt-other", "Other Moniepoint Org");
  accountId = await addActiveAccount(admin, owner, "4410");
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the Moniepoint sample", () => {
  it("imports through the screen's path, exact to the kobo, logging nothing personal", async () => {
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const flow = await importThroughScreen(owner, "owner", SAMPLE);
    expect(flow.view.suggestion).toMatchObject({
      kind: "template",
      templateId: "moniepoint_business_v1",
    });
    expect(flow.view.start.templateId).toBe("moniepoint_business_v1");
    expect(flow.preview).toMatchObject({
      linesRead: expected.summary.lines_read,
      credits: { count: expected.summary.credit_count },
      debits: { count: expected.summary.debit_count },
      balanceCheck: "ok",
      balanceMode: "before_after",
      balanceFailedRows: [],
      warnings: [],
      refusedCount: 0,
      skipped: 0,
      suspected: 0,
      toAdd: expected.summary.lines_read,
    });

    const imported = await flow.run();
    sampleImportId = imported.importId;
    expect(imported).toMatchObject({
      linesRead: expected.summary.lines_read,
      inserted: expected.summary.lines_read,
      skipped: 0,
      suspected: 0,
      balanceCheck: "ok",
    });
    // The import ran 6.5's credit matching (no open invoices here, so nothing confirmed).
    expect(imported.paymentsConfirmed).toBe(0);
    expect(typeof imported.paymentsSuggested).toBe("number");

    const { data: lines } = await owner.client
      .from("bank_statement_lines")
      .select(
        "position, part, kind, value_date, narration, direction, amount_kobo::text, balance_kobo::text, bank_reference, occurrence",
      )
      .eq("import_id", imported.importId)
      .order("position")
      .order("part", { ascending: false });
    expect(
      ((lines ?? []) as unknown as Record<string, unknown>[]).map((l) => ({
        row: l.position,
        part: l.part,
        kind: l.kind,
        value_date: l.value_date,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amount_kobo,
        balance_kobo: l.balance_kobo,
        bank_reference: l.bank_reference,
        occurrence: l.occurrence,
      })),
    ).toEqual(
      expected.lines.map((l) => ({
        row: l.row,
        part: l.part,
        kind: l.kind,
        value_date: l.value_date,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amount_kobo,
        balance_kobo: l.balance_kobo,
        bank_reference: l.bank_reference,
        occurrence: l.occurrence,
      })),
    );

    const { data: imp } = await owner.client
      .from("bank_statement_imports")
      .select(
        "file_ext, credit_total_kobo::text, debit_total_kobo::text, opening_balance_kobo::text, closing_balance_kobo::text, balance_check, balance_failed_rows, period_from, period_to, format_id",
      )
      .eq("id", imported.importId)
      .single();
    expect(imp).toMatchObject({
      file_ext: "xlsx",
      credit_total_kobo: expected.summary.credit_total_kobo,
      debit_total_kobo: expected.summary.debit_total_kobo,
      opening_balance_kobo: expected.summary.opening_balance_kobo,
      closing_balance_kobo: expected.summary.closing_balance_kobo,
      balance_check: "ok",
      balance_failed_rows: [],
      period_from: expected.summary.period_from,
      period_to: expected.summary.period_to,
    });
    const { data: format } = await owner.client
      .from("statement_formats")
      .select("kind, template_id, name, column_map")
      .eq("id", (imp as { format_id: string }).format_id)
      .single();
    expect(format).toMatchObject({
      kind: "template",
      template_id: "moniepoint_business_v1",
      name: "Moniepoint business account (XLSX)",
      column_map: {
        balanceBeforeColumn: 15,
        balanceColumn: 16,
        headerRow: 8,
        transactionAmountColumn: 11,
        chargeColumn: 17,
      },
    });

    const text = JSON.stringify(logged);
    for (const secret of PERSONAL) expect(text).not.toContain(secret);

    // The beneficiary and source columns and the full account number are stored nowhere.
    const stored = JSON.stringify([
      lines,
      imp,
      format,
      (await admin.from("bank_statement_imports").select("*").eq("id", imported.importId).single())
        .data,
    ]);
    expect(stored).not.toContain("0004564410");
    for (const name of BENEFICIARY_COLUMNS) expect(stored).not.toContain(name);
  });

  it("skips the overlap export's repeats and holds the near-duplicate for review", async () => {
    const flow = await importThroughScreen(owner, "owner", OVERLAP);
    expect(flow.view.start.savedFormatId).not.toBeNull();
    expect(flow.view.start.templateId).toBe("moniepoint_business_v1");
    expect(flow.preview).toMatchObject({
      linesRead: expected.overlap.lines_read,
      skipped: expected.overlap.skipped,
      suspected: expected.overlap.suspected,
      toAdd: expected.overlap.inserted,
      balanceCheck: "ok",
    });
    const imported = await flow.run();
    expect(imported).toMatchObject({
      linesRead: expected.overlap.lines_read,
      inserted: expected.overlap.inserted,
      skipped: expected.overlap.skipped,
      suspected: expected.overlap.suspected,
    });
    const { data } = await owner.client
      .from("bank_statement_lines")
      .select("status, bank_reference, duplicate_of_line_id")
      .eq("import_id", imported.importId)
      .eq("status", "suspected_duplicate");
    expect(data?.map((l) => l.bank_reference)).toEqual(["MPT2611280031"]);
    const { data: original } = await owner.client
      .from("bank_statement_lines")
      .select("import_id, bank_reference")
      .eq("id", data![0]!.duplicate_of_line_id!)
      .single();
    expect(original).toMatchObject({ import_id: sampleImportId, bank_reference: "MPT2611280030" });
  });

  it("keeps names, narrations, references and the account number out of audit_log", async () => {
    const { data } = await admin
      .from("audit_log")
      .select("action, entity, before, after, reason")
      .eq("organisation_id", owner.orgId);
    const text = JSON.stringify(data);
    expect(text).toContain("billing.statement_imported");
    for (const secret of PERSONAL) expect(text).not.toContain(secret);
  });

  it("shows another company nothing", async () => {
    for (const table of [
      "bank_statement_lines",
      "bank_statement_imports",
      "statement_formats",
    ] as const) {
      const { data, error } = await other.client
        .from(table)
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });
});
