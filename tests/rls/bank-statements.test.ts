/**
 * Slice 6.4: bank statement import (docs/PHASE_6.md 6.4 and decisions 22 to 25) against the real
 * database, through the same server specs the screen uses.
 * - Accept: importing generic-october-2026.csv reads every line with amounts exact to the kobo
 *   (and line hashes equal to the TypeScript twin); importing it again is refused (MLBS4);
 *   importing the overlap file skips the three repeats and holds the near-duplicate for review.
 * - Who: owner and finance import and decide lines; admin reads import summaries but no lines or
 *   formats; hr and ops_manager read nothing; another company sees nothing.
 * - Insert-only: lines, imports and formats refuse updates, deletes and truncate for signed-in
 *   roles, the secret key and the database owner, even in replica mode; only the status functions
 *   move a line's status, by allowed moves, with a reason.
 * - The server's step: record_statement_import only with the secret key, only for an object in
 *   the bucket at the import's path with that size; a last-4 mismatch is refused (MLBS2).
 * - The bucket refuses every signed-in role, their own company's paths included, and has no
 *   Storage policy; uploads never imported are swept after two hours.
 * - Logs and audit_log: no narration, reference or account number through an import and a
 *   refusal.
 */
import { createHash, randomBytes } from "node:crypto";

import type pg from "pg";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";

import { hashStatementLines } from "@/lib/billing/statement-dedupe";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  ignoreLineSpec,
  importStatementSpec,
  previewStatementSpec,
  readStatementSpec,
  resolveDuplicateSpec,
  startStatementUploadSpec,
} from "@/server/business/collections/statements";
import type { Database, Json } from "@/types/db";

import {
  OCTOBER_MAP,
  STATEMENTS_BUCKET,
  addActiveAccount,
  fixtureBytes,
  recordImport,
  statementPayload,
} from "./helpers/statements";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
const OCTOBER = "generic-october-2026.csv";
const OVERLAP = "overlap-november-2026.csv";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let adminRole: TestUser;
let hr: TestUser;
let opsManager: TestUser;
let accountId: string;
let otherAccountId: string;
let octoberImportId: string;

const expected = JSON.parse(
  fixtureBytes("generic-october-2026.expected.json").toString("utf8"),
) as {
  lines: {
    row: number;
    value_date: string;
    narration: string;
    direction: string;
    amount_kobo: string;
    balance_kobo: string | null;
    bank_reference: string | null;
    occurrence: number;
    status_after_import: string;
  }[];
};

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

/** The screen's whole flow: upload token, browser upload, read, preview, import. */
async function importThroughScreen(
  user: TestUser,
  role: Role,
  file: string,
  orgId = owner.orgId,
  account = accountId,
) {
  const ctx = ctxOf(user, role, orgId);
  const bytes = fixtureBytes(file);
  const started = await runMutation(ctx, startStatementUploadSpec, {
    accountId: account,
    fileName: file,
    size: bytes.length,
  });
  const uploaded = await anonClient()
    .storage.from(STATEMENTS_BUCKET)
    .uploadToSignedUrl(started.path, started.token, bytes, { contentType: started.contentType });
  expect(uploaded.error).toBeNull();
  const ref = { accountId: account, importId: started.importId, fileExt: started.fileExt };
  const view = await runMutation(ctx, readStatementSpec, ref);
  const columnMap = view.start.columnMap!;
  const preview = await runMutation(ctx, previewStatementSpec, { ...ref, columnMap });
  const run = () => runMutation(ctx, importStatementSpec, { ...ref, columnMap });
  return { started, view, preview, run, ref, columnMap };
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("stmt-owner", "Statement Org");
  other = await createTenantUser("stmt-other", "Other Statement Org");
  finance = await createTestUser("stmt-fin", "Adaeze Okafor");
  adminRole = await createTestUser("stmt-admin");
  hr = await createTestUser("stmt-hr");
  opsManager = await createTestUser("stmt-ops");
  await addMember(finance, "finance", owner.orgId);
  await addMember(adminRole, "admin", owner.orgId);
  await addMember(hr, "hr", owner.orgId);
  await addMember(opsManager, "ops_manager", owner.orgId);
  accountId = await addActiveAccount(admin, owner);
  otherAccountId = await addActiveAccount(admin, other, "7788");
});

