/**
 * Slice 6.8: ageing and reminders against the real database (migration
 * 20261127200000_ageing_reminders) through the server's own code, with a fixed clock:
 * - The accept line. The golden invoices are posted today on 30-day terms and the October
 *   statement imported: INV-0412 is paid by its exact match, Marina's ₦200,000 part payment is
 *   accepted, INV-0414 stays unpaid and Greenfield is paused ("In dispute"). Fifteen days past
 *   the due date the ageing shows INV-0413's ₦249,350 balance 15 days past due in 1–30; the
 *   daily job sends one reminder, to Marina's billing contact, and none to Greenfield; running
 *   again sends nothing; a seventh reminder is never sent (the schedule and the database both
 *   refuse it). (The calendar case, 30 Nov to 15 Dec 2026, is tests/unit/billing/ageing.test.ts
 *   and reminders.test.ts: posting is today or up to 7 days back, so this suite runs relative.)
 * - Roles: owner and Finance pause and resume; admin, an ops manager and hr can't. Owner, admin
 *   and Finance read pauses; an ops manager reads a client's ageing and the reminders sent, not
 *   the pauses. Nobody signed in reads candidates, claims a reminder or writes the tables.
 * - Kept as written: pauses and reminder records are never updated, deleted or truncated.
 * - Never logged: no account number, contact address or amount in any log line.
 */
import { randomBytes } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { addDays } from "@/lib/dates";
import { loadAgeing } from "@/server/business/collections/ageing-data";
import { confirmPaymentSpec, matchStatementCredits } from "@/server/business/collections/payments";
import {
  pauseRemindersSpec,
  resumeRemindersSpec,
  runBillingReminders,
} from "@/server/business/collections/reminders";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { fixtureBytes, recordImport } from "./helpers/statements";
import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const ACCOUNT = "0123454410";
const INVOICE_EMAIL = "invoices@adebayo.example";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let adminUser: TestUser;
let ops: TestUser;
let hr: TestUser;
let seed: GoldenUnbilled;
let today: string;
let dueDate: string;
let runDay: string;
const inv: Record<"412" | "413" | "414", string> = { "412": "", "413": "", "414": "" };
const logged: string[] = [];

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

async function reminderRows() {
  const { rows } = await db.query<{
    invoice_id: string;
    client_id: string;
    step_on: string;
    outstanding: string;
    status: string;
    kind: string;
    keyed_on: string;
    contact_ids: string[];
    sent_by: string | null;
  }>(
    `select r.invoice_id::text, r.client_id::text, r.step_on::text, r.outstanding_kobo::text as outstanding,
       s.status, s.kind, s.invoice_id::text as keyed_on, s.contact_ids::text[] as contact_ids,
       s.sent_by::text
     from public.reminder_send_invoices r
     join public.invoice_sends s on s.id = r.send_id
     where r.organisation_id = $1
     order by r.created_at, r.invoice_id`,
    [owner.orgId],
  );
  return rows;
}

