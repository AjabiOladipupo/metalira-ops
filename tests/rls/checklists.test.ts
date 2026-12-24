/**
 * Slice 2.3, joiner and leaver checklists, against the real database (docs/PHASE_12_WAVE_2.md "2.3"):
 * - every way of adding, ending, putting back and re-dating somebody gives one list, and holds nothing up;
 * - a task the app checks follows the record both ways, and nobody can type it, the database owner included;
 * - who sees which task, in the lists, the counts, the morning email, the history and the refusals: nobody
 *   learns of a contract, final pay, a restricted paper or bank details they couldn't already know of;
 * - a task goes to whoever can do it now; nobody ticks their own; the person's own tasks;
 * - the daily job: faults tried again, lists closed, one email a named manager;
 * - off, Lira, exports, deletion, and 1,500 people.
 * Each test is one transaction, undone at the end.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import { liveClaims, pgClient } from "./helpers/supabase";

const today = lagosToday();
const day = (n: number) => addDays(today, n);
const org = randomUUID();
const other = randomUUID();
const U: Record<string, string> = {};
const types = {
  restricted: randomUUID(),
  open: randomUUID(),
  team: randomUUID(),
  hrOnly: randomUUID(),
};
const departments = { top: randomUUID(), under: randomUUID(), else: randomUUID() };
let db: pg.Client;
let ruleSet: string;
const letterTemplate = randomUUID();
const letterVersion = randomUUID();
let n = 0;

interface Task {
  id: string;
  task_id: string;
  title: string;
  check_kind: string | null;
  state: string;
  late: boolean;
  gone: boolean;
  due_on: string;
  who: string;
  who_name: string | null;
  was_name: string | null;
  mine: boolean;
  can_tick: boolean;
  can_skip: boolean;
  marked_by: string | null;
  note: string | null;
}
interface List {
  id: string;
  kind: string;
  status: string;
  ended_why: string | null;
  counts_from: string;
  tasks: Task[];
}

async function tx(work: () => Promise<void>) {
  await db.query("begin");
  try {
    await work();
    // Deferred checks too.
    await be(null);
    await db.query("set constraints all immediate");
  } finally {
    await db.query("rollback");
  }
}

/** Who asks from now on: a login, the server, or (null) the database owner. */
async function be(name: string | null, headers = "{}") {
  await db.query("reset role");
  await db.query("select set_config('request.headers', $1, true)", [headers]);
  const claims =
    name === null
      ? ""
      : name === "server"
        ? JSON.stringify({ role: "service_role" })
        : await liveClaims(db, { sub: U[name], role: "authenticated" });
  await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  if (name)
    await db.query(`set local role ${name === "server" ? "service_role" : "authenticated"}`);
}

const one = async <T>(sql: string, params: unknown[] = []) =>
  (await db.query<{ x: T }>(sql, params)).rows[0]?.x as T;

/** The refusal's code, or "none"; the transaction goes on either way. */
async function refusal(sql: string, params: unknown[] = []): Promise<string> {
  await db.query("savepoint s");
  try {
    await db.query(sql, params);
    await db.query("release savepoint s");
    return "none";
  } catch (e) {
    await db.query("rollback to savepoint s");
    return (e as { code: string }).code;
  }
}

async function member(name: string, role: string, customRole: string | null = null, company = org) {
  const id = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'ck-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [id, name],
  );
  U[name] = id;
  await db.query(
    `insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, $3::public.membership_role, $4)`,
    [company, id, role, customRole],
  );
}

async function custom(name: string, packs: string[], hides: string[]) {
  const id = await one<string>(
    `insert into public.custom_roles (organisation_id, name, packs, areas)
     values ($1, $2, $3::public.membership_role[], array(select a from unnest(private.app_areas()) a where a <> all ($4))) returning id as x`,
    [org, name, packs, hides],
  );
  await member(name, "custom", id);
}

async function person(fields: Record<string, unknown> = {}, company = org) {
  n += 1;
  const all: Record<string, unknown> = {
    id: randomUUID(),
    organisation_id: company,
    staff_id: `CK-${String(n).padStart(4, "0")}`,
    first_name: "Musa",
    last_name: `Number${"abcdefghij"[n % 10]}`,
    employment_type: "casual",
    start_date: today,
    ...fields,
  };
  const keys = Object.keys(all);
  await db.query(
    `insert into public.workers (${keys.join(", ")}) values (${keys.map((_, i) => `$${i + 1}`).join(", ")})`,
    Object.values(all),
  );
  return all.id as string;
}

/** A worker login of the person's own. */
async function login(name: string, worker: string) {
  await member(name, "line_manager");
  await db.query(
    "update public.memberships set role = 'worker', worker_id = $2 where user_id = $1",
    [U[name], worker],
  );
}

/**
 * Rows no other part of the app would write, past its guards (those that always fire too) and foreign keys.
 * The transaction's end puts the guards back.
 */
async function raw(tables: string[], work: () => Promise<unknown>) {
  await db.query("set constraints all immediate");
  for (const t of tables) await db.query(`alter table public.${t} disable trigger user`);
  await db.query("set local session_replication_role = replica");
  await work();
  await db.query("set local session_replication_role = origin");
}

/** As if their list had started some days ago, so its tasks may be late by now. */
async function startedAgo(worker: string, days = 30) {
  const tables = ["worker_checklists", "worker_checklist_tasks"];
  await raw(tables, async () => {
    await db.query(
      "update public.worker_checklists set started_at = now() - make_interval(days => $2) where worker_id = $1",
      [worker, days],
    );
    await db.query(
      "update public.worker_checklist_tasks set not_before = $2 where worker_id = $1",
      [worker, day(-days)],
    );
  });
  for (const t of tables) await db.query(`alter table public.${t} enable trigger user`);
}

/** A manager whose login speaks for the record: linked now, or (`undone`) once. */
async function link(name: string, worker: string, undone = false) {
  await raw(["manager_clock_links", "memberships"], async () => {
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id, status,
         requested_by, expires_at, accepted_at, closed_at, closed_by)
       select $1, $2, m.id, $3, $4, $5, now() + interval '7 days', now(), case when $6 then now() end, case when $6 then $5::uuid end
       from public.memberships m where m.user_id = $3`,
      [org, worker, U[name], undone ? "unlinked" : "accepted", U.owner, undone],
    );
    if (!undone)
      await db.query("update public.memberships set worker_id = $2 where user_id = $1", [
        U[name],
        worker,
      ]);
  });
}

const end = (worker: string, on = today) =>
  db.query("select public.end_employment($1, $2, $3)", [org, worker, on]);
const back = (worker: string, start?: string) =>
  db.query(
    "update public.workers set status = 'active', end_date = null, start_date = coalesce($2::date, start_date) where id = $1",
    [worker, start ?? null],
  );
const lists = async (worker: string) =>
  (
    await db.query<{
      kind: string;
      status: string;
      ended_why: string | null;
      counts_from: string;
      facts_from: string | null;
    }>(
      `select kind, status, ended_why, counts_from::text, facts_from::text from public.worker_checklists
       where worker_id = $1 order by started_at, kind, id`,
      [worker],
    )
  ).rows.map((l) => [l.kind, l.status, l.ended_why, l.counts_from]);

type TaskIn = {
  title?: string;
  check?: string;
  document_type_id?: string;
  who?: string;
  manager_user_id?: string;
  days?: number;
};
const saveArgs = (kind: string, tasks: TaskIn[], f: Record<string, unknown> = {}) => [
  org,
  kind,
  f.name ?? `List ${"abcdefghijklmnopqrstuvwxyz"[(n += 1) % 26]}${"abcdefghij"[n % 10]}`,
  f.applies ?? "everyone",
  JSON.stringify(tasks.map((t) => ({ who: "hr", days: 0, ...t }))),
  f.id ?? null,
  f.version ?? null,
  f.departments ?? [],
  f.categories ?? [],
];
const SAVE =
  "select public.save_checklist_template($1, $2, $3, $4, $5::jsonb, $6, $7, $8, $9::public.worker_category[]) as x";
const save = (kind: string, tasks: TaskIn[], f: Record<string, unknown> = {}) =>
  one<string>(SAVE, saveArgs(kind, tasks, f));

/** The person's lists as this login sees them. */
async function seen(who: string, worker: string): Promise<List[]> {
  await be(who);
  const r = await one<{ lists: List[] }>("select public.person_checklists($1, $2) as x", [
    org,
    worker,
  ]);
  await be(null);
  return r.lists;
}
const tasks = async (who: string, worker: string) =>
  (await seen(who, worker)).flatMap((l) => l.tasks);
const find = async (who: string, worker: string, title: string) =>
  (await tasks(who, worker)).find((t) => t.title === title);
const taskId = (worker: string, title: string) =>
  one<string>(
    "select id as x from public.worker_checklist_tasks where worker_id = $1 and title = $2",
    [worker, title],
  );
const MARK = "select public.mark_checklist_task($1, $2, $3, $4)";
const mark = async (
  who: string,
  task: string,
  how: string,
  note: string | null = null,
  headers?: string,
) => {
  await be(who, headers);
  const code = await refusal(MARK, [org, task, how, note]);
  await be(null);
  return code;
};

/** A payslip in a run, past every payroll guard: only what the check reads matters here. */
async function paid(
  worker: string,
  on: string,
  status = "released",
  reason: string | null = "final_pay",
) {
  await raw(["payroll_runs", "payslips", "payroll_run_workers"], async () => {});
  await db.query("set local session_replication_role = replica");
  const run = await one<string>(
    `insert into public.payroll_runs (organisation_id, period_start, period_end, pay_date, rule_set_id, prepared_by, kind,
       off_cycle_reason, off_cycle_note, status, submitted_at, submitted_by, approved_at, approved_by, released_at, released_by)
     select $1, $2::date - 5, $2::date + 5, $2::date + 5, $3, $4, case when $6::text is null then 'regular' else 'off_cycle' end, $6,
       case when $6 is not null then 'x' end, $5, case when $5 <> 'draft' then now() end, case when $5 <> 'draft' then $4::uuid end,
       case when $5 in ('approved', 'released', 'reversed') then now() end, case when $5 in ('approved', 'released', 'reversed') then $7::uuid end,
       case when $5 = 'released' then now() end, case when $5 = 'released' then $7::uuid end returning id as x`,
    [org, on, ruleSet, U.hr, status, reason, U.owner],
  );
  await db.query(
    `insert into public.payslips (organisation_id, run_id, worker_id, gross_kobo, paye_kobo, pension_employee_kobo,
       pension_employer_kobo, nhf_kobo, other_deductions_kobo, net_kobo, carried_forward_kobo, nsitf_kobo, itf_kobo,
       employer_cost_kobo, rule_set_id, employment_type, cycle_days, rostered_days, employed_rostered_days,
       leave_deducted_days, trace, trace_version)
     values ($1, $2, $3, 100, 0, 0, 0, 0, 0, 100, 0, 0, 0, 100, $4, 'casual', 20, 20, 20, 0, '{"trace_version": 1, "steps": []}', 1)`,
    [org, run, worker, ruleSet],
  );
  await db.query(
    "insert into public.payroll_run_workers (organisation_id, run_id, worker_id, created_by) values ($1, $2, $3, $4)",
    [org, run, worker, U.hr],
  );
  await db.query("set local session_replication_role = origin");
  return run;
}

async function paper(
  worker: string,
  type: string,
  status = "active",
  expires: string | null = null,
) {
  const file = randomUUID();
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.worker_document_files (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
     values ($1::uuid, $2::uuid, 'pdf', 'application/pdf', $2::text || '/' || $1::text || '.pdf', 10, repeat('a', 64), $3)`,
    [file, org, U.hr],
  );
  const id = await one<string>(
    `insert into public.worker_documents (organisation_id, worker_id, document_type_id, file_id, source, status, expires_on, created_by)
     values ($1, $2, $3, $4, 'manager', $5, $6, $7) returning id as x`,
    [org, worker, type, file, status, expires, U.hr],
  );
  await db.query("set local session_replication_role = origin");
  return id;
}

