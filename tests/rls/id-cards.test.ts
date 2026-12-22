/**
 * Employee ID cards against the real database and Storage (docs/ID_CARDS.md):
 * - Off until an owner or super admin turns them on; made, renewed and stopped by the owner, a
 *   super admin and HR only, never through Lira, never for a picture nobody else confirmed.
 * - The notice first: read in the app, or HR's record of giving it. HR's own picture only for
 *   somebody with none, and after a removal only once the notice was given again.
 * - One current card, plus at most one older one inside its 14 days; both stop on leaving.
 * - The public check gives one answer for every card that doesn't work, limits those tries by
 *   address, and always answers a card that works.
 * - Rows are kept, the audit never holds the code or the path, and the person's copy has the card.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkPhoto } from "@/lib/profile-photos";

import { drawnFace } from "../helpers/images";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const BUCKET = "id-card-photos";
const NOTICE = "0.1";
const checked = checkPhoto(drawnFace(64, [30, 110, 160]));
if (!checked.ok) throw new Error("The drawn face is not a picture");
const FACE = checked.bytes;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let users: Record<"hr" | "adminUser" | "finance" | "guard" | "colleague", TestUser>;
const ip = () => randomBytes(32).toString("hex");

async function worker(first: string, extra: Record<string, unknown> = {}, org = owner.orgId) {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `ID-${randomUUID().slice(0, 8)}`,
      first_name: first,
      last_name: "Card",
      job_title: "Security guard",
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    } as never)
    .select("id, staff_id")
    .single();
  expect(error).toBeNull();
  return data as { id: string; staff_id: string };
}

async function member(user: TestUser, role: string, workerId?: string, org = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: org,
    user_id: user.id,
    role,
    ...(workerId ? { worker_id: workerId } : {}),
  } as never);
  expect(error).toBeNull();
}

const turn = (who: Client, enabled: boolean, org = owner.orgId) =>
  who.rpc("set_id_cards_enabled", { p_organisation_id: org, p_enabled: enabled });
const read = (who: Client, version = NOTICE) =>
  who.rpc("read_id_card_notice", { p_organisation_id: owner.orgId, p_version: version });
const give = (who: Client, workerId: string) =>
  who.rpc("record_id_card_notice_given", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
    p_version: NOTICE,
  });
const stop = (who: Client, cardId: string, kind: string, reason = "Said so at the gate") =>
  who.rpc("stop_id_card", {
    p_organisation_id: owner.orgId,
    p_card_id: cardId,
    p_kind: kind,
    p_reason: reason,
  });

/** The person adds their own profile picture, as the server does. */
async function addPicture(who: Client, orgId = owner.orgId): Promise<string> {
  const org = { p_organisation_id: orgId };
  await who.rpc("read_profile_photo_notice", { ...org, p_version: NOTICE });
  const begun = await who.rpc("begin_profile_photo", {
    ...org,
    p_file_ext: "png",
    p_version: NOTICE,
  });
  expect(begun.error).toBeNull();
  const photo = begun.data![0]!;
  await admin.storage
    .from("profile-photos")
    .upload(photo.storage_path, FACE, { contentType: "image/png" });
  expect(
    (await who.rpc("finish_profile_photo", { ...org, p_photo_id: photo.photo_id })).error,
  ).toBeNull();
  return photo.photo_id;
}

interface Issue {
  photoId?: string;
  replaces?: string;
  kind?: string;
  reason?: string;
  keepOld?: boolean;
  upload?: boolean;
  orgId?: string;
}

/** What the server does for one card. */
async function issue(who: Client, workerId: string, options: Issue = {}) {
  const id = randomUUID();
  const code = randomBytes(16).toString("hex");
  const orgId = options.orgId ?? owner.orgId;
  const path = `${orgId}/${id}.png`;
  if (options.upload !== false) {
    const up = await admin.storage.from(BUCKET).upload(path, FACE, { contentType: "image/png" });
    expect(up.error).toBeNull();
  }
  const { data, error } = await who.rpc("issue_id_card", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
    p_card_id: id,
    p_code_hash: `\\x${createHash("sha256").update(code).digest("hex")}`,
    p_code_key_version: 1,
    p_version: NOTICE,
    p_photo_source: options.photoId ? "profile" : "card",
    p_photo_ext: "png",
    ...(options.photoId ? { p_photo_id: options.photoId } : {}),
    ...(options.replaces
      ? {
          p_replaces: options.replaces,
          p_kind: options.kind ?? "renewed",
          p_reason: options.reason ?? "",
          p_keep_old: options.keepOld ?? false,
        }
      : {}),
  });
  return { id, code, path, error, validUntil: data?.[0]?.valid_until };
}