async function billingContact(clientId: string) {
  const { rows } = await db.query<{ id: string; email: string }>(
    `select id::text, email from public.client_contacts
     where organisation_id = $1 and client_id = $2 and role = 'billing'`,
    [owner.orgId, clientId],
  );
  return rows;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  process.env.PII_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  // No Resend key: sends finish as not_configured (the test inbox is the Playwright build's).
  process.env.RESEND_API_KEY = "";
  delete process.env.METALIRA_TEST_EMAIL_SINK;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rem-owner", "Reminders Org");
  other = await createTenantUser("rem-other", "Other Reminders Org");
  finance = await createTestUser("rem-fin");
  adminUser = await createTestUser("rem-admin");
  ops = await createTestUser("rem-ops");
  hr = await createTestUser("rem-hr");
  await addMember(finance, "finance");
  await addMember(adminUser, "admin");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  seed = await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.id, accountNumber: ACCOUNT, invoiceEmail: INVOICE_EMAIL },
  });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
  dueDate = addDays(today, 30);
  runDay = addDays(dueDate, 15);

  await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
    upTo: "2026-10-31",
    clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
  });
  for (const [contractId, n] of [
    [seed.coastline.contractId, "412"],
    [seed.marina.contractId, "413"],
    [seed.greenfield.contractId, "414"],
  ] as const) {
    const { rows: draft } = await db.query<{ id: string; sha: string }>(
      `select id::text, inputs_sha256 as sha from public.invoices
       where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'`,
      [owner.orgId, contractId],
    );
    const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
      invoiceId: draft[0]!.id,
      expectedSha: draft[0]!.sha,
      issueDate: today,
    });
    expect(posted.number).toBe(`INV-0${n}`);
    inv[n] = draft[0]!.id;
  }

  // The October statement: INV-0412 is paid by its exact match; accept Marina's part payment.
  const { rows: acct } = await db.query<{ id: string }>(
    `select id::text from public.organisation_bank_accounts
     where organisation_id = $1 and status = 'active' limit 1`,
    [owner.orgId],
  );
  const made = await recordImport(
    admin,
    owner.orgId,
    acct[0]!.id,
    owner.id,
    fixtureBytes("generic-october-2026.csv"),
  );
  if (made.error) throw new Error(`import: ${made.error.message}`);
  await matchStatementCredits(finance.client, owner.orgId, made.importId);
  const { rows: line } = await db.query<{ id: string }>(
    `select id::text from public.bank_statement_lines
     where organisation_id = $1 and import_id = $2
       and narration = 'MARINA HOLDINGS PART PYMT INV0413'`,
    [owner.orgId, made.importId],
  );
  await runMutation(ctxOf(finance, "finance"), confirmPaymentSpec, {
    lineId: line[0]!.id,
    invoice1: inv["413"],
    amount1: "200,000",
  });
}, 240_000);

afterAll(async () => {
  vi.restoreAllMocks();
  await db?.end();
});

