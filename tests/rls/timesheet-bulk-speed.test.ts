/**
 * Approving, adjusting and reopening many days (docs/PHASE_4.md "Bulk decisions in one check",
 * migration 20270110130000): the person is asked about once, and what is written doesn't change.
 * - For every role and every kind of day, the functions as they were and as they are give the same answer
 *   and the same rows: decisions, corrections, Work Units, days and the activity log.
 * - A role, a line manager or a session that ends in the middle of a call ends it for the days left, and
 *   two people approving the same days at once decide each day once, as before.
 * - The two bodies copied from the single correction and the single reopen are those bodies, less the
 *   questions about the person. Change the two together.
 */
import { createHash, randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const file = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name), "utf8");
const BEFORE = file("timesheet-bulk-before.sql");
const GUARDS_BEFORE = file("timesheet-guards-before.sql");

const DAY = addDays(lagosToday(), -3);
/** In a pay period whose regular run is approved, and in one whose run is in review. */
const PAID_DAY = addDays(DAY, -40);
const REVIEW_DAY = addDays(DAY, -25);
const at = (day: string, time: string) => new Date(`${day}T${time}:00+01:00`);

let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const who: Record<string, TestUser> = {};
const member: Record<string, string> = {};
/** The person and the day of each kind; ":line" is the same day of someone the line manager leads. */
const W: Record<string, string> = {};
const L: Record<string, string> = {};

async function aside(run: () => Promise<void>) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await run();
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/** Signs this connection's transaction in as the person. */
async function signIn(on: pg.Client, user: TestUser) {
  const { data } = await user.client.auth.getSession();
  const claims = JSON.parse(
    Buffer.from(data.session!.access_token.split(".")[1]!, "base64url").toString("utf8"),
  ) as Record<string, unknown>;
  await on.query("select set_config('request.jwt.claims', $1, true)", [
    await liveClaims(on, claims),
  ]);
}

const [CLIENT, CONTRACT, SITE, OFFICE, POST, OFFICE_POST] = Array.from({ length: 6 }, () =>
  randomUUID(),
) as [string, string, string, string, string, string];

const shifts: Record<string, string> = {};
const SOON = Date.now();