/** A person who doesn't use the app, with a card HR made. */
async function holder(first: string) {
  const person = await worker(first);
  expect((await give(users.hr.client, person.id)).error).toBeNull();
  const card = await issue(users.hr.client, person.id);
  expect(card.error).toBeNull();
  return { person, card };
}

async function check(code: string, address = ip()) {
  const { data, error } = await admin.rpc("id_card_check", {
    p_code_hash: `\\x${createHash("sha256").update(code).digest("hex")}`,
    p_address_key: address,
  });
  expect(error).toBeNull();
  return data![0]!;
}
const state = async (code: string) => (await check(code)).state;

async function peopleRow(workerId: string) {
  const { data, error } = await users.hr.client.rpc("id_card_people", {
    p_organisation_id: owner.orgId,
    p_version: NOTICE,
    p_worker_ids: [workerId],
  });
  expect(error).toBeNull();
  return data![0];
}

/** Runs one statement as the table owner, with only the `always` triggers firing. */
async function asTableOwner(sql: string, params: unknown[]) {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("id-owner", "Card Org");
  other = await createTenantUser("id-other", "Card Elsewhere");
  const names = ["hr", "adminUser", "finance", "guard", "colleague"] as const;
  const made = await Promise.all(names.map((n) => createTestUser(`id-${n}`, `Card ${n}`)));
  users = Object.fromEntries(names.map((n, i) => [n, made[i]!])) as typeof users;
  await member(users.hr, "hr");
  await member(users.adminUser, "admin");
  await member(users.finance, "finance");
  await member(users.guard, "worker", (await worker("Guard")).id);
  await member(users.colleague, "worker", (await worker("Colleague")).id);
});

afterAll(async () => {
  await db?.end();
});

const recordOf = async (user: TestUser) =>
  (
    await db.query<{ worker_id: string }>(
      "select worker_id from public.memberships where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id],
    )
  ).rows[0]!.worker_id;

describe("the switch", () => {
  it("is off to start with, and an owner or super admin turns it on", async () => {
    const person = await worker("Early");
    expect((await give(users.hr.client, person.id)).error?.code).toBe("MLID2");
    expect((await issue(users.hr.client, person.id)).error?.code).toBe("MLID2");
    for (const who of [users.hr, users.adminUser, users.finance, users.guard, other]) {
      expect((await turn(who.client, true)).error?.code).toBe("42501");
    }
    expect((await turn(owner.client, true)).error).toBeNull();
    // The same again adds no row.
    expect((await turn(owner.client, true)).error).toBeNull();
    const { rows } = await db.query(
      "select enabled, set_by from public.id_card_settings where organisation_id = $1",
      [owner.orgId],
    );
    expect(rows).toEqual([{ enabled: true, set_by: owner.id }]);
  });
});

