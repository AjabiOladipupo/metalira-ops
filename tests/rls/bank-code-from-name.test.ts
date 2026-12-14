/**
 * Slice BK.1 (owner, 13 Dec 2026): the bank file works out a missing bank code from the bank name
 * against the real database.
 * - private.bank_code_from_name gives what bankCodeFromName gives (src/lib/banks.ts).
 * - payout_plan: a worker with a bank name and no code gets the code that name means (exactly one
 *   bank), marked bank_code_from_name; a stored code is kept and not marked; a name naming no bank
 *   still refuses by name (MLBF3).
 * - make_payout_batch: the item records the flag and the audit row counts it; a code the caller
 *   chose instead is refused (MLBF4); nothing stored about the worker changes.
 * - The supplementary file does the same for a left-out worker.
 * - An owner's first import saves the code the saved name means (import_bank_details_single_approver).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { bankCodeFromName, NIGERIAN_BANKS } from "@/lib/banks";
import type { Json } from "@/types/db";

import {
  approveRun,
  BUCKET,
  download,
  giveBankDetails,
  makeBatch,
  NET,
  payAll,
  readPlan,
  release,
  seedSubmittedRun,
  type PlanRow,
} from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type FlagRow = PlanRow & { bank_code_from_name: boolean };

let admin: Client;
let db: pg.Client;

async function company(label: string): Promise<{ owner: TenantUser; finance: TestUser }> {
  const owner = await createTenantUser(`bk1-${label}-owner`, `BK1 ${label} Org`);
  const finance = await createTestUser(`bk1-${label}-fin`);
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: finance.id,
    role: "finance",
  });
  expect(error).toBeNull();
  return { owner, finance };
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("the database's bank name lookup", () => {
  it("gives what bankCodeFromName gives", async () => {
    const names = [
      ...NIGERIAN_BANKS.flatMap((b) => [b.name, ...(b.aliases ?? [])]),
      "GTBank",
      "gtb",
      "G.T. Bank Plc",
      "  Guaranty Trust Bank Limited ",
      "ＧＴＢａｎｋ",
      "Zenith Bank Nigeria",
      "Moniepoint MFB",
      "Hijack Bank",
      "Union MFB",
      "Union Microfinance Bank",
      "Hope Microfinance Bank",
      "Hope PSB",
      "Access PSB",
      "Moniepoint Microfinance Bank",
      "GTBank MFB PSB",
      "Bank",
      "Firs",
      "",
      "Ünïon Bank",
    ];
    const { rows } = await db.query<{ name: string; code: string | null }>(
      "select n as name, private.bank_code_from_name(n) as code from unnest($1::text[]) n",
      [names],
    );
    for (const r of rows) expect(r.code, r.name).toBe(bankCodeFromName(r.name) ?? null);
  });
});

describe("the bank file", () => {
  it("works out the code from the bank name and marks the item", async () => {
    const c = await company("file");
    const run = await seedSubmittedRun(admin, c.owner, {
      count: 2,
      names: ["Bola Cleaner", "Chidi Guard"],
    });
    await approveRun(admin, c.owner.orgId, run.runId, c.finance);
    const bola = run.workers[0]!;
    await giveBankDetails(admin, c.owner.orgId, bola.workerId, {
      bank_name: "GTBank",
      bank_code: null,
    });

    const plan = await readPlan(c.finance.client, c.owner.orgId, run.runId);
    expect(plan.error).toBeNull();
    const rows = (plan.data ?? []) as unknown as FlagRow[];
    const byPayslip = new Map(rows.map((r) => [r.payslip_id, r]));
    expect(byPayslip.get(bola.payslipId)).toMatchObject({
      bank_name: "GTBank",
      bank_code: "058",
      bank_code_from_name: true,
    });
    expect(byPayslip.get(run.workers[1]!.payslipId)).toMatchObject({
      bank_code: "058",
      bank_code_from_name: false,
    });

    // A code the caller picks instead doesn't match the plan.
    const injected = await makeBatch(admin, c.finance.client, c.owner.orgId, run.runId, {
      items: (p) =>
        payAll(p).map((i) => (i.payslip_id === bola.payslipId ? { ...i, bank_code: "044" } : i)),
    });
    expect(injected.error?.code).toBe("MLBF4");

    const made = await makeBatch(admin, c.finance.client, c.owner.orgId, run.runId);
    expect(made.error).toBeNull();
    const { data: items } = await c.finance.client
      .from("payout_items")
      .select("payslip_id, bank_code, bank_code_from_name, status")
      .eq("batch_id", made.batchId);
    const itemOf = new Map((items ?? []).map((i) => [i.payslip_id, i]));
    expect(itemOf.get(bola.payslipId)).toMatchObject({
      bank_code: "058",
      bank_code_from_name: true,
      status: "pending",
    });
    expect(itemOf.get(run.workers[1]!.payslipId)?.bank_code_from_name).toBe(false);

    const { data: audit } = await admin
      .from("audit_log")
      .select("after")
      .eq("action", "payroll.bank_file_made")
      .eq("entity_id", made.batchId)
      .single();
    expect((audit?.after as Record<string, unknown>).bank_codes_from_name).toBe(1);

    // Nothing stored about the worker changed.
    const { data: worker } = await admin
      .from("workers")
      .select("bank_name, bank_code")
      .eq("id", bola.workerId)
      .single();
    expect(worker).toEqual({ bank_name: "GTBank", bank_code: null });
  });

  it("still refuses a name that names no bank, by name", async () => {
    const c = await company("nobank");
    const run = await seedSubmittedRun(admin, c.owner, { names: ["Grace Edet"] });
    await approveRun(admin, c.owner.orgId, run.runId, c.finance);
    await giveBankDetails(admin, c.owner.orgId, run.workers[0]!.workerId, {
      bank_name: "Hijack Bank",
      bank_code: null,
    });
    const plan = await readPlan(c.finance.client, c.owner.orgId, run.runId);
    expect(((plan.data ?? []) as unknown as FlagRow[])[0]).toMatchObject({
      bank_code: null,
      bank_code_from_name: false,
    });
    const refused = await makeBatch(admin, c.finance.client, c.owner.orgId, run.runId, {
      items: (p) => payAll(p).map((i) => ({ ...i, bank_code: "058" })),
    });
    expect(refused.error?.code).toBe("MLBF3");
    expect(refused.error?.message).toContain("Grace Edet");
  });
});

describe("the supplementary file", () => {
  it("pays a left-out worker whose name gives the code, marked", async () => {
    const c = await company("supp");
    const run = await seedSubmittedRun(admin, c.owner, {
      count: 2,
      names: ["Musa Ibrahim", "Ada Obi"],
      anomalies: (ids) => [
        { worker_id: ids[1], code: "bank_missing", severity: "warning", detail: {} },
      ],
    });
    const ada = run.workers[1]!;
    await giveBankDetails(admin, c.owner.orgId, ada.workerId, {
      bank_name: null,
      account_name: null,
      bank_account_enc: null,
      bank_account_last4: null,
      bank_code: null,
    });
    await approveRun(admin, c.owner.orgId, run.runId, c.finance);
    const made = await makeBatch(admin, c.owner.client, c.owner.orgId, run.runId, {
      items: (plan) => {
        const paid = plan.filter((r) => r.payslip_id !== ada.payslipId);
        return [
          ...payAll(paid),
          {
            payslip_id: ada.payslipId,
            position: paid.length + 1,
            status: "left_out",
            left_out_reason: "no_bank_details",
            amount_kobo: "0",
          },
        ];
      },
    });
    expect(made.error).toBeNull();
    expect((await download(c.owner.client, c.owner.orgId, made.batchId)).error).toBeNull();
    expect(
      (await release(c.finance.client, c.owner.orgId, run.runId, made.batchId)).error,
    ).toBeNull();

    await giveBankDetails(admin, c.owner.orgId, ada.workerId, {
      bank_name: "Guaranty Trust Bank",
      account_name: "ADA OBI",
      bank_code: null,
    });
    const plan = await c.finance.client.rpc("payout_supplement_plan", {
      p_organisation_id: c.owner.orgId,
      p_run_id: run.runId,
      p_with_ciphertext: false,
    });
    expect(plan.error).toBeNull();
    const rows = (plan.data ?? []) as unknown as (FlagRow & { ready: boolean })[];
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ bank_code: "058", bank_code_from_name: true, ready: true });

    const id = randomUUID();
    const path = `${c.owner.orgId}/${run.runId}/supplementary/${id}.csv`;
    const body = Buffer.from("Beneficiary name,Account number\r\nADA OBI,0123456789\r\n", "utf8");
    expect(
      (await admin.storage.from(BUCKET).upload(path, body, { contentType: "text/csv" })).error,
    ).toBeNull();
    const r = rows[0]!;
    const result = await c.finance.client.rpc("make_payout_supplement", {
      p_organisation_id: c.owner.orgId,
      p_run_id: run.runId,
      p_supplement_id: id,
      p_bank_format: "generic-csv",
      p_file_sha256: "e".repeat(64),
      p_file_bytes: body.byteLength,
      p_items: [
        {
          payslip_id: r.payslip_id,
          position: 1,
          bank_name: r.bank_name,
          bank_code: r.bank_code,
          account_name: r.account_name,
          bank_account_last4: r.bank_account_last4,
          bank_detail_change_id: r.bank_detail_change_id,
          amount_kobo: String(NET),
        },
      ] as Json,
    });
    expect(result.error).toBeNull();
    const { data: items } = await c.finance.client
      .from("payout_supplement_items")
      .select("bank_code, bank_code_from_name")
      .eq("supplement_id", id);
    expect(items).toEqual([{ bank_code: "058", bank_code_from_name: true }]);
    const { data: audit } = await admin
      .from("audit_log")
      .select("after")
      .eq("action", "payroll.supplementary_file_made")
      .eq("entity_id", id)
      .single();
    expect((audit?.after as Record<string, unknown>).bank_codes_from_name).toBe(1);
  });
});

/** One ready row in a checked batch, committed with `worker` (as the server sends it). */
async function importOne(by: Client, orgId: string, worker: Record<string, Json>) {
  const batchId = randomUUID();
  const created = await by.from("import_batches").insert({
    id: batchId,
    organisation_id: orgId,
    file_name: "employees.csv",
    file_format: "csv",
    file_path: `${orgId}/${batchId}.csv`,
  });
  expect(created.error).toBeNull();
  const rowId = randomUUID();
  const saved = await by.rpc("save_import_check", {
    p_organisation_id: orgId,
    p_batch_id: batchId,
    p_check: {
      columns: ["employee_id", "first_name"],
      file_notes: [],
      summary: { rows: 1 },
      rows_expected: 1,
    },
    p_rows: [
      { id: rowId, row_number: 2, raw: { first_name: "Ada", last_name: "Test" }, status: "ready" },
    ],
    p_final: true,
  });
  expect(saved.error).toBeNull();
  return by.rpc("commit_import_batch", {
    p_organisation_id: orgId,
    p_batch_id: batchId,
    p_rows: [
      {
        row_id: rowId,
        worker,
        pay_rate: null,
        department: { name: "Security" },
        line_manager: null,
        client: null,
        site: null,
        project: null,
      },
    ],
  });
}