/** A person with one rostered day, 07:00 to 19:00 unless given, and the punches asked for. */
async function dayFor(
  name: string,
  set: {
    date?: string;
    from?: Date;
    to?: Date;
    in?: boolean;
    out?: boolean;
    office?: boolean;
    lateSync?: boolean;
    manager?: string;
  } = {},
) {
  const date = set.date ?? DAY;
  const from = set.from ?? at(date, "07:00");
  const to = set.to ?? at(date, "19:00");
  const [worker, assignment] = [randomUUID(), randomUUID()];
  const [site, post] = set.office ? [OFFICE, OFFICE_POST] : [SITE, POST];
  await db.query(
    `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, line_manager_membership_id)
     values ($1, $2, $3, $4, 'Bulk', 'permanent', '2025-01-06', $5)`,
    [worker, owner.orgId, `TB-${worker.slice(0, 8)}`, name, set.manager ?? null],
  );
  // One shift a post and day, whoever is on it.
  const shift = (shifts[`${post} ${date}`] ??= randomUUID());
  await db.query(
    `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 50) on conflict do nothing`,
    [shift, owner.orgId, post, set.office ? null : CONTRACT, site, date, from, to],
  );
  await db.query(
    `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
     values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
    [assignment, owner.orgId, shift, site, date, worker, from, to],
  );
  for (const [kind, when, on] of [
    ["in", from, set.in ?? true],
    ["out", to, set.out ?? true],
  ] as const) {
    if (!on) continue;
    await db.query(
      `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id,
         shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
         clock_drift_seconds, geofence_result, distance_m, flags, payload_hash)
       values ($1, $2, $3, gen_random_uuid(), gen_random_uuid(), $4, $5, $6, $6, $6, $7, 0, 'inside', 18,
         $8, md5(gen_random_uuid()::text))`,
      [
        owner.orgId,
        worker,
        kind,
        assignment,
        site,
        when,
        "elapsed",
        set.lateSync ? ["delayed"] : [],
      ],
    );
  }
  W[name] = worker;
}

beforeAll(async () => {
  const admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tb-owner", "Bulk Speed Org");
  other = await createTenantUser("tb-other", "Other Bulk Org");
  who.owner = owner;
  who.stranger = other;
  for (const [name, role] of [
    ["superAdmin", "super_admin"],
    ["admin", "admin"],
    ["hr", "hr"],
    ["ops", "ops_manager"],
    ["ops2", "ops_manager"],
    ["linkedOps", "ops_manager"],
    // Linked to an employee record once, and unlinked since.
    ["formerOps", "ops_manager"],
    ["line", "line_manager"],
    ["line2", "line_manager"],
    ["finance", "finance"],
    ["financeLead", "finance"],
    ["hrLead", "hr"],
  ] as const) {
    who[name] = await createTestUser(`tb-${name}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: who[name]!.id,
      role,
    });
    expect(error, name).toBeNull();
  }
  // Operations managers by a custom role: one with People hidden, one with Timesheets hidden.
  for (const [name, areas] of [
    ["customOps", ["timesheets", "roster"]],
    ["hidesTimesheets", ["roster", "people"]],
  ] as const) {
    who[name] = await createTestUser(`tb-${name}`);
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: `Bulk ${name}`,
      p_packs: ["ops_manager"],
      p_areas: [...areas],
    });
    expect(role.error).toBeNull();
    const invite = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: who[name]!.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(invite.error).toBeNull();
    const joined = await who[name]!.client.rpc("accept_membership_invite", {
      p_token: invite.data!,
    });
    expect(joined.error).toBeNull();
  }
  const { rows: members } = await db.query<{ id: string; user_id: string }>(
    "select id, user_id from public.memberships where organisation_id = $1",
    [owner.orgId],
  );
  for (const [name, user] of Object.entries(who)) {
    member[name] = members.find((r) => r.user_id === user.id)?.id ?? "";
  }

  await aside(async () => {
    await db.query(
      "insert into public.clients (id, organisation_id, name) values ($1, $2, 'Harbour Freight')",
      [CLIENT, owner.orgId],
    );
    await db.query(
      `insert into public.sites (id, organisation_id, client_id, name, kind)
       values ($1, $3, $4, 'Apapa Warehouse 3', 'client'), ($2, $3, null, 'Second office', 'office')`,
      [SITE, OFFICE, owner.orgId, CLIENT],
    );
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, 'BULK-1', 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [CONTRACT, owner.orgId, CLIENT],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $3, $4, $5, 'Gate A', 'Guard', 'Day', 'shift', '2025-01-01'),
         ($2, $3, null, $6, 'Front desk', 'Guard', 'Day', 'shift', '2025-01-01')`,
      [POST, OFFICE_POST, owner.orgId, CONTRACT, SITE, OFFICE],
    );
    for (const team of ["", ":line"]) {
      const day = (kind: string, set: Parameters<typeof dayFor>[1] = {}) =>
        dayFor(`${kind}${team}`, { ...set, manager: team ? member.line : undefined });
      await day("clean");
      await day("clean2");
      await day("noClockOut", { out: false });
      await day("noShow", { in: false, out: false });
      await day("needsReview", { lateSync: true });
      await day("office", { office: true });
      await day("disputed");
      await day("minutesSet");
      await day("sameTimes");
      await day("approved");
      await day("tagged");
      await day("rejected");
      await day("paid", { date: PAID_DAY });
      await day("paidApproved", { date: PAID_DAY });
      await day("inRun", { date: REVIEW_DAY });
      await day("running", {
        date: lagosToday(),
        from: new Date(SOON - 3_600_000),
        to: new Date(SOON + 3_600_000),
        out: false,
      });
    }
    await dayFor("financeTeam", { manager: member.financeLead });
    await dayFor("hrTeam", { manager: member.hrLead });
    await dayFor("formerRecord");
    await dayFor("billed");
    await dayFor("ownRecord", { manager: member.line });
  });
  await db.query("select private.timesheet_refresh($1, $2, $3, null)", [
    owner.orgId,
    addDays(PAID_DAY, -1),
    lagosToday(),
  ]);
  const { rows: lines } = await db.query<{ id: string; worker_id: string }>(
    "select id, worker_id from public.timesheet_lines where organisation_id = $1",
    [owner.orgId],
  );
  for (const name of Object.keys(W)) {
    const line = lines.find((r) => r.worker_id === W[name]);
    expect(line, name).toBeDefined();
    L[name] = line!.id;
  }

  await aside(async () => {
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id, requested_by, expires_at)
       values ($1, $2, $3, $4, $5, now() + interval '7 days'),
         ($1, $6, $7, $8, $5, now() + interval '7 days')`,
      [
        owner.orgId,
        W.ownRecord,
        member.linkedOps,
        who.linkedOps!.id,
        owner.id,
        W.formerRecord,
        member.formerOps,
        who.formerOps!.id,
      ],
    );
    await db.query(
      `update public.manager_clock_links set status = 'accepted', accepted_at = now()
       where organisation_id = $1`,
      [owner.orgId],
    );
    await db.query("update public.memberships set worker_id = $2 where id = $1", [
      member.linkedOps,
      W.ownRecord,
    ]);
    await db.query(
      `update public.manager_clock_links
       set status = 'unlinked', closed_at = now(), closed_by = $2, close_reason = 'unlinked'
       where membership_id = $1`,
      [member.formerOps, owner.id],
    );
  });
  for (const team of ["", ":line"]) {
    const correct = async (name: string, args: object) => {
      const { error } = await owner.client.rpc("add_timesheet_correction", {
        p_organisation_id: owner.orgId,
        p_line_id: L[name + team]!,
        p_reason: "Gate book",
        ...args,
      } as never);
      expect(error, name).toBeNull();
    };
    await correct("minutesSet", { p_kind: "set_minutes", p_minutes: 480, p_ot_minutes: 30 });
    for (const [p_kind, time] of [
      ["set_clock_in", "07:10"],
      ["set_clock_out", "19:05"],
    ] as const) {
      await correct("sameTimes", { p_kind, p_corrected_at: at(DAY, time).toISOString() });
    }
    for (const name of ["approved", "tagged", "paidApproved", "inRun"]) {
      const { error } = await owner.client.rpc("approve_timesheet_line", {
        p_organisation_id: owner.orgId,
        p_line_id: L[name + team]!,
      });
      expect(error, name).toBeNull();
    }
    const { error } = await owner.client.rpc("reject_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: L[`rejected${team}`]!,
      p_reason: "Wrong site",
    });
    expect(error).toBeNull();
    await aside(async () => {
      await db.query(
        `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision, reason, actor_id,
           scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes)
         values ($1, $2, $3, 'disputed', 'I stayed longer', gen_random_uuid(), 720, 720, 0, 0, 0)`,
        [owner.orgId, L[`disputed${team}`], W[`disputed${team}`]],
      );
      await db.query("update public.timesheet_lines set status = 'disputed' where id = $1", [
        L[`disputed${team}`],
      ]);
      await db.query(
        "update public.work_units set project_id = gen_random_uuid() where timesheet_line_id = $1",
        [L[`tagged${team}`]],
      );
    });
  }
  // An approved day on a posted invoice.
  const billed = await owner.client.rpc("approve_timesheet_line", {
    p_organisation_id: owner.orgId,
    p_line_id: L.billed!,
  });
  expect(billed.error).toBeNull();
  await aside(async () => {
    await db.query("select set_config('metalira.invoice_write', 'on', true)");
    const [invoice, line] = [randomUUID(), randomUUID()];
    await db.query(
      `insert into public.invoices (id, organisation_id, client_id, contract_id, period_from, period_to,
         priced_on, vat_treatment, vat_rate_bps, client_deducts_wht, client_withholds_vat, subtotal_kobo,
         vatable_kobo, vat_kobo, total_kobo, expected_wht_kobo, expected_vat_withheld_kobo, inputs_sha256,
         created_by, lifecycle)
       values ($1, $2, $3, $4, $5, $5, $5, 'not_registered', 0, 'not_deducted', false, 0, 0, 0, 0, 0, 0,
         repeat('a', 64), $6, 'draft')`,
      [invoice, owner.orgId, CLIENT, CONTRACT, DAY, owner.id],
    );
    await db.query(
      `insert into public.invoice_lines (id, organisation_id, invoice_id, position, kind, description,
         source_summary, unit, quantity, unit_rate_kobo, amount_kobo, vatable, service_type, wht_rate_bps,
         expected_wht_kobo, manual_quantity, manual_reason)
       values ($1, $2, $3, 1, 'manual', 'Guarding', 'One shift', 'manual', '1', 0, 0, false, 'services', 0,
         0, 1, 'Test line')`,
      [line, owner.orgId, invoice],
    );
    await db.query(
      `insert into public.invoice_line_sources (organisation_id, invoice_id, line_id, contract_id, kind,
         work_unit_id, part, minutes, stands)
       select $1, $2, $3, $4, 'work_unit', u.id, 'normal', 720, true
       from public.work_units u where u.timesheet_line_id = $5 and u.status = 'approved'`,
      [owner.orgId, invoice, line, CONTRACT, L.billed],
    );
    await db.query(
      `update public.invoices
       set lifecycle = 'posted', number = 'INV-9301', number_value = 9301, issue_date = $2::date,
         due_date = $2::date + 30, terms_days = 30, organisation_bank_account_id = gen_random_uuid(),
         posted_by = $3, posted_at = now(), supplier_legal_name = 'Supplier Ltd',
         client_legal_name = 'Client Ltd', supplier_tin = '12345678-0001'
       where id = $1`,
      [invoice, DAY, owner.id],
    );
  });
  const rules = await db.query<{ id: string }>(
    "select private.ensure_tax_rule_set_core($1)::text as id",
    [owner.orgId],
  );
  await db.query("begin");
  try {
    const triggers = await db.query<{ name: string; how: string }>(
      `select tgname as name, tgenabled as how from pg_trigger
       where tgrelid = 'public.payroll_runs'::regclass and not tgisinternal and tgenabled <> 'D'`,
    );
    await db.query("alter table public.payroll_runs disable trigger user");
    for (const [status, day] of [
      ["approved", PAID_DAY],
      ["review", REVIEW_DAY],
    ] as const) {
      const done = status === "approved";
      await db.query(
        `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end,
           pay_date, rule_set_id, prepared_by, inputs_sha256, calculated_at, calculated_by, submitted_at,
           submitted_by, approved_at, approved_by)
         values ($1, 'regular', $2, $3, $4, $4, $5, $6, repeat('a', 64), now(), $6, now(), $6, $7, $8)`,
        [
          owner.orgId,
          status,
          addDays(day, -3),
          addDays(day, 3),
          rules.rows[0]!.id,
          who.hr!.id,
          done ? new Date() : null,
          done ? owner.id : null,
        ],
      );
    }
    for (const { name, how } of triggers.rows) {
      await db.query(
        `alter table public.payroll_runs enable ${how === "A" ? "always " : ""}trigger ${name}`,
      );
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}, 120_000);