describe("the notice and the picture", () => {
  it("needs the notice, then a card uses the profile picture that was looked at", async () => {
    const guard = await recordOf(users.guard);
    const photoId = await addPicture(users.guard.client);
    expect((await issue(users.hr.client, guard, { photoId })).error?.code).toBe("MLID3");
    expect((await read(users.guard.client, "1.0")).error?.code).toBe("MLID3");
    expect((await read(users.guard.client)).error).toBeNull();
    expect((await read(users.guard.client)).error).toBeNull();
    expect(await peopleRow(guard)).toMatchObject({ state: "ready", photo_id: photoId });
    // The wrong picture, HR's own while they have one, and a copy that never arrived.
    expect((await issue(users.hr.client, guard, { photoId: randomUUID() })).error?.code).toBe(
      "MLIDB",
    );
    expect((await issue(users.hr.client, guard)).error?.code).toBe("MLIDC");
    expect((await issue(users.hr.client, guard, { photoId, upload: false })).error?.code).toBe(
      "MLIDA",
    );
    for (const who of [users.adminUser, users.finance, users.guard, other]) {
      expect((await issue(who.client, guard, { photoId })).error?.code).toBe("42501");
    }
    const card = await issue(users.hr.client, guard, { photoId });
    expect(card.error).toBeNull();
    expect((await issue(users.hr.client, guard, { photoId })).error?.code).toBe("MLID9");
    expect(await check(card.code)).toMatchObject({
      state: "valid",
      full_name: "Guard Card",
      job_title: "Security guard",
      photo_path: card.path,
    });
    // The person sees it; a colleague and another company see no row of it.
    const mine = await users.guard.client.rpc("my_id_card", {
      p_organisation_id: owner.orgId,
      p_version: NOTICE,
    });
    expect(mine.data).toMatchObject([{ card_id: card.id, works: true, notice_source: "app" }]);
    for (const [who, sees] of [
      [users.guard, 1],
      [users.adminUser, 1],
      [users.colleague, 0],
      [users.finance, 0],
      [other, 0],
    ] as const) {
      const rows = await who.client.from("id_cards").select("id").eq("id", card.id);
      expect([who.id, rows.data?.length]).toEqual([who.id, sees]);
    }
    // Nobody signed in reads the code's hash.
    const hash = await owner.client.from("id_cards").select("code_hash").eq("id", card.id);
    expect(hash.error?.code).toBe("42501");

    // Changing the picture leaves the card; removing it stops the card, and HR's own picture
    // waits for the notice again.
    const org = { p_organisation_id: owner.orgId };
    await addPicture(users.guard.client);
    expect(await state(card.code)).toBe("valid");
    expect(await peopleRow(guard)).toMatchObject({ picture_changed: true });
    expect((await users.guard.client.rpc("remove_my_profile_photo", org)).error).toBeNull();
    expect((await issue(users.hr.client, guard, { replaces: card.id })).error?.code).toBe("MLIDE");
    expect(await peopleRow(guard)).toMatchObject({ notice_again: true });
    expect((await give(users.hr.client, guard)).error).toBeNull();
    expect(await peopleRow(guard)).toMatchObject({ notice_again: false, notice_source: "given" });
  });

  it("stops the card made from a picture the person removes", async () => {
    const colleague = await recordOf(users.colleague);
    const photoId = await addPicture(users.colleague.client);
    await read(users.colleague.client);
    const card = await issue(owner.client, colleague, { photoId });
    expect(card.error).toBeNull();
    await users.colleague.client.rpc("remove_my_profile_photo", { p_organisation_id: owner.orgId });
    expect(await state(card.code)).toBe("invalid");
  });

  it("takes HR's picture for someone who doesn't use the app, with who gave the notice", async () => {
    const person = await worker("Offline");
    expect((await issue(users.hr.client, person.id)).error?.code).toBe("MLID3");
    for (const who of [users.adminUser, users.finance, users.guard, other]) {
      expect((await give(who.client, person.id)).error?.code).toBe("42501");
    }
    expect((await give(users.hr.client, person.id)).error).toBeNull();
    expect((await give(users.hr.client, person.id)).error).toBeNull();
    const notices = await db.query(
      "select source, recorded_by, notice_version from public.id_card_notices where worker_id = $1",
      [person.id],
    );
    expect(notices.rows).toEqual([
      { source: "given", recorded_by: users.hr.id, notice_version: NOTICE },
    ]);
    const card = await issue(users.hr.client, person.id);
    expect(card.error).toBeNull();
    // It never becomes a profile picture.
    const faces = await db.query("select 1 from public.profile_photos where worker_id = $1", [
      person.id,
    ]);
    expect(faces.rowCount).toBe(0);

    // They sign in later: they see it, read the notice themselves, and have it removed.
    const user = await createTestUser("id-later", "Card Later");
    await member(user, "worker", person.id);
    const mine = () =>
      user.client.rpc("my_id_card", { p_organisation_id: owner.orgId, p_version: NOTICE });
    expect((await mine()).data).toMatchObject([
      { works: true, photo_source: "card", notice_source: "given" },
    ]);
    expect((await read(user.client)).error).toBeNull();
    expect((await mine()).data).toMatchObject([{ notice_source: "app" }]);
    const gone = await user.client.rpc("remove_my_id_card_picture", {
      p_organisation_id: owner.orgId,
    });
    expect(gone.error).toBeNull();
    expect(await state(card.code)).toBe("invalid");
    expect((await issue(users.hr.client, person.id)).error?.code).toBe("MLIDE");
    expect((await give(users.hr.client, person.id)).error).toBeNull();
    expect((await issue(users.hr.client, person.id)).error).toBeNull();
  });

  it("refuses somebody with no job title, one's own notice and Lira", async () => {
    const plain = await worker("Plain", { job_title: null });
    await give(users.hr.client, plain.id);
    expect((await issue(users.hr.client, plain.id)).error?.code).toBe("MLID6");
    const claims = await liveClaims(db, { sub: users.hr.id, role: "authenticated" });
    for (const [sql, params] of [
      ["select public.record_id_card_notice_given($1, $2, '0.1')", [owner.orgId, plain.id]],
      ["select public.stop_id_card($1, $2, 'lost', 'Lost it')", [owner.orgId, randomUUID()]],
    ] as const) {
      await db.query("begin");
      try {
        await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
        await db.query(
          `select set_config('request.headers', '{"x-metalira-lira-card":"1"}', true)`,
        );
        await db.query("set local role authenticated");
        await expect(db.query(sql, [...params])).rejects.toMatchObject({ code: "MLID0" });
      } finally {
        await db.query("rollback");
      }
    }
  });
});

