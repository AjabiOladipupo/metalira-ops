/**
 * Slice 14.6: team chat's safety and records (docs/PHASE_14.md "14.6 design").
 * - A report keeps its own copy, whatever happens to the message. Owners and HR see it, never the
 *   person it is about, whatever their role or login; nothing tells who made it. Each step is an event.
 * - Someone taken out of a group can still report it for 7 days, and is shown no words.
 * - Blocks are one to one, never HR or a boss, and tell nobody.
 * - One's own messages are one's own to download; nobody else's copy holds them.
 * - Messages go after 12 months in small steps, never under a hold, and without a hole or a false unread.
 * - The notice's reading, closing screens, group names.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import { adminClient, liveClaims, pgClient } from "./helpers/supabase";

let db: pg.Client;
let org: string;
const U: Record<string, string> = {};
const W: Record<string, string> = {};
const M: Record<string, string> = {};

const id = async (sql: string, params: unknown[]) =>
  (await db.query<{ id: string }>(sql, params)).rows[0]!.id;

async function login(name: string): Promise<string> {
  U[name] = randomUUID();
  await db.query(
    `insert into auth.users (id, instance_id, aud, role, email, email_confirmed_at,
       raw_app_meta_data, raw_user_meta_data, created_at, updated_at)
     values ($1::uuid, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated',
       'safety-' || $1::text || '@example.test', now(),
       jsonb_build_object('password_set_at', now() + interval '1 second'),
       jsonb_build_object('full_name', $2::text), now(), now())`,
    [U[name], `${name} Manager`],
  );
  return U[name];
}

async function manager(name: string, role: string, company = org) {
  M[name] = await id(
    `insert into public.memberships (organisation_id, user_id, role)
     values ($1, $2, $3::public.membership_role) returning id::text`,
    [company, await login(name), role],
  );
}

async function worker(name: string, at: { boss?: string; bossMember?: string } = {}) {
  W[name] = await id(
    `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type,
       start_date, line_manager_worker_id, line_manager_membership_id)
     values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06', $4, $5) returning id::text`,
    [
      org,
      `CS-${randomUUID().slice(0, 8)}`,
      name,
      at.boss ? W[at.boss] : null,
      at.bossMember ? M[at.bossMember] : null,
    ],
  );
  await db.query(
    "insert into public.memberships (organisation_id, user_id, role, worker_id) values ($1, $2, 'worker', $3)",
    [org, await login(name), W[name]],
  );
}

type Extra = { channel?: string };
async function as<T extends pg.QueryResultRow>(
  name: string,
  sql: string,
  params: unknown[] = [],
  extra: Extra = {},
): Promise<T[]> {
  await db.query("begin");
  try {
    const claims = await liveClaims(db, { sub: U[name]!, role: "authenticated" });
    await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    if (extra.channel) {
      await db.query("select set_config('metalira.audit_channel', $1, true)", [extra.channel]);
    }
    await db.query("set local role authenticated");
    const { rows } = await db.query<T>(sql, params);
    await db.query("commit");
    return rows;
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

async function codeOf(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "none";
  } catch (error) {
    return (error as { code?: string }).code ?? String(error);
  }
}

const one = async <T>(who: string, fn: string, ...args: unknown[]): Promise<T> =>
  (
    await as<{ r: T }>(
      who,
      `select public.${fn}(${["$1", ...args.map((_, i) => `$${i + 2}`)].join(", ")}) as r`,
      [org, ...args],
    )
  )[0]!.r;
const send = (who: string, chat: string, body: string) =>
  one<{ id: string; seq: number }>(who, "chat_send", chat, randomUUID(), body);
const direct = (from: string, to: string) => one<string>(from, "chat_start_direct", U[to]);
const group = (from: string, people: string[], title = "Night team") =>
  one<string>(
    from,
    "chat_create_group",
    title,
    people.map((p) => U[p]),
  );
const report = (
  who: string,
  message: string,
  reason = "bullying",
  note: string | null = null,
  around = false,
) => one<string>(who, "chat_report", message, reason, note, around);
interface Report {
  about_name: string;
  reporter_name: string;
  can_close: boolean;
  closed_at: string | null;
  messages: {
    id: string;
    can_remove: boolean;
    sender_name: string;
    body: string;
    versions: { body: string }[];
    reported: boolean;
    removed_at: string | null;
  }[];
  events: { actor_name: string; action: string; note: string | null }[];
}
const openReport = (who: string, reportId: string) =>
  one<Report>(who, "chat_report_open", reportId);
const listed = async (who: string, closed = false) =>
  (
    await as<{ id: string }>(who, "select * from public.chat_reports_list($1, $2)", [org, closed])
  ).map((r) => r.id);
const act = (
  who: string,
  reportId: string,
  action: string,
  note: string | null = null,
  message: string | null = null,
) => one<boolean>(who, "chat_report_act", reportId, action, note, message);
const removeIt = (who: string, reportId: string, message: string) =>
  act(who, reportId, "remove", null, message);
const claim = async (reportId: string) =>
  (await adminClient().rpc("claim_chat_report_email", { p_report_id: reportId })).data!.map(
    (r) => r.user_id,
  );
/** The reports a person made no longer count towards their day. */
const freshDay = (who: string) =>
  aside([
    "update private.chat_reports set created_at = created_at - interval '2 days', notified_at = notified_at - interval '2 days' where reporter_user_id = $1",
    [U[who]],
  ]);
const setRole = (who: string, role: string) =>
  aside([
    `update public.memberships set role = $2::public.membership_role,
       packs = array[$2]::public.membership_role[] where id = $1`,
    [M[who], role],
  ]);
interface Left {
  conversation_id: string;
  title: string | null;
  writers: { user_id: string; name: string; someone: boolean }[];
}
const leftGroups = (who: string) =>
  as<Left & pg.QueryResultRow>(who, "select * from public.chat_left_groups($1)", [org]);
const reportLeft = (who: string, chat: string, about: string, around = false) =>
  one<string>(who, "chat_report_left", chat, U[about], "bullying", null, around);

const GUARDED = [
  "public.chat_messages",
  "public.chat_members",
  "private.chat_message_history",
  "private.chat_reports",
  "public.manager_clock_links",
  "public.audit_log",
];