describe("the accept line", () => {
  it("shows INV-0413's ₦249,350 balance 15 days past due in 1–30", async () => {
    const { ageing, balances } = await loadAgeing(finance.client, owner.orgId, { today: runDay });
    const marina = ageing.invoices.find((i) => i.invoiceId === inv["413"]);
    expect(marina).toMatchObject({
      outstandingKobo: 24_935_000n,
      daysPastDue: 15,
      bucket: "d1_30",
    });
    expect(balances.get(inv["413"])?.number).toBe("INV-0413");
    // INV-0412 is paid: it isn't aged. INV-0414 owes its total.
    expect(ageing.invoices.map((i) => balances.get(i.invoiceId)?.number).sort()).toEqual([
      "INV-0413",
      "INV-0414",
    ]);
    expect(ageing.totals.d1_30).toEqual({ count: 2, kobo: 24_935_000n + 42_570_000n });
    expect(ageing.totals.not_due.count).toBe(0);
    // On the due date both are not due yet.
    const onDue = await loadAgeing(finance.client, owner.orgId, { today: dueDate });
    expect(onDue.ageing.totals.not_due).toEqual({ count: 2, kobo: 67_505_000n });
  });

  it("an ops manager reads a client's ageing; hr reads nothing", async () => {
    const opsView = await loadAgeing(ops.client, owner.orgId, {
      today: runDay,
      clientId: seed.marina.clientId,
    });
    expect(opsView.ageing.outstanding).toEqual({ count: 1, kobo: 24_935_000n });
    const hrView = await loadAgeing(hr.client, owner.orgId, { today: runDay });
    expect(hrView.ageing.outstanding.count).toBe(0);
    const otherView = await loadAgeing(other.client, owner.orgId, { today: runDay });
    expect(otherView.ageing.outstanding.count).toBe(0);
  });

  it("Finance pauses Greenfield with a reason; admin, ops and hr can't", async () => {
    for (const [user, role] of [
      [adminUser, "admin"],
      [ops, "ops_manager"],
      [hr, "hr"],
    ] as const) {
      expect(
        await refusedCode(() =>
          runMutation(ctxOf(user, role), pauseRemindersSpec, {
            clientId: seed.greenfield.clientId,
            reason: "In dispute",
          }),
        ),
      ).toBe("forbidden");
      const direct = await user.client.rpc("set_reminder_pause", {
        p_organisation_id: owner.orgId,
        p_client_id: seed.greenfield.clientId,
        p_invoice_id: null as unknown as string,
        p_pause: true,
        p_reason: "In dispute",
      });
      expect(direct.error?.code).toBe("42501");
    }
    // A reason is needed.
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), pauseRemindersSpec, {
          clientId: seed.greenfield.clientId,
          reason: " ",
        }),
      ),
    ).toBe("invalid");
    const paused = await runMutation(ctxOf(finance, "finance"), pauseRemindersSpec, {
      clientId: seed.greenfield.clientId,
      reason: "In dispute",
    });
    expect(paused.paused).toBe(true);
    // Pausing again is refused (MLRM1).
    const again = await finance.client.rpc("set_reminder_pause", {
      p_organisation_id: owner.orgId,
      p_client_id: seed.greenfield.clientId,
      p_invoice_id: null as unknown as string,
      p_pause: true,
      p_reason: "Still in dispute",
    });
    expect(again.error?.code).toBe("MLRM1");
    // Another company's client can't be paused from here.
    const foreign = await finance.client.rpc("set_reminder_pause", {
      p_organisation_id: other.orgId,
      p_client_id: seed.greenfield.clientId,
      p_invoice_id: null as unknown as string,
      p_pause: true,
      p_reason: "In dispute",
    });
    expect(foreign.error?.code).toBe("42501");
    const audit = await db.query(
      `select action, reason from public.audit_log
       where organisation_id = $1 and action = 'billing.reminders_paused'`,
      [owner.orgId],
    );
    expect(audit.rows).toEqual([{ action: "billing.reminders_paused", reason: "In dispute" }]);
  });

  it("the daily job sends one reminder, to Marina's billing contact, and none to Greenfield", async () => {
    // From here on every log line comes from the reminders (see "never logged").
    logged.length = 0;
    const result = await runBillingReminders({ organisationId: owner.orgId, today: runDay });
    expect(result).toMatchObject({ companies: 1, invoicesDue: 1 });
    expect(result.emails).toMatchObject({ refused: 0, failed: 0, skipped: 0 });
    expect(result.emails.sent + result.emails.notConfigured).toBe(1);
    const marinaContacts = await billingContact(seed.marina.clientId);
    expect(await reminderRows()).toEqual([
      {
        invoice_id: inv["413"],
        client_id: seed.marina.clientId,
        step_on: addDays(dueDate, 14),
        outstanding: "24935000",
        status: "not_configured",
        kind: "reminder",
        keyed_on: inv["413"],
        contact_ids: marinaContacts.map((c) => c.id),
        sent_by: null,
      },
    ]);
    const { rows: copied } = await db.query<{ cc: boolean; recipients: number }>(
      `select cc_invoice_email as cc, recipients from public.invoice_sends
       where organisation_id = $1 and kind = 'reminder'`,
      [owner.orgId],
    );
    expect(copied).toEqual([{ cc: true, recipients: marinaContacts.length + 1 }]);
  });

  it("running again, that day or the next, sends nothing more", async () => {
    const same = await runBillingReminders({ organisationId: owner.orgId, today: runDay });
    expect(same.invoicesDue).toBe(0);
    const next = await runBillingReminders({
      organisationId: owner.orgId,
      today: addDays(runDay, 1),
    });
    expect(next.invoicesDue).toBe(0);
    expect(await reminderRows()).toHaveLength(1);
  });

  it("a seventh reminder is never sent", async () => {
    // Five more reminders for INV-0413 (written as the database owner, as the job would have
    // over the weeks), so it has had six.
    const contact = (await billingContact(seed.marina.clientId))[0]!;
    for (const step of [-3, 1, 7, 30, 60]) {
      const { rows } = await db.query<{ id: string }>(
        `insert into public.invoice_sends (organisation_id, invoice_id, client_id, kind,
           contact_ids, cc_invoice_email, recipients, status)
         values ($1, $2, $3, 'reminder', array[$4::uuid], false, 1, 'pending')
         returning id::text`,
        [owner.orgId, inv["413"], seed.marina.clientId, contact.id],
      );
      await db.query(
        `insert into public.reminder_send_invoices (organisation_id, send_id, invoice_id, client_id,
           step_on, outstanding_kobo)
         values ($1, $2, $3, $4, $5, 24935000)`,
        [owner.orgId, rows[0]!.id, inv["413"], seed.marina.clientId, addDays(dueDate, step)],
      );
    }
    expect(await reminderRows()).toHaveLength(6);
    // Every later day of the schedule: nothing is due for INV-0413.
    for (const offset of [90, 120, 400]) {
      const r = await runBillingReminders({
        organisationId: owner.orgId,
        today: addDays(dueDate, offset),
      });
      expect(r.invoicesDue).toBe(0);
    }
    expect(await reminderRows()).toHaveLength(6);
    // And the database refuses a seventh claim outright (MLRM4).
    const claim = await admin.rpc("claim_reminder_email", {
      p_organisation_id: owner.orgId,
      p_client_id: seed.marina.clientId,
      p_invoice_ids: [inv["413"]],
      p_steps: [addDays(dueDate, 90)],
      p_outstanding: ["24935000"],
      p_contact_ids: [contact.id],
      p_cc_invoice_email: false,
      p_company_cap: 30,
      p_client_cap: 20,
      p_platform_cap: 60,
    });
    expect(claim.error?.code).toBe("MLRM4");
  });

  it("the database refuses a reminder for a paused client, a settled or another client's invoice", async () => {
    const contact = (await billingContact(seed.greenfield.clientId))[0]!;
    const claim = (clientId: string, invoiceId: string, outstanding = "42570000") =>
      admin.rpc("claim_reminder_email", {
        p_organisation_id: owner.orgId,
        p_client_id: clientId,
        p_invoice_ids: [invoiceId],
        p_steps: [addDays(dueDate, 14)],
        p_outstanding: [outstanding],
        p_contact_ids: [contact.id],
        p_cc_invoice_email: false,
        p_company_cap: 30,
        p_client_cap: 20,
        p_platform_cap: 60,
      });
    expect((await claim(seed.greenfield.clientId, inv["414"])).error?.code).toBe("MLRM6");
    expect((await claim(seed.coastline.clientId, inv["412"])).error?.code).toBe("MLRM6");
    expect((await claim(seed.coastline.clientId, inv["414"])).error?.code).toBe("MLRM2");
    // A balance that moved since the job read it (money review M1).
    await runMutation(ctxOf(owner, "owner"), resumeRemindersSpec, {
      clientId: seed.greenfield.clientId,
    });
    expect((await claim(seed.greenfield.clientId, inv["414"], "42570001")).error?.code).toBe(
      "MLRM7",
    );
    await runMutation(ctxOf(finance, "finance"), pauseRemindersSpec, {
      clientId: seed.greenfield.clientId,
      reason: "In dispute",
    });
  });

  it("resuming Greenfield lets the next run remind it", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), resumeRemindersSpec, {
          clientId: seed.greenfield.clientId,
        }),
      ),
    ).toBe("forbidden");
    await runMutation(ctxOf(owner, "owner"), resumeRemindersSpec, {
      clientId: seed.greenfield.clientId,
    });
    const result = await runBillingReminders({ organisationId: owner.orgId, today: runDay });
    expect(result.invoicesDue).toBe(1);
    const rows = (await reminderRows()).filter((r) => r.invoice_id === inv["414"]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ client_id: seed.greenfield.clientId, outstanding: "42570000" });
    // One reminder email per client a day: a second claim for Greenfield is refused (MLRM5).
    const contact = (await billingContact(seed.greenfield.clientId))[0]!;
    const again = await admin.rpc("claim_reminder_email", {
      p_organisation_id: owner.orgId,
      p_client_id: seed.greenfield.clientId,
      p_invoice_ids: [inv["414"]],
      p_steps: [addDays(dueDate, 30)],
      p_outstanding: ["42570000"],
      p_contact_ids: [contact.id],
      p_cc_invoice_email: false,
      p_company_cap: 30,
      p_client_cap: 20,
      p_platform_cap: 60,
    });
    expect(again.error?.code).toBe("MLRM5");
  });
});