afterAll(async () => {
  await db?.end();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the accept line", () => {
  it("reads every line of the October CSV exactly to the kobo, logging nothing personal", async () => {
    const logged: unknown[] = [];
    for (const level of ["log", "info", "warn", "error", "debug"] as const) {
      vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
        logged.push(args);
      });
    }
    const flow = await importThroughScreen(owner, "owner", OCTOBER);
    expect(flow.view.start.savedFormatId).toBeNull();
    expect(flow.columnMap).toEqual(OCTOBER_MAP);
    expect(flow.preview).toMatchObject({
      linesRead: 8,
      credits: { count: 6, total: "₦1,810,092.50" },
      debits: { count: 2, total: "₦746,750.00" },
      openingBalance: "₦1,250,000.00",
      closingBalance: "₦2,313,342.50",
      balanceCheck: "ok",
      skipped: 0,
      suspected: 0,
      toAdd: 8,
      alreadyImportedAt: null,
      refusedCount: 0,
    });
    const imported = await flow.run();
    octoberImportId = imported.importId;
    expect(imported).toMatchObject({ linesRead: 8, inserted: 8, skipped: 0, suspected: 0 });

    const { data: lines } = await owner.client
      .from("bank_statement_lines")
      .select(
        "position, value_date, narration, direction, amount_kobo::text, balance_kobo::text, bank_reference, occurrence, status, line_hash, currency",
      )
      .eq("import_id", imported.importId)
      .order("position");
    const rows = (lines ?? []) as unknown as Record<string, unknown>[];
    expect(
      rows.map((l) => ({
        row: l.position,
        value_date: l.value_date,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amount_kobo,
        balance_kobo: l.balance_kobo,
        bank_reference: l.bank_reference,
        occurrence: l.occurrence,
        status_after_import: l.status,
      })),
    ).toEqual(
      expected.lines.map((l) => ({
        row: l.row,
        value_date: l.value_date,
        narration: l.narration,
        direction: l.direction,
        amount_kobo: l.amount_kobo,
        balance_kobo: l.balance_kobo,
        bank_reference: l.bank_reference,
        occurrence: l.occurrence,
        status_after_import: l.status_after_import,
      })),
    );
    expect(rows.every((l) => l.currency === "NGN")).toBe(true);

    // The database's line_hash is the TypeScript twin's.
    const parsed = statementPayload(fixtureBytes(OCTOBER));
    const twin = hashStatementLines(
      accountId,
      parsed.lines.map((l) => ({
        row: l.position,
        valueDate: l.value_date,
        narration: l.narration,
        direction: l.direction,
        amountKobo: BigInt(l.amount_kobo),
        balanceKobo: l.balance_kobo === null ? null : BigInt(l.balance_kobo),
        bankReference: l.bank_reference,
      })),
    );
    expect(rows.map((l) => l.line_hash)).toEqual(twin.map((t) => t.lineHash));

    const { data: imp } = await owner.client
      .from("bank_statement_imports")
      .select(
        "lines_read, credit_count, credit_total_kobo::text, debit_count, debit_total_kobo::text, inserted_count, skipped_count, suspected_count, opening_balance_kobo::text, closing_balance_kobo::text, balance_check, non_transaction_count, period_from, period_to, sha256, imported_by, file_path",
      )
      .eq("id", imported.importId)
      .single();
    expect(imp).toMatchObject({
      lines_read: 8,
      credit_count: 6,
      credit_total_kobo: "181009250",
      debit_count: 2,
      debit_total_kobo: "74675000",
      inserted_count: 8,
      skipped_count: 0,
      suspected_count: 0,
      opening_balance_kobo: "125000000",
      closing_balance_kobo: "231334250",
      balance_check: "ok",
      non_transaction_count: 2,
      period_from: "2026-10-23",
      period_to: "2026-11-03",
      sha256: createHash("sha256").update(fixtureBytes(OCTOBER)).digest("hex"),
      imported_by: owner.id,
      file_path: `${owner.orgId}/${accountId}/${imported.importId}.csv`,
    });

    // Refused: the same file again. The upload is removed.
    const again = await importThroughScreen(owner, "owner", OCTOBER);
    expect(again.preview.alreadyImportedAt).not.toBeNull();
    expect(again.preview.skipped).toBe(8);
    await expect(again.run()).rejects.toMatchObject({
      code: "invalid",
      message: expect.stringMatching(
        /^This file was already imported on .+\. Nothing was added\.$/,
      ),
    });
    const { data: gone } = await admin.storage.from(STATEMENTS_BUCKET).download(again.started.path);
    expect(gone).toBeNull();
    const { count } = await admin
      .from("bank_statement_lines")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", owner.orgId);
    expect(count).toBe(8);

    // Nothing personal reached a log: no narration, reference or account number.
    const text = JSON.stringify(logged);
    for (const secret of [
      "COASTLINE",
      "ADEBOLA",
      "MARINA",
      "SALARY",
      "FT26303CST12",
      "0123454410",
      "ADEBAYO FACILITY",
    ]) {
      expect(text).not.toContain(secret);
    }
  });

  it("skips the overlap file's three repeats and holds the near-duplicate for review", async () => {
    const flow = await importThroughScreen(finance, "finance", OVERLAP);
    // The saved format fits the second file of the same layout.
    expect(flow.view.start.savedFormatId).not.toBeNull();
    expect(flow.preview).toMatchObject({ linesRead: 5, skipped: 3, suspected: 1, toAdd: 2 });
    expect(flow.preview.skippedFirstImportedAt).not.toBeNull();
    const imported = await flow.run();
    expect(imported).toMatchObject({
      linesRead: 5,
      inserted: 2,
      skipped: 3,
      suspected: 1,
      balanceCheck: "failed",
    });
    const { data } = await finance.client
      .from("bank_statement_lines")
      .select("position, status, duplicate_of_line_id, amount_kobo::text, balance_kobo::text")
      .eq("import_id", imported.importId)
      .order("position");
    const rows = (data ?? []) as unknown as {
      position: number;
      status: string;
      duplicate_of_line_id: string | null;
      amount_kobo: string;
      balance_kobo: string;
    }[];
    expect(rows.map((r) => [r.position, r.status, r.amount_kobo])).toEqual([
      [10, "suspected_duplicate", "20000000"],
      [12, "new", "10000000"],
    ]);
    const { data: original } = await finance.client
      .from("bank_statement_lines")
      .select("id, position, import_id")
      .eq("id", rows[0]!.duplicate_of_line_id!)
      .single();
    expect(original).toMatchObject({ position: 12, import_id: octoberImportId });
    const { count } = await admin
      .from("statement_formats")
      .select("id", { count: "exact", head: true })
      .eq("organisation_id", owner.orgId);
    expect(count).toBe(1);
  });
});

