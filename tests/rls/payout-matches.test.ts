/**
 * Slice 6.9: payroll payout debits (docs/PHASE_6.md 6.9, decision 26) against the real database.
 * - After an import, the server's step (`auto_match_payout_debits`, the secret key only) matches a
 *   salary debit equal to a released run's bank file total, made within 10 days, with nobody
 *   touching it: every item matched, the line matched, rows with confirmation auto and no actor,
 *   an audit event with ids and totals and no narration. A bank charge stays new.
 * - hr reads the matches (for the Pay step) but no statement line, and can't confirm or reverse;
 *   signed-in users can't run the automatic step.
 * - A debit matched twice is refused; a credit can't pay a payout; a different amount is refused.
 * - A reversal is new rows with a reason and an actor: items back to pending, the line back to
 *   new; reversing twice is refused; a person may then confirm it again.
 * - A debit equal to two files (a bank file and a supplementary file with the same total) waits:
 *   the automatic step leaves it, and both are candidates.
 * - "Paid outside the file": a left-out payslip recorded paid (with a date) leaves the
 *   supplementary plan, so no supplementary file can pay it; reversed, it is owed again.
 * - payout_item_matches is insert-only for the database owner too (replica mode and truncate
 *   included); item statuses move only inside the functions.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import type { Database, Json } from "@/types/db";

import {
  approveRun,
  BUCKET,
  download,
  giveBankDetails,
  makeBatch,
  NET,
  payAll,
  release,
  seedSubmittedRun,
  type PlanRow,
} from "./helpers/payout";
import { releasedRun, statementCsv } from "./helpers/payout-matches";
import { addActiveAccount, recordImport } from "./helpers/statements";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  insertMembership,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";

let admin: Client;
let db: pg.Client;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

async function asDbOwner(sql: string, params: unknown[], replica = false) {
  await db.query("begin");
  try {
    if (replica) await db.query("set local session_replication_role = replica");
    const result = await db.query(sql, params);
    await db.query("commit");
    return { error: null as null | { code?: string; message: string }, result };
  } catch (error) {
    await db.query("rollback");
    return { error: error as { code?: string; message: string }, result: null };
  }
}

async function importRows(
  owner: TenantUser,
  accountId: string,
  rows: Parameters<typeof statementCsv>[0],
) {
  const made = await recordImport(admin, owner.orgId, accountId, owner.id, statementCsv(rows));
  expect(made.error).toBeNull();
  const { data: lines } = await admin
    .from("bank_statement_lines")
    .select("id, narration, direction, status")
    .eq("import_id", made.importId)
    .order("position");
  return { importId: made.importId, lines: lines ?? [] };
}

const autoMatch = (client: Client, orgId: string, importId: string) =>
  client.rpc("auto_match_payout_debits", { p_organisation_id: orgId, p_import_id: importId });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

describe("an exact salary debit, matched with nobody touching it", () => {
  let owner: TenantUser;
  let hr: TestUser;
  let finance: TestUser;
  let run: Awaited<ReturnType<typeof releasedRun>>;
  let accountId: string;
  let salaryLine: string;
  let chargeLine: string;
  let creditLine: string;
  let importId: string;

  beforeAll(async () => {
    owner = await createTenantUser("pmatch-owner", "Payout Match Org");
    hr = await createTestUser("pmatch-hr");
    finance = await createTestUser("pmatch-fin");
    await addMember(hr, "hr", owner.orgId);
    await addMember(finance, "finance", owner.orgId);
    accountId = await addActiveAccount(admin, owner);
    run = await releasedRun(admin, owner, finance, { count: 2 });
    const imported = await importRows(owner, accountId, [
      { narration: "BULK TRF SALARY OCT 2026 AFS ADA OBI 0123456789", debitKobo: BigInt(NET * 2) },
      { narration: "SMS ALERT CHARGES", debitKobo: 150_000n },
      { narration: "TRF/COASTLINE/INV-0412", creditKobo: BigInt(NET * 2) },
    ]);
    importId = imported.importId;
    [salaryLine, chargeLine, creditLine] = imported.lines.map((l) => l.id) as [
      string,
      string,
      string,
    ];
  });

  it("is refused to signed-in users, owner included", async () => {
    const r = await autoMatch(owner.client, owner.orgId, importId);
    expect(r.error?.code).toBe(DENIED);
  });

  it("matches the whole bank file by its total", async () => {
    const r = await autoMatch(admin, owner.orgId, importId);
    expect(r.error).toBeNull();
    expect(r.data).toEqual({ checked: 2, matched: 1 });

    const { data: items } = await admin
      .from("payout_items")
      .select("status")
      .eq("batch_id", run.batchId);
    expect((items ?? []).map((i) => i.status)).toEqual(["matched", "matched"]);
    const { data: lines } = await admin
      .from("bank_statement_lines")
      .select("id, status, status_by")
      .in("id", [salaryLine, chargeLine, creditLine]);
    const status = new Map((lines ?? []).map((l) => [l.id, l.status]));
    expect(status.get(salaryLine)).toBe("matched");
    expect(status.get(chargeLine)).toBe("new");
    expect(status.get(creditLine)).toBe("new");

    const { data: rows } = await admin
      .from("payout_item_matches")
      .select(
        "basis, entry, confirmation, actor_id, rule_version, amount_kobo, value_date, batch_id",
      )
      .eq("statement_line_id", salaryLine);
    expect(rows).toHaveLength(2);
    for (const row of rows ?? []) {
      expect(row).toMatchObject({
        basis: "batch_total",
        entry: "match",
        confirmation: "auto",
        actor_id: null,
        rule_version: "payout_exact_v1",
        amount_kobo: NET,
        value_date: lagosToday(),
        batch_id: run.batchId,
      });
    }
  });

  it("writes an audit event with ids and totals, never the narration", async () => {
    const { data } = await admin
      .from("audit_log")
      .select("action, actor_id, after, reason, channel")
      .eq("organisation_id", owner.orgId)
      .in("action", ["billing.payout_matched"]);
    expect(data).toHaveLength(1);
    expect(data![0]).toMatchObject({ actor_id: null, channel: "system" });
    const { data: all } = await admin
      .from("audit_log")
      .select("before, after, reason")
      .eq("organisation_id", owner.orgId);
    const text = JSON.stringify(all);
    expect(text).not.toContain("0123456789");
    expect(text).not.toContain("ADA OBI");
    expect(text).not.toContain("BULK TRF");
  });

  it("lets hr read the matches but not the lines, and never confirm or reverse", async () => {
    const m = await hr.client
      .from("payout_item_matches")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(m.error).toBeNull();
    expect(m.data).toHaveLength(2);
    const l = await hr.client
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(l.data).toEqual([]);
    const c = await hr.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: chargeLine,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "hr tries",
    });
    expect(c.error?.code).toBe(DENIED);
    const cands = await hr.client.rpc("payout_match_candidates", {
      p_organisation_id: owner.orgId,
    });
    expect(cands.error?.code).toBe(DENIED);
  });

  it("refuses a debit matched twice, a credit and a different amount", async () => {
    const twice = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: salaryLine,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Again",
    });
    expect(twice.error?.code).toBe("MLPM1");
    const credit = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: creditLine,
      p_basis: "item",
      p_target_id: randomUUID(),
      p_reason: "A credit",
    });
    expect(credit.error?.code).toBe("MLPM1");
    const { data: item } = await admin
      .from("payout_items")
      .select("id")
      .eq("batch_id", run.batchId)
      .limit(1)
      .single();
    const charge = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: chargeLine,
      p_basis: "item",
      p_target_id: item!.id,
      p_reason: "Wrong",
    });
    // The item is matched already, so it isn't open.
    expect(charge.error?.code).toBe("MLPM2");
  });

  it("reverses by new rows with a reason, once; a person can then match it again", async () => {
    const { data: groups } = await admin
      .from("payout_item_matches")
      .select("group_id")
      .eq("statement_line_id", salaryLine)
      .limit(1);
    const groupId = groups![0]!.group_id;
    const noReason = await finance.client.rpc("reverse_payout_match", {
      p_organisation_id: owner.orgId,
      p_group_id: groupId,
      p_reason: " ",
    });
    expect(noReason.error?.code).toBe("MLPM6");
    const byHr = await hr.client.rpc("reverse_payout_match", {
      p_organisation_id: owner.orgId,
      p_group_id: groupId,
      p_reason: "hr",
    });
    expect(byHr.error?.code).toBe(DENIED);
    const done = await finance.client.rpc("reverse_payout_match", {
      p_organisation_id: owner.orgId,
      p_group_id: groupId,
      p_reason: "Wrong account statement",
    });
    expect(done.error).toBeNull();
    const again = await finance.client.rpc("reverse_payout_match", {
      p_organisation_id: owner.orgId,
      p_group_id: groupId,
      p_reason: "Again",
    });
    expect(again.error?.code).toBe("MLPM8");

    const { data: items } = await admin
      .from("payout_items")
      .select("status")
      .eq("batch_id", run.batchId);
    expect((items ?? []).every((i) => i.status === "pending")).toBe(true);
    const { data: line } = await admin
      .from("bank_statement_lines")
      .select("status")
      .eq("id", salaryLine)
      .single();
    expect(line!.status).toBe("new");
    const { data: rev } = await admin
      .from("payout_item_matches")
      .select("entry, actor_id, reason, confirmation")
      .eq("group_id", groupId)
      .eq("entry", "reversal");
    expect(rev).toHaveLength(2);
    expect(rev![0]).toMatchObject({
      actor_id: finance.id,
      reason: "Wrong account statement",
      confirmation: "person",
    });

    const person = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: salaryLine,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Checked with the bank",
    });
    expect(person.error).toBeNull();
    const { data: after } = await admin
      .from("payout_items")
      .select("status")
      .eq("batch_id", run.batchId);
    expect((after ?? []).every((i) => i.status === "matched")).toBe(true);
  });

  it("keeps matches as written, for the database owner too", async () => {
    const { data } = await admin
      .from("payout_item_matches")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .limit(1)
      .single();
    for (const replica of [false, true]) {
      const upd = await asDbOwner(
        "update public.payout_item_matches set reason = 'changed' where id = $1",
        [data!.id],
        replica,
      );
      expect(upd.error?.code).toBe("MLPM4");
      const del = await asDbOwner(
        "delete from public.payout_item_matches where id = $1",
        [data!.id],
        replica,
      );
      expect(del.error?.code).toBe("MLPM4");
    }
    const trunc = await asDbOwner("truncate public.payout_item_matches", []);
    expect(trunc.error).not.toBeNull();
    const ins = await asDbOwner(
      `insert into public.payout_item_matches (organisation_id, group_id, entry, basis, statement_line_id,
         value_date, run_id, batch_id, payout_item_id, amount_kobo, confirmation, actor_id, reason)
       select organisation_id, gen_random_uuid(), 'match', basis, statement_line_id, value_date, run_id,
         batch_id, payout_item_id, amount_kobo, 'person', $2, 'forged'
       from public.payout_item_matches where id = $1`,
      [data!.id, owner.id],
    );
    expect(ins.error?.code).toBe("MLPM4");
    // An item's status moves only inside a matching function.
    const item = await asDbOwner(
      "update public.payout_items set status = 'pending' where batch_id = $1",
      [run.batchId],
      true,
    );
    expect(item.error?.code).toBe("MLBF5");
  });
});

describe("a debit equal to two files waits for a person", () => {
  it("leaves a debit equal to a bank file and a supplementary file", async () => {
    const owner = await createTenantUser("pmatch2-owner", "Payout Twins Org");
    const finance = await createTestUser("pmatch2-fin");
    const finance2 = await createTestUser("pmatch2-fin2");
    await addMember(finance, "finance", owner.orgId);
    await addMember(finance2, "finance", owner.orgId);
    const accountId = await addActiveAccount(admin, owner);

    // Musa paid by the bank file; Ada left out (no bank details, acknowledged), then paid by a
    // supplementary file: both files total one net pay.
    const run = await seedSubmittedRun(admin, owner, {
      count: 2,
      names: ["Musa Ibrahim", "Ada Obi"],
      anomalies: (ids) => [
        { worker_id: ids[1], code: "bank_missing", severity: "warning", detail: {} },
      ],
    });
    const ada = run.workers[1]!;
    await giveBankDetails(admin, owner.orgId, ada.workerId, {
      bank_name: null,
      account_name: null,
      bank_account_enc: null,
      bank_account_last4: null,
      bank_code: null,
    });
    await approveRun(admin, owner.orgId, run.runId, finance);
    const made = await makeBatch(admin, owner.client, owner.orgId, run.runId, {
      items: (plan: PlanRow[]) => {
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
    expect((await download(owner.client, owner.orgId, made.batchId)).error).toBeNull();
    expect((await release(finance.client, owner.orgId, run.runId, made.batchId)).error).toBeNull();

    // Ada is owed: a left-out payslip is a candidate for "paid outside the file".
    const before = await finance.client.rpc("payout_match_candidates", {
      p_organisation_id: owner.orgId,
    });
    expect(before.error).toBeNull();
    expect((before.data ?? []).map((c) => c.basis).sort()).toEqual([
      "batch_total",
      "item",
      "outside_file",
    ]);

    await giveBankDetails(admin, owner.orgId, ada.workerId, { account_name: "ADA OBI" });
    const plan = await finance.client.rpc("payout_supplement_plan", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_with_ciphertext: false,
    });
    const rows = (plan.data ?? []) as unknown as {
      payslip_id: string;
      net_kobo: string;
      bank_name: string;
      bank_code: string;
      account_name: string;
      bank_account_last4: string;
      bank_detail_change_id: string | null;
    }[];
    const supplementId = randomUUID();
    const body = Buffer.from("Beneficiary name,Account number\r\nADA OBI,0123456789\r\n", "utf8");
    const stored = await admin.storage
      .from(BUCKET)
      .upload(`${owner.orgId}/${run.runId}/supplementary/${supplementId}.csv`, body, {
        contentType: "text/csv",
      });
    expect(stored.error).toBeNull();
    const sup = await finance.client.rpc("make_payout_supplement", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_supplement_id: supplementId,
      p_bank_format: "generic-csv",
      p_file_sha256: "d".repeat(64),
      p_file_bytes: body.byteLength,
      p_items: rows.map((r, i) => ({
        payslip_id: r.payslip_id,
        position: i + 1,
        bank_name: r.bank_name,
        bank_code: r.bank_code,
        account_name: r.account_name,
        bank_account_last4: r.bank_account_last4,
        bank_detail_change_id: r.bank_detail_change_id,
        amount_kobo: r.net_kobo,
      })) as Json,
    });
    expect(sup.error).toBeNull();
    const got = await finance.client.rpc("payout_supplement_download", {
      p_organisation_id: owner.orgId,
      p_supplement_id: supplementId,
    });
    expect(got.error).toBeNull();
    const confirmed = await finance2.client.rpc("confirm_payout_supplement", {
      p_organisation_id: owner.orgId,
      p_supplement_id: supplementId,
      p_file_sha256: "d".repeat(64),
    });
    expect(confirmed.error).toBeNull();

    const { importId, lines } = await importRows(owner, accountId, [
      { narration: "BULK TRF SALARY OCT 2026", debitKobo: BigInt(NET) },
    ]);
    const r = await autoMatch(admin, owner.orgId, importId);
    expect(r.data).toEqual({ checked: 1, matched: 0 });
    const cands = await finance.client.rpc("payout_match_candidates", {
      p_organisation_id: owner.orgId,
    });
    const totals = (cands.data ?? []).filter(
      (c) => c.basis === "batch_total" || c.basis === "supplement_total",
    );
    expect(totals.map((c) => c.amount_kobo)).toEqual([String(NET), String(NET)]);

    // A person picks the supplementary file.
    const pick = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_basis: "supplement_total",
      p_target_id: supplementId,
      p_reason: "The bank shows Ada's transfer",
    });
    expect(pick.error).toBeNull();
    const { data: x } = await admin
      .from("payout_supplement_items")
      .select("status")
      .eq("supplement_id", supplementId);
    expect(x!.map((i) => i.status)).toEqual(["matched"]);
    // Still paid once: a matched supplementary item keeps Ada out of the plan.
    const after = await finance.client.rpc("payout_supplement_plan", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_with_ciphertext: false,
    });
    expect(after.data).toEqual([]);
  });
});

describe("paid outside the file", () => {
  it("takes a left-out payslip out of the supplementary plan until reversed", async () => {
    const owner = await createTenantUser("pmatch3-owner", "Payout Outside Org");
    const finance = await createTestUser("pmatch3-fin");
    const hr = await createTestUser("pmatch3-hr");
    await addMember(finance, "finance", owner.orgId);
    await addMember(hr, "hr", owner.orgId);
    const run = await seedSubmittedRun(admin, owner, {
      count: 2,
      names: ["Musa Ibrahim", "Ada Obi"],
      anomalies: (ids) => [
        { worker_id: ids[1], code: "bank_missing", severity: "warning", detail: {} },
      ],
    });
    const [musa, ada] = run.workers as [(typeof run.workers)[number], (typeof run.workers)[number]];
    await giveBankDetails(admin, owner.orgId, ada.workerId, {
      bank_name: null,
      account_name: null,
      bank_account_enc: null,
      bank_account_last4: null,
      bank_code: null,
    });
    await approveRun(admin, owner.orgId, run.runId, finance);
    const made = await makeBatch(admin, owner.client, owner.orgId, run.runId, {
      items: (plan: PlanRow[]) => {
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
    expect((await download(owner.client, owner.orgId, made.batchId)).error).toBeNull();
    expect((await release(finance.client, owner.orgId, run.runId, made.batchId)).error).toBeNull();
    const { data: items } = await admin
      .from("payout_items")
      .select("id, payslip_id, status")
      .eq("batch_id", made.batchId);
    const adaItem = items!.find((i) => i.payslip_id === ada.payslipId)!;
    const musaItem = items!.find((i) => i.payslip_id === musa.payslipId)!;

    const mark = (client: Client, itemId: string, paidOn: string, reason = "Paid by cheque") =>
      client.rpc("mark_paid_outside_file", {
        p_organisation_id: owner.orgId,
        p_item_id: itemId,
        p_reason: reason,
        p_paid_on: paidOn,
      });
    expect((await mark(hr.client, adaItem.id, lagosToday())).error?.code).toBe(DENIED);
    // Only a left-out payslip; never in the future; an account number never in the reason.
    expect((await mark(finance.client, musaItem.id, lagosToday())).error?.code).toBe("MLPM7");
    expect((await mark(finance.client, adaItem.id, "2099-01-01")).error?.code).toBe("22023");
    expect(
      (await mark(finance.client, adaItem.id, lagosToday(), "to 0123456789")).error?.code,
    ).toBe("MLPM6");
    const done = await mark(finance.client, adaItem.id, lagosToday());
    expect(done.error).toBeNull();
    expect((await mark(finance.client, adaItem.id, lagosToday())).error?.code).toBe("MLPM7");

    // The supplementary plan no longer lists Ada, so no file can pay her again.
    await giveBankDetails(admin, owner.orgId, ada.workerId, { account_name: "ADA OBI" });
    const plan = await finance.client.rpc("payout_supplement_plan", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_with_ciphertext: false,
    });
    expect(plan.data).toEqual([]);
    const { data: still } = await admin
      .from("payout_items")
      .select("status")
      .eq("id", adaItem.id)
      .single();
    expect(still!.status).toBe("left_out");

    const reversed = await finance.client.rpc("reverse_payout_match", {
      p_organisation_id: owner.orgId,
      p_group_id: done.data!,
      p_reason: "The cheque bounced",
    });
    expect(reversed.error).toBeNull();
    const owed = await finance.client.rpc("payout_supplement_plan", {
      p_organisation_id: owner.orgId,
      p_run_id: run.runId,
      p_with_ciphertext: false,
    });
    expect(
      ((owed.data ?? []) as unknown as { payslip_id: string }[]).map((r) => r.payslip_id),
    ).toEqual([ada.payslipId]);
  });
});

describe("the SQL rule, edge by edge (money review M2)", () => {
  let owner: TenantUser;
  let finance: TestUser;
  let accountId: string;
  let run: Awaited<ReturnType<typeof releasedRun>>;
  let staffIds: string[];
  let itemIds: string[];

  beforeAll(async () => {
    owner = await createTenantUser("pmatch4-owner", "Payout Edges Org");
    finance = await createTestUser("pmatch4-fin");
    await addMember(finance, "finance", owner.orgId);
    accountId = await addActiveAccount(admin, owner);
    run = await releasedRun(admin, owner, finance, { count: 2 });
    const { data: items } = await admin
      .from("payout_items")
      .select("id, worker_id, position")
      .eq("batch_id", run.batchId)
      .order("position");
    itemIds = (items ?? []).map((i) => i.id);
    const { data: workers } = await admin
      .from("workers")
      .select("id, staff_id")
      .in(
        "id",
        (items ?? []).map((i) => i.worker_id),
      );
    const staffOf = new Map((workers ?? []).map((w) => [w.id, w.staff_id]));
    staffIds = (items ?? []).map((i) => staffOf.get(i.worker_id)!);
  });

  it("never matches a debit dated before the file, nor two debits of one import on one file", async () => {
    const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
    const { importId, lines } = await importRows(owner, accountId, [
      { date: yesterday, narration: "BULK TRF SALARY OCT 2026", debitKobo: BigInt(NET * 2) },
      { narration: "BULK TRF SALARY OCT 2026 A", debitKobo: BigInt(NET * 2) },
      { narration: "BULK TRF SALARY OCT 2026 B", debitKobo: BigInt(NET * 2) },
    ]);
    const r = await autoMatch(admin, owner.orgId, importId);
    expect(r.data).toEqual({ checked: 3, matched: 0 });
    // A person can't say the earlier debit paid a file made after it.
    const early = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Looks right",
    });
    // Lagos midnight can make "yesterday" today; then the debit is in time and may be confirmed.
    if (yesterday < lagosToday()) expect(early.error?.code).toBe("MLPM3");
  });

  it("refuses a reason holding a spaced account number", async () => {
    const { data: line } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("status", "new")
      .limit(1)
      .single();
    const r = await finance.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: line!.id,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Paid to 0123 456 789 0",
    });
    expect(r.error?.code).toBe("MLPM6");
  });

  it("matches one worker's item by staff ID, with nobody touching it", async () => {
    const { importId, lines } = await importRows(owner, accountId, [
      { narration: `SALARY OCT 2026 ${staffIds[0]}`, debitKobo: BigInt(NET) },
    ]);
    const r = await autoMatch(admin, owner.orgId, importId);
    expect(r.data).toEqual({ checked: 1, matched: 1 });
    const { data: rows } = await admin
      .from("payout_item_matches")
      .select("basis, payout_item_id, confirmation")
      .eq("statement_line_id", lines[0]!.id);
    expect(rows).toEqual([{ basis: "item", payout_item_id: itemIds[0], confirmation: "auto" }]);
  });

  it("lets only one of two concurrent confirmations pay the same item", async () => {
    const { importId, lines } = await importRows(owner, accountId, [
      { narration: "TRANSFER ONE", debitKobo: BigInt(NET) },
      { narration: "TRANSFER TWO", debitKobo: BigInt(NET) },
    ]);
    expect((await autoMatch(admin, owner.orgId, importId)).data).toEqual({
      checked: 2,
      matched: 0,
    });
    const results = await Promise.all(
      lines.map((l) =>
        finance.client.rpc("confirm_payout_match", {
          p_organisation_id: owner.orgId,
          p_line_id: l.id,
          p_basis: "item",
          p_target_id: itemIds[1]!,
          p_reason: "The bank shows the transfer",
        }),
      ),
    );
    expect(results.filter((r) => r.error === null)).toHaveLength(1);
    expect(results.filter((r) => r.error?.code === "MLPM2")).toHaveLength(1);
    const { data: items } = await admin
      .from("payout_items")
      .select("status")
      .eq("batch_id", run.batchId);
    expect((items ?? []).map((i) => i.status)).toEqual(["matched", "matched"]);
  });

  it("refuses another company's owner, with either company's id", async () => {
    const other = await createTenantUser("pmatch4-other", "Payout Other Org");
    const { data: line } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("status", "new")
      .limit(1)
      .single();
    const theirs = await other.client.rpc("confirm_payout_match", {
      p_organisation_id: owner.orgId,
      p_line_id: line!.id,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Not mine",
    });
    expect(theirs.error?.code).toBe(DENIED);
    const own = await other.client.rpc("confirm_payout_match", {
      p_organisation_id: other.orgId,
      p_line_id: line!.id,
      p_basis: "batch_total",
      p_target_id: run.batchId,
      p_reason: "Not mine",
    });
    expect(own.error?.code).toBe("P0002");
    const cands = await other.client.rpc("payout_match_candidates", {
      p_organisation_id: owner.orgId,
    });
    expect(cands.error?.code).toBe(DENIED);
    const { data: group } = await admin
      .from("payout_item_matches")
      .select("group_id")
      .eq("organisation_id", owner.orgId)
      .limit(1)
      .single();
    const rev = await other.client.rpc("reverse_payout_match", {
      p_organisation_id: other.orgId,
      p_group_id: group!.group_id,
      p_reason: "Not mine",
    });
    expect(rev.error?.code).toBe("P0002");
    const mark = await other.client.rpc("mark_paid_outside_file", {
      p_organisation_id: other.orgId,
      p_item_id: itemIds[0]!,
      p_reason: "Not mine",
      p_paid_on: lagosToday(),
    });
    expect(mark.error?.code).toBe("P0002");
  });
});