async function contract(worker: string, status = "signed", sentDaysAgo = 0) {
  await raw(["letters"], async () => {});
  await db.query("set local session_replication_role = replica");
  const id = await one<string>(
    `with i as (insert into public.inbox_items (organisation_id, worker_id, kind, title, body)
       values ($1, $2, 'letter', 'You have a letter to sign', 'Open it in the app.') returning id)
     insert into public.letters (organisation_id, worker_id, template_id, template_version_id, name, kind, private, contains_pay,
       is_contract, sent_by, signer_name, signer_role, signer_email, inbox_item_id, status, answered_at, sent_at)
     select $1, $2, $6, $7, 'Contract', 'sign', true, true, true, $3, 'Ada', 'HR', 'a@example.test', i.id, $4,
       case when $4 <> 'sent' then now() end, now() - make_interval(days => $5) from i returning id as x`,
    [org, worker, U.hr, status, sentDaysAgo, letterTemplate, letterVersion],
  );
  await db.query("set local session_replication_role = origin");
  return id;
}

const bank = (worker: string) =>
  db.query(
    "update public.workers set bank_name = 'Access Bank', account_name = 'Musa', bank_account_enc = '\\x01', bank_account_last4 = '1234' where id = $1",
    [worker],
  );
const punch = (worker: string, daysAgo = 0) =>
  db.query(
    `insert into public.punches (organisation_id, worker_id, kind, recorded_by_user, client_event_id, device_time, recorded_at,
       time_source, clock_drift_seconds, geofence_result, payload_hash)
     values ($1, $2, 'in', gen_random_uuid(), gen_random_uuid(), now() - make_interval(days => $3), now() - make_interval(days => $3),
       'elapsed', 0, 'unknown', md5(random()::text))`,
    [org, worker, daysAgo],
  );

/** Every kind of check on one list, and one ordinary task for each who. */
const EVERYTHING: TaskIn[] = [
  { check: "contract" },
  { check: "document", document_type_id: types.restricted },
  { check: "document", document_type_id: types.open },
  { check: "document", document_type_id: types.team, who: "line_manager" },
  { check: "bank" },
  { check: "pay_rate" },
  { check: "worker_app" },
  { check: "first_clock_in" },
  { title: "Order a uniform" },
  { title: "Show them round", who: "line_manager" },
  { title: "Read the handbook", who: "person" },
];

beforeAll(async () => {
  db = await pgClient();
  for (const [id, name] of [
    [org, "Checklists Co"],
    [other, "Other Co"],
  ] as const) {
    await db.query(
      `insert into public.organisations (id, name, company_code) values ($1, $2, (
         select string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + floor(random() * 31)::int, 1), '') from generate_series(1, 6)))`,
      [id, name],
    );
  }
  await db.query(
    "update public.organisations set documents_enabled = true, letters_enabled = true, checklists_enabled = true where id = $1",
    [org],
  );
  for (const [name, role] of [
    ["owner", "owner"],
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["ops", "ops_manager"],
    ["finance", "finance"],
    ["lead", "line_manager"],
    ["lead2", "line_manager"],
  ] as const)
    await member(name, role);
  await member("stranger", "owner", null, other);
  await custom("hr no payroll", ["hr"], ["payroll"]);
  await custom("admin no people", ["admin"], ["people"]);
  await custom("admin and hr", ["admin", "hr"], []);
  await custom("admin and hr no payroll", ["admin", "hr"], ["payroll"]);
  await custom("ops no attendance", ["ops_manager"], ["attendance"]);
  for (const [id, name, restricted, manager, hrOnly] of [
    [types.restricted, "ID copy", true, false, false],
    [types.open, "Reference letter", false, false, false],
    [types.team, "Handover form", false, true, false],
    [types.hrOnly, "Medical note", true, false, true],
  ] as const)
    await db.query(
      `insert into public.document_types (id, organisation_id, name, restricted, manager_reads, hr_only, created_by)
       values ($1, $2, $3, $4, $5, $6, $7)`,
      [id, org, name, restricted, manager, hrOnly, U.owner],
    );
  for (const [id, name, parent] of [
    [departments.top, "Operations", null],
    [departments.under, "Night guards", departments.top],
    [departments.else, "Shop floor", null],
  ] as const)
    await db.query(
      "insert into public.departments (id, organisation_id, name, parent_id) values ($1, $2, $3, $4)",
      [id, org, name, parent],
    );
  await db.query(
    `insert into public.letter_templates (id, organisation_id, name, kind, is_contract, created_by) values ($1, $2, 'Contract', 'sign', true, $3)`,
    [letterTemplate, org, U.owner],
  );
  await db.query(
    `insert into public.letter_template_versions (id, organisation_id, template_id, version, body, blanks, contains_pay, created_by)
     values ($1, $2, $3, 1, 'Read this.', '{}', true, $4)`,
    [letterVersion, org, letterTemplate, U.owner],
  );
  ruleSet = randomUUID();
}, 120_000);

afterAll(async () => {
  await db?.end();
});

/** A joiner list and a leaver list, in force for this test. */
async function twoLists(
  joiner: TaskIn[] = EVERYTHING,
  leaver: TaskIn[] = [{ title: "Collect the keys" }, { check: "final_pay" }],
) {
  await be("hr");
  const j = await save("joiner", joiner, { name: "Joining" });
  const l = await save("leaver", leaver, { name: "Leaving" });
  await be(null);
  return { j, l };
}
const lead = (name = "lead") =>
  one<string>("select id as x from public.memberships where user_id = $1", [U[name]]);