const importedWorker = (staffId: string, bankCode: string): Record<string, Json> => ({
  id: randomUUID(),
  staff_id: staffId,
  first_name: "Ada",
  last_name: "Imported",
  phone: null,
  employment_type: "permanent",
  start_date: "2024-03-03",
  bank_name: "GTBank (Guaranty Trust Bank)",
  bank_code: bankCode,
  account_name: "ADA IMPORTED",
  bank_account_enc: `\\x${"ab".repeat(40)}`,
  bank_account_last4: "7712",
});

describe("the people import stores the code", () => {
  it("an owner's first import saves the code the saved name means, never the caller's", async () => {
    const owner = await createTenantUser("bk1-import-owner", "BK1 import Org");
    const worker = importedWorker("BKI-0001", "044");
    const { data, error } = await importOne(owner.client, owner.orgId, worker);
    expect(error).toBeNull();
    expect(data).toMatchObject({ created: 1, bank_details_saved: 1 });
    const { rows } = await db.query<{ bank_name: string; bank_code: string | null }>(
      "select bank_name, bank_code from public.workers where id = $1",
      [worker.id],
    );
    expect(rows[0]).toEqual({ bank_name: "GTBank (Guaranty Trust Bank)", bank_code: "058" });
  });

  it("HR's import: the request carries the code the bank name means, never the caller's (M1)", async () => {
    const owner = await createTenantUser("bk1-import2-owner", "BK1 import2 Org");
    const hr = await createTestUser("bk1-import2-hr");
    expect(
      (await insertMembership(admin, { organisation_id: owner.orgId, user_id: hr.id, role: "hr" }))
        .error,
    ).toBeNull();
    // A crafted commit naming Access Bank's code for a GTBank account.
    const worker = importedWorker("BKI-0002", "044");
    const { data, error } = await importOne(hr.client, owner.orgId, worker);
    expect(error).toBeNull();
    expect(data).toMatchObject({ created: 1, bank_details_saved: 0 });
    const { rows } = await db.query<{
      status: string;
      bank_code: string | null;
      code: string | null;
    }>(
      `select c.status, c.bank_code, w.bank_code as code
       from public.bank_detail_changes c join public.workers w on w.id = c.worker_id
       where c.worker_id = $1`,
      [worker.id],
    );
    expect(rows).toEqual([{ status: "pending", bank_code: "058", code: null }]);
  });
});

