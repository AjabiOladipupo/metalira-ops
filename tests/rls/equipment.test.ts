/**
 * Slice 2.4, the equipment register, against the real database (docs/PHASE_12_WAVE_2.md "2.4"):
 * - one holder at a time: two hand-overs at once, two presses of one button, an old screen, any writer;
 * - the history is added to: a mistake is undone by a new line that puts back what was before;
 * - nobody records their own, nor confirms what they recorded, also when linked to the record later;
 * - who sees and records what, by role; another company; hidden, off, Lira;
 * - it never touches pay, costs or the materials store;
 * - the import, both exports, the change log, a closed company's deletion, and speed.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { runMutation } from "@/server/identity/mutate";
import { createRunSpec, recalculateRunSpec } from "@/server/payroll/runs";
import type { Json } from "@/types/db";

import { giveRuleSetV1 } from "./helpers/rule-sets";
import {
  loadLocalEnv,
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();
const TABLES = [
  "equipment_kinds",
  "equipment_items",
  "equipment_values",
  "equipment_movements",
  "equipment_confirmations",
] as const;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
/** Musa has a login and reports to the line manager. Chidi has a login. Ngozi has neither. */
const people = {} as Record<"musa" | "chidi" | "ngozi", string>;
const logins = {} as Record<"musa" | "chidi", { client: Client; userId: string }>;
const kinds: Record<string, string> = {};
let site: string;
let counter = 0;

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `EQ-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerLogin(org: string, workerId: string) {
  const email = `rls-eq-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: org,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return { client, userId: created.data.user!.id };
}

async function member(role: string, org = owner.orgId): Promise<TestUser> {
  const user = await createTestUser(`eq-${role}`);
  const { error } = await insertMembership(admin, {
    organisation_id: org,
    user_id: user.id,
    role: role as never,
  });
  expect(error).toBeNull();
  return user;
}

/** Links a manager's login to an employee record, as an accepted MC.1 link does. */
async function link(user: TestUser, worker: string): Promise<void> {
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    `insert into public.manager_clock_links
       (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at)
     select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days'
     from public.memberships m where m.organisation_id = $1 and m.user_id = $3`,
    [owner.orgId, worker, user.id, staff.admin.id],
  );
  await db.query(
    "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
    [worker],
  );
  await db.query(
    "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
    [owner.orgId, user.id, worker],
  );
  await db.query("commit");
}

async function addItem(kind = "Radio", tag = `T-${(counter += 1)}`): Promise<string> {
  const { data, error } = await owner.client.rpc("save_equipment_item", {
    p_organisation_id: owner.orgId,
    p_kind_id: kinds[kind]!,
    p_tag: tag,
  });
  expect(error).toBeNull();
  return data!;
}
async function addCounted(name = `Shirt ${(counter += 1)}`): Promise<string> {
  const { data, error } = await owner.client.rpc("save_equipment_item", {
    p_organisation_id: owner.orgId,
    p_kind_id: kinds.Uniform!,
    p_name: name,
  });
  expect(error).toBeNull();
  return data!;
}

/** The number of the last line, as a fresh screen has it. */
async function seen(item: string, worker?: string): Promise<number> {
  const { rows } = await db.query<{ n: number }>(
    `select coalesce(max(seq), 0)::int as n from public.equipment_movements
     where item_id = $1 and ($2::uuid is null or worker_id = $2::uuid)`,
    [item, worker ?? null],
  );
  return rows[0]!.n;
}

const isCounted = async (item: string) =>
  (
    await db.query<{ counted: boolean }>(
      "select counted from public.equipment_items where id = $1",
      [item],
    )
  ).rows[0]?.counted ?? false;

type Extra = {
  to?: string;
  site?: string;
  seen?: number;
  quantity?: number;
  reason?: string;
  on?: string;
  condition?: string;
  press?: string;
};
async function record(client: Client, action: string, item: string | string[], x: Extra = {}) {
  const ids = Array.isArray(item) ? item : [item];
  const items = await Promise.all(
    ids.map(async (id) => ({
      item_id: id,
      // In numbers it is the person's own line that counts.
      seen: x.seen ?? (await seen(id, (await isCounted(id)) ? x.to : undefined)),
      quantity: x.quantity ?? 1,
    })),
  );
  return client.rpc("record_equipment", {
    p_organisation_id: owner.orgId,
    p_action: action,
    p_items: items as unknown as Json,
    p_request_id: x.press ?? randomUUID(),
    p_worker_id: x.to,
    p_site_id: x.site,
    p_reason: x.reason,
    p_happened_on: x.on,
    p_condition: x.condition,
  });
}
const code = async (p: PromiseLike<{ error: { code: string } | null }>) => (await p).error?.code;

async function undo(client: Client, item: string, worker?: string, reason = "Wrong person") {
  return client.rpc("undo_equipment", {
    p_organisation_id: owner.orgId,
    p_item_id: item,
    p_seen: await seen(item, worker),
    p_reason: reason,
    p_worker_id: worker,
  });
}

const last = async (item: string) =>
  (
    await db.query<{ id: string; state: string; worker_id: string; kind: string; held: number }>(
      "select id, state, worker_id, kind, held from public.equipment_movements where item_id = $1 order by seq desc limit 1",
      [item],
    )
  ).rows[0]!;

type Held = Record<string, unknown> & { item_id: string; quantity: number; answer?: string };
async function person(client: Client, worker: string) {
  const { data, error } = await client.rpc("person_equipment", {
    p_organisation_id: owner.orgId,
    p_worker_id: worker,
  });
  expect(error).toBeNull();
  return data as unknown as {
    own: boolean;
    can_record: boolean;
    held: Held[];
    lines: Record<string, unknown>[];
  };
}
const holds = async (worker: string, item: string) =>
  (await person(owner.client, worker)).held.some((h) => h.item_id === item);
const answer = (client: Client, movement: string, received = true, why?: string, note?: string) =>
  client.rpc("answer_equipment", {
    p_organisation_id: owner.orgId,
    p_movement_id: movement,
    p_received: received,
    p_wrong_reason: why,
    p_note: note,
  });
async function list(client: Client, view: string, q?: string) {
  const { data, error } = await client.rpc("equipment_register", {
    p_organisation_id: owner.orgId,
    p_view: view,
    p_q: q,
    p_limit: 200,
  });
  expect(error).toBeNull();
  return data as unknown as { total: number; rows: Held[] };
}