describe("roles and reads", () => {
  it("owner, admin and Finance read pauses; an ops manager reads the reminders, not the pauses", async () => {
    for (const user of [owner, adminUser, finance]) {
      const { data, error } = await user.client
        .from("reminder_pauses")
        .select("action")
        .eq("organisation_id", owner.orgId)
        .order("created_at");
      expect(error).toBeNull();
      expect((data ?? []).map((r) => r.action)).toEqual(["pause", "resume", "pause", "resume"]);
    }
    for (const user of [ops, hr, other]) {
      const { data } = await user.client
        .from("reminder_pauses")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
    }
    const opsReminders = await ops.client
      .from("reminder_send_invoices")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(opsReminders.data?.length).toBe(7);
    const hrReminders = await hr.client
      .from("reminder_send_invoices")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(hrReminders.data ?? []).toEqual([]);
  });

  it("nobody signed in reads the candidates, claims a reminder or writes the tables", async () => {
    const candidates = await finance.client.rpc("reminder_candidates", {
      p_organisation_id: owner.orgId,
    });
    expect(candidates.error).not.toBeNull();
    const claim = await finance.client.rpc("claim_reminder_email", {
      p_organisation_id: owner.orgId,
      p_client_id: seed.marina.clientId,
      p_invoice_ids: [inv["413"]],
      p_steps: [runDay],
      p_outstanding: ["24935000"],
      p_contact_ids: [],
      p_cc_invoice_email: false,
      p_company_cap: 30,
      p_client_cap: 20,
      p_platform_cap: 60,
    });
    expect(claim.error).not.toBeNull();
    const insert = await finance.client.from("reminder_pauses").insert({
      organisation_id: owner.orgId,
      client_id: seed.marina.clientId,
      action: "pause",
      reason: "x",
      actor_id: finance.id,
    });
    expect(insert.error).not.toBeNull();
    // The secret key can't write them directly either (no grant): only the functions do.
    const adminInsert = await admin.from("reminder_pauses").insert({
      organisation_id: owner.orgId,
      client_id: seed.marina.clientId,
      action: "pause",
      reason: "x",
      actor_id: finance.id,
    });
    expect(adminInsert.error).not.toBeNull();
    // The candidates read is the server's alone: the secret key reads it, scoped to a company.
    const server = await admin.rpc("reminder_candidates", { p_organisation_id: owner.orgId });
    expect(server.error).toBeNull();
    expect((server.data ?? []).every((r) => r.organisation_id === owner.orgId)).toBe(true);
  });
});