describe("who reads what", () => {
  it("gives owner and finance lines; admin import summaries only; hr, ops and others nothing", async () => {
    const count = async (
      by: Client,
      table: "bank_statement_lines" | "bank_statement_imports" | "statement_formats",
    ) => {
      const { data, error } = await by.from(table).select("id").eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      return data!.length;
    };
    expect(await count(owner.client, "bank_statement_lines")).toBe(10);
    expect(await count(finance.client, "bank_statement_lines")).toBe(10);
    expect(await count(finance.client, "statement_formats")).toBe(1);
    expect(await count(adminRole.client, "bank_statement_imports")).toBe(2);
    expect(await count(adminRole.client, "bank_statement_lines")).toBe(0);
    expect(await count(adminRole.client, "statement_formats")).toBe(0);
    for (const by of [hr, opsManager, other]) {
      expect(await count(by.client, "bank_statement_imports")).toBe(0);
      expect(await count(by.client, "bank_statement_lines")).toBe(0);
      expect(await count(by.client, "statement_formats")).toBe(0);
    }
  });

  it("refuses hr, admin and ops at the server and in the database", async () => {
    for (const [user, role] of [
      [adminRole, "admin"],
      [hr, "hr"],
      [opsManager, "ops_manager"],
    ] as const) {
      await expect(
        runMutation(ctxOf(user, role), startStatementUploadSpec, {
          accountId,
          fileName: OCTOBER,
          size: 10,
        }),
      ).rejects.toMatchObject({ code: "forbidden" });
      const { error } = await user.client.rpc("preview_statement_import", {
        p_organisation_id: owner.orgId,
        p_account_id: accountId,
        p_sha256: "a".repeat(64),
        p_lines: [],
      });
      expect(error?.code, role).toBe(DENIED);
    }
  });

  it("never lets another company's account or path be used", async () => {
    await expect(
      runMutation(ctxOf(owner, "owner"), startStatementUploadSpec, {
        accountId: otherAccountId,
        fileName: OCTOBER,
        size: 10,
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    // The server refuses an account of another company even with the secret key.
    const { error } = await recordImport(
      admin,
      owner.orgId,
      otherAccountId,
      owner.id,
      fixtureBytes(OCTOBER),
      { last4: null },
    );
    expect(error?.code).toBe("MLBS1");
  });
});

describe("the server's step", () => {
  it("is the secret key's only", async () => {
    const payload = statementPayload(fixtureBytes(OCTOBER));
    const { error } = await owner.client.rpc("record_statement_import", {
      p_organisation_id: owner.orgId,
      p_account_id: accountId,
      p_import_id: crypto.randomUUID(),
      p_actor: owner.id,
      p_file_ext: "csv",
      p_size_bytes: 10,
      p_sha256: "b".repeat(64),
      p_format: { name: "x", kind: "generic", template_id: null, column_map: {} },
      p_summary: payload.summary as unknown as Json,
      p_lines: payload.lines as unknown as Json,
    });
    expect(error?.code).toBe(DENIED);
  });

  it("refuses an actor who isn't owner or finance, a missing upload and a last-4 mismatch", async () => {
    const changed = Buffer.concat([fixtureBytes(OCTOBER), Buffer.from("\r\n")]);
    const asHr = await recordImport(admin, owner.orgId, accountId, hr.id, changed);
    expect(asHr.error?.code).toBe(DENIED);
    const mismatch = await recordImport(admin, owner.orgId, accountId, owner.id, changed, {
      last4: "9999",
    });
    expect(mismatch.error?.code).toBe("MLBS2");
    expect(mismatch.error?.message).toContain("ending 9999");
    expect(mismatch.error?.message).not.toContain("0123454410");
    const payload = statementPayload(changed);
    const missing = await admin.rpc("record_statement_import", {
      p_organisation_id: owner.orgId,
      p_account_id: accountId,
      p_import_id: crypto.randomUUID(),
      p_actor: owner.id,
      p_file_ext: "csv",
      p_size_bytes: changed.length,
      p_sha256: createHash("sha256").update(changed).digest("hex"),
      p_format: { name: "x", kind: "generic", template_id: null, column_map: { version: 1 } },
      p_summary: { ...payload.summary, file_account_last4: "4410" } as unknown as Json,
      p_lines: payload.lines as unknown as Json,
    });
    expect(missing.error?.code).toBe("MLBS3");
  });

  it("refuses a line that isn't valid by its row number only", async () => {
    const bytes = Buffer.concat([
      fixtureBytes(OCTOBER),
      Buffer.from(randomBytes(4).toString("hex")),
    ]);
    const importId = crypto.randomUUID();
    const path = `${owner.orgId}/${accountId}/${importId}.csv`;
    expect(
      (await admin.storage.from(STATEMENTS_BUCKET).upload(path, bytes, { contentType: "text/csv" }))
        .error,
    ).toBeNull();
    const payload = statementPayload(fixtureBytes(OCTOBER));
    const bad = payload.lines.map((l, i) => (i === 2 ? { ...l, amount_kobo: "12.50" } : l));
    const { error } = await admin.rpc("record_statement_import", {
      p_organisation_id: owner.orgId,
      p_account_id: accountId,
      p_import_id: importId,
      p_actor: owner.id,
      p_file_ext: "csv",
      p_size_bytes: bytes.length,
      p_sha256: createHash("sha256").update(bytes).digest("hex"),
      p_format: { name: "x", kind: "generic", template_id: null, column_map: { version: 1 } },
      p_summary: { ...payload.summary, file_account_last4: "4410" } as unknown as Json,
      p_lines: bad as unknown as Json,
    });
    expect(error?.code).toBe("MLBS6");
    expect(error?.message).toBe("Row 10 of the statement isn't a valid line.");
  });
});

describe("suspected duplicates", () => {
  it("hold lookalikes whose narration was cut short, never short or different ones", async () => {
    const alike = async (a: string, b: string) =>
      (
        await db.query<{ v: boolean }>("select private.statement_narrations_alike($1, $2) as v", [
          a,
          b,
        ])
      ).rows[0]!.v;
    expect(
      await alike("MARINA HOLDINGS PART PYMT INV0413", "marina  holdings/part pymt inv0413"),
    ).toBe(true);
    expect(await alike("MARINA HOLDINGS PART PYMT INV0413", "MARINA HOLDINGS PART")).toBe(true);
    expect(await alike("MARINA HOLDINGS PART PYMT INV0413", "MARINA")).toBe(false);
    expect(await alike("POS SETTLEMENT 0031", "ADEBOLA T. PAYMENT")).toBe(false);
  });
});

describe("insert-only", () => {
  it("refuses signed-in writes, and the secret key's and the database owner's changes", async () => {
    const { data: line } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .limit(1)
      .single();
    const upd = await owner.client
      .from("bank_statement_lines")
      .update({ status: "ignored" })
      .eq("id", line!.id);
    expect(upd.error?.code).toBe(DENIED);
    const viaKey = await admin
      .from("bank_statement_lines")
      .update({ amount_kobo: 1 })
      .eq("id", line!.id);
    expect(viaKey.error?.code).toBe(DENIED);
    for (const sql of [
      "update public.bank_statement_lines set narration = 'x' where id = $1",
      "update public.bank_statement_lines set status = 'ignored' where id = $1",
      "delete from public.bank_statement_lines where id = $1",
    ]) {
      await expect(db.query(sql, [line!.id])).rejects.toMatchObject({ code: "MLBS7" });
    }
    await expect(
      db.query("update public.bank_statement_imports set lines_read = 1 where id = $1", [
        octoberImportId,
      ]),
    ).rejects.toMatchObject({ code: "MLBS7" });
    await expect(
      db.query("delete from public.statement_formats where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLBS7" });
    for (const table of ["bank_statement_lines", "bank_statement_imports", "statement_formats"]) {
      await expect(db.query(`truncate public.${table} cascade`)).rejects.toMatchObject({
        code: "MLBS7",
      });
    }
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await expect(
        db.query("update public.bank_statement_lines set narration = 'x' where id = $1", [
          line!.id,
        ]),
      ).rejects.toMatchObject({ code: "MLBS7" });
    } finally {
      await db.query("rollback");
    }
    // Lines are written only by their import, even by the database owner.
    await expect(
      db.query(
        `insert into public.bank_statement_lines (organisation_id, import_id, organisation_bank_account_id,
           position, value_date, narration, direction, amount_kobo, occurrence, line_hash)
         values ($1, $2, $3, 999, '2026-10-30', 'x', 'credit', 1, 1, repeat('c', 64))`,
        [owner.orgId, octoberImportId, accountId],
      ),
    ).rejects.toMatchObject({ code: "MLBS7" });
  });
});

describe("deciding lines", () => {
  it("keeps or ignores a suspected duplicate with a reason, once, audited without the narration", async () => {
    const { data: suspect } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("status", "suspected_duplicate")
      .single();
    await expect(
      runMutation(ctxOf(finance, "finance"), resolveDuplicateSpec, {
        lineId: suspect!.id,
        decision: "keep",
        reason: "",
      }),
    ).rejects.toBeInstanceOf(MutationError);
    await expect(
      runMutation(ctxOf(finance, "finance"), resolveDuplicateSpec, {
        lineId: suspect!.id,
        decision: "keep",
        reason: "Paid from 0123456789",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    const hrTry = await hr.client.rpc("resolve_suspected_duplicate", {
      p_organisation_id: owner.orgId,
      p_line_id: suspect!.id,
      p_decision: "ignore",
      p_reason: "Same transfer",
    });
    expect(hrTry.error?.code).toBe(DENIED);
    await runMutation(ctxOf(finance, "finance"), resolveDuplicateSpec, {
      lineId: suspect!.id,
      decision: "ignore",
      reason: "Same transfer seen on the mobile channel",
    });
    const { data: after } = await admin
      .from("bank_statement_lines")
      .select("status, status_reason, status_by, status_at")
      .eq("id", suspect!.id)
      .single();
    expect(after).toMatchObject({
      status: "ignored",
      status_reason: "Same transfer seen on the mobile channel",
      status_by: finance.id,
    });
    expect(after!.status_at).not.toBeNull();
    await expect(
      runMutation(ctxOf(finance, "finance"), resolveDuplicateSpec, {
        lineId: suspect!.id,
        decision: "keep",
        reason: "Changed my mind",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("ignores a new line with a reason; an ignored line stays ignored", async () => {
    const { data: line } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("import_id", octoberImportId)
      .eq("position", 11)
      .single();
    await runMutation(ctxOf(owner, "owner"), ignoreLineSpec, {
      lineId: line!.id,
      reason: "Bank charge, a cost for later",
    });
    await expect(
      runMutation(ctxOf(owner, "owner"), ignoreLineSpec, {
        lineId: line!.id,
        reason: "Again",
      }),
    ).rejects.toMatchObject({ code: "invalid" });
    const otherTry = await other.client.rpc("ignore_statement_line", {
      p_organisation_id: owner.orgId,
      p_line_id: line!.id,
      p_reason: "Not mine",
    });
    expect(otherTry.error?.code).toBe(DENIED);
  });

  it("keeps narrations, references and account numbers out of audit_log", async () => {
    const { data } = await admin
      .from("audit_log")
      .select("action, entity, before, after, reason")
      .eq("organisation_id", owner.orgId);
    const statementEvents = (data ?? []).filter(
      (a) => a.action.startsWith("billing.statement") || a.entity.includes("statement"),
    );
    expect(statementEvents.map((a) => a.action).sort()).toEqual(
      [
        "billing.statement_duplicate_ignored",
        "billing.statement_format_saved",
        "billing.statement_imported",
        "billing.statement_imported",
        "billing.statement_line_ignored",
      ].sort(),
    );
    const text = JSON.stringify(data);
    for (const secret of [
      "COASTLINE",
      "ADEBOLA",
      "MARINA",
      "POS SETTLEMENT",
      "SALARY",
      "FT26303CST12",
      "MOB26306MRN9",
      "0123454410",
    ]) {
      expect(text).not.toContain(secret);
    }
  });
});

describe("the private bucket", () => {
  it("refuses signed-in users reads, lists and writes, their own company's paths included", async () => {
    const path = `${owner.orgId}/${accountId}/${octoberImportId}.csv`;
    expect((await admin.storage.from(STATEMENTS_BUCKET).download(path)).error).toBeNull();
    for (const by of [owner, finance, adminRole, hr, other]) {
      const bucket = by.client.storage.from(STATEMENTS_BUCKET);
      expect((await bucket.download(path)).data, by.email).toBeNull();
      expect((await bucket.createSignedUrl(path, 60)).data, by.email).toBeNull();
      const { data: listed } = await bucket.list(owner.orgId);
      expect(listed ?? [], by.email).toEqual([]);
      const write = await bucket.upload(
        `${owner.orgId}/${accountId}/${crypto.randomUUID()}.csv`,
        Buffer.from("a,b\r\n"),
        { contentType: "text/csv" },
      );
      expect(write.error, by.email).not.toBeNull();
    }
  });

  it("is private, has no storage policy, and sweeps uploads never imported", async () => {
    const { rows: buckets } = await db.query<{ id: string; public: boolean }>(
      "select id, public from storage.buckets where id = 'bank-statements'",
    );
    expect(buckets).toEqual([{ id: "bank-statements", public: false }]);
    const { rows: policies } = await db.query<{ policyname: string }>(
      `select policyname from pg_policies
       where schemaname = 'storage'
         and (coalesce(qual, '') ilike '%bank-statements%' or coalesce(with_check, '') ilike '%bank-statements%')`,
    );
    expect(policies).toEqual([]);

    const args = { p_older_than_minutes: 120, p_limit: 500 };
    expect((await owner.client.rpc("orphan_statement_objects", args)).error?.code).toBe(DENIED);
    const orphan = `${owner.orgId}/${accountId}/${crypto.randomUUID()}.csv`;
    expect(
      (
        await admin.storage
          .from(STATEMENTS_BUCKET)
          .upload(orphan, Buffer.from("a,b\r\n"), { contentType: "text/csv" })
      ).error,
    ).toBeNull();
    const kept = `${owner.orgId}/${accountId}/${octoberImportId}.csv`;
    await db.query(
      "update storage.objects set created_at = now() - interval '3 hours' where bucket_id = 'bank-statements' and name = any($1)",
      [[orphan, kept]],
    );
    const { data: due, error } = await admin.rpc("orphan_statement_objects", args);
    expect(error).toBeNull();
    expect(due).toContain(orphan);
    expect(due).not.toContain(kept);
  });
});