beforeAll(async () => {
  const local = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = local.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.publishableKey;
  process.env.SUPABASE_SECRET_KEY = local.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("eq-owner", "Equipment Org");
  other = await createTenantUser("eq-other", "Other Equipment Org");
  staff.hr = await member("hr");
  staff.admin = await member("admin");
  staff.ops = await member("ops_manager");
  staff.finance = await member("finance");
  staff.lineManager = await member("line_manager");
  staff.superAdmin = await member("super_admin");
  const lm = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.lineManager.id],
  );
  people.musa = await addWorker(owner.orgId, { line_manager_membership_id: lm.rows[0]!.id });
  people.chidi = await addWorker(owner.orgId);
  people.ngozi = await addWorker(owner.orgId);
  logins.musa = await workerLogin(owner.orgId, people.musa);
  logins.chidi = await workerLogin(owner.orgId, people.chidi);
  const office = await db.query<{ id: string }>(
    "select id from public.sites where organisation_id = $1 and kind = 'office' limit 1",
    [owner.orgId],
  );
  site = office.rows[0]!.id;

  expect(await code(owner.client.rpc("equipment_counts", { p_organisation_id: owner.orgId }))).toBe(
    "MLAR1",
  );
  for (const t of [owner, other]) {
    const on = await t.client.rpc("set_staff_part", {
      p_organisation_id: t.orgId,
      p_part: "equipment",
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  }
  const seeded = await owner.client.from("equipment_kinds").select("id, name, counted");
  for (const k of seeded.data!) kinds[k.name] = k.id;
  expect(seeded.data!.map((k) => [k.name, k.counted]).sort()).toEqual([
    ["ID lanyard", true],
    ["Key", false],
    ["Laptop", false],
    ["Phone", false],
    ["Radio", false],
    ["Uniform", true],
    ["Vehicle", false],
  ]);
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("one holder at a time", () => {
  it("two people giving one radio to two others at once: one succeeds, the other is told to look again", async () => {
    for (let i = 0; i < 5; i += 1) {
      const radio = await addItem();
      const [a, b] = await Promise.all([
        record(staff.hr.client, "give", radio, { to: people.musa, seen: 0 }),
        record(staff.ops.client, "give", radio, { to: people.chidi, seen: 0 }),
      ]);
      expect([a.error?.code ?? "ok", b.error?.code ?? "ok"].sort()).toEqual(["MLEQ4", "ok"]);
      expect([await holds(people.musa, radio), await holds(people.chidi, radio)].sort()).toEqual([
        false,
        true,
      ]);
    }
  });

  it("one press sent twice records once, also at the same moment, and nobody borrows a press", async () => {
    const shirt = await addCounted();
    const press = randomUUID();
    const twice = await Promise.all(
      [1, 2].map(() =>
        record(staff.hr.client, "give", shirt, { to: people.musa, quantity: 2, press }),
      ),
    );
    expect(twice.map((r) => r.error)).toEqual([null, null]);
    expect((await last(shirt)).held).toBe(2);
    expect(await code(record(staff.ops.client, "give", shirt, { to: people.musa, press }))).toBe(
      "22023",
    );
  });

  it("any writer: the database owner can't fork the line, give what is out, or edit and delete", async () => {
    const radio = await addItem();
    const write = (kind: string, worker: string | null, by = staff.hr.id) =>
      db.query(
        `insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, reason, recorded_by, request_id)
         values ($1, $2, $3, $4, 'Because', $5, gen_random_uuid())`,
        [owner.orgId, radio, kind, worker, by],
      );
    await write("given", people.musa);
    await expect(write("given", people.chidi)).rejects.toMatchObject({ code: "MLEQ3" });
    await expect(write("returned", people.chidi)).rejects.toMatchObject({ code: "MLEQ4" });
    await expect(write("found", null)).rejects.toMatchObject({ code: "MLEQ3" });
    for (const sql of [
      "update public.equipment_movements set worker_id = null where item_id = $1",
      "delete from public.equipment_movements where item_id = $1",
      "delete from public.equipment_items where id = $1",
      "update public.equipment_items set counted = true where id = $1",
    ]) {
      await expect(db.query(sql, [radio])).rejects.toMatchObject({ code: "MLEQ1" });
    }
    await expect(db.query("truncate public.equipment_confirmations")).rejects.toBeTruthy();
    // Two transactions at once: the second waits, then sees the first.
    const second = await pgClient();
    try {
      const free = await addItem();
      const insert = `insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
        values ($1, $2, 'given', $3, $4, gen_random_uuid())`;
      await db.query("begin");
      await db.query(insert, [owner.orgId, free, people.musa, staff.hr.id]);
      const waiting = second
        .query(insert, [owner.orgId, free, people.chidi, staff.hr.id])
        .catch((e: { code: string }) => e.code);
      await db.query("commit");
      expect(await waiting).toBe("MLEQ3");
    } finally {
      await second.end();
    }
  });

  it("an old screen is refused, whatever it does", async () => {
    const radio = await addItem();
    expect((await record(staff.hr.client, "give", radio, { to: people.musa })).error).toBeNull();
    for (const action of ["give", "take_back", "lost", "damaged", "write_off"]) {
      expect(
        await code(
          record(staff.ops.client, action, radio, { to: people.chidi, seen: 0, reason: "Because" }),
        ),
      ).toBe("MLEQ4");
    }
    expect(await holds(people.musa, radio)).toBe(true);
  });

  it("straight from one person to another is two lines, each about one of them", async () => {
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: people.musa });
    expect((await record(staff.hr.client, "give", radio, { to: people.chidi })).error).toBeNull();
    const { rows } = await db.query<{ kind: string; worker_id: string }>(
      "select kind, worker_id from public.equipment_movements where item_id = $1 order by seq",
      [radio],
    );
    expect(rows).toEqual([
      { kind: "given", worker_id: people.musa },
      { kind: "returned", worker_id: people.musa },
      { kind: "given", worker_id: people.chidi },
    ]);
    // One undo takes the whole hand-over back.
    expect((await undo(staff.hr.client, radio)).error).toBeNull();
    expect(await holds(people.musa, radio)).toBe(true);
    expect(await holds(people.chidi, radio)).toBe(false);
  });

  it("sites, loss, damage, writing off, dates and people who left", async () => {
    const hr = staff.hr.client;
    const radio = await addItem();
    expect((await record(hr, "to_site", radio, { site })).error).toBeNull();
    expect((await list(hr, "sites")).rows.some((r) => r.item_id === radio)).toBe(true);
    expect((await record(hr, "damaged", radio)).error).toBeNull();
    expect(await last(radio)).toMatchObject({ state: "at_site", kind: "damaged" });
    expect((await record(hr, "give", radio, { to: people.ngozi })).error).toBeNull();
    expect(await code(record(hr, "lost", radio))).toBe("23514");
    expect((await record(hr, "lost", radio, { reason: "Left on a bus" })).error).toBeNull();
    expect(await last(radio)).toMatchObject({ state: "lost", worker_id: people.ngozi });
    expect(await holds(people.ngozi, radio)).toBe(false);
    expect(await code(record(hr, "give", radio, { to: people.musa }))).toBe("MLEQ3");
    expect((await record(hr, "found", radio)).error).toBeNull();
    expect(await code(record(hr, "give", radio, { to: people.musa, on: addDays(today, 1) }))).toBe(
      "MLEQ5",
    );
    expect(await code(record(hr, "give", radio, { to: people.musa, on: addDays(today, -1) }))).toBe(
      "MLEQ5",
    );
    expect((await record(hr, "write_off", radio, { reason: "Broken" })).error).toBeNull();
    expect(await code(record(hr, "give", radio, { to: people.musa }))).toBe("MLEQ3");
    // Written off by mistake: undone like anything else.
    expect((await undo(hr, radio)).error).toBeNull();
    expect((await last(radio)).state).toBe("in_hand");

    const gone = await addWorker(owner.orgId);
    await record(hr, "give", radio, { to: gone });
    const ended = await owner.client.rpc("end_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: gone,
      p_end_date: today,
    });
    expect(ended.error).toBeNull();
    expect(await code(record(hr, "give", await addItem(), { to: gone }))).toBe("MLEQ2");
    // It stays with them until somebody says otherwise.
    const leavers = (await list(hr, "leavers")).rows.find((r) => r.item_id === radio);
    expect(leavers).toMatchObject({ worker_id: gone, has_left: true, left_on: today });
    const note = await staff.finance.client.rpc("equipment_held_by", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [gone],
    });
    expect(note.data).toEqual([expect.objectContaining({ worker_id: gone, quantity: 1 })]);
    // A leaver's thing can be written off as it is. Coming back brings nothing back.
    expect((await record(hr, "write_off", radio, { reason: "Never came back" })).error).toBeNull();
    expect(await holds(gone, radio)).toBe(false);
  });

  it("an archived site keeps what is there, takes nothing more, and gives it back", async () => {
    const { rows } = await db.query<{ id: string }>(
      "insert into public.sites (organisation_id, name, kind, status) values ($1, 'Old office', 'office', 'active') returning id",
      [owner.orgId],
    );
    const old = rows[0]!.id;
    const [a, b] = [await addItem(), await addItem()];
    expect((await record(staff.hr.client, "to_site", a, { site: old })).error).toBeNull();
    await db.query("update public.sites set status = 'archived' where id = $1", [old]);
    expect(await code(record(staff.hr.client, "to_site", b, { site: old }))).toBe("MLEQ2");
    expect((await list(staff.hr.client, "sites")).rows.some((r) => r.item_id === a)).toBe(true);
    expect((await record(staff.hr.client, "take_back", a)).error).toBeNull();
  });
});

describe("things handed out in numbers", () => {
  it("counts what each person holds, and undoes one person's line without the others'", async () => {
    const hr = staff.hr.client;
    const shirt = await addCounted();
    await record(hr, "give", shirt, { to: people.musa, quantity: 3 });
    await record(hr, "give", shirt, { to: people.chidi, quantity: 2 });
    expect((await list(hr, "all")).rows.find((r) => r.item_id === shirt)).toMatchObject({
      quantity: 5,
      holders: 2,
    });
    expect(await code(record(hr, "take_back", shirt, { to: people.musa, quantity: 4 }))).toBe(
      "MLEQ3",
    );
    await record(hr, "take_back", shirt, { to: people.musa, quantity: 3 });
    expect(await holds(people.musa, shirt)).toBe(false);
    expect((await undo(hr, shirt, people.musa)).error).toBeNull();
    const musa = (await person(hr, people.musa)).held.find((h) => h.item_id === shirt)!;
    expect(musa.quantity).toBe(3);
    const chidi = (await person(hr, people.chidi)).held.find((h) => h.item_id === shirt)!;
    expect(chidi.quantity).toBe(2);
    expect(
      (
        await record(hr, "lost", shirt, {
          to: people.chidi,
          quantity: 1,
          reason: "Torn on a fence",
        })
      ).error,
    ).toBeNull();
    expect(await code(record(hr, "found", shirt, { to: people.chidi }))).toBe("MLEQ3");
    expect(await code(record(hr, "to_site", shirt, { to: people.chidi, site }))).toBe("MLEQ3");
  });

  it("50 things a person, counted once each; an undo is never stopped by it", async () => {
    const full = await addWorker(owner.orgId);
    await db.query(
      `with i as (insert into public.equipment_items (organisation_id, kind_id, counted, tag, created_by)
         select $1, $2, false, 'F-' || $3::text || '-' || n, $4 from generate_series(1, 49) n returning id)
       insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
       select $1, i.id, 'given', $5, $4, gen_random_uuid() from i`,
      [owner.orgId, kinds.Key, String(counter), staff.hr.id, full],
    );
    const [a, b] = [await addItem(), await addItem()];
    expect((await record(staff.hr.client, "give", a, { to: full })).error).toBeNull();
    expect(await code(record(staff.hr.client, "give", b, { to: full }))).toBe("MLEQ8");
    await record(staff.hr.client, "take_back", a);
    expect((await record(staff.hr.client, "give", b, { to: full })).error).toBeNull();
    expect((await undo(staff.hr.client, a)).error).toBeNull();
    expect((await person(owner.client, full)).held).toHaveLength(51);
  });
});