afterAll(async () => {
  await db?.end();
});

type Fn = "approve_clean" | "bulk_adjust" | "bulk_reopen";
type Args = Record<string, unknown>;

/** One call of a bulk function, as it is or as it was. */
function call(fn: Fn, was: boolean, ids: string[], set: Args = {}) {
  const args = { p_organisation_id: owner.orgId, p_line_ids: ids, p_dry_run: false, ...set };
  const named = Object.keys(args).map((k, i) => `${k} => $${i + 1}`);
  return {
    text: `select private.${fn}_timesheet_lines${was ? "_before" : ""}(${named.join(", ")}) as r`,
    values: Object.values(args),
  };
}

const TIMES: Args = {
  p_mode: "times",
  p_clock_in: "07:10",
  p_clock_out: "19:05",
  p_minutes: null,
  p_ot_minutes: null,
  p_reason: "Gate book",
  p_approve: true,
  p_run_id: null,
};
const MINUTES: Args = {
  ...TIMES,
  p_mode: "minutes",
  p_clock_in: null,
  p_clock_out: null,
  p_minutes: 480,
  p_ot_minutes: 30,
};
const REOPEN: Args = { p_reason: "Wrong site", p_run_id: null };

/** What a preview made just before would send with a reopen; `stale` as if each day changed since. */
async function pins(stale = false) {
  const { rows } = await db.query<{ line_id: string; id: string }>(
    `select distinct on (line_id) line_id, id from public.timesheet_decisions
     where organisation_id = $1 order by line_id, seq desc`,
    [owner.orgId],
  );
  return JSON.stringify(
    Object.fromEntries(rows.map((r) => [r.line_id, stale ? randomUUID() : r.id])),
  );
}

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
/** Set by the clock or a sequence, so never the same twice. */
const MOVING = new Set(["seq", "at", "created_at"]);