describe("a list starts by itself, once, and holds nothing up", () => {
  it("starts for a start date in the last 30 days or ahead, and for nobody older", () =>
    tx(async () => {
      await twoLists();
      for (const [start, count] of [
        [day(0), 1],
        [day(90), 1],
        [day(-30), 1],
        [day(-31), 0],
        ["2020-01-06", 0],
      ] as const)
        expect(await lists(await person({ start_date: start })), start).toHaveLength(count);
      expect(await lists(await person({}, other))).toEqual([]);
    }));

  it("every way of ending closes the joiner list and starts one leaver list", () =>
    tx(async () => {
      await twoLists();
      const ways: ((w: string) => Promise<unknown>)[] = [
        (w) =>
          db.query(
            "select public.end_employment_with_notice($1::uuid, $2::uuid[], $3::date, 'dismissed'::text, 'Theft of diesel'::text, null, null, false, null, null)",
            [org, [w], today],
          ),
        (w) => end(w, day(14)),
        (w) =>
          db.query("update public.workers set status = 'ended', end_date = $2 where id = $1", [
            w,
            today,
          ]),
      ];
      for (const way of ways) {
        const w = await person();
        await be("hr");
        await way(w);
        await be(null);
        expect((await lists(w)).map((l) => l.slice(0, 3))).toEqual([
          ["joiner", "closed", "left"],
          ["leaver", "open", null],
        ]);
      }
    }));

  it("an ending undone cancels the leaver list, keeps it, and opens the joiner list again", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ start_date: day(-10) });
      const t = await taskId(w, "Order a uniform");
      expect(await mark("hr", t, "done")).toBe("none");
      await end(w);
      await back(w);
      expect(await lists(w)).toEqual([
        ["joiner", "open", null, day(-10)],
        ["leaver", "cancelled", "stayed", today],
      ]);
      expect((await find("hr", w, "Order a uniform"))?.state).toBe("done");
      // Ended again: a leaver list of its own.
      await end(w, day(5));
      expect((await lists(w)).map((l) => l.slice(0, 2)).sort()).toEqual([
        ["joiner", "closed"],
        ["leaver", "cancelled"],
        ["leaver", "open"],
      ]);
    }));

  it("somebody who comes back gets a new list, and what they signed before doesn't count", () =>
    tx(async () => {
      await twoLists();
      for (const together of [true, false]) {
        const w = await person({ start_date: "2024-01-08" });
        await contract(w, "signed", 200);
        await punch(w, 200);
        await end(w, day(-50));
        if (together) await back(w, today);
        else {
          await back(w);
          await db.query("update public.workers set start_date = $2 where id = $1", [w, today]);
        }
        const mine = await lists(w);
        expect(
          mine.filter((l) => l[1] === "open"),
          String(together),
        ).toEqual([["joiner", "open", null, today]]);
        expect((await find("hr", w, "Contract signed"))?.state).toBe("open");
        expect((await find("hr", w, "First clock-in"))?.state).toBe("open");
        await contract(w);
        await punch(w);
        expect((await find("hr", w, "Contract signed"))?.state).toBe("done");
        expect((await find("hr", w, "First clock-in"))?.state).toBe("done");
      }
    }));

  it("the dates move with the start date and the last day", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [{ title: "Order a uniform", days: -3 }]);
      await save("leaver", [{ title: "Collect the keys", days: 2 }]);
      await be(null);
      const w = await person({ start_date: day(10) });
      expect((await find("hr", w, "Order a uniform"))?.due_on).toBe(day(7));
      await db.query("update public.workers set start_date = $2 where id = $1", [w, day(20)]);
      expect((await find("hr", w, "Order a uniform"))?.due_on).toBe(day(17));
      await end(w, day(30));
      await db.query("update public.workers set end_date = $2 where id = $1", [w, day(40)]);
      expect((await find("hr", w, "Collect the keys"))?.due_on).toBe(day(42));
      expect(await lists(w)).toHaveLength(2);
    }));

  it("nothing is due before the day it is first asked for: added today, added 20 days late, a date moved back", () =>
    tx(async () => {
      await be("hr");
      const list = [
        { title: "Desk", days: -3 },
        { title: "Start", days: 0 },
        { title: "Week", days: 7 },
        { title: "Month", days: 30 },
      ];
      await save("joiner", list);
      await save("leaver", list);
      await be(null);
      const due = async (w: string, kind = "joiner") => {
        const l = (await seen("hr", w)).find((x) => x.kind === kind && x.status === "open");
        return l!.tasks.map((t) => [t.title, t.due_on, t.late]);
      };
      const at = (...d: number[]) =>
        ["Desk", "Start", "Week", "Month"].map((t, i) => [t, day(d[i]!), d[i]! < 0]);
      expect(await due(await person())).toEqual(at(0, 0, 7, 30));
      expect(await due(await person({ start_date: day(-20) }))).toEqual(at(0, 0, 0, 10));
      // In good time: the list's own days.
      const w = await person({ start_date: day(10) });
      expect(await due(w)).toEqual(at(7, 10, 17, 40));
      const start = (d: number) =>
        db.query("update public.workers set start_date = $2 where id = $1", [w, day(d)]);
      await start(-15);
      expect(await due(w)).toEqual(at(0, 0, 0, 15));
      await start(5);
      expect(await due(w)).toEqual(at(2, 5, 12, 35));
      await be("hr");
      const page = await one<{ counts: { late: number } }>(
        "select public.checklists_page($1, 'late') as x",
        [org],
      );
      expect(page.counts.late).toBe(0);
      await be(null);

      // A list from 10 days ago: what is late stays late, and what wasn't yet isn't late at once.
      const old = await person({ start_date: day(-5) });
      await startedAgo(old, 10);
      expect(await due(old)).toEqual(at(-8, -5, 2, 25));
      // Four days back: a week in was not due yet, and is due today.
      await db.query("update public.workers set start_date = $2 where id = $1", [old, day(-9)]);
      expect(await due(old)).toEqual(at(-10, -9, 0, 21));

      // Ahead and back again clears nothing: what was late is late, by the same date.
      for (const d of [20, -9])
        await db.query("update public.workers set start_date = $2 where id = $1", [old, day(d)]);
      expect(await due(old)).toEqual(at(-10, -9, 0, 21));

      // Closed six days ago by a mistaken ending: what fell due meanwhile is due today.
      const mistake = await person({ start_date: day(-5) });
      await startedAgo(mistake, 10);
      await end(mistake);
      await raw(["worker_checklists"], () =>
        db.query(
          "update public.worker_checklists set ended_at = now() - interval '6 days' where worker_id = $1 and status = 'closed'",
          [mistake],
        ),
      );
      await db.query("alter table public.worker_checklists enable trigger user");
      await back(mistake);
      const again = (await due(mistake)).map((t) => t[1]);
      expect(again).toEqual([day(-8), day(0), day(2), day(25)]);

      // The last day, recorded late.
      const gone = await person({ start_date: "2024-01-08" });
      await end(gone, day(-5));
      expect(await due(gone, "leaver")).toEqual(at(0, 0, 2, 25));

      // The day only ever moves on, and nothing else about a task changes.
      for (const set of ["not_before = not_before - 1", "offset_days = 1", "title = 'x'"])
        expect(
          await refusal(`update public.worker_checklist_tasks set ${set} where worker_id = $1`, [
            w,
          ]),
          set,
        ).toBe("MLJL1");
    }));

  it("picks the nearest department's list, then the category's, then everyone's; a move changes nothing started", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [{ title: "Everyone" }]);
      await save("joiner", [{ title: "Interns" }], {
        applies: "categories",
        categories: ["intern"],
      });
      await save("joiner", [{ title: "Operations" }], {
        applies: "departments",
        departments: [departments.top],
      });
      await save("joiner", [{ title: "Night" }], {
        applies: "departments",
        departments: [departments.under],
      });
      await be(null);
      const first = async (f: Record<string, unknown>) =>
        (await tasks("hr", await person(f)))[0]!.title;
      expect(await first({})).toBe("Everyone");
      expect(await first({ category: "intern" })).toBe("Interns");
      expect(await first({ category: "intern", department_id: departments.top })).toBe(
        "Operations",
      );
      expect(await first({ department_id: departments.under })).toBe("Night");
      expect(await first({ department_id: departments.else })).toBe("Everyone");
      const w = await person({ department_id: departments.top });
      await db.query("update public.workers set department_id = $2 where id = $1", [
        w,
        departments.under,
      ]);
      expect((await tasks("hr", w)).map((t) => t.title)).toEqual(["Operations"]);
    }));

  it("a changed list touches new lists only", () =>
    tx(async () => {
      const { j } = await twoLists([{ title: "Old task" }]);
      const before = await person();
      await be("hr");
      await save("joiner", [{ title: "New task" }], { id: j, version: 1, name: "Joining" });
      expect(
        await refusal(SAVE, saveArgs("joiner", [{ title: "Late" }], { id: j, version: 1 })),
      ).toBe("MLJL4");
      await be(null);
      const after = await person();
      expect((await tasks("hr", before)).map((t) => t.title)).toEqual(["Old task"]);
      expect((await tasks("hr", after)).map((t) => t.title)).toEqual(["New task"]);
      await be("admin");
      await db.query("select public.archive_checklist_template($1, $2, true)", [org, j]);
      await be(null);
      expect(await lists(await person())).toEqual([]);
      expect(await tasks("hr", before)).toHaveLength(1);
    }));

  it("a fault never stops an addition or an ending; the daily job puts it right and it is counted", () =>
    tx(async () => {
      await twoLists();
      await db.query(
        `create function pg_temp.broken() returns trigger language plpgsql as $$ begin raise exception 'broken'; end $$`,
      );
      await db.query(
        "create trigger broken before insert on public.worker_checklists for each row execute function pg_temp.broken()",
      );
      const joined = await person();
      const left = await person({ start_date: "2024-01-08" });
      await end(left);
      expect(await one("select status::text as x from public.workers where id = $1", [left])).toBe(
        "ended",
      );
      expect(await lists(joined)).toEqual([]);
      await be("server");
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        repaired: 0,
        failed: 2,
      });
      await be(null);
      const health = () =>
        one<number[]>(
          "select array[count(*) filter (where repaired_at is not null), count(*) filter (where repaired_at is null)]::int[] as x from private.checklist_faults where organisation_id = $1",
          [org],
        );
      expect(await health()).toEqual([0, 2]);
      await db.query("update private.checklist_faults set tried_at = now() - interval '1 day'");
      await db.query("drop trigger broken on public.worker_checklists");
      await be("server");
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        repaired: 2,
        failed: 0,
      });
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        repaired: 0,
        failed: 0,
      });
      await be(null);
      expect(await health()).toEqual([2, 0]);
      expect(await lists(joined)).toEqual([["joiner", "open", null, today]]);
      expect(await lists(left)).toEqual([["leaver", "open", null, today]]);
    }));

  it("by hand: for somebody who was here before; one of a kind; stopped with a reason, and it stays stopped", () =>
    tx(async () => {
      const { j, l } = await twoLists();
      const w = await person({ start_date: "2024-01-08" });
      const START = "select public.start_checklist($1, $2, $3, $4) as x";
      for (const [who, code] of [
        ["ops", "42501"],
        ["lead", "42501"],
        ["finance", "42501"],
        ["admin no people", "MLAR1"],
        ["stranger", "42501"],
      ] as const) {
        await be(who);
        expect(await refusal(START, [org, w, j, today]), who).toBe(code);
      }
      await be("admin");
      expect(await refusal(START, [org, w, j, null])).toBe("MLJL3"); // counts from 2024
      expect(await refusal(START, [org, w, l, today])).toBe("MLJL3"); // hasn't left
      const id = await one<string>(START, [org, w, j, today]);
      expect(await refusal(START, [org, w, j, today])).toBe("MLJL4");
      await be(null);
      // A date somebody chose isn't moved by the job.
      await be("server");
      await db.query("select public.checklists_daily($1)", [org]);
      await be(null);
      expect(await lists(w)).toEqual([["joiner", "open", null, today]]);
      await be("admin");
      const STOP = "select public.stop_checklist($1, $2, $3)";
      expect(await refusal(STOP, [org, id, " "])).toBe("MLJL3");
      expect(await refusal(STOP, [org, id, "Call 08031234567"])).toBe("MLJL3");
      expect(await refusal(STOP, [org, id, "Not needed"])).toBe("none");
      expect(await refusal(STOP, [org, id, "Again"])).toBe("MLJL2");
      await be(null);
      expect(
        await refusal(
          "update public.worker_checklists set status = 'open', ended_why = null, ended_at = null, reason = null where id = $1",
          [id],
        ),
      ).toBe("MLJL1");
    }));
});

