/**
 * Slice 12.0: a company switches off Clients and billing, or Projects (docs/PHASE_12.md "What 12.0
 * built").
 * - set_company_sections: owner, super admin and admin only, audited, never another company; a part
 *   Metalira support locked stays off (MLMO5); billing stays on while a contract is active or a
 *   posted invoice is unpaid (MLSW1, saying how many).
 * - Off: every table of the part reads empty and refuses changes for everyone signed in, new rows
 *   are refused to the secret key too, the crons and definer reads leave the company out. Nothing
 *   is deleted, and switching it on again shows every row.
 * - With billing off, offices, their posts and rosters, clock-in, timesheets and payroll work, and
 *   bank statements and salary matching follow Payroll.
 * - Another company is unaffected.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import { approveRun, releaseThroughBankFile, seedSubmittedRun } from "./helpers/payout";
import { statementCsv } from "./helpers/payout-matches";
import { seedPostedGoldenInvoices } from "./helpers/payments";
import { recordImport } from "./helpers/statements";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  useAdvancedProjectTools,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled } from "./helpers/unbilled";

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const CENTRE = { lat: 6.4474, lng: 3.3611 };
const HOUR = 60 * 60 * 1000;
const TODAY = lagosToday();
const OFF_BY_COMPANY = /switched off for your company\. An owner or an admin can switch it on/;

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

async function setSections(as: Client, orgId: string, billing: boolean, projects: boolean) {
  // As the screen does it: what still waits is read first and confirmed.
  const waiting = billing
    ? null
    : ((await as.rpc("billing_waiting", { p_organisation_id: orgId })).data as {
        digest: string;
      } | null);
  return as.rpc("set_company_sections", {
    p_organisation_id: orgId,
    p_billing_enabled: billing,
    p_projects_enabled: projects,
    p_waiting_seen: waiting?.digest,
  });
}

/** Runs `sql` as the database owner with ordinary triggers off (the always-on guards still run). */
async function raw(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const r = await db.query(sql, params);
    await db.query("commit");
    return r;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function member(user: TestUser, orgId: string, role: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const endContracts = (orgId: string) =>
  raw(
    "update public.contracts set status = 'ended', end_date = current_date where organisation_id = $1 and status = 'active'",
    [orgId],
  );

/** Rows of each table the person reads for `orgId`, in one rolled-back transaction. */
async function readable(userId: string, orgId: string, tables: readonly string[]) {
  const out: Record<string, number> = {};
  await db.query("begin");
  try {
    const claims = await liveClaims(db, {
      sub: userId,
      role: "authenticated",
      aal: "aal1",
      amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
    });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    await db.query("set local role authenticated");
    for (const t of tables) {
      await db.query("savepoint s");
      try {
        const { rows } = await db.query<{ n: number }>(
          `select count(*)::int as n from public.${t} where organisation_id = $1`,
          [orgId],
        );
        out[t] = rows[0]!.n;
      } catch (error) {
        // No select grant at all: nobody signed in reads it directly.
        if ((error as { code?: string }).code !== "42501") throw error;
        out[t] = -1;
      }
      await db.query("rollback to savepoint s");
    }
  } finally {
    await db.query("rollback");
  }
  return out;
}

async function stored(orgId: string, tables: readonly string[]) {
  const out: Record<string, number> = {};
  for (const t of tables) {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.${t} where organisation_id = $1`,
      [orgId],
    );
    out[t] = rows[0]!.n;
  }
  return out;
}

async function tablesOf(section: "billing" | "projects"): Promise<string[]> {
  const { rows } = await db.query<{ table_name: string }>(
    "select table_name from private.section_tables where $1 = any (sections) order by 1",
    [section],
  );
  return rows.map((r) => r.table_name);
}

describe("every table of a part is covered", () => {
  const BILLING = ["clients", "unbilled", "invoices", "collections", "revenue"];

  it("names every table written only from Clients and billing, or from Projects", async () => {
    const { rows } = await db.query<{ table_name: string; write_areas: string[]; split: string }>(
      `select a.table_name, a.write_areas, a.split
       from private.area_tables a
       left join private.section_tables s using (table_name)
       where s.table_name is null
         and (a.write_areas <@ $1::text[] or a.write_areas <@ array['projects'])
         and cardinality(a.write_areas) > 0
       order by 1`,
      [BILLING],
    );
    // Bank statements and salary matching follow Payroll while billing is off (owner decision 10);
    // a checkpoint belongs to its site, decided row by row.
    const left = rows.filter((r) => r.split === null).map((r) => r.table_name);
    expect(left).toEqual([]);
    expect(rows.map((r) => r.table_name)).toEqual([
      "bank_statement_imports",
      "bank_statement_lines",
      "statement_formats",
    ]);
  });

  it("keeps the new-row guards on for every writer, the secret key and restores included", async () => {
    const { rows } = await db.query<{ tgname: string; tgenabled: string }>(
      `select t.tgname, t.tgenabled::text from pg_trigger t join pg_proc p on p.oid = t.tgfoid
       where p.proname in ('section_new_row_guard', 'stock_movements_section_guard') order by 1`,
    );
    expect(rows.filter((r) => r.tgenabled !== "A")).toEqual([]);
    const names = rows.map((r) => r.tgname);
    for (const t of ["clients", "contracts", "invoices", "payments", "credit_notes", "projects"]) {
      expect(names).toContain(`${t}_section_new`);
    }
    expect(names).toEqual(
      expect.arrayContaining([
        "contracts_section_start",
        "invoices_section_post",
        "cost_entries_section_new_billing",
        "cost_entries_section_new_projects",
        "stock_movements_section_new",
        "incidents_section_share",
      ]),
    );
  });

  it("guards writes and reads of each, or leaves writing to functions that check the switch", async () => {
    const { rows } = await db.query<{ table_name: string; guarded: boolean; hidden: boolean }>(
      `select s.table_name,
         exists (
           select 1 from pg_trigger t join pg_proc p on p.oid = t.tgfoid
           where t.tgrelid = ('public.' || s.table_name)::regclass and p.proname = 'area_write_guard'
         ) or not (
           has_table_privilege('authenticated', 'public.' || s.table_name, 'insert')
           or has_table_privilege('authenticated', 'public.' || s.table_name, 'update')
           or has_table_privilege('authenticated', 'public.' || s.table_name, 'delete')
         ) as guarded,
         exists (
           select 1 from pg_policies p
           where p.schemaname = 'public' and p.tablename = s.table_name and p.permissive = 'RESTRICTIVE'
             and p.cmd in ('SELECT', 'ALL')
         ) as hidden
       from private.section_tables s order by 1`,
    );
    expect(rows.length).toBeGreaterThan(50);
    expect(rows.filter((r) => !r.guarded || !r.hidden)).toEqual([]);

    // Every function that writes a project table checks the switch, itself or through the shared
    // runner check, except the client's accept link: its decision row is refused by
    // project_phase_review_decisions_section_new.
    const { rows: open } = await db.query<{ proname: string }>(
      `select p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'private' and p.prokind = 'f' and p.prorettype <> 'trigger'::regtype
         and pg_get_functiondef(p.oid) ~* '(insert into|update|delete from) public\\.projects?(_|\\M)'
         and pg_get_functiondef(p.oid) !~ 'assert_project_(runner|assignee|reader)|assert_section_on|section_off|assert_area_visible|member_area_hidden|company_areas_off'
       order by 1`,
    );
    expect(open.map((f) => f.proname)).toEqual(["accept_project_review_by_link"]);
  });
});

describe("Clients and billing", () => {
  let owner: TenantUser;
  let other: TenantUser;
  let adminUser: TestUser;
  let hr: TestUser;
  let finance: TestUser;
  let ops: TestUser;
  let headOffice: string;
  let clientSite: string;
  let clientId: string;
  let before: Record<string, number>;
  let tables: string[];

  beforeAll(async () => {
    owner = await createTenantUser("cs-owner", "Company Sections Org");
    other = await createTenantUser("cs-other", "Other Sections Org");
    adminUser = await createTestUser("cs-admin");
    hr = await createTestUser("cs-hr");
    finance = await createTestUser("cs-finance");
    ops = await createTestUser("cs-ops");
    await member(adminUser, owner.orgId, "admin");
    await member(hr, owner.orgId, "hr");
    await member(finance, owner.orgId, "finance");
    await member(ops, owner.orgId, "ops_manager");
    for (const o of [owner, other]) {
      const seed = await seedGoldenUnbilled(o.orgId, { forPosting: { ownerId: o.id } });
      await seedPostedGoldenInvoices(o.orgId, seed, o.id);
      if (o === owner) {
        clientSite = seed.coastline.siteId;
        clientId = seed.coastline.clientId;
      }
    }
    const { rows } = await db.query<{ id: string }>(
      "select id::text from public.sites where organisation_id = $1 and kind = 'office'",
      [owner.orgId],
    );
    headOffice = rows[0]!.id;
    tables = await tablesOf("billing");
  });

  it("starts on for a new company", async () => {
    const { data } = await owner.client
      .from("organisations")
      .select("billing_enabled, projects_enabled")
      .eq("id", owner.orgId)
      .single();
    expect(data).toEqual({ billing_enabled: true, projects_enabled: true });
  });

  it("is switched only by an owner or an admin of the company", async () => {
    for (const user of [hr, finance, ops, other]) {
      const r = await setSections(user.client, owner.orgId, true, false);
      expect(r.error?.code).toBe("42501");
    }
    expect((await setSections(anonClient(), owner.orgId, true, false)).error?.code).toBe("42501");
    // The column itself can't be written past the function.
    const direct = await owner.client
      .from("organisations")
      .update({ billing_enabled: false } as never)
      .eq("id", owner.orgId);
    expect(direct.error?.code).toBe("42501");
  });

  it("stays on while contracts are active or posted invoices are unpaid, and says so (MLSW1)", async () => {
    const both = await setSections(owner.client, owner.orgId, false, true);
    expect(both.error?.code).toBe("MLSW1");
    expect(both.error?.message).toBe(
      "Clients and billing can't be switched off yet. 3 contracts are active. End them first. 3 invoices are unpaid. Collect or credit them first.",
    );
    await endContracts(owner.orgId);
    const invoices = await setSections(owner.client, owner.orgId, false, true);
    expect(invoices.error?.code).toBe("MLSW1");
    expect(invoices.error?.message).toBe(
      "Clients and billing can't be switched off yet. 3 invoices are unpaid. Collect or credit them first.",
    );
    // Nothing changed, and Metalira support is held to the same rule by the same function.
    const { rows } = await db.query(
      "select billing_enabled from public.organisations where id = $1",
      [owner.orgId],
    );
    expect(rows).toEqual([{ billing_enabled: true }]);
  });

  it("switches off once they are settled, audited, and an admin may do it", async () => {
    // Each invoice is paid in full from a bank statement, as Money in records it.
    const { rows: unpaid } = await db.query<{ id: string; client_id: string; due: string }>(
      `select i.id::text, i.client_id::text, private.invoice_outstanding(i.organisation_id, i.id)::text as due
       from public.invoices i where i.organisation_id = $1 and i.lifecycle = 'posted' order by i.number`,
      [owner.orgId],
    );
    expect(unpaid).toHaveLength(3);
    const { rows: account } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1 and status = 'active'",
      [owner.orgId],
    );
    const imported = await recordImport(
      admin,
      owner.orgId,
      account[0]!.id,
      finance.id,
      statementCsv(
        unpaid.map((i, n) => ({ narration: `TRF ${n + 1}`, creditKobo: BigInt(i.due) })),
      ),
    );
    expect(imported.error).toBeNull();
    const { data: lines } = await admin
      .from("bank_statement_lines")
      .select("id")
      .eq("import_id", imported.importId)
      .order("position");
    for (const [n, i] of unpaid.entries()) {
      const paid = await finance.client.rpc("confirm_payment", {
        p_organisation_id: owner.orgId,
        p_line_id: lines![n]!.id,
        p_client_id: i.client_id,
        p_allocations: [
          { invoice_id: i.id, amount_kobo: i.due, wht_kobo: "0", vat_withheld_kobo: "0" },
        ],
        p_credit_kept_kobo: "0",
      });
      expect(paid.error).toBeNull();
    }
    before = await stored(owner.orgId, tables);
    expect(before.clients).toBeGreaterThan(0);
    expect(before.invoices).toBeGreaterThan(0);
    expect((await readable(owner.id, owner.orgId, ["clients"])).clients).toBe(before.clients);

    const off = await setSections(adminUser.client, owner.orgId, false, true);
    expect(off.error).toBeNull();
    expect(off.data).toEqual({ billing_enabled: false, projects_enabled: true, changed: true });
    const { data: log } = await admin
      .from("audit_log")
      .select("actor_id, before, after")
      .eq("organisation_id", owner.orgId)
      .eq("action", "company.sections_changed");
    expect(log).toEqual([
      {
        actor_id: adminUser.id,
        before: { billing_enabled: true, projects_enabled: true },
        after: {
          billing_enabled: false,
          projects_enabled: true,
          // Money review M1: what was still waiting, as the person confirmed it.
          waiting: [
            { item: "work", count: 96 },
            { item: "receipt_emails", count: 3 },
          ],
        },
      },
    ]);
    // Saving the same again changes and logs nothing.
    const again = await setSections(owner.client, owner.orgId, false, true);
    expect(again.data).toMatchObject({ changed: false });
  });

  it("hides every table of the part from everyone, and deletes nothing", async () => {
    for (const user of [owner, adminUser, finance, ops]) {
      const seen = await readable(user.id, owner.orgId, tables);
      expect(Object.entries(seen).filter(([, n]) => n > 0)).toEqual([]);
    }
    expect(await stored(owner.orgId, tables)).toEqual(before);
    // The other company reads its own as before.
    const theirs = await readable(other.id, other.orgId, ["clients", "contracts", "invoices"]);
    expect(theirs).toEqual({ clients: 3, contracts: 3, invoices: 3 });
  });

  it("refuses the part's changes with its own words, whoever asks", async () => {
    const create = await owner.client.rpc("create_client", {
      p_organisation_id: owner.orgId,
      p_name: "Harbour Freight",
      p_contact_name: "Ngozi Eze",
      p_contact_email: "accounts@harbour.example",
    });
    expect(create.error?.code).toBe("MLAR1");
    expect(create.error?.message).toMatch(OFF_BY_COMPANY);
    const contact = await owner.client.from("client_contacts").insert({
      organisation_id: owner.orgId,
      client_id: clientId,
      name: "Tunde Bello",
      email: "tunde@harbour.example",
      role: "ops",
    } as never);
    expect(contact.error?.code).toBe("MLAR1");
    const site = await owner.client
      .from("sites")
      .insert({ organisation_id: owner.orgId, client_id: clientId, name: "New warehouse" });
    expect(site.error?.code).toBe("MLAR1");
    const cost = await db
      .query(
        `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date, schedule,
           start_month, tag_kind, client_id, description, created_by)
         values ($1, gen_random_uuid(), 100, current_date, 'one_off', date_trunc('month', current_date),
           'client', $2, 'Uniforms', $3)`,
        [owner.orgId, clientId, owner.id],
      )
      .catch((e: { code?: string }) => e);
    expect((cost as { code?: string }).code).toBe("MLAR1");
  });

  it("refuses new rows to the secret key too", async () => {
    const client = await admin
      .from("clients")
      .insert({ organisation_id: owner.orgId, name: "Backdoor Ltd" } as never);
    expect(client.error?.code).toBe("MLAR1");
    const restart = await admin
      .from("contracts")
      .update({ status: "active" } as never)
      .eq("organisation_id", owner.orgId);
    // An ended contract never starts again, part or no part (its own guard, MLCO1).
    expect(restart.error?.code).toBe("MLCO1");
  });

  it("leaves the company out of the invoice reminders", async () => {
    const candidates = await admin.rpc("reminder_candidates", {
      p_organisation_id: owner.orgId,
    });
    expect(candidates.error).toBeNull();
    expect(candidates.data ?? []).toEqual([]);
    const theirs = await admin.rpc("reminder_candidates", { p_organisation_id: other.orgId });
    expect(theirs.error).toBeNull();
  });

  it("offers only offices to roster, and keeps them working: post, rota, clock-in, timesheet", async () => {
    const fenced = await ops.client
      .from("sites")
      .update({ centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`, radius_m: 100 } as never)
      .eq("id", headOffice)
      .select("id");
    expect(fenced.error).toBeNull();
    expect(fenced.data).toHaveLength(1);
    const branch = await owner.client
      .from("sites")
      .insert({ organisation_id: owner.orgId, kind: "office", name: "Yaba branch" })
      .select("id")
      .single();
    expect(branch.error).toBeNull();

    const post = await ops.client.rpc("add_office_post", {
      p_organisation_id: owner.orgId,
      p_site_id: headOffice,
      p_name: "Kitchen",
      p_from: TODAY,
      p_days: [1, 2, 3, 4, 5, 6, 7],
      p_start: "08:00",
      p_end: "17:00",
      p_count: 2,
    });
    expect(post.error).toBeNull();
    const postId = (post.data as { post_id: string }).post_id;
    const sites = await owner.client.rpc("roster_manageable_sites", {
      p_organisation_id: owner.orgId,
    });
    expect(sites.error).toBeNull();
    expect(sites.data!.map((s) => s.kind)).toEqual(["office"]);
    expect(sites.data!.map((s) => s.site_id)).not.toContain(clientSite);

    const worker = await admin
      .from("workers")
      .insert({
        organisation_id: owner.orgId,
        staff_id: "CS-0001",
        first_name: "Kemi",
        last_name: "Bello",
        employment_type: "permanent",
        start_date: "2025-01-06",
      })
      .select("id")
      .single();
    expect(worker.error).toBeNull();
    const workerId = worker.data!.id;
    // Mapped to the branch by the same call the People list makes.
    const mapped = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
      p_site_id: headOffice,
    });
    expect(mapped.error).toBeNull();
    const toClient = await hr.client.rpc("save_worker_mapping", {
      p_organisation_id: owner.orgId,
      p_worker_id: workerId,
      p_site_id: clientSite,
    });
    expect(toClient.error?.code).toBe("MLAS4");
    expect(toClient.error?.message).toMatch(/choose one of your own branches or offices/);

    const tomorrow = addDays(TODAY, 1);
    const assigned = await ops.client.rpc("assign_worker_to_shift", {
      p_organisation_id: owner.orgId,
      p_post_id: postId,
      p_shift_date: tomorrow,
      p_worker_id: workerId,
    });
    expect(assigned.error).toBeNull();

    // Clock in and out at the branch, then approve the day.
    const invite = await hr.client.rpc("create_worker_invites", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [workerId],
      p_sent_via: "print",
    });
    expect(invite.error).toBeNull();
    const email = `w-${workerId}@workers.metalira.invalid`;
    const login = await admin.auth.admin.createUser({
      email,
      email_confirm: true,
      app_metadata: { login: "worker" },
    });
    expect(
      (
        await admin.rpc("accept_worker_invite", {
          p_token: invite.data![0]!.token,
          p_auth_user_id: login.data.user!.id,
          p_pin_hash: PIN_HASH,
        })
      ).error,
    ).toBeNull();
    const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
    const phone = anonClient();
    const verified = await phone.auth.verifyOtp({
      type: "email",
      token_hash: link.data.properties!.hashed_token,
    });
    expect(verified.error).toBeNull();
    const consent = await phone.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: "location",
      p_notice_version: "1.0",
    });
    expect(consent.error).toBeNull();
    const now = Date.now();
    const punch = (kind: "in" | "out", agoMs: number) =>
      phone.rpc("record_punch", {
        p_expected_organisation_id: owner.orgId,
        p_expected_worker_id: workerId,
        p_client_event_id: randomUUID(),
        p_kind: kind,
        p_device_time: new Date(now - agoMs).toISOString(),
        p_sent_device_time: new Date(now).toISOString(),
        p_elapsed_ms: agoMs,
        p_site_id: headOffice,
        p_latitude: CENTRE.lat,
        p_longitude: CENTRE.lng,
        p_accuracy_m: 10,
        p_outside_reason: null as unknown as string,
        p_outside_note: null as unknown as string,
        p_has_selfie: false,
      });
    const clockIn = await punch("in", HOUR);
    expect(clockIn.error).toBeNull();
    expect((await punch("out", 0)).error).toBeNull();
    const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
      p_organisation_id: owner.orgId,
      p_from: addDays(TODAY, -1),
      p_to: TODAY,
    });
    expect(refreshed.error).toBeNull();
    const { rows: lines } = await db.query<{ id: string }>(
      "select id::text from public.timesheet_lines where organisation_id = $1 and worker_id = $2",
      [owner.orgId, workerId],
    );
    expect(lines.length).toBeGreaterThan(0);
    const approved = await owner.client.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: lines[0]!.id,
      p_reason: "Checked with the kitchen",
    });
    expect(approved.error).toBeNull();
  });

  it("runs payroll through, then matches the salary from a statement under Payroll", async () => {
    const run = await seedSubmittedRun(admin, owner, { count: 1 });
    await approveRun(admin, owner.orgId, run.runId, finance);
    const { batchId } = await releaseThroughBankFile(admin, owner, run.runId, finance);
    expect(batchId).toBeTruthy();
    const { data: slip } = await admin
      .from("payslips")
      .select("net_kobo")
      .eq("run_id", run.runId)
      .single();
    const { rows: account } = await db.query<{ id: string }>(
      "select id::text from public.organisation_bank_accounts where organisation_id = $1 and status = 'active'",
      [owner.orgId],
    );
    const imported = await recordImport(
      admin,
      owner.orgId,
      account[0]!.id,
      finance.id,
      statementCsv([
        { narration: "BULK TRF SALARY OCT 2026", debitKobo: BigInt(slip!.net_kobo) },
        { narration: "TRF/COASTLINE/INV-0412", creditKobo: 5_000_000n },
      ]),
    );
    expect(imported.error).toBeNull();
    const matched = await admin.rpc("auto_match_payout_debits", {
      p_organisation_id: owner.orgId,
      p_import_id: imported.importId,
    });
    expect(matched.error).toBeNull();
    expect(matched.data).toMatchObject({ matched: 1 });
    const seen = await finance.client
      .from("bank_statement_lines")
      .select("id")
      .eq("import_id", imported.importId);
    expect(seen.error).toBeNull();
    expect(seen.data).toHaveLength(2);
    // A credit can't be recorded as a client's payment while the part is off.
    const { rows: payments } = await db.query(
      `select 1 from public.payments p join public.bank_statement_lines l on l.id = p.statement_line_id
       where l.import_id = $1`,
      [imported.importId],
    );
    expect(payments).toEqual([]);

    // Payroll off as well: the statements go with it.
    await raw("update public.organisations set payroll_enabled = false where id = $1", [
      owner.orgId,
    ]);
    const gone = await finance.client.from("bank_statement_lines").select("id");
    expect(gone.data).toEqual([]);
    await raw("update public.organisations set payroll_enabled = true where id = $1", [
      owner.orgId,
    ]);
  });

  it("keeps a client project's contract and site when it is edited while they can't be seen", async () => {
    const { rows: c } = await db.query<{ id: string }>(
      "select id::text from public.contracts where organisation_id = $1 and client_id = $2",
      [owner.orgId, clientId],
    );
    const project = randomUUID();
    await db.query("begin");
    try {
      // Made before the part went off: the new-row guard is always on, so it steps aside here.
      await db.query("alter table public.projects disable trigger projects_section_new_client");
      await db.query(
        `insert into public.projects (id, organisation_id, name, project_type, kind, client_id, contract_id, site_id)
         values ($1, $2, 'Gate house', 'client', 'physical', $3, $4, $5)`,
        [project, owner.orgId, clientId, c[0]!.id, clientSite],
      );
      await db.query(
        "alter table public.projects enable always trigger projects_section_new_client",
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    const saved = await owner.client.rpc("save_project", {
      p_organisation_id: owner.orgId,
      p_project_id: project,
      p_name: "Gate house, phase 2",
    });
    expect(saved.error).toBeNull();
    const { rows } = await db.query(
      "select name, contract_id::text, site_id::text from public.projects where id = $1",
      [project],
    );
    expect(rows).toEqual([
      { name: "Gate house, phase 2", contract_id: c[0]!.id, site_id: clientSite },
    ]);
  });

  it("shows everything again when switched back on", async () => {
    const on = await setSections(owner.client, owner.orgId, true, true);
    expect(on.error).toBeNull();
    expect(await stored(owner.orgId, tables)).toEqual(before);
    const seen = await readable(owner.id, owner.orgId, [
      "clients",
      "client_contacts",
      "contracts",
      "rate_cards",
      "invoices",
      "invoice_lines",
    ]);
    for (const [t, n] of Object.entries(seen)) expect(n, t).toBe(before[t]);
  });

  it("stays off when Metalira support locked it (MLMO5)", async () => {
    await raw(
      "update public.organisations set billing_enabled = false, modules_locked = array['billing'] where id = $1",
      [owner.orgId],
    );
    const on = await setSections(owner.client, owner.orgId, true, true);
    expect(on.error?.code).toBe("MLMO5");
    expect(on.error?.message).toBe(
      "Metalira support turned Clients and billing off for your company. Contact Metalira support to turn it back on.",
    );
    // Its refusals name support, not the company.
    const create = await owner.client.rpc("create_client", {
      p_organisation_id: owner.orgId,
      p_name: "Harbour Freight",
      p_contact_name: "Ngozi Eze",
      p_contact_email: "accounts@harbour.example",
    });
    expect(create.error?.code).toBe("MLAR1");
    expect(create.error?.message).toMatch(/Metalira support/);
    expect(create.error?.message).not.toMatch(OFF_BY_COMPANY);
    // The other part can still be changed beside the lock.
    const projects = await setSections(owner.client, owner.orgId, false, false);
    expect(projects.error).toBeNull();
    await raw(
      "update public.organisations set billing_enabled = true, projects_enabled = true, modules_locked = '{}' where id = $1",
      [owner.orgId],
    );
  });
});