describe("bank-detail requests (review M1)", () => {
  it("refuses a code that isn't the one the bank name means, and fills a missing one", async () => {
    const owner = await createTenantUser("bk1-req-owner", "BK1 req Org");
    const workerId = randomUUID();
    const added = await admin.from("workers").insert({
      id: workerId,
      organisation_id: owner.orgId,
      staff_id: "BKR-0001",
      first_name: "Ngozi",
      last_name: "Request",
      employment_type: "permanent",
      start_date: "2025-01-06",
    });
    expect(added.error).toBeNull();
    const request = (extra: Record<string, unknown>) =>
      admin.from("bank_detail_changes").insert({
        organisation_id: owner.orgId,
        worker_id: workerId,
        account_name: "NGOZI REQUEST",
        bank_account_enc: `\\x${"cd".repeat(40)}`,
        bank_account_last4: "4321",
        requested_by: owner.id,
        reason: "BK.1 test",
        ...extra,
      } as never);
    const wrong = await request({ bank_name: "GTBank (Guaranty Trust Bank)", bank_code: "044" });
    expect(wrong.error?.code).toBe("MLBKC");
    const unknown = await request({ bank_name: "Hijack Bank", bank_code: "058" });
    expect(unknown.error?.code).toBe("MLBKC");
    const filled = await request({ bank_name: "GTBank (Guaranty Trust Bank)" });
    expect(filled.error).toBeNull();
    const { data } = await admin
      .from("bank_detail_changes")
      .select("bank_code")
      .eq("worker_id", workerId)
      .single();
    expect(data?.bank_code).toBe("058");
  });
});