describe("a tick the app makes is always true", () => {
  it("follows the record both ways", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ line_manager_membership_id: await lead() });
      const state = async (title: string) => (await find("hr", w, title))?.state;
      const letter = await contract(w, "sent");
      for (const t of [
        "Contract signed",
        "ID copy on file",
        "Bank details approved",
        "Pay rate set",
        "Joined the worker app",
        "First clock-in",
      ])
        expect(await state(t), t).toBe("open");

      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.letters set status = 'paper', answered_at = now(), document_id = gen_random_uuid() where id = $1",
        [letter],
      );
      await db.query("set local session_replication_role = origin");
      expect(await state("Contract signed")).toBe("done");
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.letters set status = 'sent', answered_at = null where id = $1",
        [letter],
      );
      await db.query("set local session_replication_role = origin");
      expect(await state("Contract signed")).toBe("open");

      const waiting = await paper(w, types.restricted, "waiting");
      expect(await state("ID copy on file")).toBe("open");
      await raw(["worker_documents", "pay_rates"], async () => {});
      await db.query("set local session_replication_role = replica");
      await db.query("update public.worker_documents set status = 'active' where id = $1", [
        waiting,
      ]);
      expect(await state("ID copy on file")).toBe("done");
      await db.query("update public.worker_documents set expires_on = $2 where id = $1", [
        waiting,
        day(-1),
      ]);
      await db.query("set local session_replication_role = origin");
      expect(await state("ID copy on file")).toBe("open");

      await bank(w);
      expect(await state("Bank details approved")).toBe("done");
      const rate = await one<string>(
        `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo, other_allowances_kobo, effective_from)
         values ($1, $2, 'monthly', 15000000, 0, 0, 0, $3) returning id as x`,
        [org, w, today],
      );
      expect(await state("Pay rate set")).toBe("done");
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.pay_rates set effective_from = $2, effective_to = $3 where id = $1",
        [rate, day(-9), day(-2)],
      );
      await db.query(
        "update public.workers set bank_account_enc = null, bank_account_last4 = null where id = $1",
        [w],
      );
      await db.query("set local session_replication_role = origin");
      expect(await state("Pay rate set")).toBe("open");
      expect(await state("Bank details approved")).toBe("open");

      await login("musa", w);
      expect(await state("Joined the worker app")).toBe("done");
      await punch(w);
      expect(await state("First clock-in")).toBe("done");
    }));

  it("final pay: a released run that covers the last day, with no final-pay run still open, and back when reversed", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ start_date: "2024-01-08" });
      await end(w);
      const state = async () => (await find("hr", w, "Final pay released"))?.state;
      await paid(w, day(-60));
      expect(await state()).toBe("open");
      const review = await paid(w, today, "review");
      expect(await state()).toBe("open");
      const regular = await paid(w, today, "released", null);
      expect(await state(), "a final-pay run still waits").toBe("open");
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.payroll_runs set status = 'released', approved_at = now(), approved_by = $2, released_at = now(), released_by = $2 where id = $1",
        [review, U.owner],
      );
      expect(await state()).toBe("done");
      await db.query(
        "update public.payroll_runs set status = 'reversed', released_at = null, released_by = null where id = any ($1)",
        [[review, regular]],
      );
      await db.query("set local session_replication_role = origin");
      expect(await state()).toBe("open");
      expect((await find("hr", w, "Final pay released"))?.due_on).toBe(today);
    }));

  it("equipment returned: from the register, both ways, and 'nothing to return' for whoever never had anything (2.4)", () =>
    tx(async () => {
      await db.query("update public.organisations set equipment_enabled = true where id = $1", [
        org,
      ]);
      await twoLists([{ title: "x" }], [{ check: "equipment", who: "line_manager" }]);
      const w = await person({
        start_date: "2024-01-08",
        line_manager_membership_id: await lead(),
      });
      const never = await person({
        start_date: "2024-01-08",
        line_manager_membership_id: await lead(),
      });
      const mistaken = await person({ start_date: "2024-01-08" });
      await be("hr");
      const kind = await one<string>("select public.save_equipment_kind($1, 'Radio') as x", [org]);
      const caps = await one<string>("select public.save_equipment_kind($1, 'Cap', true) as x", [
        org,
      ]);
      const radio = await one<string>(
        "select public.save_equipment_item($1, $2, 'Radio', 'R-014') as x",
        [org, kind],
      );
      const cap = await one<string>("select public.save_equipment_item($1, $2, 'Blue cap') as x", [
        org,
        caps,
      ]);
      let seen_ = 0;
      const press = async (
        action: string,
        item: string,
        who: string,
        quantity: number | null = null,
      ) => {
        await be("hr");
        seen_ = await one<number>(
          "select coalesce(max(seq), 0)::int as x from public.equipment_movements where item_id = $1",
          [item],
        );
        await db.query(
          "select public.record_equipment($1, $2, $3::jsonb, gen_random_uuid(), p_worker_id => $4, p_reason => $5)",
          [
            org,
            action,
            JSON.stringify([{ item_id: item, seen: seen_, ...(quantity ? { quantity } : {}) }]),
            action === "give" || quantity ? who : null,
            ["lost", "write_off"].includes(action) ? "Gone" : null,
          ],
        );
        await be(null);
      };
      const undo = async (item: string, who: string | null, why = "A mistake") => {
        await be("hr");
        await db.query(
          "select public.undo_equipment($1, $2, (select max(seq)::int from public.equipment_movements where item_id = $2), $3, $4)",
          [org, item, why, who],
        );
        await be(null);
      };
      const gone = async () => (await find("lead", w, "Equipment returned"))?.gone;
      const state = async (who = "hr", of = w) =>
        (await find(who, of, "Equipment returned"))?.state;
      await press("give", radio, mistaken);
      await undo(radio, null);
      await press("give", radio, w);
      await press("give", cap, w, 2);
      for (const p of [w, never, mistaken]) await end(p);
      for (const who of ["owner", "hr", "admin", "ops", "lead"])
        expect([await state(who), await state(who, never)], who).toEqual(["open", "none"]);
      expect(await state("hr", mistaken)).toBe("none");
      expect(await tasks("lead2", w)).toEqual([]);

      await press("take_back", radio, w);
      expect(await state(), "a cap is still out").toBe("open");
      await press("take_back", cap, w, 2);
      expect([await state(), await gone()]).toEqual(["done", false]);
      await undo(cap, w);
      expect(await state(), "the return was a mistake").toBe("open");
      await press("take_back", cap, w, 2);
      await undo(radio, null);
      expect(await state()).toBe("open");
      // Lost is with nobody, as the register has it; nothing to do with pay.
      await press("lost", radio, w);
      expect([await state(), await gone()]).toEqual(["done", true]);
      await press("found", radio, w);
      expect([await state(), await gone()], "found again").toEqual(["done", false]);
      await undo(radio, null);
      expect(await gone(), "it wasn't found").toBe(true);
      await undo(radio, null);
      expect(await state()).toBe("open");
      await press("write_off", radio, w);
      expect([await state(), await gone()]).toEqual(["done", true]);

      // Nothing to return is nothing left, and nothing to tick.
      await be("lead");
      const left = await one<{ rows: { person: string }[] }>(
        "select public.checklists_left($1) as x",
        [org],
      );
      expect(left.rows).toEqual([]);
      await be(null);
      expect(await mark("hr", await taskId(never, "Equipment returned"), "done")).toBe("MLJL7");

      // Off at the start: an ordinary task, for the same people. Off later: nobody can tell.
      await db.query("update public.organisations set equipment_enabled = false where id = $1", [
        org,
      ]);
      expect(await state()).toBe("off");
      const after = await person({
        start_date: "2024-01-08",
        line_manager_membership_id: await lead(),
      });
      await end(after);
      expect(await find("lead", after, "Equipment returned")).toMatchObject({
        state: "open",
        check_kind: null,
        can_tick: true,
      });
      expect(await mark("lead", await taskId(after, "Equipment returned"), "done")).toBe("none");
    }));

  it("nobody types one: not by the function, not by the secret key, not by the database owner", () =>
    tx(async () => {
      await twoLists();
      const w = await person();
      const t = await taskId(w, "Bank details approved");
      expect(await mark("hr", t, "done")).toBe("MLJL7");
      const raw = `insert into public.worker_checklist_events (organisation_id, checklist_id, task_id, worker_id, kind, by_user_id)
        select organisation_id, checklist_id, id, worker_id, 'ticked', $2 from public.worker_checklist_tasks where id = $1`;
      expect(await refusal(raw, [t, U.owner])).toBe("MLJL7");
      await be("server");
      expect(await refusal(raw, [t, U.owner])).toBe("42501");
      await be(null);
      expect(
        await refusal("update public.worker_checklist_tasks set check_kind = null where id = $1", [
          t,
        ]),
      ).toBe("MLJL1");
      // Skipped with a reason, whatever the record says, and put back.
      expect(await mark("hr", t, "skip")).toBe("MLJL3");
      expect(await mark("hr", t, "skip", "A volunteer, not paid")).toBe("none");
      await bank(w);
      expect((await find("hr", w, "Bank details approved"))?.state).toBe("skipped");
      expect(await mark("hr", t, "not_skipped")).toBe("none");
      expect((await find("hr", w, "Bank details approved"))?.state).toBe("done");
    }));

  it("a check whose part is off is an ordinary task; one switched off later counts nowhere", () =>
    tx(async () => {
      await twoLists();
      const before = await person({ start_date: day(-5) });
      await db.query(
        "update public.organisations set letters_enabled = false, documents_enabled = false where id = $1",
        [org],
      );
      expect((await find("hr", before, "Contract signed"))?.state).toBe("off");
      const after = await person();
      const t = (await find("hr", after, "Contract signed"))!;
      expect([t.check_kind, t.state, t.can_tick]).toEqual([null, "open", true]);
      expect(await mark("hr", t.task_id, "done")).toBe("none");
      expect(await find("hr", after, "Contract signed")).toMatchObject({
        state: "done",
        marked_by: "hr",
      });
      await db.query(
        "update public.organisations set shifts_enabled = false, payroll_enabled = false where id = $1",
        [org],
      );
      const none = (await tasks("hr", await person())).map((x) => x.title);
      expect(none).not.toContain("First clock-in");
      expect(none).not.toContain("Pay rate set");
    }));

  it("an ordinary task that was a check is still about what it was about, for good (review M1)", () =>
    tx(async () => {
      await twoLists([
        { check: "contract", who: "person" },
        { check: "document", document_type_id: types.hrOnly },
        { check: "document", document_type_id: types.restricted, who: "person" },
        { check: "document", document_type_id: types.team },
        { title: "Order a uniform" },
      ]);
      await db.query(
        "update public.organisations set letters_enabled = false, documents_enabled = false where id = $1",
        [org],
      );
      const w = await person({ line_manager_membership_id: await lead() });
      await login("musa", w);
      expect(
        await mark(
          "hr",
          await taskId(w, "Medical note on file"),
          "skip",
          "Fit for work, see her note",
        ),
      ).toBe("none");
      expect(await mark("hr", await taskId(w, "Contract signed"), "done", "Copy in the safe")).toBe(
        "none",
      );
      for (const on of [false, true]) {
        await db.query(
          "update public.organisations set letters_enabled = $2, documents_enabled = $2 where id = $1",
          [org, on],
        );
        const titles = async (who: string) => (await tasks(who, w)).map((t) => t.title);
        expect(await titles("lead"), String(on)).toEqual([
          "Handover form on file",
          "Order a uniform",
        ]);
        expect(await titles("admin")).not.toContain("Contract signed");
        // An admin knows a restricted paper is on file (2.1), never what HR wrote about it.
        expect(await find("admin", w, "Medical note on file")).toMatchObject({
          state: "skipped",
          note: null,
        });
        expect(await find("hr", w, "Medical note on file")).toMatchObject({
          note: "Fit for work, see her note",
        });
        for (const who of ["lead", "admin", "ops"])
          expect(await mark(who, await taskId(w, "Contract signed"), "not_done"), who).toBe(
            "MLJL2",
          );
      }
      await be("admin");
      const log = JSON.stringify(
        (
          await db.query(
            "select after, reason from public.audit_log where entity = 'worker_checklist_events'",
          )
        ).rows,
      );
      expect(log).not.toMatch(/Fit for work|Contract signed|safe/);
      expect(log).toContain("Reason kept with the list.");
      await be("musa");
      const mine = await one<{ title: string }[]>("select public.my_checklist($1) as x", [org]);
      expect(mine.map((t) => t.title).sort()).toEqual(["Contract signed", "ID copy on file"]);
      await be(null);
      await db.query("update public.document_types set hr_only = true where id = $1", [
        types.restricted,
      ]);
      await be("musa");
      expect((await one<unknown[]>("select public.my_checklist($1) as x", [org])).length).toBe(1);
    }));

  it("a tick by hand says who, can be taken back, and leaves its trace", () =>
    tx(async () => {
      await twoLists();
      const w = await person();
      const t = await taskId(w, "Order a uniform");
      expect(await mark("hr", t, "done", "Size 42")).toBe("none");
      expect(await mark("admin", t, "done")).toBe("MLJL4");
      expect(await find("admin", w, "Order a uniform")).toMatchObject({
        state: "done",
        marked_by: "hr",
        note: "Size 42",
      });
      expect(await mark("admin", t, "not_done")).toBe("none");
      expect(await find("hr", w, "Order a uniform")).toMatchObject({
        state: "open",
        marked_by: null,
      });
      expect(
        (
          await db.query(
            "select kind, by_user_id from public.worker_checklist_events where task_id = $1 order by seq",
            [t],
          )
        ).rows,
      ).toEqual([
        { kind: "ticked", by_user_id: U.hr },
        { kind: "tick_taken_back", by_user_id: U.admin },
      ]);
      for (const sql of [
        "update public.worker_checklist_events set note = 'x'",
        "delete from public.worker_checklist_events",
        "delete from public.worker_checklists",
        "update public.worker_checklists set name = 'x'",
        "delete from public.checklist_templates",
        "update public.checklist_template_tasks set title = 'x'",
        "truncate public.worker_checklist_events",
      ])
        expect(await refusal(sql), sql).not.toBe("none");
    }));
});