function still(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(still);
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([k]) => !MOVING.has(k))
      .map(([k, v]) => [k, still(v)]),
  );
}

type Row = Record<string, unknown> & { id: string };
type Written = Record<"decisions" | "corrections" | "units" | "days" | "sheets" | "log", Row[]>;

/** Every row of the company that a decision, a correction or a reopen can write. */
async function written(): Promise<Written> {
  const read = async (table: string, order = "id") =>
    (
      await db.query<{ r: Row }>(
        `select to_jsonb(t) as r from public.${table} t where organisation_id = $1 order by ${order}`,
        [owner.orgId],
      )
    ).rows.map((x) => x.r);
  return {
    decisions: await read("timesheet_decisions", "seq"),
    corrections: await read("timesheet_corrections", "seq"),
    units: await read("work_units"),
    days: await read("timesheet_lines"),
    sheets: await read("timesheets"),
    log: await read("audit_log"),
  };
}

/** What was written since `base`, each new row's id replaced by what the row is. */
function changes(base: Written, now: Written, answer: unknown) {
  const names = new Map<string, string>();
  const count: Record<string, number> = {};
  const fresh = (k: keyof Written) => {
    const had = new Map(base[k].map((r) => [r.id, JSON.stringify(r)]));
    return now[k].filter((r) => had.get(r.id) !== JSON.stringify(r));
  };
  const rows = {
    decisions: fresh("decisions"),
    corrections: fresh("corrections"),
    units: fresh("units"),
    days: fresh("days"),
    sheets: fresh("sheets"),
    log: fresh("log").map((r) => ({ ...r, id: null })),
  };
  for (const k of ["decisions", "corrections"] as const) {
    for (const r of rows[k]) {
      const key = `${k} of ${String(r.line_id)}`;
      count[key] = (count[key] ?? 0) + 1;
      names.set(r.id, `${key} no. ${count[key]}`);
    }
  }
  const had = new Set(base.units.map((r) => r.id));
  for (const r of rows.units) {
    if (!had.has(r.id)) names.set(r.id, `unit of ${String(r.timesheet_line_id)}`);
  }
  const text = (v: unknown) => JSON.stringify(still(v)).replace(UUID, (id) => names.get(id) ?? id);
  const all = (list: unknown[]) => list.map(text).sort();
  return {
    // A dry run names Work Units that it takes back.
    answer: text(answer).replace(/("work_unit_id":")[0-9a-f-]{36}/g, "$1not kept"),
    decisions: all(rows.decisions),
    corrections: all(rows.corrections),
    units: all(rows.units),
    days: all(rows.days),
    sheets: all(rows.sheets),
    log: all(rows.log),
  };
}

/** Runs both versions of a call from the same point, as the person, and keeps neither. */
async function both(user: TestUser, fn: Fn, ids: string[], set: Args, first?: string) {
  await db.query("begin");
  try {
    await db.query(BEFORE);
    await signIn(db, user);
    if (first) await db.query(first);
    const base = await written();
    const out = [];
    for (const was of [true, false]) {
      await db.query("savepoint start");
      if (was) await db.query(GUARDS_BEFORE);
      await db.query("set local role authenticated");
      await db.query("savepoint asked");
      let answer: unknown;
      try {
        answer = (await db.query<{ r: unknown }>(call(fn, was, ids, set))).rows[0]!.r;
      } catch (error) {
        const { code, message } = error as { code?: string; message: string };
        answer = { code, message };
        await db.query("rollback to savepoint asked");
      }
      await db.query("reset role");
      out.push(changes(base, await written(), answer));
      await db.query("rollback to savepoint start");
    }
    return { was: out[0]!, now: out[1]! };
  } finally {
    await db.query("rollback");
  }
}

describe("the same answer and the same rows as before", () => {
  it("for every role, every kind of day, dry and for real", async () => {
    const ids = [...Object.values(L), randomUUID()];
    const codes: Record<Fn, Set<string>> = {
      approve_clean: new Set(),
      bulk_adjust: new Set(),
      bulk_reopen: new Set(),
    };
    const wrote: Record<string, number> = {};
    const calls: [Fn, Args][] = [
      ["approve_clean", {}],
      ["approve_clean", { p_strict: true, p_run_id: randomUUID() }],
      ["bulk_adjust", TIMES],
      ["bulk_adjust", { ...TIMES, p_approve: false }],
      ["bulk_adjust", MINUTES],
      ["bulk_reopen", { ...REOPEN, p_pins: await pins() }],
      ["bulk_reopen", { ...REOPEN, p_pins: await pins(true) }],
    ];
    for (const [name, user] of Object.entries(who)) {
      for (const [fn, set] of calls) {
        // The dry run is the same code, taken back: two people show it.
        for (const p_dry_run of user === owner || name === "line" ? [true, false] : [false]) {
          const { was, now } = await both(user, fn, ids, { ...set, p_dry_run });
          expect(now, `${name} ${fn}`).toEqual(was);
          for (const [, code] of now.answer.matchAll(/"(?:approve_)?code":"(\w+)"/g)) {
            codes[fn].add(code!);
          }
          if (p_dry_run) expect(now.decisions).toEqual([]);
          else wrote[name] = (wrote[name] ?? 0) + now.decisions.length;
        }
      }
    }
    // The comparison met these reasons, and only the people who may decide decided anything.
    for (const [fn, met] of [
      [
        "approve_clean",
        "changed decided disputed flagged needs_review not_found own posted running",
      ],
      ["bulk_adjust", "decided minutes_set not_found own posted running unchanged"],
      ["bulk_reopen", "billed changed in_run not_decided not_found own posted"],
    ] as const) {
      expect([...codes[fn]], fn).toEqual(expect.arrayContaining(met.split(" ")));
    }
    expect(
      Object.keys(wrote)
        .filter((name) => wrote[name]! > 0)
        .sort(),
    ).toEqual(
      "admin customOps financeLead formerOps hidesTimesheets hrLead line linkedOps ops ops2 owner superAdmin"
        .split(" ")
        .sort(),
    );
  }, 300_000);

  it("with the session ended everywhere, and with the company's Shifts off", async () => {
    const calls: [Fn, Args][] = [
      ["approve_clean", {}],
      ["bulk_adjust", TIMES],
      ["bulk_reopen", { ...REOPEN, p_pins: await pins() }],
    ];
    for (const user of [owner, who.line!]) {
      for (const first of [
        `delete from auth.sessions where user_id = '${user.id}'`,
        `update public.organisations set shifts_enabled = false where id = '${owner.orgId}'`,
      ]) {
        for (const [fn, set] of calls) {
          const { was, now } = await both(user, fn, Object.values(L), set, first);
          expect(now, `${fn} ${first}`).toEqual(was);
          if (first.startsWith("delete")) expect(now.answer).toContain('"code":"42501"');
        }
      }
    }
  }, 60_000);
});

describe("who acted", () => {
  it("is the same whether the session counts, was ended, or there is none", async () => {
    const actors: Record<string, string[]> = {};
    for (const how of ["live", "ended", "nobody"]) {
      for (const was of [true, false]) {
        await db.query("begin");
        try {
          if (was) await db.query(GUARDS_BEFORE);
          if (how !== "nobody") await signIn(db, who.ops!);
          if (how === "ended") {
            await db.query("delete from auth.sessions where user_id = $1", [who.ops!.id]);
          }
          const { rows } = await db.query<{ uid: string | null }>(
            "select private.session_uid() as uid",
          );
          expect(rows[0]!.uid, how).toBe(how === "live" ? who.ops!.id : null);
          const decision = await db.query<{ actor_id: string }>(
            `insert into public.timesheet_decisions (organisation_id, line_id, worker_id, decision, actor_id,
               scheduled_minutes, worked_minutes, late_minutes, early_minutes, ot_minutes)
             values ($1, $2, $3, 'approved', $4, 720, 720, 0, 0, 0) returning actor_id`,
            [owner.orgId, L.clean, W.clean, who.hr!.id],
          );
          const correction = await db.query<{ actor_id: string }>(
            `insert into public.timesheet_corrections (organisation_id, line_id, worker_id, kind, minutes, ot_minutes, reason, actor_id)
             values ($1, $2, $3, 'set_minutes', 480, 0, 'Gate book', $4) returning actor_id`,
            [owner.orgId, L.clean, W.clean, who.hr!.id],
          );
          (actors[how] ??= []).push(decision.rows[0]!.actor_id, correction.rows[0]!.actor_id);
        } finally {
          await db.query("rollback");
        }
      }
    }
    expect(actors).toEqual({
      live: Array(4).fill(who.ops!.id),
      ended: Array(4).fill(who.ops!.id),
      nobody: Array(4).fill(who.hr!.id),
    });
  });
});

describe("something changes while a call is running", () => {
  const TEAM = ["clean:line", "clean2:line", "office:line"];
  const DECIDED = ["approved:line", "rejected:line", "tagged:line"];

  /**
   * Starts a call for three days while another connection holds one of them, makes the change, lets go,
   * and gives back each day's outcome. Nothing the call did is kept.
   */
  async function midway(
    fn: Fn,
    was: boolean,
    user: TestUser,
    names: string[],
    set: Args,
    held: number,
    change: () => Promise<unknown>,
  ) {
    const [runner, holder] = [await pgClient(), await pgClient()];
    try {
      const { rows: order } = await db.query<{ id: string }>(
        `select l.id from public.timesheet_lines l join public.workers w on w.id = l.worker_id
         where l.id = any ($1)
         order by l.work_date, btrim(concat_ws(' ', w.first_name, w.last_name)), l.id`,
        [names.map((n) => L[n])],
      );
      await holder.query("begin");
      await holder.query("select 1 from public.timesheet_lines where id = $1 for update", [
        order[held]!.id,
      ]);
      await runner.query("begin");
      await runner.query(BEFORE);
      if (was) await runner.query(GUARDS_BEFORE);
      await signIn(runner, user);
      const { rows: pid } = await runner.query<{ pid: number }>("select pg_backend_pid() as pid");
      await runner.query("set local role authenticated");
      type Out = Record<string, { line_id: string; code?: string }[] | undefined>;
      const ids = order.map((o) => o.id);
      const running = runner.query<{ r: Out }>(call(fn, was, ids, set)).then(
        ({ rows }) => ({ r: rows[0]!.r, error: null }),
        (error: { code?: string }) => ({ r: null, error: error.code }),
      );
      const waiting = async () =>
        (await db.query("select 1 from pg_locks where pid = $1 and not granted", [pid[0]!.pid]))
          .rowCount;
      await expect.poll(waiting, { timeout: 10_000 }).toBeGreaterThan(0);
      await change();
      await holder.query("commit");
      const { r, error } = await running;
      if (r === null) return error;
      const done = [...(r.approved ?? []), ...(r.done ?? [])].map((d) => d.line_id);
      const not = [...(r.refused ?? []), ...(r.skipped ?? [])];
      return ids.map((id) =>
        done.includes(id) ? "done" : not.find((n) => n.line_id === id)!.code,
      );
    } finally {
      await holder.query("rollback");
      await runner.query("rollback");
      await holder.end();
      await runner.end();
    }
  }

  const role = (kind: string) =>
    aside(async () => {
      await db.query(
        `update public.memberships set role = $2::public.membership_role,
           packs = array[$2]::public.membership_role[] where id = $1`,
        [member.ops2, kind],
      );
    });
  const lead = (from: string, to: string) =>
    aside(async () => {
      await db.query(
        `update public.workers set line_manager_membership_id = $2
         where line_manager_membership_id = $1`,
        [member[from], member[to]],
      );
    });
  const areas = (list: string[]) =>
    aside(async () => {
      await db.query(
        `update public.custom_roles set areas = $2 where id =
           (select custom_role_id from public.memberships where id = $1)`,
        [member.customOps, list],
      );
    });
  const ended: object[] = [];

  // A change of role takes the company's row, which the first day decided holds until the call ends: it
  // lands before the first day or waits for the last. The others can land between two days.
  for (const { what, held, user, change, back, clean } of [
    {
      what: "a role is taken away",
      held: 0,
      user: () => who.ops2!,
      change: () => role("finance"),
      back: () => role("ops_manager"),
      clean: ["not_yours", "not_yours", "not_yours"],
    },
    {
      what: "the team is given to someone else",
      held: 1,
      user: () => who.line!,
      change: () => lead("line", "line2"),
      back: () => lead("line2", "line"),
      clean: ["done", "not_yours", "not_found"],
    },
    {
      what: "Timesheets is hidden from the role",
      held: 0,
      user: () => who.customOps!,
      change: () => areas(["roster"]),
      back: () => areas(["timesheets", "roster"]),
      // "Approve N clean" has never asked about the area; bulk adjust stops the whole call.
      clean: ["done", "done", "done"],
    },
    {
      what: "the session is ended everywhere",
      held: 1,
      user: () => who.ops!,
      change: async () => {
        const { rows } = await db.query<{ s: object }>(
          "delete from auth.sessions s where user_id = $1 returning to_jsonb(s) as s",
          [who.ops!.id],
        );
        ended.push(...rows.map((r) => r.s));
      },
      back: async () => {
        for (const s of ended.splice(0)) {
          await db.query(
            "insert into auth.sessions select (jsonb_populate_record(null::auth.sessions, $1)).*",
            [s],
          );
        }
      },
      // The log row at the end asks who the person is, so the whole call is refused.
      clean: "42501",
    },
  ]) {
    it(`${what}: the days left get the same answer as before`, async () => {
      for (const [fn, names, set] of [
        ["approve_clean", TEAM, {}],
        ["bulk_adjust", TEAM, TIMES],
        ["bulk_adjust", TEAM, { ...MINUTES, p_approve: false }],
        ["bulk_reopen", DECIDED, { ...REOPEN, p_pins: await pins() }],
      ] as [Fn, string[], Args][]) {
        // Nobody reopens days as a line manager: the call is refused before it starts.
        if (fn === "bulk_reopen" && user() === who.line) continue;
        const out = [];
        for (const was of [true, false]) {
          try {
            out.push(await midway(fn, was, user(), names, set, held, change));
          } finally {
            await back();
          }
        }
        expect(out[1], fn).toEqual(out[0]);
        if (fn === "approve_clean") expect(out[1]).toEqual(clean);
      }
    }, 60_000);
  }

  it("two people approving the same days at once decide each day once", async () => {
    const [first, second] = [await pgClient(), await pgClient()];
    try {
      const ids = TEAM.map((n) => L[n]!);
      for (const [on, user] of [
        [first, who.ops!],
        [second, owner],
      ] as const) {
        await on.query("begin");
        await signIn(on, user);
        await on.query("set local role authenticated");
      }
      type R = { approved: unknown[]; refused: { code: string }[] };
      const one = await first.query<{ r: R }>(call("approve_clean", false, ids));
      expect(one.rows[0]!.r.approved).toHaveLength(3);
      const waiting = second.query<{ r: R }>(call("approve_clean", false, ids));
      await first.query("commit");
      const two = (await waiting).rows[0]!.r;
      await second.query("commit");
      expect(two.approved).toEqual([]);
      expect(two.refused.map((r) => r.code)).toEqual(["decided", "decided", "decided"]);
      const { rows } = await db.query<{ decisions: number; units: number }>(
        `select
           (select count(*)::int from public.timesheet_decisions where line_id = any ($1)) as decisions,
           (select count(*)::int from public.work_units where timesheet_line_id = any ($1)) as units`,
        [ids],
      );
      // An office day makes no Work Unit.
      expect(rows[0]).toEqual({ decisions: 3, units: 2 });
    } finally {
      await first.end();
      await second.end();
    }
  }, 30_000);
});

describe("the functions themselves", () => {
  const def = async (fn: string) =>
    (await db.query<{ d: string }>("select pg_get_functiondef($1::regprocedure) as d", [fn]))
      .rows[0]!.d;

  /** The single function, its last argument, and exactly what its copy leaves out. */
  const COPIES = [
    {
      single: "private.timesheet_correction_apply",
      args: "uuid, uuid, text, timestamptz, integer, integer, uuid, text, boolean",
      last: "p_check_pair boolean",
      left: [
        `  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager', 'line_manager'])
    and not private.is_line_manager_in(p_organisation_id) then
    raise exception 'Your role can''t correct timesheets.' using errcode = '42501';
  end if;
  -- Security review L3 (5 Dec 2026): a role hiding Timesheets corrects nothing (MLAR1).
  perform private.assert_area_visible(p_organisation_id, 'timesheets');
`,
        `  if v_line.worker_id in (select private.my_identity_worker_ids()) then
    raise exception 'You can''t correct your own timesheet.' using errcode = 'MLTS1';
  end if;
  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager'])
    and v_line.worker_id not in (select private.my_reportee_ids()) then
    raise exception 'You can correct only the timesheets of people who report to you.'
      using errcode = '42501';
  end if;
`,
      ],
    },
    {
      single: "private.timesheet_reopen_apply",
      args: "uuid, uuid, text, boolean",
      last: "p_rebuild boolean",
      left: [
        `  if not private.has_role(p_organisation_id, array['owner', 'admin', 'ops_manager']) then
    raise exception 'Your role can''t reopen timesheets.' using errcode = '42501';
  end if;
`,
        `  perform private.timesheet_assert_decider(p_organisation_id, v_line.worker_id);
`,
      ],
    },
  ];

  it("the copies are the single functions, less the questions about the person", async () => {
    for (const { single, args, last, left } of COPIES) {
      let expected = await def(`${single}(${args})`);
      for (const [from, to] of [
        [`FUNCTION ${single}(`, `FUNCTION ${single}_checked(`],
        [`${last})`, `${last}, p_uid uuid)`],
        ["v_uid uuid := private.session_uid();", "v_uid uuid := p_uid;"],
        ...left.map((text) => [text, ""] as const),
      ] as const) {
        expect(expected.split(from), from).toHaveLength(2);
        expected = expected.replace(from, () => to);
      }
      expect(await def(`${single}_checked(${args}, uuid)`), single).toBe(expected);
    }
  });

  it("the mark still covers all that the answer about the person reads", async () => {
    // private.timesheet_asker_mark (20270110130000) says when that answer may have changed: it watches the
    // company, their memberships, custom roles, own worker records and clock-in links, and
    // timesheet_asked watches the workers. These are the helpers the answer comes from. If one now reads
    // anything else, the mark must watch that too; then put the new text's fingerprint here.
    const { rows } = await db.query<{ fn: string; text: string }>(
      `select p.oid::regprocedure::text as fn, p.prosrc as text from pg_proc p
       where p.pronamespace = 'private'::regnamespace
         and p.proname in ('has_role', 'my_reportee_ids', 'member_area_hidden', 'company_areas_off',
           'my_line_manager_keys', 'membership_clock_linked', 'manager_packs', 'my_identity_worker_ids',
           'identity_worker_ids_for')`,
    );
    const print = (text: string) => createHash("md5").update(text).digest("hex");
    expect(Object.fromEntries(rows.map((r) => [r.fn, print(r.text)]))).toEqual({
      "private.company_areas_off(uuid)": "bca3d75ef507915537ad59b070b26800",
      "private.has_role(uuid,text[])": "368f9e405251dc5c65c0b7b01b7b3c86",
      "private.identity_worker_ids_for(uuid)": "a2c3212b52d1c2aaea8769b7a91588bb",
      "private.manager_packs()": "80059549e3593ddc1f2fcb37ad76a0de",
      "private.member_area_hidden(uuid,uuid,text)": "84378d725be334c2a25d8e3865f9e7b9",
      "private.membership_clock_linked(uuid)": "3bf0b7da9cd115585536a81904af74f6",
      "private.my_identity_worker_ids()": "9e1f6e3a1dd77c113e106a448ae26ef7",
      "private.my_line_manager_keys()": "476d07b4978110c71af71e4a21d68e00",
      "private.my_reportee_ids()": "03ce09fda091a0f5884d293da8f65d0c",
    });
    const { rows: note } = await db.query<{ d: string }>(
      "select obj_description('private.timesheet_asker_mark(uuid)'::regprocedure, 'pg_proc') as d",
    );
    expect(note[0]!.d).toContain("has_role, my_reportee_ids and member_area_hidden");
  });

  it("nobody may call the unchecked parts, and only the bulk functions do", async () => {
    const { rows } = await db.query(
      `select p.oid::regprocedure::text as fn, r from pg_proc p
       cross join unnest(array['anon', 'authenticated', 'service_role']) r
       where p.proname in ('timesheet_correction_apply_checked', 'timesheet_reopen_apply_checked',
           'timesheet_asked', 'timesheet_asked_still', 'timesheet_asker_mark')
         and has_function_privilege(r, p.oid, 'execute')`,
    );
    expect(rows).toEqual([]);
    const callers = await db.query(
      `select c as copy, string_agg(p.proname, ',' order by p.proname) as callers
       from unnest(array['timesheet_correction_apply_checked', 'timesheet_reopen_apply_checked']) c
       join pg_proc p on p.prosrc like '%' || c || '(%' group by c order by c`,
    );
    expect(callers.rows).toEqual([
      { copy: "timesheet_correction_apply_checked", callers: "bulk_adjust_timesheet_lines" },
      { copy: "timesheet_reopen_apply_checked", callers: "bulk_reopen_timesheet_lines" },
    ]);
  });

  it("a day asks about the session once, and once more when it is also approved", async () => {
    const asked = async (fn: Fn, names: string[], set: Args) => {
      await db.query("begin");
      try {
        await db.query("set local track_functions = 'all'");
        await signIn(db, owner);
        const checks = async () =>
          Number(
            (
              await db.query<{ n: string }>(
                "select coalesce(pg_stat_get_xact_function_calls('private.session_trusted()'::regprocedure), 0) as n",
              )
            ).rows[0]!.n,
          );
        const before = await checks();
        await db.query("set local role authenticated");
        await db.query(
          call(
            fn,
            false,
            names.map((x) => L[x]!),
            set,
          ),
        );
        await db.query("reset role");
        return (await checks()) - before;
      } finally {
        await db.query("rollback");
      }
    };
    const more = async (fn: Fn, one: string[], added: string[], set: Args) =>
      ((await asked(fn, [...one, ...added], set)) - (await asked(fn, one, set))) / added.length;
    const [one, added] = [["noClockOut"], ["noShow", "noClockOut:line", "noShow:line"]];
    expect(await more("approve_clean", one, added, {})).toBe(1);
    expect(await more("bulk_adjust", one, added, { ...MINUTES, p_approve: false })).toBe(1);
    expect(await more("bulk_adjust", one, added, MINUTES)).toBe(2);
    const reopen = { ...REOPEN, p_pins: await pins() };
    expect(await more("bulk_reopen", ["approved"], ["rejected", "tagged:line"], reopen)).toBe(1);
  });
});