describe("the person's answer", () => {
  it("is not confirmed until they say so; wrong needs a reason; the giver can't answer", async () => {
    const radio = await addItem();
    const given = await record(staff.hr.client, "give", radio, { to: people.musa });
    expect((given.data as { item_id: string }).item_id).toBeTruthy();
    const move = (await last(radio)).id;
    const state = async () =>
      (await person(owner.client, people.musa)).held.find((h) => h.item_id === radio)!;
    expect((await state()).answer).toBeUndefined();
    expect((await list(owner.client, "unconfirmed")).rows.some((r) => r.item_id === radio)).toBe(
      true,
    );
    expect(await code(answer(logins.chidi.client, move))).toBe("MLEQ2");
    expect(await code(answer(staff.hr.client, move))).toBe("MLCN1");
    expect(await code(answer(logins.musa.client, move, false))).toBe("23514");
    expect(await code(answer(logins.musa.client, move, false, "other"))).toBe("23514");
    expect(await code(answer(logins.musa.client, move, false, "other", "Call 08031234567"))).toBe(
      "23514",
    );
    expect(
      (await answer(logins.musa.client, move, false, "different_item", "Mine is blue")).error,
    ).toBeNull();
    expect(await state()).toMatchObject({
      answer: "wrong",
      wrong_reason: "different_item",
      note: "Mine is blue",
    });
    const todo = await staff.hr.client.rpc("equipment_to_do", { p_organisation_id: owner.orgId });
    expect((todo.data as { wrong: number }).wrong).toBeGreaterThan(0);
    expect((await answer(logins.musa.client, move)).error).toBeNull();
    expect((await state()).answer).toBe("received");
    expect(await code(answer(logins.musa.client, move, false, "never_got"))).toBe("MLEQ3");

    // Taken back and given again: a new hand-over, a new answer.
    await record(staff.hr.client, "take_back", radio);
    expect(await code(answer(logins.musa.client, move))).toBe("MLEQ2");
    await record(staff.hr.client, "give", radio, { to: people.musa });
    expect((await state()).answer).toBeUndefined();
  });

  it("signed on paper: a manager who isn't the person, for a paper on that person's file", async () => {
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: people.ngozi });
    const move = (await last(radio)).id;
    const paper = (client: Client, document?: string) =>
      client.rpc("equipment_signed_on_paper", {
        p_organisation_id: owner.orgId,
        p_movement_id: move,
        p_document_id: document,
      });
    expect(await code(paper(staff.hr.client, randomUUID()))).toBe("MLEQ2");
    expect(await code(paper(staff.lineManager.client))).toBe("42501");
    expect(await code(paper(staff.finance.client))).toBe("42501");
    // Whoever gave it is never the one who says they signed.
    expect(await code(paper(staff.hr.client))).toBe("MLEQ7");
    expect((await paper(staff.ops.client)).error).toBeNull();
    const held = (await person(owner.client, people.ngozi)).held.find((h) => h.item_id === radio);
    expect(held).toMatchObject({ answer: "received", how: "paper" });
  });

  it("a leaver answers nothing and reads nothing, even with a session still alive", async () => {
    const worker = await addWorker(owner.orgId);
    const login = await workerLogin(owner.orgId, worker);
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: worker });
    const move = (await last(radio)).id;
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query("update public.workers set status = 'ended', end_date = $2 where id = $1", [
      worker,
      today,
    ]);
    await db.query("commit");
    expect((await login.client.from("memberships").select("id")).data).toHaveLength(1);
    expect(await code(answer(login.client, move))).toBe("MLCN2");
    expect(await code(login.client.rpc("my_equipment", { p_organisation_id: owner.orgId }))).toBe(
      "MLCN2",
    );
  });
});

describe("one's own record", () => {
  it("nobody gives to, takes back from, undoes or signs for themselves, an owner included, also after an unlink", async () => {
    const boss = await member("hr");
    const worker = await addWorker(owner.orgId);
    await link(boss, worker);
    const [mine, free, shirt] = [await addItem(), await addItem(), await addCounted()];
    await record(owner.client, "give", mine, { to: worker });
    await record(owner.client, "give", shirt, { to: worker, quantity: 2 });
    const refuseAll = async () => {
      for (const p of [
        record(boss.client, "give", free, { to: worker }),
        record(boss.client, "take_back", mine),
        record(boss.client, "give", mine, { to: people.musa }),
        record(boss.client, "lost", mine, { reason: "Because" }),
        record(boss.client, "damaged", mine),
        record(boss.client, "write_off", mine, { reason: "Because" }),
        record(boss.client, "take_back", shirt, { to: worker }),
        undo(boss.client, mine),
        undo(boss.client, shirt, worker),
        boss.client.rpc("equipment_signed_on_paper", {
          p_organisation_id: owner.orgId,
          p_movement_id: (await last(mine)).id,
        }),
      ]) {
        expect(await code(p)).toBe("MLEQ6");
      }
    };
    await refuseAll();
    // They confirm it as any employee does.
    expect((await answer(boss.client, (await last(mine)).id)).error).toBeNull();
    const own = await person(boss.client, worker);
    expect(own).toMatchObject({ own: true, can_record: false });
    expect((await list(boss.client, "people")).rows.find((r) => r.item_id === mine)).toMatchObject({
      can_record: false,
    });
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.manager_clock_links set status = 'unlinked', closed_at = now(), close_reason = 'unlinked' where worker_id = $1",
      [worker],
    );
    await db.query("update public.memberships set worker_id = null where user_id = $1", [boss.id]);
    await db.query("commit");
    await refuseAll();
  });

  it("whoever recorded it can't confirm it when they are linked to the record afterwards", async () => {
    const giver = await member("ops_manager");
    const worker = await addWorker(owner.orgId);
    const radio = await addItem();
    expect((await record(giver.client, "give", radio, { to: worker })).error).toBeNull();
    await link(giver, worker);
    const move = (await last(radio)).id;
    expect(await code(answer(giver.client, move))).toBe("MLEQ7");
    expect(
      await code(
        giver.client.rpc("equipment_signed_on_paper", {
          p_organisation_id: owner.orgId,
          p_movement_id: move,
        }),
      ),
    ).toBe("MLEQ6");
    const todo = await giver.client.rpc("my_equipment", { p_organisation_id: owner.orgId });
    expect(JSON.stringify(todo.data)).toContain('"mine":true');
  });
});