describe("who sees which task", () => {
  const all = [
    "Contract signed",
    "ID copy on file",
    "Reference letter on file",
    "Handover form on file",
    "Bank details approved",
    "Pay rate set",
    "Joined the worker app",
    "First clock-in",
    "Order a uniform",
    "Show them round",
    "Read the handbook",
  ];
  const without = (...gone: string[]) => all.filter((t) => !gone.includes(t));

  it("each role, on a joiner list", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ line_manager_membership_id: await lead() });
      for (const [who, titles] of [
        ["owner", all],
        ["superAdmin", all],
        ["hr", all],
        ["hr no payroll", all],
        ["admin", without("Contract signed")],
        ["ops", without("Contract signed")],
        ["ops no attendance", without("Contract signed", "First clock-in")],
        [
          "lead",
          [
            "Handover form on file",
            "Joined the worker app",
            "First clock-in",
            "Order a uniform",
            "Show them round",
            "Read the handbook",
          ],
        ],
        ["lead2", []],
        ["finance", []],
      ] as const)
        expect(
          (await tasks(who, w)).map((t) => t.title),
          who,
        ).toEqual(titles);
      await be("admin no people");
      expect(await refusal("select public.person_checklists($1, $2)", [org, w])).toBe("MLAR1");
      await be("stranger");
      expect(await refusal("select public.person_checklists($1, $2)", [org, w])).toBe("42501");
      expect(await refusal("select public.person_checklists($1, $2)", [other, w])).not.toBe("none");
    }));

  it("final pay only to those who read payroll; and no answer differs for the others once it is released", () =>
    tx(async () => {
      await twoLists();
      const w = await person({
        start_date: "2024-01-08",
        line_manager_membership_id: await lead(),
      });
      await contract(w, "sent");
      await end(w, day(-3));
      const blind = ["hr no payroll", "admin", "ops", "lead"];
      const view = async (who: string) => {
        await be(who);
        const r = await one<unknown>(
          `select jsonb_build_array(public.person_checklists($1, $2), public.checklists_page($1, 'open'), public.checklists_page($1, 'done'),
             public.checklist_counts($1), public.leaver_tasks_open($1, array[$2::uuid]), public.checklists_left($1)) as x`,
          [org, w],
        );
        await be(null);
        return JSON.stringify(r);
      };
      const before = await Promise.resolve(blind).then(async (b) => {
        const out: string[] = [];
        for (const who of b) out.push(await view(who));
        return out;
      });
      for (const v of before) expect(v).not.toMatch(/final|pay/i);
      expect(await view("hr")).toMatch(/Final pay released/);
      await paid(w, day(-3));
      for (const [i, who] of blind.entries()) expect(await view(who), who).toBe(before[i]);
      // Nor can they find out by trying.
      const t = await taskId(w, "Final pay released");
      for (const who of blind)
        for (const how of ["done", "skip", "not_skipped"])
          expect(await mark(who, t, how, "Why"), who).toBe("MLJL2");
      expect(await mark("admin", randomUUID(), "done")).toBe("MLJL2");
      expect(await mark("finance", t, "skip", "Why")).toBe("MLJL2");
    }));

  it("whether a contract is signed, or a restricted paper or bank details came, changes nothing for those who may not know", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ start_date: day(-3), line_manager_membership_id: await lead() });
      const view = async (who: string) => {
        await be(who);
        const r = await one<unknown>(
          `select jsonb_build_array(public.person_checklists($1, $2), public.checklists_page($1, 'open'), public.checklists_page($1, 'late'),
             public.checklist_counts($1), public.checklists_left($1), (select count(*) from public.audit_log), (select count(*) from public.inbox_items)) as x`,
          [org, w],
        );
        await be(null);
        return JSON.stringify(r);
      };
      const before = [await view("admin"), await view("ops"), await view("lead"), await view("hr")];
      await contract(w);
      expect(await view("admin")).toBe(before[0]);
      expect(await view("ops")).toBe(before[1]);
      expect(await view("lead")).toBe(before[2]);
      expect(await view("hr")).not.toBe(before[3]);
      await paper(w, types.restricted);
      await bank(w);
      expect(await view("lead")).toBe(before[2]);
    }));

  it("the history: a contract's and final pay's lines are closed to admins; the rest are read, never by the person it is about", () =>
    tx(async () => {
      await twoLists();
      const w = await person();
      const gone = await person({ start_date: "2024-01-08" });
      await end(gone);
      expect(
        await mark("hr", await taskId(w, "Contract signed"), "skip", "Signed on paper abroad"),
      ).toBe("none");
      expect(
        await mark(
          "hr",
          await taskId(gone, "Final pay released"),
          "skip",
          "Paid by the old company",
        ),
      ).toBe("none");
      expect(await mark("hr", await taskId(w, "Order a uniform"), "skip", "Works from home")).toBe(
        "none",
      );
      const read = async (who: string) => {
        await be(who);
        const r = await db.query<{ t: string }>(
          "select after ->> 'task' as t from public.audit_log where organisation_id = $1 and action = 'checklist.skipped' order by 1",
          [org],
        );
        await be(null);
        return r.rows.map((x) => x.t);
      };
      expect(await read("owner")).toEqual([
        "Contract signed",
        "Final pay released",
        "Order a uniform",
      ]);
      expect(await read("superAdmin")).toHaveLength(3);
      expect(await read("admin")).toEqual(["Order a uniform"]);
      expect(await read("admin and hr")).toHaveLength(3);
      expect(await read("admin and hr no payroll")).toEqual(["Contract signed", "Order a uniform"]);
      expect(await read("hr")).toEqual([]);
      await link("superAdmin", w);
      expect(await read("superAdmin")).toEqual(["Final pay released"]);
      await be("admin");
      expect(
        await refusal("select public.log_audit($1, 'checklist.ticked', 'workers')", [org]),
      ).toBe("42501");
      expect(
        await refusal("select public.log_audit($1, 'people.note', 'worker_checklist_events')", [
          org,
        ]),
      ).toBe("42501");
      await be(null);
      // Nothing says why somebody left.
      const why = await person({ start_date: "2024-01-08" });
      await be("hr");
      await db.query(
        "select public.end_employment_with_notice($1::uuid, $2::uuid[], $3::date, 'dismissed'::text, 'Theft of diesel'::text, null, null, false, null, null)",
        [org, [why], today],
      );
      await be(null);
      expect(
        await one(
          "select count(*)::int as x from public.audit_log where entity = 'worker_checklist_events' and (after::text || coalesce(reason, '')) ~* 'theft|dismiss|probation'",
        ),
      ).toBe(0);
    }));

  it("the tables themselves: owners, super admins and HR, never a line about themselves", () =>
    tx(async () => {
      await twoLists();
      const w = await person();
      const rows = async (who: string) => {
        await be(who);
        const r = await one<number>(
          "select count(*)::int as x from public.worker_checklist_tasks where worker_id = $1",
          [w],
        );
        await be(null);
        return r;
      };
      for (const [who, some] of [
        ["owner", true],
        ["superAdmin", true],
        ["hr", true],
        ["admin", false],
        ["ops", false],
        ["finance", false],
        ["lead", false],
        ["admin no people", false],
        ["stranger", false],
      ] as const)
        expect((await rows(who)) > 0, who).toBe(some);
      await link("hr", w);
      expect(await rows("hr")).toBe(0);
    }));
});

describe("the review's lows", () => {
  it("L2: final pay isn't in the tables, or in a copy, for a role that hides Payroll", () =>
    tx(async () => {
      await twoLists();
      const w = await person({ start_date: "2024-01-08" });
      await end(w);
      const t = await taskId(w, "Final pay released");
      expect(await mark("hr", t, "skip", "Paid by hand")).toBe("none");
      const TABLES = ["worker_checklist_tasks", "worker_checklist_events"];
      const direct = async (who: string) => {
        await be(who);
        const out: string[] = [];
        for (const table of TABLES)
          out.push(JSON.stringify((await db.query(`select * from public.${table}`)).rows));
        await be(null);
        return out.join();
      };
      expect(await direct("hr")).toMatch(/Final pay[^]*Paid by hand/);
      expect(await direct("hr no payroll")).not.toMatch(/Final pay|Paid by hand/);
      expect(await direct("hr no payroll")).toContain("Collect the keys");
      const copy = async (who: string) => {
        await be(who);
        const id = await one<string>(
          "select public.begin_data_export($1::uuid, 'worker', $2::uuid) as x",
          [org, w],
        );
        const rows = await db.query(
          "select * from public.data_export_worker_audit($1::uuid, null, null, 1000)",
          [id],
        );
        const out = [JSON.stringify(rows.rows)];
        await be(null);
        await db.query(
          "update public.organisations set checklists_enabled = false, staff_parts_used = array['checklists'] where id = $1",
          [org],
        );
        await be(who);
        for (const table of TABLES)
          out.push(
            JSON.stringify(
              (
                await db.query(
                  "select x from public.data_export_rows($1::uuid, 'worker', $2::text, 'worker_id', null, 0, 1000) x",
                  [id, table],
                )
              ).rows,
            ),
          );
        await be(null);
        await db.query("update public.organisations set checklists_enabled = true where id = $1", [
          org,
        ]);
        return out.join();
      };
      expect(await copy("hr")).toMatch(/Final pay[^]*Paid by hand/);
      const theirs = await copy("hr no payroll");
      expect(theirs).toContain("Collect the keys");
      expect(theirs).not.toMatch(/Final pay|Paid by hand/);
    }));

  it("L3: a list HR follows alone still shows its heading to those who see every list", () =>
    tx(async () => {
      await twoLists([{ check: "contract" }], [{ check: "final_pay" }]);
      const w = await person();
      for (const who of ["admin", "ops"]) {
        const [l] = await seen(who, w);
        expect(l, who).toMatchObject({ kind: "joiner", status: "open", tasks: [] });
      }
      expect(await seen("lead", w)).toEqual([]);
      const view = async () => {
        await be("admin");
        const r = await one<{
          counts: Record<string, number>;
          rows: { left: number; tasks: number }[];
        }>("select public.checklists_page($1, 'done') as x", [org]);
        await be(null);
        return r;
      };
      const before = await view();
      expect(before.rows).toMatchObject([{ left: 0, tasks: 0 }]);
      await contract(w);
      expect(await view()).toEqual(before);
      // Never the heading of one's own.
      await link("admin", w);
      expect(await seen("admin", w)).toEqual([]);
      expect((await view()).rows).toEqual([]);
    }));

  it("L5: a bad name, id or day is refused in words", () =>
    tx(async () => {
      await twoLists();
      await be("hr");
      for (const [tasks, f] of [
        [[{ title: "x" }], { name: "" }],
        [[{ title: "x" }], { name: "Joining" }],
        [[{ title: "x" }], { name: "Call 08031234567" }],
        [[{ check: "document", document_type_id: "nope" }], {}],
        [[{ title: "x", who: "manager", manager_user_id: "nope" }], {}],
        [[{ title: "x", days: "soon" as never }], {}],
        [[{ title: "x", days: 99999999999 }], {}],
      ] as [TaskIn[], Record<string, unknown>][])
        expect(await refusal(SAVE, saveArgs("joiner", tasks, f)), JSON.stringify([tasks, f])).toBe(
          "MLJL3",
        );
    }));

  it("L1: one person's trouble is a fault of theirs, and stops nobody else's list", () =>
    tx(async () => {
      await twoLists([{ title: "Order a uniform" }]);
      const old = await person({ start_date: day(-20) });
      const bad = await person({ start_date: day(-20) });
      const drift = await person();
      await raw(["worker_checklists", "workers"], async () => {
        await db.query(
          "update public.worker_checklists set counts_from = $2, started_at = now() - interval '61 days' where worker_id = any ($1)",
          [[old, bad], day(-61)],
        );
        await db.query("update public.workers set start_date = $2 where id = any ($1)", [
          [old, bad],
          day(-61),
        ]);
        await db.query("update public.workers set start_date = $2 where id = $1", [drift, day(9)]);
      });
      await db.query(
        `create function pg_temp.broken() returns trigger language plpgsql as $$ begin
           if new.worker_id = '${bad}' then raise exception 'broken'; end if; return new; end $$`,
      );
      await db.query(
        "create trigger broken before insert on public.worker_checklist_events for each row execute function pg_temp.broken()",
      );
      await be("server");
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        closed: 1,
        caught_up: 1,
        failed: 1,
        more: false,
      });
      // Not again and again the same morning.
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        failed: 0,
      });
      await be(null);
      expect(
        await one(
          "select array_agg(worker_id)::text[] as x from private.checklist_faults where organisation_id = $1",
          [org],
        ),
      ).toEqual([bad]);
      expect(await lists(old)).toMatchObject([["joiner", "closed", "time", day(-61)]]);
      expect(await lists(drift)).toMatchObject([["joiner", "open", null, day(9)]]);
    }));
});