describe("one's own card", () => {
  /** An employee record for a manager's login, old enough to link (MC.1 re-review L-C). */
  async function recordFor(user: TestUser, org: string) {
    const record = await worker("Own", { email: user.email }, org);
    await asTableOwner(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1`,
      [record.id],
    );
    return record;
  }

  /** Linked as people do it (MC.1): somebody else starts, the manager accepts from their login. */
  async function linkRecord(starter: Client, manager: TestUser, workerId: string, org: string) {
    const started = await starter.rpc("start_manager_clock_link", {
      p_organisation_id: org,
      p_worker_id: workerId,
    });
    expect(started.error).toBeNull();
    const accepted = await manager.client.rpc("accept_manager_clock_link", {
      p_link_id: (started.data as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();
  }

  it("is never made by oneself while somebody else can", async () => {
    const maker = await createTestUser("id-own-hr", "Card Own HR");
    await member(maker, "hr");
    const me = await recordFor(maker, owner.orgId);
    await linkRecord(owner.client, maker, me.id, owner.orgId);
    expect(await recordOf(maker)).toBe(me.id);

    expect((await give(maker.client, me.id)).error?.code).toBe("MLID5");
    expect((await read(maker.client)).error).toBeNull();
    const photoId = await addPicture(maker.client);
    // Their own profile picture, and one they took for the card: both refused.
    for (const options of [{ photoId }, {}]) {
      expect((await issue(maker.client, me.id, options)).error).toMatchObject({
        code: "MLID5",
        message: expect.stringContaining("Ask another"),
      });
    }
    // The same picture, confirmed by somebody else.
    const made = await issue(users.hr.client, me.id, { photoId });
    expect(made.error).toBeNull();
    // Nor renewed by oneself.
    const again = await issue(maker.client, me.id, { photoId, replaces: made.id });
    expect(again.error?.code).toBe("MLID5");
    expect(await state(made.code)).toBe("valid");
  });

  it("is made by a company's only maker, from their own profile picture only", async () => {
    const solo = await createTenantUser("id-solo", "Card Solo");
    const me = await recordFor(solo, solo.orgId);
    await turn(solo.client, true, solo.orgId);
    // Another owner starts the link, this one accepts it, and the other then leaves.
    const partner = await createTestUser("id-solo-partner", "Card Solo Partner");
    await member(partner, "owner", undefined, solo.orgId);
    await linkRecord(partner.client, solo, me.id, solo.orgId);
    const readOwn = await solo.client.rpc("read_id_card_notice", {
      p_organisation_id: solo.orgId,
      p_version: NOTICE,
    });
    expect(readOwn.error).toBeNull();
    const make = () =>
      solo.client.rpc("issue_id_card", {
        p_organisation_id: solo.orgId,
        p_worker_id: me.id,
        p_card_id: randomUUID(),
        p_code_hash: `\\x${"cd".repeat(32)}`,
        p_code_key_version: 1,
        p_version: NOTICE,
        p_photo_source: "card",
        p_photo_ext: "png",
      });
    expect(await make()).toMatchObject({
      error: { code: "MLID5", message: expect.stringContaining("Ask another") },
    });
    const { rows } = await db.query<{ id: string }>(
      "select id from public.memberships where organisation_id = $1 and user_id = $2",
      [solo.orgId, partner.id],
    );
    const asked = await solo.client.rpc("request_owner_change", {
      p_organisation_id: solo.orgId,
      p_kind: "remove",
      p_membership_id: rows[0]!.id,
    });
    expect(asked.error).toBeNull();
    const agreed = await partner.client.rpc("decide_owner_change", {
      p_organisation_id: solo.orgId,
      p_change_id: asked.data![0]!.change_id,
      p_decision: "approve",
    });
    expect(agreed.error).toBeNull();
    expect(await make()).toMatchObject({
      error: { code: "MLID5", message: expect.stringContaining("Add your own profile picture") },
    });
    const photoId = await addPicture(solo.client, solo.orgId);
    const own = await issue(solo.client, me.id, { photoId, orgId: solo.orgId });
    expect(own.error).toBeNull();
    expect(await state(own.code)).toBe("valid");
    const card = await solo.client.from("id_cards").select("self_confirmed").eq("id", own.id);
    expect(card.data).toEqual([{ self_confirmed: true }]);
  });
});

describe("stopping, renewing and leaving", () => {
  it("stops a lost card at once, and says why in the history", async () => {
    const { person, card } = await holder("Lost");
    expect((await stop(users.adminUser.client, card.id, "lost")).error?.code).toBe("42501");
    expect((await stop(users.hr.client, card.id, "lost", "x")).error?.code).toBe("MLID7");
    expect((await stop(users.hr.client, card.id, "lost")).error).toBeNull();
    expect(await state(card.code)).toBe("invalid");
    expect((await stop(users.hr.client, card.id, "lost")).error?.code).toBe("MLIDD");
    const next = await issue(users.hr.client, person.id);
    expect(next.error).toBeNull();
    const rows = await db.query(
      `select c.card_number, e.kind, e.reason, e.actor_id from public.id_cards c
       left join public.id_card_events e on e.card_id = c.id
       where c.worker_id = $1 order by c.card_number`,
      [person.id],
    );
    expect(rows.rows).toEqual([
      { card_number: 1, kind: "lost", reason: "Said so at the gate", actor_id: users.hr.id },
      { card_number: 2, kind: null, reason: null, actor_id: null },
    ]);
  });

  it("stops the older card too when the newer one is lost", async () => {
    const { person, card } = await holder("Twice");
    const next = await issue(users.hr.client, person.id, { replaces: card.id, keepOld: true });
    expect(next.error).toBeNull();
    expect([await state(card.code), await state(next.code)]).toEqual(["valid", "valid"]);
    expect((await stop(users.hr.client, next.id, "lost")).error).toBeNull();
    expect([await state(card.code), await state(next.code)]).toEqual(["invalid", "invalid"]);
  });

  it("keeps working until the last day of somebody who is leaving later", async () => {
    const { person, card } = await holder("Notice");
    const day = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
    const leave = (end: string) =>
      admin
        .from("workers")
        .update({ status: "ended", end_date: end } as never)
        .eq("id", person.id);
    expect((await leave(day(10))).error).toBeNull();
    expect(await state(card.code)).toBe("valid");
    expect((await leave(day(-2))).error).toBeNull();
    expect(await state(card.code)).toBe("invalid");
  });

  it("never fails somebody's leaving because their card is being stopped at that moment", async () => {
    const { person, card } = await holder("Meanwhile");
    const second = await pgClient();
    try {
      // HR's report is written but not finished when the person's leaving is saved.
      await db.query("begin");
      await db.query(
        `insert into public.id_card_events (organisation_id, card_id, worker_id, kind, reason, actor_id)
         values ($1, $2, $3, 'lost', 'Left on a bus', $4)`,
        [owner.orgId, card.id, person.id, users.hr.id],
      );
      const leaving = second
        .query(
          "update public.workers set status = 'ended', end_date = '2026-01-31' where id = $1",
          [person.id],
        )
        .then(
          () => null,
          (error: unknown) => error,
        );
      await new Promise((resolve) => setTimeout(resolve, 500));
      await db.query("commit");
      expect(await leaving).toBeNull();
    } finally {
      await db.query("rollback").catch(() => {});
      await second.end();
    }
    const { rows } = await db.query<{ kind: string }>(
      "select kind from public.id_card_events where card_id = $1",
      [card.id],
    );
    expect(rows).toEqual([{ kind: "lost" }]);
    expect(await state(card.code)).toBe("invalid");
  });

  it("keeps an old card working only when asked, one at a time, never past its own end", async () => {
    const { person, card } = await holder("Renewed");
    const plain = await issue(users.hr.client, person.id, { replaces: card.id });
    expect(plain.error).toBeNull();
    expect(await state(card.code)).toBe("invalid");
    const kept = await issue(users.hr.client, person.id, { replaces: plain.id, keepOld: true });
    expect(kept.error).toBeNull();
    expect([await state(plain.code), await state(kept.code)]).toEqual(["valid", "valid"]);
    const [{ days }] = (
      await db.query<{ days: number }>(
        `select keep_until - private.org_today($2) as days from public.id_card_events
         where card_id = $1`,
        [plain.id, owner.orgId],
      )
    ).rows as [{ days: number }];
    expect(days).toBe(14);
    // A third makes the oldest stop.
    const third = await issue(users.hr.client, person.id, {
      replaces: kept.id,
      kind: "replaced",
      reason: "New job title",
      keepOld: true,
    });
    expect(third.error).toBeNull();
    expect([await state(plain.code), await state(kept.code), await state(third.code)]).toEqual([
      "invalid",
      "valid",
      "valid",
    ]);
    const missing = await issue(users.hr.client, person.id, {
      replaces: third.id,
      kind: "replaced",
    });
    expect(missing.error?.code).toBe("MLID7");
    // They leave: both stop.
    const left = await admin
      .from("workers")
      .update({ status: "ended", end_date: "2026-01-31" } as never)
      .eq("id", person.id);
    expect(left.error).toBeNull();
    expect([await state(kept.code), await state(third.code)]).toEqual(["invalid", "invalid"]);
    expect((await issue(users.hr.client, person.id)).error?.code).toBe("MLID8");
    expect(await peopleRow(person.id)).toBeUndefined();
    // Coming back doesn't bring them back.
    await admin
      .from("workers")
      .update({ status: "active", end_date: null } as never)
      .eq("id", person.id);
    expect([await state(kept.code), await state(third.code)]).toEqual(["invalid", "invalid"]);
  });
});

describe("the public check", () => {
  it("gives one answer, with nothing in it, for every card that doesn't work", async () => {
    const unknown = await check(randomUUID());
    expect(Object.entries(unknown).filter(([, v]) => v !== null)).toEqual([["state", "invalid"]]);
    const { person, card } = await holder("Checked");
    expect(await state(card.code)).toBe("valid");

    await turn(owner.client, false);
    expect(await check(card.code)).toEqual(unknown);
    await turn(owner.client, true);
    expect(await state(card.code)).toBe("valid");

    for (const kind of ["suspend", "ban"]) {
      await db.query(
        `insert into private.platform_company_holds
           (subject_organisation_id, kind, reason, placed_by) values ($1, $2, 'Test', $3)`,
        [owner.orgId, kind, owner.id],
      );
      expect(await check(card.code)).toEqual(unknown);
      await db.query(
        `update private.platform_company_holds
         set lifted_at = now(), lifted_by = $2, lift_reason = 'Test'
         where subject_organisation_id = $1 and lifted_at is null`,
        [owner.orgId, owner.id],
      );
    }
    expect(await state(card.code)).toBe("valid");

    await stop(users.hr.client, card.id, "ended");
    expect(await check(card.code)).toEqual(unknown);

    // One made a year and a day ago.
    const old = { id: randomUUID(), code: randomUUID() };
    await db.query(
      `insert into public.id_cards
         (id, organisation_id, worker_id, card_number, full_name, job_title, staff_id, issued_on,
          valid_until, photo_source, photo_ext, photo_path, photo_confirmed_by, notice_id,
          code_hash, code_key_version)
       select $1::uuid, organisation_id, worker_id, 2, full_name, job_title, staff_id,
              current_date - 367, current_date - 2, 'card', 'png',
              organisation_id::text || '/' || $1::text || '.png', photo_confirmed_by, notice_id,
              $2, 1
       from public.id_cards where id = $3`,
      [old.id, createHash("sha256").update(old.code).digest(), card.id],
    );
    expect(await check(old.code)).toEqual(unknown);
    expect((await issue(users.hr.client, person.id)).error).toBeNull();
  });

  it("is the server's alone", async () => {
    for (const who of [anonClient(), owner.client, users.hr.client]) {
      const asked = await who.rpc("id_card_check", {
        p_code_hash: `\\x${"00".repeat(32)}`,
        p_address_key: ip(),
      });
      expect(asked.error?.code).toBe("42501");
      expect((await who.rpc("id_card_files_to_delete", {})).error?.code).toBe("42501");
    }
  });

  it("limits an address to 30 misses an hour, and still answers every card that works", async () => {
    const { card } = await holder("Busy");
    const { card: lost } = await holder("Busylost");
    expect((await stop(users.hr.client, lost.id, "lost")).error).toBeNull();
    const address = ip();
    for (let i = 0; i < 30; i += 1) {
      expect((await check(randomUUID(), address)).state).toBe("invalid");
    }
    const limited = await check(randomUUID(), address);
    expect(Object.entries(limited).filter(([, v]) => v !== null)).toEqual([["state", "limited"]]);
    expect(await check(lost.code, address)).toEqual(limited);
    // The gate's own scans go on, at the same address.
    expect((await check(card.code, address)).state).toBe("valid");
    expect((await check(randomUUID())).state).toBe("invalid");
  });

  it("answers a card scanned over and over, from one address or many, and writes none down", async () => {
    const { card } = await holder("Popular");
    const address = ip();
    const other = ip();
    for (let batch = 0; batch < 8; batch += 1) {
      const answers = await Promise.all(
        Array.from({ length: 40 }, (_, i) => check(card.code, i % 4 ? address : other)),
      );
      expect(new Set(answers.map((a) => a.state))).toEqual(new Set(["valid"]));
    }
    const kept = await db.query("select 1 from private.id_card_tries where key = any ($1)", [
      [`miss:${address}`, `miss:${other}`],
    ]);
    expect(kept.rowCount).toBe(0);
  });

  it("forgets the misses after a day", async () => {
    const address = ip();
    await check(randomUUID(), address);
    const left = async () =>
      (await db.query("select 1 from private.id_card_tries where key = $1", [`miss:${address}`]))
        .rowCount;
    const sweep = async () =>
      expect((await admin.rpc("id_card_files_to_delete", { p_limit: 1 })).error).toBeNull();
    await sweep();
    expect(await left()).toBe(1);
    await db.query(
      "update private.id_card_tries set at = now() - interval '25 hours' where key = $1",
      [`miss:${address}`],
    );
    await sweep();
    expect(await left()).toBe(0);
  });
});

describe("printing (slice ID.2)", () => {
  it("is for the makers, while cards are on, up to 60 files an hour", async () => {
    const ask = (who: Client, org = owner.orgId) =>
      who.rpc("id_card_download_allowed", { p_organisation_id: org });
    for (const who of [users.adminUser, users.finance, users.guard, other, admin]) {
      const client = "client" in who ? who.client : who;
      expect((await ask(client)).error?.code).toBe("42501");
    }
    expect((await ask(other.client, other.orgId)).error?.code).toBe("MLID2");
    expect(await ask(users.hr.client)).toMatchObject({ data: true, error: null });
    await db.query(
      `insert into private.id_card_tries (key)
       select 'print:' || $1::text from generate_series(1, 59)`,
      [users.hr.id],
    );
    expect(await ask(users.hr.client)).toMatchObject({ data: false, error: null });
    expect(await ask(owner.client)).toMatchObject({ data: true, error: null });
    // Yesterday's are forgotten by the next download, whoever makes it.
    await db.query(
      "update private.id_card_tries set at = now() - interval '25 hours' where key = 'print:' || $1::text",
      [users.hr.id],
    );
    await ask(owner.client);
    const kept = await db.query(
      "select 1 from private.id_card_tries where key = 'print:' || $1::text",
      [users.hr.id],
    );
    expect(kept.rowCount).toBe(0);
  });

  it("says when each card was last put in a file, to those who may read the cards", async () => {
    const { card } = await holder("Printed");
    const { card: never } = await holder("Unprinted");
    const logged = await users.hr.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "people.id_cards_downloaded",
      p_entity: "id_cards",
      p_entity_id: card.id,
      p_after: { cards: 1, card_ids: [card.id], layout: "a4" },
    } as never);
    expect(logged.error).toBeNull();
    const asked = async (who: Client, org = owner.orgId) =>
      (
        await who.rpc("id_cards_printed", {
          p_organisation_id: org,
          p_card_ids: [card.id, never.id],
        })
      ).data;
    for (const who of [users.hr, users.adminUser, owner]) {
      expect(await asked(who.client)).toEqual([
        { card_id: card.id, printed_at: expect.any(String) },
      ]);
    }
    for (const who of [users.finance, users.colleague, other]) {
      expect(await asked(who.client)).toEqual([]);
    }
    expect(await asked(other.client, other.orgId)).toEqual([]);
  });
});

describe("files, history and copies", () => {
  it("names the pictures of stopped cards, and unused ones, for the daily job", async () => {
    const { card } = await holder("Files");
    const names = async () =>
      (await admin.rpc("id_card_files_to_delete", { p_limit: 500 })).data!.map((f) => f.photo_path);
    expect(await names()).not.toContain(card.path);
    const orphan = `${owner.orgId}/${randomUUID()}.png`;
    await admin.storage.from(BUCKET).upload(orphan, FACE, { contentType: "image/png" });
    expect(await names()).not.toContain(orphan);
    await db.query(
      "update storage.objects set created_at = now() - interval '2 hours' where name = $1",
      [orphan],
    );
    expect(await names()).toContain(orphan);
    await stop(users.hr.client, card.id, "ended");
    expect(await names()).toContain(card.path);
  });

  it("lets a member open only a card picture they may read, and write none", async () => {
    const { card } = await holder("Stored");
    const open = async (who: Client) =>
      (await who.storage.from(BUCKET).createSignedUrl(card.path, 60)).error === null;
    expect(await open(users.hr.client)).toBe(true);
    expect(await open(users.finance.client)).toBe(false);
    expect(await open(users.colleague.client)).toBe(false);
    expect(await open(other.client)).toBe(false);
    const put = await users.hr.client.storage
      .from(BUCKET)
      .upload(`${owner.orgId}/${randomUUID()}.png`, FACE, { contentType: "image/png" });
    expect(put.error).not.toBeNull();
  });

  it("never rewrites or deletes a row, and keeps the code and path out of the audit log", async () => {
    const { card } = await holder("Kept");
    for (const sql of [
      "update public.id_cards set full_name = 'X' where id = $1",
      "delete from public.id_cards where id = $1",
      "delete from public.id_card_notices where worker_id = (select worker_id from public.id_cards where id = $1)",
    ]) {
      await expect(db.query(sql, [card.id])).rejects.toMatchObject({ code: "MLID1" });
    }
    const { rows } = await db.query<{ action: string; row: string }>(
      `select action, row_to_json(a)::text as row from public.audit_log a
       where organisation_id = $1 and action like 'people.id_card%'`,
      [owner.orgId],
    );
    expect(new Set(rows.map((r) => r.action))).toEqual(
      new Set([
        "people.id_cards_on",
        "people.id_cards_off",
        "people.id_card_notice_app",
        "people.id_card_notice_given",
        "people.id_card_made",
        "people.id_card_lost",
        "people.id_card_ended",
        "people.id_card_left",
        "people.id_card_photo_removed",
        "people.id_card_replaced",
        "people.id_cards_downloaded",
        "people.id_card_renewed",
      ]),
    );
    for (const { row } of rows) {
      expect(row).not.toContain("code_hash");
      expect(row).not.toContain(".png");
    }
  });
});