/** Setup with triggers and foreign keys aside: the guards that always fire too. */
async function aside(...steps: [sql: string, params: unknown[]][]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    const always = await db.query<{ t: string; g: string }>(
      `select tgrelid::regclass::text as t, quote_ident(tgname) as g from pg_trigger
       where tgenabled = 'A' and tgrelid = any ($1::regclass[])`,
      [GUARDED],
    );
    for (const { t, g } of always.rows) await db.query(`alter table ${t} disable trigger ${g}`);
    for (const [sql, params] of steps) await db.query(sql, params);
    for (const { t, g } of always.rows)
      await db.query(`alter table ${t} enable always trigger ${g}`);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

beforeAll(async () => {
  db = await pgClient();
  org = randomUUID();
  await db.query(
    "insert into public.organisations (id, name, chat_mode) values ($1, 'Safety Test Ltd', 'everyone')",
    [org],
  );
  for (const [name, role] of [
    ["owner", "owner"],
    ["superadmin", "super_admin"],
    ["hr", "hr"],
    ["hr2", "hr"],
    ["finance", "finance"],
    ["ops", "ops_manager"],
    ["line", "line_manager"],
  ] as const) {
    await manager(name, role);
  }
  await worker("sule", { bossMember: "line" });
  for (const name of ["ada", "bola", "chidi"]) await worker(name, { boss: "sule" });
}, 60_000);

afterAll(async () => {
  await db?.end();
});

// These tests send more than one person may in a minute.
beforeEach(() =>
  aside(
    [
      "update public.chat_messages set created_at = created_at - interval '2 minutes' where organisation_id = $1",
      [org],
    ],
    [
      "update private.chat_message_history set changed_at = changed_at - interval '2 minutes' where organisation_id = $1",
      [org],
    ],
  ),
);

describe("a report", () => {
  it("keeps the words and every version before, of a message edited and then removed", async () => {
    const chat = await direct("ada", "bola");
    const bad = await send("bola", chat, "First words");
    await one("bola", "chat_edit_message", bad.id, "Second words");
    await one("bola", "chat_remove_message", bad.id);
    expect(await one("ada", "chat_report_check", bad.id)).toBe(true);
    const made = await report("ada", bad.id, "threat", "He says this every day");
    const seen = await openReport("hr", made);
    expect(seen).toMatchObject({
      about_name: "bola Worker",
      reporter_name: "ada Worker",
      can_close: true,
    });
    expect(seen.messages).toHaveLength(1);
    expect(seen.messages[0]).toMatchObject({
      body: "Second words",
      versions: [{ body: "First words" }],
      reported: true,
      can_remove: false,
    });
    expect(seen.messages[0]!.removed_at).not.toBeNull();
  });

  it("holds only that message, unless the reporter adds those around it that they can read", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    for (let i = 1; i <= 4; i += 1) await send("ops", chat, `Before ${i}`);
    await one("ops", "chat_add_members", chat, [U.chidi]);
    await send("ops", chat, "Chidi reads from here");
    const bad = await send("bola", chat, "Bad words");
    await send("ada", chat, "After");
    const alone = await openReport("hr", await report("ada", bad.id));
    expect(alone.messages.map((m) => m.body)).toEqual(["Bad words"]);
    const around = await openReport("hr", await report("chidi", bad.id, "other", null, true));
    expect(around.messages.map((m) => [m.body, m.reported])).toEqual([
      ["Chidi reads from here", false],
      ["Bad words", true],
      ["After", false],
    ]);
  });

  it("is refused for one's own message, one not there for them, twice, and through Lira", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    const early = await send("bola", chat, "Before chidi");
    await one("ops", "chat_add_members", chat, [U.chidi]);
    expect(await codeOf(report("bola", early.id))).toBe("MLCH4");
    expect(await codeOf(report("chidi", early.id))).toBe("MLCH4");
    expect(await codeOf(report("line", early.id))).toBe("MLCH4");
    expect(await codeOf(report("ada", early.id, "because"))).toBe("22023");
    expect(await codeOf(report("ada", early.id))).toBe("none");
    expect(await codeOf(report("ada", early.id))).toBe("MLCHL");
    expect(
      await codeOf(
        as("ada", "select public.chat_report($1, $2, 'other')", [org, early.id], {
          channel: "lira",
        }),
      ),
    ).toBe("MLCH0");
  });

  it("is for owners, super admins and HR; nobody else, and no table or export gives it", async () => {
    const chat = await direct("ada", "chidi");
    const bad = await send("chidi", chat, "Unkind");
    const made = await report("ada", bad.id);
    for (const who of ["owner", "superadmin", "hr", "hr2"]) {
      expect(await listed(who), who).toContain(made);
    }
    for (const who of ["finance", "ops", "line", "ada", "chidi"]) {
      expect(await codeOf(listed(who)), who).toBe("42501");
      expect(await codeOf(openReport(who, made)), who).toBe("42501");
      expect(await codeOf(one(who, "chat_reports_waiting")), who).toBe("42501");
    }
    for (const table of [
      "chat_reports",
      "chat_report_copies",
      "chat_report_events",
      "chat_blocks",
      "chat_notice_readings",
    ]) {
      expect(await codeOf(as("owner", `select * from private.${table}`)), table).toBe("42501");
    }
  });

  it("is never seen by the person it is about, whatever their role: not it, its number or its email", async () => {
    const chat = await direct("ops", "hr");
    const bad = await send("hr", chat, "Words of the only HR");
    const before = await one<number>("hr", "chat_reports_waiting");
    const made = await report("ops", bad.id);
    expect(await one<number>("hr", "chat_reports_waiting")).toBe(before);
    expect(await listed("hr")).not.toContain(made);
    // The same refusal as for one that isn't there.
    expect(await codeOf(openReport("hr", made))).toBe("MLCHM");
    expect(await codeOf(openReport("hr", randomUUID()))).toBe("MLCHM");
    expect(await codeOf(act("hr", made, "close", "Nothing in it"))).toBe("MLCHM");
    const told = await adminClient().rpc("claim_chat_report_email", { p_report_id: made });
    expect(told.data!.map((r) => r.user_id).sort()).toEqual([U.owner, U.superadmin, U.hr2].sort());
    // Once.
    expect(
      (await adminClient().rpc("claim_chat_report_email", { p_report_id: made })).data,
    ).toEqual([]);
    expect(
      await codeOf(as("owner", "select * from public.claim_chat_report_email($1)", [made])),
    ).toBe("42501");
  });

  it("two logins of one person are one person", async () => {
    // hr2's manager login holds the employee record that sule's phone login once did.
    const link = randomUUID();
    await aside([
      `insert into public.manager_clock_links (id, organisation_id, worker_id, manager_user_id, membership_id,
         status, requested_by, expires_at, accepted_at, closed_at, closed_by, close_reason)
       values ($1, $2, $3, $4, $5, 'unlinked', $4, now() + interval '1 day', now(), now(), $4, 'unlinked')`,
      [link, org, W.sule, U.hr2, M.hr2],
    ]);
    try {
      const chat = await direct("ada", "sule");
      const made = await report("ada", (await send("sule", chat, "From the phone app")).id);
      expect(await codeOf(openReport("hr2", made))).toBe("MLCHM");
      expect(await listed("hr2")).not.toContain(made);
      expect(await codeOf(openReport("hr", made))).toBe("none");
    } finally {
      await aside(["delete from public.manager_clock_links where id = $1", [link]]);
    }
  });

  it("says first when nobody could look at it, and waits", async () => {
    const chat = await direct("ops", "owner");
    const bad = await send("owner", chat, "From the owner");
    const others = [
      ["superadmin", "super_admin"],
      ["hr", "hr"],
      ["hr2", "hr"],
    ] as const;
    for (const [who] of others) await setRole(who, "line_manager");
    try {
      expect(await one("ops", "chat_report_check", bad.id)).toBe(false);
      const made = await report("ops", bad.id);
      expect(await listed("owner")).not.toContain(made);
      expect(
        (await adminClient().rpc("claim_chat_report_email", { p_report_id: made })).data,
      ).toEqual([]);
    } finally {
      for (const [who, role] of others) await setRole(who, role);
    }
    expect(await one("ops", "chat_report_check", bad.id)).toBe(true);
  });

  it("is handled in steps nobody edits; the reporter is told only that someone looked", async () => {
    const chat = await direct("ada", "bola");
    const bad = await send("bola", chat, "Take this away");
    const made = await report("ada", bad.id);
    await openReport("hr", made);
    expect(await codeOf(act("hr", made, "close"))).toBe("22023");
    expect(await act("hr", made, "note", "Spoke to both")).toBe(true);
    expect(await removeIt("hr", made, bad.id)).toBe(true);
    const page = await as<{ id: string; body: string | null; removed_at: string | null }>(
      "ada",
      "select * from public.chat_messages_page($1, $2)",
      [org, chat],
    );
    expect(page.find((m) => m.id === bad.id)).toMatchObject({ body: null });
    expect(await removeIt("hr", made, bad.id)).toBe(false);
    // Whoever removed it is on the record, and it isn't on the writer's count for the minute.
    expect(
      (
        await db.query(
          "select changed_by from private.chat_message_history where message_id = $1 and change = 'removed'",
          [bad.id],
        )
      ).rows,
    ).toEqual([{ changed_by: U.hr }]);
    const mine = async (who: string) =>
      (
        await one<{ my_reports: { message_id: string; closed: boolean }[] }>(
          who,
          "chat_conversation",
          chat,
        )
      ).my_reports.filter((r) => r.message_id === bad.id);
    expect(await mine("ada")).toEqual([{ message_id: bad.id, closed: false }]);
    expect(await act("hr", made, "close", "Warned")).toBe(true);
    expect(await mine("ada")).toEqual([{ message_id: bad.id, closed: true }]);
    // The person it is about learns nothing of it.
    expect(await mine("bola")).toEqual([]);
    const seen = await openReport("owner", made);
    expect(seen.events.map((e) => [e.actor_name, e.action, e.note])).toEqual([
      ["hr Manager", "opened", null],
      ["hr Manager", "note", "Spoke to both"],
      ["hr Manager", "message_removed", null],
      ["hr Manager", "closed", "Warned"],
      ["owner Manager", "opened", null],
    ]);
    // The words are still in the report.
    expect(seen.messages[0]!.body).toBe("Take this away");
    expect(await codeOf(act("hr", made, "note", "More"))).toBe("MLCHM");
    expect(await listed("hr")).not.toContain(made);
    expect(await listed("hr", true)).toContain(made);
    for (const sql of [
      "update private.chat_report_events set note = 'x' where report_id = $1",
      "delete from private.chat_report_events where report_id = $1",
      "update private.chat_report_copies set body = 'x' where report_id = $1",
      "update private.chat_reports set reason = 'other' where id = $1",
      "delete from private.chat_reports where id = $1",
    ]) {
      expect(await codeOf(db.query(sql, [made])), sql).toBe("MLCHD");
    }
  });

  it("one's own report is closed by someone else while there is someone", async () => {
    const chat = await direct("hr", "ada");
    const made = await report("hr", (await send("ada", chat, "Rude to HR")).id);
    expect((await openReport("hr", made)).can_close).toBe(false);
    expect(await codeOf(act("hr", made, "close", "Mine"))).toBe("MLCHN");
    expect(await codeOf(act("hr2", made, "close", "Looked at"))).toBe("none");
  });

  it("the activity log says that one was opened or closed, never made, whose or about whom", async () => {
    const { rows } = await db.query<{
      action: string;
      entity_id: string | null;
      before: unknown;
      after: unknown;
    }>(
      "select action, entity_id, before, after from public.audit_log where organisation_id = $1 and action like 'chat.report%'",
      [org],
    );
    expect(new Set(rows.map((r) => r.action))).toEqual(
      new Set([
        "chat.report_opened",
        "chat.report_note",
        "chat.report_message_removed",
        "chat.report_closed",
      ]),
    );
    for (const row of rows)
      expect([row.entity_id, row.before, row.after]).toEqual([null, null, null]);
  });

  it("10 a day", async () => {
    const chat = await direct("chidi", "bola");
    await aside([
      "update public.chat_messages set created_at = created_at - interval '2 minutes' where sender_user_id = $1",
      [U.bola],
    ]);
    let last = "none";
    for (let i = 0; i < 12 && last === "none"; i += 1) {
      last = await codeOf(report("chidi", (await send("bola", chat, `Again ${i}`)).id));
    }
    expect(last).toBe("MLCHL");
    const { rows } = await db.query(
      "select count(*)::int n from private.chat_reports where reporter_user_id = $1",
      [U.chidi],
    );
    expect(rows[0].n).toBe(10);
    await aside([
      "update private.chat_reports set created_at = created_at - interval '2 days' where reporter_user_id = $1",
      [U.chidi],
    ]);
  });
});