describe("M2: an ending waits for nobody's checklist", () => {
  it.each([
    [
      "the person's list",
      "select 1 from public.worker_checklists where organisation_id = $1 for update",
    ],
    [
      "the leaver list being saved",
      "select 1 from public.checklist_templates where organisation_id = $1 for update",
    ],
    ["the morning job", "select public.checklists_daily($1)"],
  ])("while somebody holds %s", async (_name, hold) => {
    const co = randomUUID();
    const worker = randomUUID();
    const template = randomUUID();
    await db.query(
      `insert into public.organisations (id, name, company_code, checklists_enabled) values ($1, 'Lock Co', (
         select string_agg(substr('23456789ABCDEFGHJKMNPQRSTUVWXYZ', 1 + floor(random() * 31)::int, 1), '') from generate_series(1, 6)), true)`,
      [co],
    );
    for (const [id, kind] of [
      [template, "leaver"],
      [randomUUID(), "joiner"],
    ])
      await db.query(
        `with t as (insert into public.checklist_templates (id, organisation_id, kind, name, created_by) values ($1, $2, $3, $3, $4) returning id)
         insert into public.checklist_template_tasks (organisation_id, template_id, version, position, title, responsible, offset_days)
         select $2, t.id, 1, 1, 'Collect the keys', 'hr', 0 from t`,
        [id, co, kind, U.owner],
      );
    await db.query(
      `insert into public.workers (id, organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, $2, 'L-1', 'Musa', 'Bello', 'casual', $3)`,
      [worker, co, today],
    );
    const holder = await pgClient();
    try {
      await holder.query("begin");
      await holder.query(
        "select set_config('request.jwt.claims', '{\"role\": \"service_role\"}', true)",
      );
      await holder.query(hold, [co]);
      const from = Date.now();
      await db.query("set statement_timeout = '8s'");
      await db.query("update public.workers set status = 'ended', end_date = $2 where id = $1", [
        worker,
        today,
      ]);
      expect(Date.now() - from).toBeLessThan(5_000);
      expect(await one("select current_setting('lock_timeout') as x")).toBe("0");
      await holder.query("rollback");
      const waiting = () =>
        one<number>(
          "select count(*)::int as x from private.checklist_faults where organisation_id = $1 and repaired_at is null",
          [co],
        );
      const open = () =>
        one<string[]>(
          "select array_agg(kind) as x from public.worker_checklists where organisation_id = $1 and status = 'open'",
          [co],
        );
      // Either it went through beside the holder, or it is a fault the morning puts right.
      if ((await waiting()) > 0) {
        expect(await open()).toEqual(["joiner"]);
        await tx(async () => {
          await be("server");
          expect(await one("select public.checklists_daily($1) as x", [co])).toMatchObject({
            repaired: 1,
          });
          await be(null);
          expect(await open()).toEqual(["leaver"]);
        });
      } else expect(await open()).toEqual(["leaver"]);
    } finally {
      await db.query("reset statement_timeout");
      await holder.query("rollback").catch(() => undefined);
      await holder.end();
      await db.query("update public.organisations set checklists_enabled = false where id = $1", [
        co,
      ]);
    }
  });
});