describe("who sees and records what", () => {
  it("roles: keepers record, Finance reads, a line manager has their team, others nothing", async () => {
    const musaRadio = await addItem();
    const chidiRadio = await addItem();
    await record(owner.client, "give", musaRadio, { to: people.musa });
    await record(owner.client, "give", chidiRadio, { to: people.chidi });
    for (const who of ["superAdmin", "hr", "admin", "ops"] as const) {
      const radio = await addItem();
      expect(
        (await record(staff[who].client, "give", radio, { to: people.chidi })).error,
      ).toBeNull();
      expect((await record(staff[who].client, "take_back", radio)).error).toBeNull();
    }
    const fin = staff.finance.client;
    expect((await list(fin, "people")).rows.length).toBeGreaterThan(1);
    const free = await addItem();
    expect(await code(record(fin, "give", free, { to: people.chidi }))).toBe("42501");
    expect(await code(undo(fin, musaRadio))).toBe("42501");
    expect(await code(fin.rpc("equipment_to_do", { p_organisation_id: owner.orgId }))).toBe(
      "42501",
    );

    const lm = staff.lineManager.client;
    const team = (await list(lm, "people")).rows.map((r) => r.item_id);
    expect(team).toContain(musaRadio);
    expect(team).not.toContain(chidiRadio);
    for (const t of TABLES) {
      expect((await lm.from(t).select("organisation_id")).data, t).toEqual([]);
    }
    expect(
      await code(
        lm.rpc("person_equipment", { p_organisation_id: owner.orgId, p_worker_id: people.chidi }),
      ),
    ).toBe("MLEQ2");
    expect(
      await code(
        lm.rpc("equipment_item", { p_organisation_id: owner.orgId, p_item_id: chidiRadio }),
      ),
    ).toBe("MLEQ2");
    expect(await code(record(lm, "give", free, { to: people.chidi }))).toBe("42501");
    expect(await code(record(lm, "take_back", chidiRadio))).toBe("42501");
    // Not from somebody else's person to one of theirs, either.
    expect(await code(record(lm, "give", chidiRadio, { to: people.musa }))).toBe("42501");
    expect(await code(record(lm, "lost", free, { reason: "Because" }))).toBe("42501");
    expect(await code(record(lm, "write_off", musaRadio, { reason: "Because" }))).toBe("42501");
    expect(await code(record(lm, "to_site", free, { site }))).toBe("42501");
    expect((await record(lm, "give", free, { to: people.musa })).error).toBeNull();
    expect((await undo(lm, free)).error).toBeNull();
    // Only what they recorded themselves.
    expect(await code(undo(lm, musaRadio))).toBe("42501");
    expect(
      await code(
        lm.rpc("save_equipment_item", {
          p_organisation_id: owner.orgId,
          p_kind_id: kinds.Key!,
          p_tag: "X",
        }),
      ),
    ).toBe("42501");

    for (const client of [logins.musa.client, other.client]) {
      expect(await code(client.rpc("equipment_counts", { p_organisation_id: owner.orgId }))).toBe(
        "42501",
      );
      for (const t of TABLES) {
        const { data } = await client
          .from(t)
          .select("organisation_id")
          .eq("organisation_id", owner.orgId);
        expect(data, t).toEqual([]);
      }
    }
    expect(await code(record(other.client, "give", free, { to: people.musa }))).toBe("42501");
  });

  it("another company's people, items, kinds and sites are never used", async () => {
    const theirs = await addWorker(other.orgId);
    const radio = await addItem();
    expect(await code(record(owner.client, "give", radio, { to: theirs }))).toBe("MLEQ2");
    const foreign = await other.client.rpc("save_equipment_item", {
      p_organisation_id: other.orgId,
      p_kind_id: (
        await other.client.from("equipment_kinds").select("id").eq("name", "Key").single()
      ).data!.id,
      p_tag: "K-1",
    });
    expect(foreign.error).toBeNull();
    expect(await code(record(owner.client, "give", foreign.data!, { to: people.musa }))).toBe(
      "MLEQ2",
    );
    const { rows } = await db.query<{ id: string }>(
      "select id from public.sites where organisation_id = $1 limit 1",
      [other.orgId],
    );
    expect(await code(record(owner.client, "to_site", radio, { site: rows[0]!.id }))).toBe("MLEQ2");
    // The same tag in two companies is fine; twice in one isn't, in any case.
    await addItem("Key", "K-1");
    expect(
      await code(
        owner.client.rpc("save_equipment_item", {
          p_organisation_id: owner.orgId,
          p_kind_id: kinds.Radio!,
          p_tag: "k-1",
        }),
      ),
    ).toBe("MLEQ9");
  });

  it("someone who moves teams keeps the item: the new line manager sees it, the old one doesn't", async () => {
    const next = await member("line_manager");
    const ids = await db.query<{ user_id: string; id: string }>(
      "select user_id, id from public.memberships where organisation_id = $1 and user_id = any ($2)",
      [owner.orgId, [next.id, staff.lineManager.id]],
    );
    const of = (u: string) => ids.rows.find((r) => r.user_id === u)!.id;
    const worker = await addWorker(owner.orgId, {
      line_manager_membership_id: of(staff.lineManager.id),
    });
    const radio = await addItem();
    await record(staff.lineManager.client, "give", radio, { to: worker });
    await db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
      worker,
      of(next.id),
    ]);
    const sees = async (c: Client) =>
      (await list(c, "people")).rows.some((r) => r.item_id === radio);
    expect(await sees(next.client)).toBe(true);
    expect(await sees(staff.lineManager.client)).toBe(false);
    expect(await code(record(staff.lineManager.client, "take_back", radio))).toBe("42501");
    expect((await record(next.client, "take_back", radio)).error).toBeNull();
  });

  it("what an item cost: owner, super admin, Finance and ops manager only, nowhere else", async () => {
    const laptop = await addItem("Laptop", "LT-VALUE");
    const set = (c: Client, kobo: number) =>
      c.rpc("set_equipment_value", {
        p_organisation_id: owner.orgId,
        p_item_id: laptop,
        p_value_kobo: kobo,
      });
    expect((await set(staff.ops.client, 98_765_400)).error).toBeNull();
    for (const c of [staff.hr, staff.admin, staff.finance, staff.lineManager]) {
      expect(await code(set(c.client, 1))).toBe("42501");
    }
    const rows = async (c: Client) =>
      (await c.from("equipment_values").select("value_kobo").eq("item_id", laptop)).data!.length;
    for (const c of [owner, staff.superAdmin, staff.finance, staff.ops]) {
      expect(await rows(c.client)).toBe(1);
    }
    for (const c of [staff.hr, staff.admin, staff.lineManager])
      expect(await rows(c.client)).toBe(0);
    await record(owner.client, "give", laptop, { to: people.musa });
    for (const c of [owner.client, staff.hr.client, logins.musa.client]) {
      const all = await Promise.all([
        c.rpc("equipment_register", { p_organisation_id: owner.orgId, p_view: "all" }),
        c.rpc("equipment_item", { p_organisation_id: owner.orgId, p_item_id: laptop }),
        c.rpc("person_equipment", { p_organisation_id: owner.orgId, p_worker_id: people.musa }),
        c.rpc("my_equipment", { p_organisation_id: owner.orgId }),
      ]);
      expect(JSON.stringify(all.map((a) => a.data))).not.toContain("98765400");
    }
    const log = async (c: Client) =>
      (await c.from("audit_log").select("id").eq("entity", "equipment_values")).data!.length;
    expect(await log(owner.client)).toBeGreaterThan(0);
    expect(await log(staff.admin.client)).toBe(0);
  });

  it("a role that hides People sees and records none of it; it still answers for itself", async () => {
    const user = await createTestUser("eq-custom");
    const role = await db.query<{ id: string }>(
      `insert into public.custom_roles (organisation_id, name, packs, areas, created_by)
       values ($1, 'HR without People', array['hr']::public.membership_role[], array['leave'], $2) returning id`,
      [owner.orgId, owner.id],
    );
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'custom', $3)",
      [owner.orgId, user.id, role.rows[0]!.id],
    );
    const worker = await addWorker(owner.orgId);
    await link(user, worker);
    const radio = await addItem();
    await record(owner.client, "give", radio, { to: worker });
    for (const t of TABLES)
      expect((await user.client.from(t).select("organisation_id")).data).toEqual([]);
    expect(
      await code(user.client.rpc("equipment_counts", { p_organisation_id: owner.orgId })),
    ).toBe("MLAR1");
    expect(await code(record(user.client, "take_back", radio))).toBe("MLAR1");
    expect((await answer(user.client, (await last(radio)).id)).error).toBeNull();
  });

  it("never through Lira, but for what it reads", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, {
        sub: owner.id,
        role: "authenticated",
        amr: [{ method: "password", timestamp: Math.floor(Date.now() / 1000) }],
      });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query(
        "select set_config('request.headers', '{\"x-metalira-lira-card\":\"1\"}', true)",
      );
      for (const sql of [
        "select private.record_equipment($1, 'give', '[]', null, null, null, null, null, gen_random_uuid())",
        "select private.undo_equipment($1, gen_random_uuid(), null, 0, 'x')",
        "select private.answer_equipment($1, gen_random_uuid(), true, null, null)",
        "select private.equipment_signed_on_paper($1, gen_random_uuid(), null)",
        "select private.import_equipment($1, '[]', true, null, gen_random_uuid())",
        "select private.save_equipment_item($1, null, gen_random_uuid(), 'a', 'b', null)",
        "select private.save_equipment_kind($1, null, 'a', false)",
        "select private.archive_equipment_kind($1, gen_random_uuid(), true)",
        "select private.stop_equipment_item($1, gen_random_uuid(), true)",
        "select private.set_equipment_value($1, gen_random_uuid(), 1)",
      ]) {
        await db.query("savepoint s");
        await expect(db.query(sql, [owner.orgId]), sql).rejects.toMatchObject({ code: "MLEQ0" });
        await db.query("rollback to savepoint s");
      }
      await db.query("select private.equipment_register($1, 'leavers', null, null, null, 5, 0)", [
        owner.orgId,
      ]);
    } finally {
      await db.query("rollback");
    }
  });
});