describe("Projects", () => {
  let owner: TenantUser;
  let projectId: string;

  beforeAll(async () => {
    owner = await createTenantUser("cs-projects", "Projects Sections Org");
    await useAdvancedProjectTools(owner.orgId);
    const made = await admin
      .from("projects")
      .insert({ organisation_id: owner.orgId, name: "Fit-out", project_type: "internal" } as never)
      .select("id")
      .single();
    expect(made.error).toBeNull();
    projectId = made.data!.id;
  });

  it("switches off with no condition, hides projects and refuses their changes", async () => {
    const tables = await tablesOf("projects");
    const before = await stored(owner.orgId, tables);
    expect((await readable(owner.id, owner.orgId, ["projects"])).projects).toBe(1);
    const off = await setSections(owner.client, owner.orgId, true, false);
    expect(off.error).toBeNull();
    const seen = await readable(owner.id, owner.orgId, tables);
    expect(Object.entries(seen).filter(([, n]) => n > 0)).toEqual([]);
    expect(await stored(owner.orgId, tables)).toEqual(before);

    const insert = await admin.from("projects").insert({
      organisation_id: owner.orgId,
      name: "Backdoor",
      project_type: "internal",
    } as never);
    expect(insert.error?.code).toBe("MLAR1");
    expect(insert.error?.message).toMatch(OFF_BY_COMPANY);
    const tasks = await owner.client.rpc("my_project_tasks", { p_organisation_id: owner.orgId });
    expect(tasks.data ?? []).toEqual([]);
    const cost = await db
      .query(
        `insert into public.cost_entries (organisation_id, category_id, amount_kobo, entry_date, schedule,
           start_month, tag_kind, description, created_by, project_id)
         values ($1, gen_random_uuid(), 100, current_date, 'one_off', date_trunc('month', current_date),
           'overhead', 'Paint', $2, $3)`,
        [owner.orgId, owner.id, projectId],
      )
      .catch((e: { code?: string }) => e);
    expect((cost as { code?: string }).code).toBe("MLAR1");

    const on = await setSections(owner.client, owner.orgId, true, true);
    expect(on.error).toBeNull();
    expect((await readable(owner.id, owner.orgId, ["projects"])).projects).toBe(1);
  });
});