describe("whose task it is, and who may tick", () => {
  it("HR and the like tick any; the others their own only", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { title: "For HR" },
        { title: "For the lead", who: "line_manager" },
        { title: "For ops", who: "manager", manager_user_id: U.ops },
        { title: "For finance", who: "manager", manager_user_id: U.finance },
        { title: "For them", who: "person" },
      ]);
      await be(null);
      const w = await person({ start_date: day(-1), line_manager_membership_id: await lead() });
      await startedAgo(w);
      for (const [who, sees, ticks, mine] of [
        ["hr", 5, 5, ["For HR", "For them"]],
        ["admin", 5, 5, []],
        ["owner", 5, 5, []],
        ["ops", 5, 1, ["For ops"]],
        ["lead", 5, 1, ["For the lead"]],
        ["finance", 1, 1, ["For finance"]],
      ] as const) {
        const t = await tasks(who, w);
        expect([t.length, t.filter((x) => x.can_tick).length], who).toEqual([sees, ticks]);
        expect(
          t.filter((x) => x.mine).map((x) => x.title),
          who,
        ).toEqual(mine);
        await be(who);
        const c = await one<{ tasks: number }>("select public.checklist_counts($1) as x", [org]);
        await be(null);
        expect(c.tasks, who).toBe(mine.length);
      }
      expect(await mark("ops", await taskId(w, "For HR"), "done")).toBe("MLJL8");
      expect(await mark("lead", await taskId(w, "For ops"), "done")).toBe("MLJL8");
      expect(await mark("finance", await taskId(w, "For ops"), "done")).toBe("MLJL2");
      expect(await mark("lead2", await taskId(w, "For the lead"), "done")).toBe("MLJL2");
      expect(await mark("ops", await taskId(w, "For ops"), "skip", "Why")).toBe("MLJL8");
      expect(await mark("lead", await taskId(w, "For the lead"), "done")).toBe("none");
      // Another line manager now: the open tasks are theirs at once, and what was ticked stays ticked.
      await db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
        w,
        await lead("lead2"),
      ]);
      expect((await tasks("lead2", w)).find((t) => t.title === "For the lead")).toMatchObject({
        state: "done",
        marked_by: "lead",
      });
      expect(await tasks("lead", w)).toEqual([]);
    }));

  it("a task of somebody who left, lost the role or can't see People goes to HR, then to an owner, and says whose it was", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { title: "For ops", who: "manager", manager_user_id: U.ops },
        { title: "For the lead", who: "line_manager" },
      ]);
      await be(null);
      const w = await person({ start_date: day(-1), line_manager_membership_id: await lead() });
      await startedAgo(w);
      expect(await find("hr", w, "For ops")).toMatchObject({
        who: "manager",
        who_name: "ops",
        was_name: null,
        mine: false,
      });
      await db.query("update public.workers set line_manager_membership_id = null where id = $1", [
        w,
      ]);
      expect(await find("hr", w, "For the lead")).toMatchObject({
        who: "hr",
        was_name: "the line manager",
        mine: true,
      });
      await db.query("delete from public.memberships where user_id = $1", [U.ops]);
      expect(await find("hr", w, "For ops")).toMatchObject({
        who: "hr",
        who_name: null,
        was_name: "ops",
        mine: true,
      });
      await be("hr");
      expect(await one("select public.checklist_counts($1) as x", [org])).toEqual({
        tasks: 2,
        people: 1,
      });
      await be(null);
      await db.query("delete from public.memberships where user_id = any ($1)", [
        [U.hr, U["hr no payroll"], U["admin and hr"], U["admin and hr no payroll"]],
      ]);
      expect(await find("owner", w, "For ops")).toMatchObject({ who: "owner", mine: true });
      expect(await find("admin", w, "For ops")).toMatchObject({
        who: "owner",
        mine: false,
        can_tick: true,
      });
    }));

  it("nobody ticks for their own record: linked, or linked once", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { title: "For HR" },
        { title: "For ops", who: "manager", manager_user_id: U.ops },
        { title: "For them", who: "person" },
      ]);
      await be(null);
      const raw = `insert into public.worker_checklist_events (organisation_id, checklist_id, task_id, worker_id, kind, by_user_id)
        select organisation_id, checklist_id, id, worker_id, 'ticked', $2 from public.worker_checklist_tasks where id = $1`;
      for (const undone of [false, true]) {
        const w = await person();
        await link("ops", w, undone);
        expect(await tasks("ops", w)).toEqual([]);
        expect(await find("hr", w, "For ops")).toMatchObject({ who: "hr", was_name: "ops" });
        for (const title of ["For HR", "For ops", "For them"]) {
          const t = await taskId(w, title);
          expect(await mark("ops", t, "done"), title).toBe("MLJL2");
          expect(await refusal(raw, [t, U.ops]), title).toBe("MLJL6");
        }
        const mine = await person();
        await link("owner", mine, undone);
        const t = await find("owner", mine, "For HR");
        expect([t?.can_tick, t?.can_skip, t?.mine]).toEqual([false, false, false]);
        expect(await mark("owner", t!.task_id, "done")).toBe("MLJL6");
        await be("owner");
        const list = await one<string>(
          "select id as x from public.worker_checklists where worker_id = $1",
          [mine],
        );
        expect(await refusal("select public.stop_checklist($1, $2, 'Why')", [org, list])).toBe(
          "MLJL6",
        );
        await be(null);
        await db.query("set local session_replication_role = replica");
        await db.query("delete from public.manager_clock_links where organisation_id = $1", [org]);
        await db.query(
          "update public.memberships set worker_id = null where organisation_id = $1 and role <> 'worker'",
          [org],
        );
        await db.query("set local session_replication_role = origin");
      }
    }));

  it("the person: their own tasks only, ticked in the app; what they sent says so; what HR ticked HR takes back", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { title: "For HR" },
        { title: "Read the handbook", who: "person" },
        { title: "Buy black shoes", who: "person" },
        { check: "document", document_type_id: types.restricted, who: "person" },
        { check: "bank", who: "person" },
        { check: "contract", who: "person" },
      ]);
      await be(null);
      const w = await person();
      const gone = await person();
      await login("musa", w);
      await login("chidi", gone);
      const mine = async () => {
        await be("musa");
        const r = await one<
          { id: string; title: string; state: string; letter_id: string | null }[]
        >("select public.my_checklist($1) as x", [org]);
        await be(null);
        return Object.fromEntries(r.map((t) => [t.title, t]));
      };
      expect(Object.keys(await mine()).sort()).toEqual(
        [
          "Bank details approved",
          "Buy black shoes",
          "Contract signed",
          "ID copy on file",
          "Read the handbook",
        ].sort(),
      );
      await paper(w, types.restricted, "waiting");
      const letter = await contract(w, "sent");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.bank_detail_changes (organisation_id, worker_id, requested_by, raised_by_worker, bank_name, account_name, bank_account_enc, bank_account_last4)
         values ($1, $2, $3, true, 'Access Bank', 'Musa', '\\x01', '1234')`,
        [org, w, U.musa],
      );
      await db.query("set local session_replication_role = origin");
      const now = await mine();
      expect(now["ID copy on file"]!.state).toBe("sent");
      expect(now["Bank details approved"]!.state).toBe("sent");
      expect(now["Contract signed"]).toMatchObject({ state: "open", letter_id: letter });

      const DO = "select public.mark_my_checklist_task($1, $2, $3)";
      const read = await taskId(w, "Read the handbook");
      await be("musa");
      expect(await refusal(DO, [org, read, true])).toBe("none");
      expect(await refusal(DO, [org, read, false])).toBe("none");
      expect(await refusal(DO, [org, read, true])).toBe("none");
      expect(await refusal(DO, [org, now["Bank details approved"]!.id, true])).toBe("MLJL7");
      await be(null);
      expect(await find("hr", w, "Read the handbook")).toMatchObject({
        state: "done",
        marked_by: "musa",
        marked_by_person: true,
      });
      const shoes = await taskId(w, "Buy black shoes");
      expect(await mark("hr", shoes, "done")).toBe("none");
      await be("musa");
      expect(await refusal(DO, [org, shoes, false])).toBe("MLJL8");
      expect(await refusal(DO, [org, await one<string>("select null::uuid as x"), true])).toBe(
        "MLJL2",
      );
      await be(null);
      const forHr = await taskId(w, "For HR");
      const theirs = await taskId(gone, "Read the handbook");
      await be("musa");
      expect(await refusal(DO, [org, forHr, true])).toBe("MLJL2");
      expect(await refusal(DO, [org, theirs, true])).toBe("MLJL2");
      expect(await refusal("select public.person_checklists($1, $2)", [org, w])).toBe("42501");
      expect(await one("select count(*)::int as x from public.worker_checklist_tasks")).toBe(0);
      await be(null);
      // One notice in the app, and it says nothing of what.
      expect(
        (
          await db.query(
            "select title, body from public.inbox_items where worker_id = $1 and kind = 'checklist'",
            [w],
          )
        ).rows,
      ).toEqual([{ title: "A few things to do as you join", body: "Open your list in the app." }]);
      // Left: nothing opens, though the session were still alive.
      await end(gone);
      await be("chidi");
      expect(await refusal("select public.my_checklist($1)", [org])).not.toBe("none");
      expect(await refusal(DO, [org, theirs, true])).not.toBe("none");
    }));

  it("refuses to give a task to somebody whose role doesn't show it", () =>
    tx(async () => {
      await be("hr");
      const bad = async (kind: string, t: TaskIn) => refusal(SAVE, saveArgs(kind, [t]));
      expect(await bad("joiner", { check: "contract", who: "line_manager" })).toBe("MLJL3");
      expect(await bad("joiner", { check: "bank", who: "line_manager" })).toBe("MLJL3");
      expect(
        await bad("joiner", {
          check: "document",
          document_type_id: types.restricted,
          who: "line_manager",
        }),
      ).toBe("MLJL3");
      expect(
        await bad("joiner", { check: "document", document_type_id: types.hrOnly, who: "person" }),
      ).toBe("MLJL3");
      expect(
        await bad("joiner", { check: "contract", who: "manager", manager_user_id: U.admin }),
      ).toBe("MLJL3");
      expect(
        await bad("leaver", {
          check: "final_pay",
          who: "manager",
          manager_user_id: U["hr no payroll"],
        }),
      ).toBe("MLJL3");
      expect(
        await bad("leaver", { check: "final_pay", who: "manager", manager_user_id: U.finance }),
      ).toBe("none");
      expect(
        await bad("joiner", { title: "x", who: "manager", manager_user_id: U["admin no people"] }),
      ).toBe("MLJL3");
      expect(await bad("joiner", { title: "x", who: "manager", manager_user_id: U.stranger })).toBe(
        "MLJL3",
      );
      expect(await bad("leaver", { title: "x", who: "person" })).toBe("MLJL3");
      expect(await bad("leaver", { check: "bank" })).toBe("MLJL3");
      expect(await bad("joiner", { title: "Call 08031234567" })).toBe("MLJL3");
      expect(await bad("joiner", { title: "x", days: 61 })).toBe("MLJL3");
      expect(await refusal(SAVE, saveArgs("joiner", []))).toBe("MLJL5");
      expect(
        await refusal(
          SAVE,
          saveArgs(
            "joiner",
            Array.from({ length: 31 }, () => ({ title: "x" })),
          ),
        ),
      ).toBe("MLJL5");
      expect(await refusal(SAVE, saveArgs("joiner", [{ check: "bank" }, { check: "bank" }]))).toBe(
        "MLJL3",
      );
      for (const who of ["ops", "finance", "lead"]) {
        await be(who);
        expect(await refusal(SAVE, saveArgs("joiner", [{ title: "x" }])), who).toBe("42501");
      }
    }));

  it("a type made stricter, and a role that hides Payroll since, take the task away from who had it", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { check: "document", document_type_id: types.team, who: "line_manager" },
      ]);
      await be(null);
      const w = await person({ start_date: day(-2), line_manager_membership_id: await lead() });
      expect(await tasks("lead", w)).toMatchObject([{ mine: true }]);
      await db.query(
        "update public.document_types set restricted = true, manager_reads = false where id = $1",
        [types.team],
      );
      expect(await tasks("lead", w)).toEqual([]);
      expect(await tasks("hr", w)).toMatchObject([
        { who: "hr", was_name: "the line manager", mine: true },
      ]);
    }));
});

describe("the daily job, the morning email, off, Lira and copies", () => {
  it("closes a list 60 days after its date, and says what was left", () =>
    tx(async () => {
      await twoLists([{ title: "Order a uniform" }]);
      const w = await person({ start_date: day(-20) });
      await raw(["worker_checklists"], async () => {});
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.worker_checklists set counts_from = $2, started_at = now() - interval '61 days' where worker_id = $1",
        [w, day(-61)],
      );
      await db.query("update public.workers set start_date = $2 where id = $1", [w, day(-61)]);
      await db.query("set local session_replication_role = origin");
      await be("server");
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        closed: 1,
      });
      await be(null);
      const [l] = await seen("hr", w);
      expect(l).toMatchObject({ status: "closed", ended_why: "time" });
      expect(l!.tasks[0]).toMatchObject({ state: "open", late: false, can_tick: false });
      expect(await mark("hr", l!.tasks[0]!.task_id, "done")).toBe("MLJL2");
      await be("hr");
      expect(await refusal("select public.checklists_daily($1)", [org])).toBe("42501");
    }));

  it("tells each named manager of tasks they can open, until the email went; System health counts the late ones", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { title: "One", who: "manager", manager_user_id: U.ops },
        { title: "Two", who: "manager", manager_user_id: U.ops },
        { title: "Three", who: "manager", manager_user_id: U.finance },
      ]);
      await be(null);
      const first = await person();
      await person();
      await db.query("delete from public.memberships where user_id = $1", [U.finance]);
      type Tell = { user_id: string; tasks: number; people: number; lists: string[] };
      const tell = async () => {
        await be("server");
        const companies = await db.query("select * from public.checklists_companies()");
        const r = await one<Tell[]>("select public.checklists_to_tell($1) as x", [org]);
        await be(null);
        return { due: JSON.stringify(companies.rows).includes(org), r };
      };
      const untold = () =>
        one<number>(
          "select count(distinct checklist_id)::int as x from private.checklists_untold($1) where started_at < now() - interval '1 day'",
          [org],
        );
      const one_ = await tell();
      expect(one_.due).toBe(true);
      expect(one_.r).toMatchObject([{ user_id: U.ops, tasks: 4, people: 2 }]);
      // The email didn't go: the same again, and it counts once a day has passed.
      expect((await tell()).r).toMatchObject([{ user_id: U.ops, tasks: 4 }]);
      expect(await untold()).toBe(0);
      await raw(["worker_checklists"], () =>
        db.query(
          "update public.worker_checklists set started_at = now() - interval '2 days' where organisation_id = $1",
          [org],
        ),
      );
      expect(await untold()).toBe(2);
      await be("server");
      await db.query("select public.checklists_told($1, $2, $3)", [org, U.ops, one_.r[0]!.lists]);
      await be(null);
      expect(await untold()).toBe(0);
      expect(await tell()).toEqual({ due: false, r: [] });
      // Done before the morning: nothing to say.
      const w = await person();
      for (const t of ["One", "Two"])
        expect(await mark("ops", await taskId(w, t), "done")).toBe("none");
      expect((await tell()).r).toEqual([]);
      expect(await lists(first)).toHaveLength(1);
      for (const who of ["hr", "owner"]) {
        await be(who);
        for (const sql of [
          "checklists_to_tell($1)",
          "checklists_told($1, $1, '{}')",
          "checklists_daily($1)",
        ])
          expect(await refusal(`select public.${sql}`, [org]), sql).toBe("42501");
      }
    }));

  it("the morning email counts what Home counts", () =>
    tx(async () => {
      await be("hr");
      await save("joiner", [
        { check: "contract" },
        { title: "For HR" },
        { title: "For the lead", who: "line_manager" },
      ]);
      await be(null);
      await startedAgo(
        await person({ start_date: day(-3), line_manager_membership_id: await lead() }),
      );
      for (const [who, count] of [
        ["hr", 2],
        ["lead", 1],
        ["admin", 0],
        ["owner", 0],
        ["admin no people", 0],
      ] as const) {
        await be("server");
        const f = await one<Record<string, number>>(
          "select public.daily_digest_facts($1, $2, array['checklists'], false, null, null, null, null, null) as x",
          [org, U[who]],
        );
        expect(f.checklist_tasks, who).toBe(count);
      }
    }));

  it("off: nothing starts, nothing is read or written, nothing is lost; back on, the job catches up", () =>
    tx(async () => {
      const { j } = await twoLists();
      const w = await person();
      const t = await taskId(w, "Order a uniform");
      await db.query("update public.organisations set checklists_enabled = false where id = $1", [
        org,
      ]);
      expect(await lists(await person())).toEqual([]);
      await end(w, day(2));
      expect(await mark("hr", t, "done")).toBe("MLAR1");
      await be("hr");
      for (const [sql, args] of [
        ["select public.person_checklists($1, $2)", [org, w]],
        ["select public.checklists_page($1, 'open')", [org]],
        ["select public.checklist_counts($1)", [org]],
        ["select public.checklist_settings($1)", [org]],
        ["select public.start_checklist($1, $2, $3)", [org, w, j]],
        [SAVE, saveArgs("joiner", [{ title: "x" }])],
      ] as const)
        expect(await refusal(sql, args as unknown[]), sql).toBe("MLAR1");
      expect(await one("select count(*)::int as x from public.worker_checklists")).toBe(0);
      await be(null);
      await db.query("update public.organisations set checklists_enabled = true where id = $1", [
        org,
      ]);
      await be("server");
      expect(await one("select public.checklists_daily($1) as x", [org])).toMatchObject({
        caught_up: 1,
        repaired: 0,
      });
      await be(null);
      expect(await lists(w)).toEqual([["joiner", "closed", "left", today]]);
    }));

  it("turning it on gives two starter lists, once, that fit any company", () =>
    tx(async () => {
      const turn = "select public.set_staff_part($1, 'checklists', $2)";
      await db.query("update public.organisations set checklists_enabled = false where id = $1", [
        org,
      ]);
      await be("owner");
      await db.query(turn, [org, true]);
      await db.query(turn, [org, false]);
      await db.query(turn, [org, true]);
      const s = await one<{
        templates: { name: string; tasks: unknown[] }[];
        managers: { user_id: string; checks: string[] }[];
      }>("select public.checklist_settings($1) as x", [org]);
      expect(s.templates.map((x) => [x.name, x.tasks.length])).toEqual([
        ["Joining", 8],
        ["Leaving", 5],
      ]);
      expect(s.managers.map((m) => m.user_id)).not.toContain(U["admin no people"]);
      expect(s.managers.find((m) => m.user_id === U.admin)!.checks).not.toContain("contract");
      await be(null);
      expect(await lists(await person())).toHaveLength(1);
    }));

  it("Lira may read what is left, and tick or skip one ordinary task; nothing else", () =>
    tx(async () => {
      const { j } = await twoLists();
      const w = await person();
      const mine = await person();
      await link("hr", mine);
      const lira = '{"x-metalira-lira-card": "1"}';
      await be("hr", lira);
      const left = await one<{
        people: number;
        rows: { worker_id: string; left: { task: string }[] }[];
      }>("select public.checklists_left($1) as x", [org]);
      expect(left.rows.map((r) => r.worker_id)).toEqual([w]);
      await be(null);
      expect(await mark("hr", await taskId(w, "Order a uniform"), "done", null, lira)).toBe("none");
      expect(await mark("hr", await taskId(w, "Order a uniform"), "not_done", null, lira)).toBe(
        "MLJL0",
      );
      expect(
        await mark("hr", await taskId(w, "Show them round"), "skip", "Knows the site", lira),
      ).toBe("none");
      expect(await mark("hr", await taskId(w, "Bank details approved"), "skip", "Why", lira)).toBe(
        "MLJL0",
      );
      await be("hr", lira);
      const list = await one<string>(
        "select id as x from public.worker_checklists where worker_id = $1",
        [w],
      );
      expect(await refusal("select public.stop_checklist($1, $2, 'Why')", [org, list])).toBe(
        "MLJL0",
      );
      expect(await refusal("select public.start_checklist($1, $2, $3)", [org, w, j])).toBe("MLJL0");
      expect(await refusal(SAVE, saveArgs("joiner", [{ title: "x" }]))).toBe("MLJL0");
      expect(
        await refusal("select public.archive_checklist_template($1, $2, true)", [org, j]),
      ).toBe("MLJL0");
      await be("admin", lira);
      expect(
        JSON.stringify(await one("select public.checklists_left($1) as x", [org])),
      ).not.toMatch(/Contract/);
    }));

  it("copies: with Checklists off too; a super admin's leaves out their own; a closed company's go with it", () =>
    tx(async () => {
      await twoLists();
      const w = await person();
      const mine = await person();
      await link("superAdmin", mine);
      expect(await mark("hr", await taskId(w, "Order a uniform"), "done")).toBe("none");
      await db.query(
        "update public.organisations set checklists_enabled = false, staff_parts_used = array['checklists'] where id = $1",
        [org],
      );
      for (const [who, kind, about, people] of [
        ["owner", "company", null, [w, mine]],
        ["superAdmin", "company", null, [w]],
        ["hr", "worker", w, [w]],
      ] as const) {
        await be(who);
        const id = await one<string>(
          "select public.begin_data_export($1::uuid, $2::text, $3::uuid) as x",
          [org, kind, about],
        );
        for (const table of [
          "worker_checklists",
          "worker_checklist_tasks",
          "worker_checklist_events",
        ]) {
          const { rows } = await db.query<{ x: { worker_id: string } }>(
            "select x from public.data_export_rows($1::uuid, $2::text, $3::text, $4::text, null, 0, 1000) x",
            [id, kind, table, kind === "worker" ? "worker_id" : null],
          );
          expect([...new Set(rows.map((r) => r.x.worker_id))].sort(), `${who} ${table}`).toEqual(
            [...people].sort(),
          );
        }
        await be(null);
      }
      await db.query("update public.organisations set checklists_enabled = true where id = $1", [
        org,
      ]);
      await db.query(
        "insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on) values ($1, $2, current_date - 400, current_date - 35)",
        [org, U.owner],
      );
      await db.query(
        "insert into private.checklist_faults (organisation_id, worker_id, code) values ($1, $2, 'x')",
        [org, w],
      );
      await be("server");
      expect(await refusal("select public.delete_company_data($1, $1)", [org])).toBe("none");
      await be(null);
      for (const table of [
        "public.worker_checklists",
        "public.worker_checklist_events",
        "public.checklist_templates",
        "private.checklist_faults",
      ])
        expect(
          await one(`select count(*)::int as x from ${table} where organisation_id = $1`, [org]),
          table,
        ).toBe(0);
    }));

  it("leaves the app's other checklists open to those who use them, and its own to nobody else", async () => {
    const { rows } = await db.query<{ name: string; open: boolean }>(
      `select p.oid::regprocedure::text as name, has_function_privilege('authenticated', p.oid, 'execute') as open
       from pg_proc p where p.pronamespace = 'public'::regnamespace and p.proname ~ 'checklist' order by 1`,
    );
    const open = rows.filter((r) => r.open).map((r) => r.name.replace(/\(.*/, ""));
    for (const older of [
      "dismiss_setup_checklist",
      "dismiss_company_checklist",
      "save_project_checklist_item",
      "tick_project_checklist_item",
    ])
      expect(open).toContain(older);
    expect(rows.filter((r) => !r.open).map((r) => r.name.replace(/\(.*/, ""))).toEqual([
      "checklists_companies",
      "checklists_daily",
      "checklists_to_tell",
      "checklists_told",
    ]);
  });

  it("final pay is released with tasks open: nothing in payroll reads a checklist", () =>
    tx(async () => {
      const readers = await one<string[]>(
        `select array_agg(p.proname::text order by p.proname) as x from pg_proc p join pg_namespace s on s.oid = p.pronamespace
         where s.nspname in ('public', 'private') and p.proname !~ 'checklist'
           and p.prosrc ~ '(worker_checklist|checklist_template|checklist_view|checklist_counts|checklist_fault)'`,
      );
      expect(readers).toEqual([
        "audit_part",
        "daily_digest_facts",
        "data_export_rows",
        "data_export_worker_audit",
        "hidden_final_pay_task_ids",
        "leaver_tasks_open",
        "log_audit",
        "platform_admin_system_health",
        "set_staff_part",
      ]);
    }));
});

describe("1,500 people", () => {
  it(
    "stays quick with and without fresh statistics",
    () =>
      tx(async () => {
        await db.query("update public.organisations set equipment_enabled = true where id = $1", [
          org,
        ]);
        await twoLists(EVERYTHING, [
          { title: "Collect the keys" },
          { title: "Close the email account" },
          { check: "equipment" },
          { check: "final_pay" },
        ]);
        const m = await lead();
        const times: Record<string, number> = {};
        const time = async (name: string, sql: string, args: unknown[] = []) => {
          const t = performance.now();
          await db.query(sql, args);
          times[name] = Math.round(performance.now() - t);
        };
        await time(
          "add 1,500",
          `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date, line_manager_membership_id)
         select $1, 'P-' || g, 'Person', 'Of' || g, 'casual', $2::date - (g % 30), case when g % 30 = 0 then $3::uuid end from generate_series(1, 1500) g`,
          [org, today, m],
        );
        const started = () =>
          one<number>(
            "select count(*)::int as x from public.worker_checklists where organisation_id = $1",
            [org],
          );
        const atOnce = await started();
        expect(atOnce).toBeGreaterThan(0);
        expect(atOnce).toBeLessThanOrEqual(200);
        await be("server");
        await time("100 of the rest", "select public.checklists_daily($1)", [org]);
        await be(null);
        expect(await started()).toBe(atOnce + 100);
        await be("server");
        let calls = 1;
        let more = true;
        while (more && (calls += 1) < 30)
          more = (await one<{ more: boolean }>("select public.checklists_daily($1) as x", [org]))
            .more;
        await be(null);
        expect(await started()).toBe(1500);
        const round = async (tag: string) => {
          await be("hr");
          await time(`page ${tag}`, "select public.checklists_page($1, 'open')", [org]);
          await time(`home ${tag}`, "select public.checklist_counts($1)", [org]);
          await time(`Lira ${tag}`, "select public.checklists_left($1)", [org]);
          await be("lead");
          await time(`line manager ${tag}`, "select public.checklists_page($1, 'open')", [org]);
          await be("server");
          await time(`daily ${tag}`, "select public.checklists_daily($1)", [org]);
          await be(null);
        };
        await round("before");
        for (const t of [
          "workers",
          "worker_checklists",
          "worker_checklist_tasks",
          "worker_checklist_events",
        ])
          await db.query(`analyze public.${t}`);
        await round("after");
        // Half of them have something of the company's.
        await db.query(
          `with k as (insert into public.equipment_kinds (organisation_id, name, created_by) values ($1, 'Radio', $2) returning id),
           w as (select id, row_number() over (order by id) as n from public.workers where organisation_id = $1 and staff_id like 'P-%'),
           i as (insert into public.equipment_items (organisation_id, kind_id, counted, name, tag, created_by)
             select $1, k.id, false, 'Radio', 'R-' || g, $2 from k, generate_series(1, 1500) g returning id, tag)
           insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
           select $1, i.id, 'given', w.id, $2, gen_random_uuid() from i join w on i.tag = 'R-' || w.n where w.n <= 750`,
          [org, U.hr],
        );
        await time(
          "end 200",
          "update public.workers set status = 'ended', end_date = $2 where organisation_id = $1 and staff_id ~ '^P-[0-9]{1,2}$|^P-1[0-9][0-9]$'",
          [org, today],
        );
        // Everybody else leaves too.
        await db.query(
          "update public.workers set status = 'ended', end_date = $2 where organisation_id = $1 and status = 'active'",
          [org, today],
        );
        await be("server");
        for (let i = 0; i < 30; i += 1)
          if (
            !(await one<{ more: boolean }>("select public.checklists_daily($1) as x", [org])).more
          )
            break;
        await round("all leavers, before");
        for (const t of [
          "equipment_items",
          "equipment_movements",
          "workers",
          "worker_checklists",
          "worker_checklist_tasks",
        ])
          await db.query(`analyze public.${t}`);
        await round("all leavers, after");
        console.info("checklists with 1,500 people (ms):", JSON.stringify(times));
        for (const [name, ms] of Object.entries(times))
          expect(ms, name).toBeLessThan(/add/.test(name) ? 60_000 : 10_000);
      }),
    400_000,
  );
});