describe("the first load", () => {
  const load = (rows: object[], save = false, expected?: Json, client = staff.hr.client) =>
    client.rpc("import_equipment", {
      p_organisation_id: owner.orgId,
      p_rows: rows.map((r, i) => ({ line: i + 2, ...r })) as unknown as Json,
      p_request_id: randomUUID(),
      p_save: save,
      p_expected: expected,
    });
  type Loaded = { counts: Record<string, number>; problems: { line: number; problem: string }[] };

  it("checks first and changes nothing, then does exactly that; asks people, and confirms for nobody", async () => {
    const [a, b] = [await addWorker(owner.orgId), await addWorker(owner.orgId)];
    const ids = await db.query<{ id: string; staff_id: string }>(
      "select id, staff_id from public.workers where id = any ($1)",
      [[a, b]],
    );
    const sid = (id: string) => ids.rows.find((r) => r.id === id)!.staff_id;
    const rows = [
      { kind: "radio", tag: "IMP-1", staff_id: sid(a).toLowerCase(), given_on: "2026-01-05" },
      { kind: "Radio", tag: "imp-1", staff_id: sid(b) },
      { kind: "Uniform", name: "Import shirt", staff_id: sid(a), quantity: 3 },
      { kind: "Uniform", name: "import shirt", staff_id: sid(b), quantity: 2 },
      { kind: "Laptop", tag: "IMP-2", site: "Head office", value_kobo: "5000000" },
      { kind: "Spaceship", tag: "IMP-3" },
      { kind: "Key", tag: "IMP-4", staff_id: "NOBODY-1" },
      { kind: "Key", tag: "IMP-5" },
      { kind: "Key" },
      { kind: "Radio", tag: "IMP-6", staff_id: sid(a), quantity: 2 },
    ];
    const count = async () =>
      (
        await db.query<{ n: number }>(
          `select ((select count(*) from public.equipment_items where organisation_id = $1)
             + (select count(*) from public.equipment_movements where organisation_id = $1)
             + (select count(*) from public.inbox_items where organisation_id = $1))::int as n`,
          [owner.orgId],
        )
      ).rows[0]!.n;
    const before = await count();
    const check = await load(rows);
    expect(check.error).toBeNull();
    const checked = check.data as unknown as Loaded;
    expect(checked.counts).toMatchObject({
      items: 4,
      given: 3,
      placed: 1,
      people: 2,
      left_out: 5,
      // HR doesn't set what an item cost, and is told so.
      values_left_out: 1,
    });
    expect(checked.problems.map((p) => p.line)).toEqual([3, 7, 8, 10, 11]);
    expect(await count()).toBe(before);
    expect(await code(load(rows, true, { ...checked.counts, given: 9 }))).toBe("MLEQ4");
    expect(await count()).toBe(before);
    const saved = await load(rows, true, checked.counts);
    expect(saved.error).toBeNull();
    expect((saved.data as unknown as Loaded).counts).toEqual(checked.counts);
    // 4 items, 4 lines and one notice a person.
    expect(await count()).toBe(before + 10);
    const held = (await person(owner.client, a)).held;
    expect(held).toHaveLength(2);
    expect(held.every((h) => h.answer === undefined)).toBe(true);
    // HR doesn't see values, so it can't set one from a file.
    expect((await owner.client.from("equipment_values").select("item_id")).data!.length).toBe(
      (await staff.ops.client.from("equipment_values").select("item_id")).data!.length,
    );
    const again = await load(rows);
    expect((again.data as unknown as Loaded).counts).toMatchObject({ items: 0 });
  });

  it("isn't for a line manager or Finance, takes 500 rows, and refuses one's own row", async () => {
    expect(
      await code(load([{ kind: "Key", tag: "Z" }], false, undefined, staff.lineManager.client)),
    ).toBe("42501");
    expect(
      await code(load([{ kind: "Key", tag: "Z" }], false, undefined, staff.finance.client)),
    ).toBe("42501");
    const boss = await member("hr");
    const worker = await addWorker(owner.orgId);
    await link(boss, worker);
    const { rows } = await db.query<{ s: string }>(
      "select staff_id as s from public.workers where id = $1",
      [worker],
    );
    const own = await load(
      [{ kind: "Key", tag: "OWN-1", staff_id: rows[0]!.s }],
      false,
      undefined,
      boss.client,
    );
    expect((own.data as unknown as Loaded).problems[0]!.problem).toContain("Somebody else records");
    const many = Array.from({ length: 501 }, (_, i) => ({ kind: "Key", tag: `M-${i}` }));
    expect(await code(load(many))).toBe("MLEQ8");
    const began = performance.now();
    const ok = await load(many.slice(0, 500));
    expect((ok.data as unknown as Loaded).counts.items).toBe(500);
    expect(performance.now() - began).toBeLessThan(8_000);
  }, 60_000);
});

describe("never pay, costs or the store", () => {
  it("is read by nothing in the database but the slice itself and the morning email", async () => {
    const { rows } = await db.query<{ name: string }>(
      `select n.nspname || '.' || p.proname as name from pg_proc p
         join pg_namespace n on n.oid = p.pronamespace
       where n.nspname in ('public', 'private') and p.prosrc ~* 'equipment_(kinds|items|values|movements|confirmations|now|register|counts|held)'
         and p.proname !~ 'equipment'
       union
       select 'view ' || viewname from pg_views
       where schemaname in ('public', 'private') and definition ~* 'equipment_(items|values|movements|confirmations)'
       union
       select 'policy ' || tablename from pg_policies
       where tablename !~ '^equipment_' and coalesce(qual, '') || coalesce(with_check, '') ~* 'equipment_'
       union
       select 'trigger ' || c.relname from pg_trigger t join pg_class c on c.oid = t.tgrelid
         join pg_proc p on p.oid = t.tgfoid
       where p.proname ~ 'equipment' and c.relname !~ '^equipment_'
       order by 1`,
    );
    expect(rows.map((r) => r.name)).toEqual([
      "private.checklist_facts", // whether a leaver still holds anything, for a tick that holds nothing up (2.3)
      "private.daily_digest_facts", // two counts for the morning email
      "private.person_checklists", // says so when a leaver's thing is lost or written off (2.3)
      "private.set_staff_part", // the starting kinds, when the part is turned on
      "public.change_history", // leaves the starting kinds out of the page
    ]);
    // And the slice itself writes to nothing but its own tables, the person's inbox and the change log.
    const writes = await db.query<{ t: string }>(
      `select distinct m[2] as t from pg_proc p join pg_namespace n on n.oid = p.pronamespace
       cross join lateral regexp_matches(p.prosrc, '(insert into|update|delete from)\\s+(public\\.[a-z_]+|private\\.[a-z_]+)', 'gi') m
       where n.nspname in ('public', 'private') and p.proname ~ 'equipment' order by 1`,
    );
    expect(writes.rows.map((r) => r.t)).toEqual([
      "private.equipment_imports", // which files were saved, so one saved twice counts once
      "public.audit_log",
      "public.equipment_confirmations",
      "public.equipment_items",
      "public.equipment_kinds",
      "public.equipment_movements",
      "public.equipment_values",
      "public.inbox_items",
    ]);
  });
});

describe("a pay run", () => {
  it("is the same to the kobo when what people hold is lost, written off or never returned", async () => {
    const company = await createTenantUser("eq-pay", "Equipment Payroll Org");
    const org = company.orgId;
    await giveRuleSetV1(admin, org);
    const hrUser = await member("hr", org);
    const hr = {
      supabase: hrUser.client,
      userId: hrUser.id,
      organisationId: org,
      role: "hr" as const,
    };
    const ids: string[] = [];
    for (const rate of [12_000_000, 9_111_111, 4_000_003]) {
      const id = await addWorker(org, { tax_state: "Lagos" });
      ids.push(id);
      const basic = Math.floor(rate / 2);
      const made = await admin.from("pay_rates").insert({
        organisation_id: org,
        worker_id: id,
        effective_from: "2025-01-06",
        pay_type: "monthly",
        basic_kobo: basic,
        housing_kobo: 0,
        transport_kobo: rate - basic,
        other_allowances_kobo: 0,
      } as never);
      expect(made.error).toBeNull();
    }
    const run = await runMutation(hr, createRunSpec, { periodStart: "2026-10-20" });
    expect(run.calculated).toBe(true);
    const slips = async () =>
      (
        await db.query(
          `select to_jsonb(p) - 'id' - 'created_at' - 'updated_at' as slip,
             (select jsonb_agg(to_jsonb(l) - 'id' - 'payslip_id' - 'created_at'
                order by l.kind, l.code, l.label, l.amount_kobo)
              from public.payslip_lines l where l.payslip_id = p.id) as lines
           from public.payslips p where p.run_id = $1 order by p.worker_id`,
          [run.runId],
        )
      ).rows;
    const extras = async () =>
      (
        await db.query<{ n: number }>(
          `select ((select count(*) from public.payroll_adjustments where organisation_id = $1)
             + (select count(*) from public.payroll_final_pay_items where organisation_id = $1)
             + (select count(*) from public.cost_entries where organisation_id = $1)
             + (select count(*) from public.stock_movements where organisation_id = $1))::int as n`,
          [org],
        )
      ).rows[0]!.n;
    await runMutation(hr, recalculateRunSpec, { runId: run.runId });
    const before = await slips();
    expect(before).toHaveLength(3);

    await company.client.rpc("set_staff_part", {
      p_organisation_id: org,
      p_part: "equipment",
      p_enabled: true,
    });
    const kind = await company.client
      .from("equipment_kinds")
      .select("id")
      .eq("name", "Laptop")
      .single();
    const does = async (action: string, item: string, at: number, worker?: string) => {
      const { error } = await company.client.rpc("record_equipment", {
        p_organisation_id: org,
        p_action: action,
        p_items: [{ item_id: item, seen: at }] as unknown as Json,
        p_request_id: randomUUID(),
        p_worker_id: worker,
        p_reason: action === "give" ? undefined : "Never came back",
      });
      expect(error).toBeNull();
    };
    for (const [i, end] of (["lost", "write_off", null] as const).entries()) {
      const item = await company.client.rpc("save_equipment_item", {
        p_organisation_id: org,
        p_kind_id: kind.data!.id,
        p_tag: `PAY-${i}`,
      });
      await company.client.rpc("set_equipment_value", {
        p_organisation_id: org,
        p_item_id: item.data!,
        p_value_kobo: 45_000_000,
      });
      await does("give", item.data!, 0, ids[i]);
      if (end) await does(end, item.data!, 1);
    }
    await runMutation(hr, recalculateRunSpec, { runId: run.runId });
    expect(await slips()).toEqual(before);
    expect(await extras()).toBe(0);
  }, 240_000);
});