describe("someone taken out of a group", () => {
  it("can report who wrote there for 7 days, and sees none of the words", async () => {
    await Promise.all([freshDay("ada"), freshDay("chidi")]);
    const chat = await group("ops", ["ada", "bola", "chidi"], "Gate team");
    await send("bola", chat, "Cruel words");
    await send("ada", chat, "Please stop");
    await one("ops", "chat_remove_member", chat, U.ada);
    await send("bola", chat, "Said after ada left");
    const left = () => leftGroups("ada");
    const mine = (await left()).find((g) => g.conversation_id === chat)!;
    expect(mine).toMatchObject({
      title: "Gate team",
      writers: [{ user_id: U.bola, name: "bola Worker", someone: true }],
    });
    expect(JSON.stringify(mine)).not.toContain("Cruel");
    expect(await codeOf(reportLeft("ada", chat, "ops"))).toBe("MLCH4");
    expect(await codeOf(reportLeft("chidi", chat, "bola"))).toBe("MLCH4");
    // Still in it: there the message itself is reported.
    expect(await codeOf(reportLeft("bola", chat, "ada"))).toBe("MLCH4");
    // Other people's words only when the reporter adds them.
    const alone = await openReport("hr", await reportLeft("ada", chat, "bola"));
    expect(alone.messages.map((m) => [m.sender_name, m.body, m.reported])).toEqual([
      ["bola Worker", "Cruel words", true],
      [null, null, false],
    ]);
    // Once for each time out, and person.
    expect(await codeOf(reportLeft("ada", chat, "bola", true))).toBe("MLCHL");
    await one("ops", "chat_remove_member", chat, U.chidi);
    const seen = await openReport("hr", await reportLeft("chidi", chat, "bola", true));
    expect(seen.messages.map((m) => [m.body, m.reported])).toEqual([
      ["Cruel words", true],
      ["Please stop", false],
      ["Said after ada left", true],
    ]);
    await aside([
      "update public.chat_members set left_at = now() - interval '8 days', joined_at = now() - interval '9 days' where conversation_id = $1 and user_id = $2",
      [chat, U.ada],
    ]);
    expect((await left()).some((g) => g.conversation_id === chat)).toBe(false);
    expect(await codeOf(reportLeft("ada", chat, "bola"))).toBe("MLCH4");
  });

  it("adding them back, and taking them out again, hides nothing", async () => {
    await freshDay("ada");
    const chat = await group("ops", ["ada", "bola"], "In and out");
    const bad = await send("bola", chat, "Before the first time");
    await one("ops", "chat_remove_member", chat, U.ada);
    await one("ops", "chat_add_members", chat, [U.ada]);
    // In it again, and the message is from before they came back.
    expect((await leftGroups("ada")).find((g) => g.conversation_id === chat)!.writers).toHaveLength(
      1,
    );
    expect(await codeOf(report("ada", bad.id))).toBe("none");
    const first = await openReport("hr", await reportLeft("ada", chat, "bola"));
    expect(first.messages.map((m) => m.body)).toEqual(["Before the first time"]);
    await send("ops", chat, "Welcome back");
    await one("ops", "chat_remove_member", chat, U.ada);
    // Out a second time: both stays count, and it is a new time to report.
    const again = await openReport("hr", await reportLeft("ada", chat, "bola"));
    expect(again.messages.map((m) => [m.body, m.reported])).toEqual([
      ["Before the first time", true],
      [null, false],
    ]);
  });

  it("a group the app made whose stay hasn't ended yet gives nothing more", async () => {
    // ada's row in a site's group she no longer belongs in, before the job has ended it.
    const chat = await id(
      `insert into public.chat_conversations (organisation_id, kind, source_id, last_seq)
       values ($1, 'department', $2, 0) returning id::text`,
      [org, randomUUID()],
    );
    await db.query(
      "insert into public.chat_members (organisation_id, conversation_id, user_id, from_seq) values ($1, $2, $3, 1)",
      [org, chat, U.ada],
    );
    await db.query(
      `insert into public.chat_messages (organisation_id, conversation_id, seq, sender_user_id, client_key, body)
       values ($1, $2, 1, $3, gen_random_uuid(), 'Not for ada')`,
      [org, chat, U.bola],
    );
    expect((await leftGroups("ada")).some((g) => g.conversation_id === chat)).toBe(false);
  });

  it("for 7 days after chat is switched off, or to managers only, people still employed can report", async () => {
    await Promise.all([freshDay("ada"), freshDay("ops")]);
    const chat = await direct("ada", "bola");
    const bad = await send("bola", chat, "Before it went off");
    const managers = await direct("ops", "finance");
    await send("finance", managers, "To a manager");
    const mode = (to: string) => as("owner", "select public.set_company_chat($1, $2)", [org, to]);
    const can = async (who: string) =>
      (await one<{ can_read: boolean; left_group?: boolean }>(who, "chat_state")).left_group;
    try {
      await mode("managers");
      expect(await can("ada")).toBe(true);
      expect((await leftGroups("ada")).find((g) => g.conversation_id === chat)).toMatchObject({
        title: null,
      });
      // The managers still have theirs: there they report the message itself.
      expect((await leftGroups("ops")).some((g) => g.conversation_id === managers)).toBe(false);
      const one = await openReport("hr", await reportLeft("ada", chat, "bola"));
      expect(one.messages.map((m) => m.body)).toContain("Before it went off");
      await mode("off");
      expect(await codeOf(report("ada", bad.id))).toBe("none");
      expect(await can("ops")).toBe(true);
      expect(await codeOf(reportLeft("ops", managers, "finance"))).toBe("none");
      expect(await codeOf(send("ada", chat, "Still?"))).toBe("MLCH1");
      const ends = (day: string | null) =>
        aside(["update public.workers set end_date = $2::date where id = $1", [W.ada, day]]);
      await ends("2026-01-01");
      expect(await codeOf(leftGroups("ada"))).toBe("MLCH1");
      await ends(null);
      await aside([
        "update public.audit_log set at = at - interval '8 days' where organisation_id = $1 and action = 'company.chat_changed'",
        [org],
      ]);
      expect(await codeOf(leftGroups("ada"))).toBe("MLCH1");
      expect(await can("ada")).toBe(false);
    } finally {
      await aside(["update public.workers set end_date = null where id = $1", [W.ada]]);
      await mode("everyone");
    }
  });
});