describe("kept as written", () => {
  it("pauses and reminder records are never updated, deleted or truncated, by anyone", async () => {
    for (const sql of [
      "update public.reminder_pauses set reason = 'changed' where organisation_id = $1",
      "delete from public.reminder_pauses where organisation_id = $1",
      "update public.reminder_send_invoices set step_on = step_on + 1 where organisation_id = $1",
      "delete from public.reminder_send_invoices where organisation_id = $1",
    ]) {
      await expect(db.query(sql, [owner.orgId])).rejects.toMatchObject({ code: "MLRM3" });
    }
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await expect(
      db.query("update public.reminder_pauses set reason = 'x' where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLRM3" });
    await db.query("rollback");
    for (const table of ["reminder_pauses", "reminder_send_invoices"]) {
      await expect(db.query(`truncate public.${table}`)).rejects.toMatchObject({ code: "MLRM3" });
    }
  });
});

describe("never logged", () => {
  it("no account number, contact address or amount reaches a log line", async () => {
    const addresses = [
      ...(await billingContact(seed.marina.clientId)),
      ...(await billingContact(seed.greenfield.clientId)),
    ].map((c) => c.email);
    for (const line of logged) {
      expect(line).not.toContain(ACCOUNT);
      expect(line).not.toContain(INVOICE_EMAIL);
      for (const a of addresses) expect(line).not.toContain(a);
      expect(line).not.toContain("249,350");
      expect(line).not.toContain("INV-0413");
    }
    const { rows } = await db.query<{ row: string }>(
      `select row_to_json(a)::text as row from public.audit_log a where organisation_id = $1`,
      [owner.orgId],
    );
    for (const r of rows) {
      expect(r.row).not.toContain(ACCOUNT);
      for (const a of addresses) expect(r.row).not.toContain(a);
    }
  });
});