describe("off, copies, the change log and deletion", () => {
  const setPart = (org: TenantUser, on: boolean) =>
    org.client.rpc("set_staff_part", {
      p_organisation_id: org.orgId,
      p_part: "equipment",
      p_enabled: on,
    });

  it("off: nothing is read or recorded; the exports carry it; on again it is all there, seeded once", async () => {
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: people.musa });
    const move = (await last(radio)).id;
    expect((await setPart(owner, false)).error).toBeNull();
    try {
      for (const t of TABLES) {
        expect((await owner.client.from(t).select("organisation_id")).data).toEqual([]);
      }
      for (const p of [
        record(owner.client, "take_back", radio),
        undo(owner.client, radio),
        answer(logins.musa.client, move),
        logins.musa.client.rpc("my_equipment", { p_organisation_id: owner.orgId }),
        owner.client.rpc("equipment_counts", { p_organisation_id: owner.orgId }),
        owner.client.rpc("equipment_held_by", {
          p_organisation_id: owner.orgId,
          p_worker_ids: [people.musa],
        }),
      ]) {
        expect(await code(p)).toBe("MLAR1");
      }
      await expect(
        db.query(
          `insert into public.equipment_kinds (organisation_id, name, created_by) values ($1, 'Torch', $2)`,
          [owner.orgId, owner.id],
        ),
      ).rejects.toMatchObject({ code: "MLAR1" });
      const maker = await member("hr");
      const begun = await maker.client.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "worker",
        p_worker_id: people.musa,
      });
      const off = await maker.client.rpc("data_export_off_tables", {
        p_export_id: begun.data!,
        p_kind: "worker",
      });
      expect(off.data).toEqual(
        expect.arrayContaining([
          { table_name: "equipment_movements", part: "equipment" },
          { table_name: "equipment_confirmations", part: "equipment" },
        ]),
      );
      const rows = await maker.client.rpc("data_export_rows", {
        p_export_id: begun.data!,
        p_kind: "worker",
        p_table: "equipment_movements",
        p_worker_column: "worker_id",
      });
      const got = rows.data as unknown as { worker_id: string; item_label: string }[];
      expect(got.length).toBeGreaterThan(3);
      // Nobody else's record is in it.
      expect(new Set(got.map((r) => r.worker_id))).toEqual(new Set([people.musa]));
    } finally {
      expect((await setPart(owner, true)).error).toBeNull();
    }
    expect(await holds(people.musa, radio)).toBe(true);
    expect(
      (await owner.client.from("equipment_kinds").select("id").eq("name", "Radio")).data,
    ).toHaveLength(1);
  });

  it("a hand-over undone stays in the wrong person's copy and history, with the reason", async () => {
    const wrong = await addWorker(owner.orgId);
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: wrong });
    await undo(staff.hr.client, radio, undefined, "Meant for Chidi's team");
    const maker = await member("hr");
    const begun = await maker.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: wrong,
    });
    const audit = await maker.client.rpc("data_export_worker_audit", { p_export_id: begun.data! });
    const mine = (audit.data as unknown as { action: string; reason: string | null }[]).filter(
      (r) => r.action.startsWith("equipment."),
    );
    expect(mine.map((r) => r.action)).toEqual(["equipment.given", "equipment.corrected"]);
    // The line is theirs; why may name somebody else, so it stays with the managers.
    expect(mine[1]!.reason).toBeNull();
    expect(JSON.stringify(audit.data)).not.toContain("Chidi's team");
    const lines = (await person(owner.client, wrong)).lines;
    expect(lines.map((l) => [l.kind, l.undone])).toEqual([
      ["corrected", false],
      ["given", true],
    ]);
  });

  it("the change log: admins read it, not while it is off, and nobody types a line of it", async () => {
    const rows = async () =>
      (await staff.admin.client.from("audit_log").select("id").eq("entity", "equipment_movements"))
        .data!.length;
    expect(await rows()).toBeGreaterThan(0);
    await setPart(owner, false);
    try {
      expect(await rows()).toBe(0);
    } finally {
      await setPart(owner, true);
    }
    expect(
      await code(
        owner.client.rpc("log_audit", {
          p_organisation_id: owner.orgId,
          p_action: "equipment.returned",
          p_entity: "equipment_movements",
        }),
      ),
    ).toBe("42501");
  });

  it("nobody writes a table directly, the secret key included", async () => {
    for (const client of [owner.client, staff.hr.client, admin]) {
      const r = await client.from("equipment_kinds").insert({
        organisation_id: owner.orgId,
        name: "Torch",
        created_by: owner.id,
      } as never);
      expect(r.error?.code).toBe("42501");
    }
  });

  it("a closed company's equipment goes with everything else", async () => {
    const org = await createTenantUser("eq-gone", "Equipment Gone");
    await setPart(org, true);
    const worker = await addWorker(org.orgId);
    const kind = await org.client.from("equipment_kinds").select("id").eq("name", "Key").single();
    const item = await org.client.rpc("save_equipment_item", {
      p_organisation_id: org.orgId,
      p_kind_id: kind.data!.id,
      p_tag: "K-9",
    });
    await org.client.rpc("set_equipment_value", {
      p_organisation_id: org.orgId,
      p_item_id: item.data!,
      p_value_kobo: 500_000,
    });
    const give = await org.client.rpc("record_equipment", {
      p_organisation_id: org.orgId,
      p_action: "give",
      p_items: [{ item_id: item.data, seen: 0 }] as unknown as Json,
      p_request_id: randomUUID(),
      p_worker_id: worker,
    });
    expect(give.error).toBeNull();
    const login = await workerLogin(org.orgId, worker);
    const done = await login.client.rpc("answer_equipment", {
      p_organisation_id: org.orgId,
      p_movement_id: (await last(item.data!)).id,
      p_received: true,
    });
    expect(done.error).toBeNull();
    const undone = await org.client.rpc("undo_equipment", {
      p_organisation_id: org.orgId,
      p_item_id: item.data!,
      p_seen: 1,
      p_reason: "Test",
    });
    expect(undone.error).toBeNull();
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - 400, current_date - 35)`,
      [org.orgId, org.id],
    );
    const deleted = await admin.rpc("delete_company_data", {
      p_organisation_id: org.orgId,
      p_confirm: org.orgId,
    });
    expect(deleted.error).toBeNull();
    for (const t of TABLES) {
      const left = await db.query(`select 1 from public.${t} where organisation_id = $1`, [
        org.orgId,
      ]);
      expect(left.rows, t).toEqual([]);
    }
  });
});

describe("the review's findings (24 Dec 2026)", () => {
  const app = async (client: Client) =>
    (await client.rpc("my_equipment", { p_organisation_id: owner.orgId })).data as unknown as {
      held: (Held & { to_answer?: Record<string, unknown>[] })[];
      lines: Record<string, unknown>[];
    };
  const paper = (client: Client, movement: string) =>
    client.rpc("equipment_signed_on_paper", {
      p_organisation_id: owner.orgId,
      p_movement_id: movement,
    });
  const heldBy = async (worker: string, item: string) =>
    (await person(owner.client, worker)).held.find((h) => h.item_id === item);
  const rename = (client: Client, item: string, tag: string, name?: string, kind = "Radio") =>
    client.rpc("save_equipment_item", {
      p_organisation_id: owner.orgId,
      p_item_id: item,
      p_kind_id: kinds[kind]!,
      p_tag: tag,
      p_name: name,
    });

  it("M1: after an undo the right hand-over keeps its real date; the line that stands still counts", async () => {
    const radio = await addItem();
    const [early, late] = [addDays(today, -10), addDays(today, -5)];
    await record(staff.hr.client, "give", radio, { to: people.musa, on: early });
    await undo(staff.hr.client, radio);
    expect(
      (await record(staff.hr.client, "give", radio, { to: people.chidi, on: early })).error,
    ).toBeNull();
    await record(staff.hr.client, "take_back", radio, { on: late });
    expect(await code(record(staff.hr.client, "give", radio, { to: people.musa, on: early }))).toBe(
      "MLEQ5",
    );
    // L9: the same for each person's own line of something in numbers.
    const shirt = await addCounted();
    await record(staff.hr.client, "give", shirt, { to: people.musa, quantity: 2, on: late });
    expect(
      await code(record(staff.hr.client, "take_back", shirt, { to: people.musa, on: early })),
    ).toBe("MLEQ5");
    expect(
      (await record(staff.hr.client, "give", shirt, { to: people.chidi, on: early })).error,
    ).toBeNull();
  });

  it("M2: a paper is never the giver's, never closes a dispute, and leaves the person their say", async () => {
    const radio = await addItem();
    await record(staff.lineManager.client, "give", radio, { to: people.musa });
    const move = (await last(radio)).id;
    expect(await code(paper(staff.lineManager.client, move))).toBe("MLEQ7");
    // Somebody else's paper first: settled, but Musa can still say otherwise.
    expect((await paper(staff.hr.client, move)).error).toBeNull();
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "received", how: "paper" });
    const asked = (await app(logins.musa.client)).held.find((h) => h.item_id === radio)!;
    expect(asked.to_answer).toEqual([expect.objectContaining({ on_paper: true })]);
    expect((await answer(logins.musa.client, move, false, "never_got")).error).toBeNull();
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "wrong", can_paper: false });
    expect(await code(paper(staff.hr.client, move))).toBe("MLEQ3");
    // Even one written straight into the table stays below what the person says.
    await expect(
      db.query(
        `insert into public.equipment_confirmations (organisation_id, movement_id, worker_id, answer, how, recorded_by)
         values ($1, $2, $3, 'received', 'paper', $4)`,
        [owner.orgId, move, people.musa, staff.hr.id],
      ),
    ).rejects.toMatchObject({ code: "MLEQ3" });
    const todo = await staff.hr.client.rpc("equipment_register", {
      p_organisation_id: owner.orgId,
      p_view: "wrong",
    });
    expect(JSON.stringify(todo.data)).toContain(radio);
    expect((await answer(logins.musa.client, move)).error).toBeNull();
    expect((await answer(logins.musa.client, move)).error).toBeNull();
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "received", how: "app" });
    const { rows } = await db.query(
      "select 1 from public.equipment_confirmations where movement_id = $1",
      [move],
    );
    expect(rows).toHaveLength(3);
  });

  it("M3: nobody finds or writes off what they lost themselves; found is on the person's record", async () => {
    const boss = await member("ops_manager");
    const worker = await addWorker(owner.orgId);
    await link(boss, worker);
    const [a, b, c] = [await addItem(), await addItem(), await addItem()];
    for (const item of [a, b]) {
      await record(owner.client, "give", item, { to: worker });
      await record(owner.client, "lost", item, { reason: "Not in the car" });
    }
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.manager_clock_links set status = 'unlinked', closed_at = now(), close_reason = 'unlinked' where worker_id = $1",
      [worker],
    );
    await db.query("update public.memberships set worker_id = null where user_id = $1", [boss.id]);
    await db.query("commit");
    expect(await code(record(boss.client, "found", a))).toBe("MLEQ6");
    expect(await code(record(boss.client, "write_off", b, { reason: "Gone" }))).toBe("MLEQ6");
    const page = await boss.client.rpc("equipment_item", {
      p_organisation_id: owner.orgId,
      p_item_id: a,
    });
    expect((page.data as { can_record: boolean }).can_record).toBe(false);

    await record(owner.client, "give", c, { to: people.musa });
    await record(owner.client, "lost", c, { reason: "Left on a bus" });
    // L11: his line manager opens it, though it is with nobody now, and can't mark it found.
    const lm = await staff.lineManager.client.rpc("equipment_item", {
      p_organisation_id: owner.orgId,
      p_item_id: c,
    });
    expect(lm.error).toBeNull();
    expect((lm.data as { can_record: boolean }).can_record).toBe(false);
    expect(await code(record(staff.lineManager.client, "found", c))).toBe("42501");
    await record(owner.client, "found", c);
    expect(await last(c)).toMatchObject({ kind: "found", worker_id: people.musa, held: 0 });
    expect(await holds(people.musa, c)).toBe(false);
    const kindsOf = (lines: Record<string, unknown>[]) =>
      lines.filter((l) => l.item_id === c).map((l) => l.kind);
    expect(kindsOf((await person(owner.client, people.musa)).lines)).toEqual([
      "found",
      "lost",
      "given",
    ]);
    expect(kindsOf((await app(logins.musa.client)).lines)).toEqual(["found", "lost", "given"]);
    // Undone, it is lost again, by the same person.
    await undo(owner.client, c);
    expect(await last(c)).toMatchObject({ state: "lost", worker_id: people.musa });
  });

  it("M4: a holder changes nothing about what they hold; a new name asks whoever confirmed the old", async () => {
    const boss = await member("ops_manager");
    const worker = await addWorker(owner.orgId);
    await link(boss, worker);
    const mine = await addItem();
    await record(owner.client, "give", mine, { to: worker });
    expect(await code(rename(boss.client, mine, "SWAP-1"))).toBe("MLEQ6");
    expect(
      await code(
        boss.client.rpc("set_equipment_value", {
          p_organisation_id: owner.orgId,
          p_item_id: mine,
          p_value_kobo: 100,
        }),
      ),
    ).toBe("MLEQ6");
    // Its kind's name is part of what it is called.
    expect(
      await code(
        boss.client.rpc("save_equipment_kind", {
          p_organisation_id: owner.orgId,
          p_kind_id: kinds.Radio!,
          p_name: "Old radio",
        }),
      ),
    ).toBe("MLEQ6");
    const shirt = await addCounted("Own shirt");
    await record(owner.client, "give", shirt, { to: worker });
    expect(
      await code(
        boss.client.rpc("save_equipment_item", {
          p_organisation_id: owner.orgId,
          p_item_id: shirt,
          p_kind_id: kinds.Uniform!,
          p_name: "Towel",
        }),
      ),
    ).toBe("MLEQ6");

    const tag = `REN-${randomUUID().slice(0, 6)}`;
    const radio = await addItem("Radio", tag);
    await record(owner.client, "give", radio, { to: people.musa });
    const move = (await last(radio)).id;
    await answer(logins.musa.client, move);
    expect((await rename(staff.hr.client, radio, `${tag}-B`, "Motorola")).error).toBeNull();
    const after = await heldBy(people.musa, radio);
    expect(after).toMatchObject({ confirmed_as: `Radio ${tag}`, tag: `${tag}-B` });
    expect(after!.answer).toBeUndefined();
    const asked = (await app(logins.musa.client)).held.find((h) => h.item_id === radio)!;
    expect(asked.answer).toBeUndefined();
    expect(asked.to_answer).toEqual([
      expect.objectContaining({ confirmed_as: `Radio ${tag}`, on_paper: false }),
    ]);
    // Wrong under the new name stays open when it is changed again, until he says he has it.
    await answer(logins.musa.client, move, false, "different_item");
    await rename(staff.hr.client, radio, `${tag}-C`);
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "wrong" });
    await answer(logins.musa.client, move);
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "received" });
    // Only the kind of a named item: asked again too, as the form says, and back again it stands.
    await rename(staff.hr.client, radio, `${tag}-C`, "Motorola");
    await answer(logins.musa.client, move);
    expect(
      (await rename(staff.hr.client, radio, `${tag}-C`, "Motorola", "Phone")).error,
    ).toBeNull();
    expect((await heldBy(people.musa, radio))!.answer).toBeUndefined();
    await rename(staff.hr.client, radio, `${tag}-C`, "Motorola");
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "received" });
    await rename(staff.hr.client, radio, `${tag}-C`, "Motorola", "Phone");
    await answer(logins.musa.client, move);
    expect(await heldBy(people.musa, radio)).toMatchObject({ answer: "received" });
    // The whole list says the same as one person's page.
    const all = (await list(owner.client, "people")).rows.filter(
      (r) => r.worker_id === people.musa,
    );
    const page = (await person(owner.client, people.musa)).held;
    expect(new Map(all.map((r) => [r.item_id, r.answer]))).toEqual(
      new Map(page.map((h) => [h.item_id, h.answer])),
    );
  });

  it("L1: an old page is refused for things in numbers too", async () => {
    const shirt = await addCounted();
    await record(staff.hr.client, "give", shirt, { to: people.musa, quantity: 2 });
    const at = await seen(shirt, people.musa);
    const back = (by: Client) => record(by, "take_back", shirt, { to: people.musa, seen: at });
    expect((await back(staff.hr.client)).error).toBeNull();
    expect(await code(back(staff.admin.client))).toBe("MLEQ4");
    expect((await heldBy(people.musa, shirt))!.quantity).toBe(1);
  });

  it("L2 to L6: a file beside hand-overs, twice, changed since the check, and past 50 things", async () => {
    const load = (rows: object[], save: boolean, expected?: Json, press: string = randomUUID()) =>
      staff.ops.client.rpc("import_equipment", {
        p_organisation_id: owner.orgId,
        p_rows: rows.map((r, i) => ({ line: i + 2, ...r })) as unknown as Json,
        p_request_id: press,
        p_save: save,
        p_expected: expected,
      });
    const countsOf = (d: unknown) => (d as { counts: Record<string, unknown> }).counts;

    // L2: the same two things in numbers, locked in opposite orders by the file and by a hand-over.
    const names = [`Dead ${(counter += 1)}`, `Lock ${(counter += 1)}`];
    const things = [await addCounted(names[0]), await addCounted(names[1])].sort();
    const nameOf = new Map(
      (
        await db.query<{ id: string; name: string }>(
          "select id, name from public.equipment_items where id = any ($1)",
          [things],
        )
      ).rows.map((x) => [x.id, x.name]),
    );
    const { rows: ids } = await db.query<{ id: string; s: string }>(
      "select id, staff_id as s from public.workers where id = any ($1)",
      [[people.chidi, people.ngozi]],
    );
    const sid = (id: string) => ids.find((x) => x.id === id)!.s;
    const backwards = [...things]
      .reverse()
      .map((id) => ({ kind: "Uniform", name: nameOf.get(id), staff_id: sid(people.chidi) }));
    for (let i = 0; i < 12; i += 1) {
      const [a, b] = await Promise.all([
        load(backwards, false),
        record(staff.hr.client, "give", things, { to: people.ngozi }),
      ]);
      expect([a.error, b.error]).toEqual([null, null]);
    }

    // L5: items only, saved twice with one press.
    const press = randomUUID();
    const plain = [{ kind: "Key", tag: `ONCE-${press}`.slice(0, 40) }];
    const checked = countsOf((await load(plain, false, undefined, press)).data);
    const [first, second] = [
      await load(plain, true, checked as Json, press),
      await load(plain, true, checked as Json, press),
    ];
    expect(first.error).toBeNull();
    expect(second.data).toMatchObject({ again: true, counts: { items: 1 } });

    // L4: another row is the bad one now, with the same numbers.
    const x = randomUUID().slice(0, 8);
    const inTheWay = await addItem("Key", `A-${x}`);
    const pair = [
      { kind: "Key", tag: `A-${x}` },
      { kind: "Key", tag: `B-${x}` },
    ];
    const before = countsOf((await load(pair, false)).data);
    expect(before).toMatchObject({ items: 1, left_out: 1 });
    await rename(staff.hr.client, inTheWay, `B-${x}`, undefined, "Key");
    expect(await code(load(pair, true, before as Json))).toBe("MLEQ4");

    // L3: somebody with 49 gets one from a file and one by hand at the same moment.
    const full = await addWorker(owner.orgId);
    await db.query(
      `with i as (insert into public.equipment_items (organisation_id, kind_id, counted, tag, created_by)
         select $1, $2, false, 'G-' || $3::text || '-' || n, $4 from generate_series(1, 49) n returning id)
       insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
       select $1, i.id, 'given', $5, $4, gen_random_uuid() from i`,
      [owner.orgId, kinds.Key, x, staff.hr.id, full],
    );
    const { rows: who } = await db.query<{ s: string }>(
      "select staff_id as s from public.workers where id = $1",
      [full],
    );
    const one = [{ kind: "Key", tag: `LAST-${x}`, staff_id: who[0]!.s }];
    const ready = countsOf((await load(one, false)).data);
    const hand = await addItem();
    await Promise.all([
      load(one, true, ready as Json),
      record(staff.hr.client, "give", hand, { to: full }),
    ]);
    expect((await person(owner.client, full)).held).toHaveLength(50);
  }, 60_000);

  it("L7, L8: digits in a name never stop a hand-over; a tag has no characters nobody can see", async () => {
    const diary = await addCounted("2024-2025 diary");
    expect(
      (await record(staff.hr.client, "give", diary, { to: people.musa, quantity: 20 })).error,
    ).toBeNull();
    const phone = await addItem("Phone", "356938035643809");
    expect((await record(staff.hr.client, "give", phone, { to: people.musa })).error).toBeNull();
    const { rows } = await db.query<{ body: string }>(
      "select body from public.inbox_items where worker_id = $1 order by created_at desc limit 2",
      [people.musa],
    );
    expect(rows[0]!.body).toMatch(/^Phone\n/);
    expect(rows[1]!.body).toMatch(/^20 Uniform\n/);

    const tag = `Z-${randomUUID().slice(0, 6)}`;
    await addItem("Key", tag);
    const add = (t: string) =>
      code(
        owner.client.rpc("save_equipment_item", {
          p_organisation_id: owner.orgId,
          p_kind_id: kinds.Key!,
          p_tag: t,
        }),
      );
    expect(await add(`${tag}\u200B`)).toBe("23514");
    expect(await add(`\u202E${tag}`)).toBe("23514");
    // Full-width letters are the same tag.
    expect(await add(tag.replace("Z", "\uFF3A"))).toBe("MLEQ9");
    // Names keep their accents.
    const named = await addCounted("Ọkẹkẹ́ apron");
    expect(JSON.stringify((await list(owner.client, "all")).rows)).toContain("Ọkẹkẹ́ apron");
    expect(named).toBeTruthy();
  });

  it("L10: the person sees that a mistake was undone, not why", async () => {
    const radio = await addItem();
    await record(staff.hr.client, "give", radio, { to: people.musa });
    await undo(staff.hr.client, radio, undefined, "Meant for Bisi Ade");
    expect(JSON.stringify(await person(owner.client, people.musa))).toContain("Bisi Ade");
    const own = await app(logins.musa.client);
    expect(JSON.stringify(own)).not.toContain("Bisi Ade");
    expect(own.lines[0]).toMatchObject({ kind: "corrected", corrects: "given" });

    // Nor a manager about their own record, on the person's page or the item's.
    const boss = await member("hr");
    const worker = await addWorker(owner.orgId);
    await link(boss, worker);
    const theirs = await addItem();
    await record(owner.client, "give", theirs, { to: worker });
    await undo(owner.client, theirs, undefined, "Meant for Bisi Ade");
    const item = (client: Client) =>
      client.rpc("equipment_item", { p_organisation_id: owner.orgId, p_item_id: theirs });
    expect(JSON.stringify(await person(boss.client, worker))).not.toContain("Bisi Ade");
    expect(JSON.stringify((await item(boss.client)).data)).not.toContain("Bisi Ade");
    expect(JSON.stringify((await item(staff.hr.client)).data)).toContain("Bisi Ade");
  });
});

describe("speed", () => {
  it("1,500 people and 5,000 items with 15,000 lines, without and with statistics", async () => {
    const big = await createTenantUser("eq-big", "Big Equipment Org");
    await setBig(big);
    const reader = await member("line_manager", big.orgId);
    await db.query(
      `update public.workers w set line_manager_membership_id = m.id
       from public.memberships m
       where m.organisation_id = $1 and m.user_id = $2 and w.organisation_id = $1
         and w.id in (select id from public.workers where organisation_id = $1 order by staff_id limit 40)`,
      [big.orgId, reader.id],
    );
    const one = await db.query<{ id: string; item: string }>(
      `select worker_id as id, item_id as item from public.equipment_movements
       where organisation_id = $1 and state = 'with_person' order by created_at desc limit 1`,
      [big.orgId],
    );
    const measure = async (when: string) => {
      const reads: [string, () => PromiseLike<{ error: unknown }>][] = [
        ["counts", () => big.client.rpc("equipment_counts", { p_organisation_id: big.orgId })],
        ["to do", () => big.client.rpc("equipment_to_do", { p_organisation_id: big.orgId })],
        ...(["all", "people", "unconfirmed", "leavers"] as const).map(
          (v): [string, () => PromiseLike<{ error: unknown }>] => [
            v,
            () => big.client.rpc("equipment_register", { p_organisation_id: big.orgId, p_view: v }),
          ],
        ),
        [
          "search",
          () =>
            big.client.rpc("equipment_register", {
              p_organisation_id: big.orgId,
              p_view: "all",
              p_q: "B-4321",
            }),
        ],
        [
          "team",
          () =>
            reader.client.rpc("equipment_register", {
              p_organisation_id: big.orgId,
              p_view: "people",
            }),
        ],
        ["pick", () => big.client.rpc("equipment_to_give", { p_organisation_id: big.orgId })],
        [
          "person",
          () =>
            big.client.rpc("person_equipment", {
              p_organisation_id: big.orgId,
              p_worker_id: one.rows[0]!.id,
            }),
        ],
        [
          "item",
          () =>
            big.client.rpc("equipment_item", {
              p_organisation_id: big.orgId,
              p_item_id: one.rows[0]!.item,
            }),
        ],
      ];
      const took: Record<string, number> = {};
      for (const [name, run] of reads) {
        const times: number[] = [];
        for (let i = 0; i < 3; i += 1) {
          const began = performance.now();
          const { error } = await run();
          times.push(performance.now() - began);
          expect(error, name).toBeNull();
        }
        took[name] = Math.round(Math.max(...times));
      }
      console.log(`equipment ${when}: ${JSON.stringify(took)}`);
      for (const [name, ms] of Object.entries(took))
        expect(ms, `${name} ${when}`).toBeLessThan(1500);
    };
    await measure("without statistics");
    for (const t of TABLES) await db.query(`analyze public.${t}`);
    await db.query("analyze public.workers");
    await measure("with statistics");
  }, 240_000);

  async function setBig(big: TenantUser) {
    await big.client.rpc("set_staff_part", {
      p_organisation_id: big.orgId,
      p_part: "equipment",
      p_enabled: true,
    });
    await db.query(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, employment_type, start_date, status, end_date)
       select $1, 'B' || lpad(n::text, 5, '0'), 'Person', n::text, 'permanent', '2025-01-06',
         (case when n % 30 = 0 then 'ended' else 'active' end)::public.worker_status,
         case when n % 30 = 0 then current_date end
       from generate_series(1, 1500) n`,
      [big.orgId],
    );
    await db.query(
      `insert into public.equipment_items (organisation_id, kind_id, counted, tag, created_by)
       select $1, (select id from public.equipment_kinds where organisation_id = $1 and name = 'Radio'), false, 'B-' || n, $2
       from generate_series(1, 4990) n`,
      [big.orgId, big.id],
    );
    await db.query(
      `insert into public.equipment_items (organisation_id, kind_id, counted, name, created_by)
       select $1, (select id from public.equipment_kinds where organisation_id = $1 and name = 'Uniform'), true, 'Shirt ' || n, $2
       from generate_series(1, 10) n`,
      [big.orgId, big.id],
    );
    // Everything given, half of it taken back and given again; and two kinds of shirt for everyone.
    const give = (kind: string, every: number) =>
      db.query(
        `insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, recorded_by, request_id)
         select $1, i.id, $3, case when $3 = 'given' then w.id end, $2, gen_random_uuid()
         from (select id, row_number() over (order by tag) as n from public.equipment_items
               where organisation_id = $1 and not counted) i
         join (select id, row_number() over (order by staff_id) as n from public.workers
               where organisation_id = $1 and status = 'active') w on w.n = 1 + i.n % 1450
         where i.n % $4 = 0`,
        [big.orgId, big.id, kind, every],
      );
    await give("given", 1);
    await give("returned", 2);
    await give("given", 4);
    await db.query(
      `insert into public.equipment_movements (organisation_id, item_id, kind, worker_id, quantity, recorded_by, request_id)
       select $1, i.id, 'given', w.id, 2, $2, gen_random_uuid()
       from public.equipment_items i join public.workers w on w.organisation_id = $1 and w.status = 'active'
       where i.organisation_id = $1 and i.counted and i.name in ('Shirt 1', 'Shirt 2', 'Shirt 3', 'Shirt 4')`,
      [big.orgId, big.id],
    );
    // Some of the holders leave afterwards.
    await db.query(
      `update public.workers set status = 'ended', end_date = current_date
       where organisation_id = $1 and staff_id like 'B00%7'`,
      [big.orgId],
    );
  }
});