describe("what a report gives away", () => {
  it("of the messages around it, only what anyone in the chat sees of them now", async () => {
    await Promise.all([freshDay("ada"), freshDay("chidi")]);
    const chat = await group("ops", ["ada", "bola", "chidi"], "Around");
    const taken = await send("ops", chat, "Taken back");
    await one("ops", "chat_remove_message", taken.id);
    const changed = await send("ops", chat, "First try");
    await one("ops", "chat_edit_message", changed.id, "Better words");
    const bad = await send("bola", chat, "The bad one");
    const expected = [
      [null, 0, false],
      ["Better words", 0, false],
      ["The bad one", 0, true],
    ];
    const got = async (made: string) =>
      (await openReport("hr", made)).messages.map((m) => [m.body, m.versions.length, m.reported]);
    expect(await got(await report("ada", bad.id, "other", null, true))).toEqual(expected);
    await one("ops", "chat_remove_member", chat, U.chidi);
    expect(await got(await reportLeft("chidi", chat, "bola", true))).toEqual(expected);
  });

  it("the person it is about doesn't see its rows in the activity log; others do", async () => {
    await freshDay("ops");
    const chat = await direct("ops", "owner");
    const made = await report("ops", (await send("owner", chat, "From the top")).id);
    await openReport("superadmin", made);
    const hidden = (
      await db.query<{ audit_id: string }>(
        "select audit_id from private.chat_report_log where user_id = $1",
        [U.owner],
      )
    ).rows.map((r) => r.audit_id);
    expect(hidden.length).toBeGreaterThan(0);
    const rows = async (who: string) =>
      (
        await as<{ id: string }>(
          who,
          "select id::text from public.audit_log where organisation_id = $1 and action like 'chat.report%'",
          [org],
        )
      ).map((r) => r.id);
    const [owner, other] = [await rows("owner"), await rows("superadmin")];
    expect(owner.length).toBeGreaterThan(0);
    for (const row of hidden) {
      expect(owner).not.toContain(row);
      expect(other).toContain(row);
    }
    // The rest of the log is as it was.
    expect(
      (
        await as<{ n: number }>(
          "owner",
          "select count(*)::int n from public.audit_log where organisation_id = $1 and entity <> 'chat_reports'",
          [org],
        )
      )[0]!.n,
    ).toBeGreaterThan(0);
  });

  it("a phone login and a manager login by invite, with one address, are one person", async () => {
    const twin = randomUUID();
    const address = `both-${twin}@example.test`;
    await worker("kemi", { boss: "sule" });
    await db.query("update public.workers set email = $2 where id = $1", [W.kemi, address]);
    const token = await one<string>("owner", "create_membership_invite", address, "hr");
    await login("kemihr");
    await db.query("update auth.users set email = $2 where id = $1", [U.kemihr, address]);
    await as("kemihr", "select public.accept_membership_invite($1)", [token]);
    const chat = await direct("sule", "kemi");
    const made = await report("sule", (await send("kemi", chat, "From my phone")).id);
    expect(await listed("hr")).toContain(made);
    expect(await listed("kemihr")).not.toContain(made);
    expect(await codeOf(openReport("kemihr", made))).toBe("MLCHM");
    expect(await claim(made)).not.toContain(U.kemihr);
    await openReport("hr", made);
    const { rows } = await db.query<{ audit_id: string }>(
      "select audit_id from private.chat_report_log where user_id = $1",
      [U.kemi],
    );
    const seen = await as<{ id: string }>(
      "owner",
      "select id::text from public.audit_log where id = any ($1)",
      [rows.map((r) => r.audit_id)],
    );
    expect(seen).toHaveLength(rows.length);
    // An address nobody has confirmed proves nothing.
    await db.query("update auth.users set email_confirmed_at = null where id = $1", [U.kemihr]);
    expect(
      (await db.query("select private.chat_same_person($1, $2) as r", [U.kemi, U.kemihr])).rows,
    ).toEqual([{ r: false }]);
    await db.query("delete from public.memberships where user_id = $1", [U.kemihr]);
  });

  /** An employee with a phone login and an HR login by invite, whose address is on the employee's record. */
  async function twoLogins(name: string) {
    const address = `${name}-${randomUUID()}@example.test`;
    await worker(name, { boss: "sule" });
    await db.query("update public.workers set email = $2 where id = $1", [W[name], address]);
    const token = await one<string>("owner", "create_membership_invite", address, "hr");
    await login(`${name}hr`);
    await db.query("update auth.users set email = $2 where id = $1", [U[`${name}hr`], address]);
    await as(`${name}hr`, "select public.accept_membership_invite($1)", [token]);
    return { hr: `${name}hr`, address };
  }
  const setEmail = (who: string, name: string, email: string | null) =>
    as<{ id: string }>(
      who,
      "update public.workers set email = $2 where id = $1 returning id::text",
      [W[name], email],
    );

  it("an address changed later neither opens a report to the person it is about nor hides one", async () => {
    const { hr, address } = await twoLogins("tolu");
    const made = await report(
      "sule",
      (await send("tolu", await direct("sule", "tolu"), "From my phone")).id,
    );
    await openReport("superadmin", made);
    // The HR login can't take its address off its own second record, nor anyone but an owner put an owner's on one.
    const owners = `safety-${U.owner}@example.test`;
    expect(await codeOf(setEmail(hr, "tolu", "other@example.test"))).toBe("MLCHU");
    expect(await codeOf(setEmail("hr", "tolu", null))).toBe("MLCHU");
    expect(await codeOf(setEmail("hr", "ada", owners))).toBe("MLCHU");
    expect(await codeOf(setEmail("superadmin", "ada", owners))).toBe("MLCHU");
    // Whatever the address becomes, an owner's own doing here, the report stays whose it was.
    expect(await setEmail("owner", "tolu", "other@example.test")).toHaveLength(1);
    expect(await listed(hr)).not.toContain(made);
    expect(await codeOf(openReport(hr, made))).toBe("MLCHM");
    expect(await one<number>(hr, "chat_reports_waiting")).toBe((await listed(hr)).length);
    const { rows: hidden } = await db.query<{ audit_id: string }>(
      "select audit_id from private.chat_report_log where user_id = $1",
      [U[hr]],
    );
    expect(hidden.length).toBeGreaterThan(0);
    expect(await setEmail("owner", "tolu", owners)).toHaveLength(1);
    expect(await listed("owner")).toContain(made);
    expect(await codeOf(openReport("owner", made))).toBe("none");
    expect(await claim(made)).toContain(U.owner);
    await setEmail("owner", "tolu", address);
    await db.query("delete from public.memberships where user_id = $1", [U[hr]]);
  });

  it("the logins saved with a report are those the same rule finds one by one", async () => {
    const { hr } = await twoLogins("femi");
    for (const name of ["femi", hr, "hr2", "ada"]) {
      const { rows } = await db.query<{ set: string[]; each: string[] }>(
        `select array(select u::text from private.chat_logins_of($1, $2, true) u order by 1) as set,
           array(select m.user_id::text from public.memberships m
             where m.organisation_id = $1 and private.chat_same_person(m.user_id, $2) order by 1) as each`,
        [org, U[name]],
      );
      expect(rows[0]!.set, name).toEqual(rows[0]!.each);
      expect(rows[0]!.set, name).toHaveLength(["femi", hr].includes(name) ? 2 : 1);
    }
    await db.query("delete from public.memberships where user_id = $1", [U[hr]]);
  });

  it("HR can't hide a report about themselves by putting the owner's address on a record", async () => {
    const owners = `safety-${U.owner}@example.test`;
    const hold = (name: string, worker: string | null) =>
      aside(["update public.memberships set worker_id = $2 where id = $1", [M[name], worker]]);
    const record = (first: string, email: string | null) =>
      id(
        `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date, email)
         values ($1, $2, $3, 'Worker', 'permanent', '2025-01-06', $4) returning id::text`,
        [org, `CS-${randomUUID().slice(0, 8)}`, first, email],
      );
    // (a) A manager login that holds its own record: the address is guarded now.
    W.hrown = await record("Own", null);
    await hold("hr", W.hrown);
    try {
      expect(await codeOf(setEmail("hr", "hrown", owners))).toBe("MLCHU");
      // However it got there, the owner still reads the report, and the reporter hears that someone can.
      expect(await setEmail("owner", "hrown", owners)).toHaveLength(1);
      const bad = await send("hr", await direct("ops", "hr"), "By HR, with the owner's address");
      expect(await one("ops", "chat_report_check", bad.id)).toBe(true);
      const made = await report("ops", bad.id);
      expect(await listed("owner")).toContain(made);
      expect(await codeOf(openReport("owner", made))).toBe("none");
      expect(await listed("hr")).not.toContain(made);
    } finally {
      await hold("hr", null);
    }
    // (b) A record made with the owner's address, then its phone login.
    await freshDay("sule");
    await worker("later", { boss: "sule" });
    await aside(["update public.workers set email = $2 where id = $1", [W.later, owners]]);
    const made = await report(
      "sule",
      (await send("later", await direct("sule", "later"), "From the second phone")).id,
    );
    expect(await listed("owner")).toContain(made);
    expect(await codeOf(openReport("owner", made))).toBe("none");
    expect(await claim(made)).toContain(U.owner);
  });

  it("an owner who reports from their phone login can't then remove the message alone", async () => {
    await worker("ownphone", { boss: "sule" });
    await aside([
      "update public.workers set email = $2 where id = $1",
      [W.ownphone, `safety-${U.owner}@example.test`],
    ]);
    const bad = await send("sule", await direct("ownphone", "sule"), "To the owner's phone");
    const made = await report("ownphone", bad.id);
    expect(await codeOf(removeIt("owner", made, bad.id))).toBe("MLCHN");
  });

  it("other changes of an employee's address are as they were", async () => {
    const free = () => `free-${randomUUID()}@example.test`;
    for (const who of ["owner", "superadmin", "hr"]) {
      expect(await setEmail(who, "ada", free()), who).toHaveLength(1);
    }
    expect(await setEmail("hr", "ada", null)).toHaveLength(1);
    // The address of a manager who looks at no reports isn't guarded.
    expect(await codeOf(setEmail("hr", "ada", `safety-${U.finance}@example.test`))).toBe("none");
    await setEmail("hr", "ada", null);
    // No phone login yet: a clock-in link needs the manager's own address there.
    W.nologin = await id(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date)
       values ($1, $2, 'No', 'Login', 'permanent', '2025-01-06') returning id::text`,
      [org, `CS-${randomUUID().slice(0, 8)}`],
    );
    expect(await setEmail("hr", "nologin", `safety-${U.hr2}@example.test`)).toHaveLength(1);
    expect(await setEmail("hr", "nologin", free())).toHaveLength(1);
  });

  it("20,000 log rows about reports are read once a statement", async () => {
    await db.query("begin");
    try {
      await db.query(
        `with rows as (
           insert into public.audit_log (organisation_id, actor_id, action, entity)
           select $1, $2, 'chat.report_opened', 'chat_reports' from generate_series(1, 20000) returning id)
         insert into private.chat_report_log (audit_id, organisation_id, user_id)
         select id, $1, $3 from rows`,
        [org, U.hr, U.owner],
      );
      const claims = await liveClaims(db, { sub: U.owner!, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("set local role authenticated");
      const begun = performance.now();
      await db.query("select count(*) from public.audit_log where organisation_id = $1", [org]);
      const took = performance.now() - begun;
      console.info(`20,000 hidden rows: ${Math.round(took)} ms`);
      expect(took).toBeLessThan(5000);
    } finally {
      await db.query("rollback");
    }
  });

  it("nobody removes a message they reported themselves, even when nobody else could", async () => {
    await freshDay("hr");
    const chat = await direct("hr", "finance");
    const bad = await send("finance", chat, "You have not paid us for November");
    const made = await report("hr", bad.id);
    expect((await openReport("hr", made)).messages[0]!.can_remove).toBe(false);
    expect(await codeOf(removeIt("hr", made, bad.id))).toBe("MLCHN");
    const others = [
      ["owner", "owner"],
      ["superadmin", "super_admin"],
      ["hr2", "hr"],
    ] as const;
    for (const [who] of others) await setRole(who, "line_manager");
    try {
      expect((await openReport("hr", made)).can_close).toBe(true);
      expect(await codeOf(removeIt("hr", made, bad.id))).toBe("MLCHN");
    } finally {
      for (const [who, role] of others) await setRole(who, role);
    }
    expect((await openReport("owner", made)).messages[0]!.can_remove).toBe(true);
    // One at a time, and only what was reported.
    const other = await send("finance", chat, "Another");
    expect(await removeIt("owner", made, other.id)).toBe(false);
    expect(await removeIt("owner", made, bad.id)).toBe(true);
    const mine = await as<{ id: string; by_company: boolean }>(
      "finance",
      "select * from public.chat_my_messages($1)",
      [org],
    );
    expect(mine.find((m) => m.id === bad.id)).toMatchObject({ body: null, by_company: true });
  });

  it("2 emails a day from one person; the rest in one the next hour, never to whom one is about", async () => {
    await freshDay("ada");
    await aside([
      "update private.chat_reports set notified_at = coalesce(notified_at, now()) - interval '2 days', caught_up = false where organisation_id = $1",
      [org],
    ]);
    const chat = await group("ops", ["ada", "bola"], "Many");
    const made: string[] = [];
    for (let i = 1; i <= 3; i += 1) {
      made.push(await report("ada", (await send("bola", chat, `Bad ${i}`)).id));
    }
    const told = [await claim(made[0]!), await claim(made[1]!), await claim(made[2]!)];
    expect(told.map((t) => t.length > 0)).toEqual([true, true, false]);
    const catchUp = async () =>
      (await adminClient().rpc("claim_chat_report_catch_up"))
        .data!.filter((r) => r.organisation_id === org)
        .map((r) => r.user_id)
        .sort();
    expect(await catchUp()).toEqual([]); // not an hour old
    const about = await direct("ops", "hr");
    const onHr = await report("ops", (await send("hr", about, "By HR")).id);
    await aside([
      "update private.chat_reports set created_at = created_at - interval '2 hours', notified_at = case when id = $2 then null else notified_at end where id = any ($1)",
      [[made[2], onHr], onHr],
    ]);
    // 50 other companies where nobody can look at an older one don't take this one's turn.
    const crowd = await db.query<{ id: string }>(
      "insert into public.organisations (id, name) select gen_random_uuid(), 'Crowd ' || n from generate_series(1, 50) n returning id::text",
    );
    const others = crowd.rows.map((r) => r.id);
    await aside([
      `insert into private.chat_reports (organisation_id, conversation_id, chat_kind, about_user_id, reporter_user_id, reason, created_at)
       select o, gen_random_uuid(), 'direct', gen_random_uuid(), gen_random_uuid(), 'other', now() - interval '3 days' from unnest($1::uuid[]) o`,
      [others],
    ]);
    expect(await catchUp()).toEqual([U.owner, U.superadmin, U.hr, U.hr2].sort());
    expect(await catchUp()).toEqual([]);
    expect(await codeOf(as("owner", "select * from public.claim_chat_report_catch_up()"))).toBe(
      "42501",
    );
  });
});

describe("blocking", () => {
  const block = (who: string, chat: string, on = true) =>
    one<boolean>(who, "chat_set_blocked", chat, on);
  interface Chat {
    can_send: boolean;
    closed: string | null;
    blocked: boolean;
    can_block: boolean;
    people: unknown[];
  }
  const open = (who: string, chat: string) => one<Chat>(who, "chat_conversation", chat);

  it("closes a one-to-one chat both ways, and tells the other person nothing", async () => {
    const chat = await direct("ada", "chidi");
    await send("chidi", chat, "Hello again");
    const before = await open("chidi", chat);
    expect(before).toMatchObject({ can_send: true, blocked: false, can_block: true });
    await block("ada", chat);
    for (const who of ["ada", "chidi"]) {
      expect(await codeOf(send(who, chat, "Hello?")), who).toBe("MLCHF");
    }
    expect(await open("ada", chat)).toMatchObject({ closed: "pair", blocked: true });
    // As any chat whose two people can't message now: nothing says that it is a block.
    expect(await open("chidi", chat)).toEqual({ ...before, can_send: false, closed: "pair" });
    // The picker is as it was, and choosing the person opens the chat they have.
    const picker = await as<{ user_id: string }>(
      "chidi",
      "select * from public.chat_contacts($1, null, null, null, 100)",
      [org],
    );
    expect(picker.map((p) => p.user_id)).toContain(U.ada);
    expect(await direct("chidi", "ada")).toBe(chat);
    // Read marks go on.
    expect(await codeOf(one("ada", "chat_mark_read", chat, 99))).toBe("none");
    // A group they share isn't touched.
    const both = await group("ops", ["ada", "chidi"]);
    expect(await codeOf(send("chidi", both, "In the group"))).toBe("none");
    await block("ada", chat, false);
    expect(await codeOf(send("chidi", chat, "Thank you"))).toBe("none");
  });

  it("is never of HR, by HR, or between someone and their boss", async () => {
    for (const [from, to] of [
      ["ada", "hr"],
      ["hr", "ada"],
      ["ada", "sule"],
      ["sule", "ada"],
      ["line", "sule"],
      ["sule", "line"],
      // A worker, those who run the company (owner, 23 Dec 2026).
      ["ada", "ops"],
      ["ada", "superadmin"],
      ["ada", "owner"],
    ] as const) {
      const chat = await direct(from === "ada" ? to : from, from === "ada" ? from : to);
      expect(await codeOf(block(from, chat)), `${from} ${to}`).toBe("MLCHK");
      expect((await open(from, chat)).can_block, `${from} ${to}`).toBe(false);
    }
    const shared = await group("ops", ["ada", "bola"]);
    expect(await codeOf(block("ada", shared))).toBe("MLCHK");
    expect(await codeOf(block("line", shared))).toBe("MLCH4");
    // Two managers can.
    const chat = await direct("ops", "finance");
    expect(await codeOf(block("finance", chat))).toBe("none");
    expect(await codeOf(send("ops", chat, "Hello?"))).toBe("MLCHF");
    await block("finance", chat, false);
  });

  it("someone who becomes one's boss gets through", async () => {
    const chat = await direct("ada", "bola");
    await block("ada", chat);
    expect(await codeOf(send("bola", chat, "Hello?"))).toBe("MLCHF");
    await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
      W.ada,
      W.bola,
    ]);
    expect(await codeOf(send("bola", chat, "Your shift is at 6"))).toBe("none");
    await db.query("update public.workers set line_manager_worker_id = $2 where id = $1", [
      W.ada,
      W.sule,
    ]);
    expect(await codeOf(send("bola", chat, "Hello?"))).toBe("MLCHF");
    await block("ada", chat, false);
  });
});

describe("one's own messages, to keep", () => {
  it("are given to their writer alone, without who else was there, chat on or off", async () => {
    const chat = await direct("ada", "bola");
    await send("bola", chat, "Not ada's words");
    const own = await send("ada", chat, "Ada's words");
    const gone = await send("ada", chat, "Taken back");
    await one("ada", "chat_remove_message", gone.id);
    const mine = async () =>
      as<{ id: string; chat: string; body: string | null }>(
        "ada",
        "select * from public.chat_my_messages($1)",
        [org],
      );
    await as("owner", "select public.set_company_chat($1, 'off')", [org]);
    const rows = await mine().finally(() =>
      as("owner", "select public.set_company_chat($1, 'everyone')", [org]),
    );
    expect(rows.find((r) => r.id === own.id)).toMatchObject({
      chat: "One to one",
      body: "Ada's words",
    });
    expect(rows.find((r) => r.id === gone.id)!.body).toBeNull();
    expect(JSON.stringify(rows)).not.toContain("Not ada's words");
    expect(JSON.stringify(rows)).not.toContain("bola");
    const first = rows[0]!;
    const { rows: all } = await db.query(
      "select count(*)::int n from public.chat_messages where sender_user_id = $1",
      [U.ada],
    );
    expect(rows).toHaveLength(all[0].n);
    const at = (
      await db.query("select created_at::text a from public.chat_messages where id = $1", [
        first.id,
      ])
    ).rows[0].a;
    const rest = await as<{ id: string }>(
      "ada",
      "select * from public.chat_my_messages($1, $2, $3)",
      [org, at, first.id],
    );
    expect(rest).toHaveLength(rows.length - 1);
  });
});

describe("what is too old goes", () => {
  const count = async (sql: string, params: unknown[]) =>
    (await db.query<{ n: number }>(`select count(*)::int n from ${sql}`, params)).rows[0]!.n;
  const age = (chat: string, upTo: number, months = 13) =>
    aside([
      `update public.chat_messages set created_at = created_at - make_interval(months => $3) where conversation_id = $1 and seq <= $2`,
      [chat, upTo, months],
    ]);

  it("the nightly job knows every table that points at a message or a chat", async () => {
    // One it doesn't clear stops it for every company. Add the delete to private.chat_tidy_step first.
    const { rows } = await db.query<{ t: string }>(
      `select distinct conrelid::regclass::text as t from pg_constraint
       where contype = 'f' and confdeltype <> 'c' and confrelid = any (array['public.chat_messages',
         'public.chat_conversations', 'private.chat_files', 'private.chat_reports']::regclass[])
       order by 1`,
    );
    expect(rows.map((r) => r.t)).toEqual([
      "chat_members",
      "chat_messages",
      "chat_mutes",
      "chat_reads",
      "private.chat_alerts",
      "private.chat_files",
      "private.chat_message_history",
      "private.chat_report_copies",
      "private.chat_report_events",
      "private.chat_report_people",
      "private.chat_urgent",
    ]);
    const step = (
      await db.query<{ src: string }>(
        "select prosrc as src from pg_proc where oid = 'private.chat_tidy_step(text,integer)'::regprocedure",
      )
    ).rows[0]!.src;
    for (const { t } of rows)
      expect(step).toContain(`delete from ${t.includes(".") ? t : `public.${t}`} `);
  });

  it("messages and the words before, after 12 months, in small steps; a report keeps its copy", async () => {
    const chat = await group("ops", ["ada", "bola", "chidi"], "Old and new");
    const old: string[] = [];
    for (let i = 1; i <= 5; i += 1) {
      old.push((await send(i % 2 ? "ops" : "bola", chat, `Old ${i}`)).id);
    }
    await one("bola", "chat_edit_message", old[3], "Old 4, edited");
    const made = await report("ada", old[3]!);
    for (let i = 1; i <= 3; i += 1) await send("ops", chat, `New ${i}`);
    await age(chat, 5);
    await db.query("call private.chat_tidy(2)");
    expect(
      (
        await as<{ body: string }>("ada", "select * from public.chat_messages_page($1, $2)", [
          org,
          chat,
        ])
      ).map((m) => m.body),
    ).toEqual(["New 1", "New 2", "New 3"]);
    expect(await count("private.chat_message_history where message_id = $1", [old[3]])).toBe(0);
    // chidi never opened it: the 3 left are unread, not all 8.
    const list = await as<{ conversation_id: string; unread: string }>(
      "chidi",
      "select * from public.chat_list($1, null, null, 100)",
      [org],
    );
    expect(list.find((c) => c.conversation_id === chat)!.unread).toBe("3");
    expect((await openReport("hr", made)).messages[0]).toMatchObject({
      body: "Old 4, edited",
      versions: [{ body: "Old 4" }],
    });
    // A new message still takes the next number.
    expect((await send("ops", chat, "Next")).seq).toBe(9);
  });

  it("nothing younger can be deleted, by the table's owner either", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    const sent = await send("ops", chat, "Young");
    await one("ops", "chat_edit_message", sent.id, "Young, edited");
    for (const [sql, param] of [
      ["delete from public.chat_messages where id = $1", sent.id],
      ["delete from private.chat_message_history where message_id = $1", sent.id],
      ["delete from public.chat_members where conversation_id = $1", chat],
      ["delete from public.chat_reads where conversation_id = $1", chat],
      ["delete from public.chat_conversations where id = $1", chat],
    ] as const) {
      expect(await codeOf(db.query(sql, [param])), sql).toBe("MLCHD");
    }
  });

  it("not in a company on hold or closing", async () => {
    const chat = await group("ops", ["ada", "bola"]);
    await send("ops", chat, "Old, and kept");
    await age(chat, 1);
    const closure = randomUUID();
    await aside([
      `insert into public.company_closures (id, organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, $3, current_date, current_date + 365)`,
      [closure, org, U.owner],
    ]);
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_messages where conversation_id = $1", [chat])).toBe(1);
    await db.query(
      "update public.company_closures set cancelled_at = now(), cancelled_by = $2 where id = $1",
      [closure, U.owner],
    );
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_messages where conversation_id = $1", [chat])).toBe(0);
  });

  it("stays, marks and empty chats that ended a year ago, and reports a year after closing", async () => {
    const chat = await group("ops", ["ada", "bola"], "Gone");
    await send("ops", chat, "Old");
    await age(chat, 1);
    await aside([
      `update public.chat_members set joined_at = now() - interval '20 months', left_at = now() - interval '13 months' where conversation_id = $1`,
      [chat],
    ]);
    // The tests above used up ada's day.
    await aside([
      "update private.chat_reports set created_at = created_at - interval '2 days' where organisation_id = $1",
      [org],
    ]);
    const open = await direct("ada", "bola");
    const kept = await report("ada", (await send("bola", open, "Open report")).id);
    const done = await report("ada", (await send("bola", open, "Closed report")).id);
    await act("hr", done, "close", "Done");
    await aside(
      [
        "update private.chat_reports set created_at = created_at - interval '30 months' where id = any ($1)",
        [[kept, done]],
      ],
      [
        "update private.chat_reports set closed_at = closed_at - interval '13 months' where id = $1",
        [done],
      ],
    );
    await db.query("call private.chat_tidy()");
    expect(await count("public.chat_conversations where id = $1", [chat])).toBe(0);
    expect(await count("private.chat_reports where id = $1", [done])).toBe(0);
    expect(await count("private.chat_report_copies where report_id = $1", [done])).toBe(0);
    // One still open is kept however old.
    expect(await count("private.chat_report_copies where report_id = $1", [kept])).toBe(1);
  });

  it("someone holding a chat's rows doesn't stop the night's work, and isn't waited for long", async () => {
    const a = await group("ops", ["ada", "bola"]);
    const b = await group("ops", ["ada", "bola"]);
    const held = await send("ops", a, "Held");
    await send("ops", b, "Free");
    await age(a, 1);
    await age(b, 1);
    const other = await pgClient();
    try {
      await other.query("begin");
      await other.query("select 1 from public.chat_messages where id = $1 for update", [held.id]);
      const begun = Date.now();
      await db.query("call private.chat_tidy()");
      expect(Date.now() - begun).toBeLessThan(5_000);
      expect(await count("public.chat_messages where conversation_id = $1", [b])).toBe(0);
      expect(await count("public.chat_messages where conversation_id = $1", [a])).toBe(1);
      await other.query("rollback");
      await db.query("call private.chat_tidy()");
      expect(await count("public.chat_messages where conversation_id = $1", [a])).toBe(0);
    } finally {
      await other.end();
    }
    const { rows } = await db.query(
      "select schedule, command from cron.job where jobname = 'chat-tidy'",
    );
    expect(rows).toEqual([{ schedule: "40 1 * * *", command: "call private.chat_tidy()" }]);
  });
});

describe("the notice, closing screens and group names", () => {
  const state = (who: string) =>
    one<{ notice_read: string | null; left_group: boolean }>(who, "chat_state");

  it("records who read which version, once, and only one in use", async () => {
    expect((await state("finance")).notice_read).toBeNull();
    expect(await codeOf(one("finance", "chat_read_notice", "9.9"))).toBe("22023");
    await one("finance", "chat_read_notice", "0.4");
    const at = async () =>
      (
        await db.query(
          "select read_at::text a from private.chat_notice_readings where user_id = $1",
          [U.finance],
        )
      ).rows;
    const first = await at();
    await one("finance", "chat_read_notice", "0.4");
    expect(await at()).toEqual(first);
    expect((await state("finance")).notice_read).toBe("0.4");
    expect((await state("line")).notice_read).toBeNull();
  });

  /** Who is told "read everything again" by this work. */
  const told = async (work: () => Promise<unknown>) => {
    const { rows: before } = await db.query("select clock_timestamp()::text as t");
    await work();
    const { rows } = await db.query<{ topic: string; payload: Record<string, unknown> }>(
      "select topic, payload from realtime.messages where inserted_at >= $1::timestamptz::timestamp and payload ->> 'conversation_id' is null",
      [before[0].t],
    );
    for (const r of rows) expect(Object.keys(r.payload).sort()).toEqual(["conversation_id", "id"]);
    return rows.map((r) => Object.keys(U).find((k) => U[k] === r.topic.slice(5))).filter(Boolean);
  };

  it("losing chat tells one's open screens at once: employment, a login, the company's switch", async () => {
    await group("ops", ["ada", "bola", "chidi"]);
    expect(
      await told(() =>
        db.query("update public.workers set end_date = private.org_today($2) - 1 where id = $1", [
          W.chidi,
          org,
        ]),
      ),
    ).toEqual(["chidi"]);
    await db.query("update public.workers set end_date = null where id = $1", [W.chidi]);
    const off = await told(() =>
      as("owner", "select public.set_company_chat($1, 'managers')", [org]),
    );
    expect(off).toEqual(expect.arrayContaining(["ada", "bola", "chidi", "sule"]));
    expect(off).not.toContain("ops");
    expect(
      await told(() => as("owner", "select public.set_company_chat($1, 'off')", [org])),
    ).toEqual(expect.arrayContaining(["ops", "hr", "owner"]));
    await as("owner", "select public.set_company_chat($1, 'everyone')", [org]);
  });

  it("a group's name has no hidden character, and something to see", async () => {
    for (const title of [
      "Night\\u200bteam",
      "Night \\u202emaet",
      "\\u3164",
      "\\u2800\\u2800",
      "\\u00ad",
      "Te\\u2066am",
      "A\\u{e0041}",
      "<b>",
    ]) {
      const real = JSON.parse(`"${title.replace("\\u{e0041}", "\\udb40\\udc41")}"`) as string;
      expect(await codeOf(group("ops", ["ada"], real)), title).toBe("MLCHC");
    }
    for (const title of ["Night team", "Équipe de nuit", "ليلة", "Òṣogbo 2", "Team ❤️", "夜班"]) {
      expect(await codeOf(group("line", ["ada"], title)), title).toBe("none");
    }
  });
});
