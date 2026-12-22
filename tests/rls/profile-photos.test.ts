/**
 * Profile pictures against the real database and Storage (docs/PROFILE_PICTURES.md):
 * - Only one's own, after the notice, 10 a day, never through Lira; the file must be there.
 * - Seen by whoever already reads the person: not another company, not a worker looking at a
 *   colleague, a line manager their own team only. Storage follows the same policy.
 * - A manager login linked to an employee record and that record share one picture.
 * - Owner, admin and HR remove somebody else's with a reason; nobody adds one for them.
 * - A leaver's picture stops showing at once and its file goes after 30 days.
 * - Rows are kept, the audit rows never hold the file's path, and the person's data copy has it.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { checkPhoto } from "@/lib/profile-photos";

import { drawnFace } from "../helpers/images";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const BUCKET = "profile-photos";
const VERSION = "0.1";
const checked = checkPhoto(drawnFace(64, [30, 110, 160]));
if (!checked.ok) throw new Error("The drawn face is not a picture");
const FACE = checked.bytes;

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let finance: TestUser;
let lead: TestUser;
let linked: TestUser;
let guard: TestUser;
let colleague: TestUser;
const record = {} as Record<"guard" | "colleague" | "linked" | "lead", string>;

async function worker(name: string, extra: Record<string, unknown> = {}): Promise<string> {
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `PP-${randomUUID().slice(0, 8)}`,
      first_name: name,
      last_name: "Picture",
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return (data as { id: string }).id;
}

async function member(user: TestUser, role: string, workerId?: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
    ...(workerId ? { worker_id: workerId } : {}),
  } as never);
  expect(error).toBeNull();
}

async function membershipOf(user: TestUser): Promise<string> {
  const { rows } = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, user.id],
  );
  return rows[0]!.id;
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

/** The rest of this transaction as a card Lira prepared would run, for this login. */
async function asLiraCard(userId: string) {
  const claims = await liveClaims(db, { sub: userId, role: "authenticated" });
  await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
  await db.query(`select set_config('request.headers', '{"x-metalira-lira-card":"1"}', true)`);
  await db.query("set local role authenticated");
}

const read = (who: Client, org = owner.orgId) =>
  who.rpc("read_profile_photo_notice", { p_organisation_id: org, p_version: VERSION });
const begin = (who: Client, ext = "png", org = owner.orgId) =>
  who.rpc("begin_profile_photo", {
    p_organisation_id: org,
    p_file_ext: ext,
    p_version: VERSION,
  });
const finish = (who: Client, id: string) =>
  who.rpc("finish_profile_photo", { p_organisation_id: owner.orgId, p_photo_id: id });

/** What the server does for one upload; answers the new picture and the ones it ended. */
async function add(who: Client) {
  expect((await read(who)).error).toBeNull();
  const begun = await begin(who);
  expect(begun.error).toBeNull();
  const photo = begun.data![0]!;
  const upload = await admin.storage
    .from(BUCKET)
    .upload(photo.storage_path, FACE, { contentType: "image/png" });
  expect(upload.error).toBeNull();
  const shown = await finish(who, photo.photo_id);
  expect(shown.error).toBeNull();
  return { ...photo, ended: shown.data! };
}

/** The picture this person sees of these people. */
async function seen(
  who: Client,
  people: { workers?: string[]; members?: string[] },
  org = owner.orgId,
): Promise<string[]> {
  const { data, error } = await who.rpc("people_photos", {
    p_organisation_id: org,
    p_worker_ids: people.workers ?? [],
    p_membership_ids: people.members ?? [],
  });
  expect(error).toBeNull();
  return (data ?? []).map((row) => row.storage_path);
}

const canOpen = async (who: Client, path: string) =>
  (await who.storage.from(BUCKET).createSignedUrl(path, 60)).error === null;

const removeFor = (who: Client, reason: string, target: { worker?: string; member?: string }) =>
  who.rpc("remove_profile_photo", {
    p_organisation_id: owner.orgId,
    p_reason: reason,
    ...(target.worker ? { p_worker_id: target.worker } : {}),
    ...(target.member ? { p_membership_id: target.member } : {}),
  });

const sweep = () => admin.rpc("sweep_profile_photos", {});

/**
 * Slice MC.1: HR starts the link and the manager accepts it. A record can be linked once it is
 * 7 days old, so its first audit row is aged.
 */
async function link(manager: TestUser, workerId: string) {
  await asTableOwner(
    `update public.audit_log set at = now() - interval '8 days'
     where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
    [workerId],
  );
  const started = await hr.client.rpc("start_manager_clock_link", {
    p_organisation_id: owner.orgId,
    p_worker_id: workerId,
  });
  expect(started.error).toBeNull();
  const accepted = await manager.client.rpc("accept_manager_clock_link", {
    p_link_id: (started.data as { link_id: string }).link_id,
  });
  expect(accepted.error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("pp-owner", "Picture Org");
  other = await createTenantUser("pp-other", "Picture Elsewhere");
  [hr, finance, lead, linked, guard, colleague] = (await Promise.all(
    ["hr", "finance", "lead", "linked", "guard", "colleague"].map((l) =>
      createTestUser(`pp-${l}`, `Picture ${l}`),
    ),
  )) as [TestUser, TestUser, TestUser, TestUser, TestUser, TestUser];
  await member(hr, "hr");
  await member(finance, "finance");
  await member(lead, "line_manager");
  record.guard = await worker("Guard", { line_manager_membership_id: await membershipOf(lead) });
  record.colleague = await worker("Colleague");
  record.linked = await worker("Linked", { email: linked.email });
  await member(guard, "worker", record.guard);
  await member(colleague, "worker", record.colleague);
  await member(linked, "ops_manager");
  await link(linked, record.linked);
});

afterAll(async () => {
  await db?.end();
});

describe("adding one's own", () => {
  it("needs the notice first, of a version the app may record", async () => {
    expect((await begin(guard.client)).error?.code).toBe("MLPH3");
    const wrong = await guard.client.rpc("read_profile_photo_notice", {
      p_organisation_id: owner.orgId,
      p_version: "1.0",
    });
    expect(wrong.error?.code).toBe("MLPH3");
    expect((await read(guard.client)).error).toBeNull();
    expect((await read(guard.client)).error).toBeNull();
    const { rows } = await db.query(
      "select worker_id from public.profile_photo_notices where user_id = $1",
      [guard.id],
    );
    expect(rows).toEqual([{ worker_id: record.guard }]);
  });

  it("refuses a file type we don't take, a missing file and someone else's upload", async () => {
    expect((await begin(guard.client, "svg")).error?.code).toBe("MLPH8");
    const begun = (await begin(guard.client)).data![0]!;
    expect((await finish(guard.client, begun.photo_id)).error?.code).toBe("MLPH6");
    await admin.storage.from(BUCKET).upload(begun.storage_path, FACE, { contentType: "image/png" });
    await read(colleague.client);
    expect((await finish(colleague.client, begun.photo_id)).error?.code).toBe("MLPH6");
    expect(begun.storage_path).toBe(`${owner.orgId}/${begun.photo_id}.png`);
  });

  it("refuses another company, and Lira", async () => {
    expect((await read(guard.client, other.orgId)).error?.code).toBe("42501");
    expect((await begin(owner.client, "png", other.orgId)).error?.code).toBe("42501");
    await db.query("begin");
    try {
      await asLiraCard(guard.id);
      await expect(
        db.query("select public.begin_profile_photo($1, 'png', '0.1')", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLPH0" });
    } finally {
      await db.query("rollback");
    }
    await db.query("begin");
    try {
      await asLiraCard(hr.id);
      await expect(
        db.query("select public.remove_profile_photo($1, 'Not a face', $2)", [
          owner.orgId,
          record.guard,
        ]),
      ).rejects.toMatchObject({ code: "MLPH0" });
    } finally {
      await db.query("rollback");
    }
  });

  it("shows it, replaces the one before, and keeps the audit rows free of the path", async () => {
    const first = await add(guard.client);
    expect(first.ended).toEqual([]);
    const second = await add(guard.client);
    expect(second.ended.map((p) => p.photo_id)).toEqual([first.photo_id]);
    expect(await seen(guard.client, { workers: [record.guard] })).toEqual([second.storage_path]);
    const { rows } = await db.query<{ action: string; row: string }>(
      `select action, to_jsonb(a)::text as row from public.audit_log a
       where organisation_id = $1 and entity = 'profile_photos' and entity_id = any ($2)
       order by at`,
      [owner.orgId, [first.photo_id, second.photo_id]],
    );
    expect(rows.map((r) => r.action).sort()).toEqual([
      "people.profile_photo_added",
      "people.profile_photo_added",
      "people.profile_photo_replaced",
    ]);
    for (const r of rows) {
      expect(r.row).not.toContain(".png");
      expect(r.row).toContain(record.guard);
    }
  });

  it("stops at 10 in a day", async () => {
    const user = await createTestUser("pp-many");
    await member(user, "finance");
    await read(user.client);
    for (let n = 0; n < 10; n += 1) expect((await begin(user.client)).error).toBeNull();
    expect((await begin(user.client)).error?.code).toBe("MLPH4");
  });

  it("pauses while the company is read-only, and removing still works", async () => {
    const paused = await createTenantUser("pp-paused", "Picture Paused");
    expect((await read(paused.client, paused.orgId)).error).toBeNull();
    await asTableOwner(
      "update public.company_subscriptions set status = 'read_only' where organisation_id = $1",
      [paused.orgId],
    );
    expect((await begin(paused.client, "png", paused.orgId)).error?.code).toBe("MLSU1");
    const removed = await paused.client.rpc("remove_my_profile_photo", {
      p_organisation_id: paused.orgId,
    });
    expect(removed.error).toBeNull();
  });
});

describe("who sees it", () => {
  it("follows who already reads the person, in the table and in Storage", async () => {
    const photo = await add(guard.client);
    for (const who of [owner, hr, finance, lead, guard]) {
      expect(await seen(who.client, { workers: [record.guard] })).toEqual([photo.storage_path]);
      expect(await canOpen(who.client, photo.storage_path)).toBe(true);
    }
    // A fellow worker, and another company's owner.
    for (const who of [colleague.client, other.client]) {
      expect(await seen(who, { workers: [record.guard] })).toEqual([]);
      expect(await canOpen(who, photo.storage_path)).toBe(false);
    }
    expect(await seen(other.client, { workers: [record.guard] }, other.orgId)).toEqual([]);
    // A line manager reads their own team only.
    const elsewhere = await add(colleague.client);
    expect(await seen(lead.client, { workers: [record.colleague] })).toEqual([]);
    expect(await canOpen(lead.client, elsewhere.storage_path)).toBe(false);
    // One read answers a whole page.
    expect(
      (await seen(owner.client, { workers: [record.guard, record.colleague] })).sort(),
    ).toEqual([photo.storage_path, elsewhere.storage_path].sort());
  });

  it("never lets a member write, list or delete files, or write the rows", async () => {
    const path = `${owner.orgId}/${randomUUID()}.png`;
    const put = await owner.client.storage
      .from(BUCKET)
      .upload(path, FACE, { contentType: "image/png" });
    expect(put.error).not.toBeNull();
    const [mine] = await seen(guard.client, { workers: [record.guard] });
    await guard.client.storage.from(BUCKET).remove([mine!]);
    expect(await canOpen(guard.client, mine!)).toBe(true);
    const listed = await other.client.storage.from(BUCKET).list(owner.orgId);
    expect(listed.data ?? []).toEqual([]);
    const planted = await owner.client.from("profile_photos").insert({
      organisation_id: owner.orgId,
      user_id: guard.id,
      file_ext: "png",
      storage_path: path,
      notice_version: VERSION,
    });
    expect(planted.error).not.toBeNull();
    // An SVG or a file over the limit never gets in, even with the secret key.
    const svg = await admin.storage
      .from(BUCKET)
      .upload(`${owner.orgId}/x.svg`, "<svg/>", { contentType: "image/svg+xml" });
    expect(svg.error).not.toBeNull();
    const big = await admin.storage
      .from(BUCKET)
      .upload(`${owner.orgId}/big.png`, new Uint8Array(102_401), { contentType: "image/png" });
    expect(big.error).not.toBeNull();
  });

  it("hides an employee's picture from a role that shows none of the parts with people", async () => {
    const user = await createTestUser("pp-costs");
    const { data: role, error } = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Costs clerk",
      p_packs: ["finance"],
      p_areas: ["costs"],
    } as never);
    expect(error).toBeNull();
    // As the table owner, with the triggers on: they give the membership the role's packs.
    await db.query(
      `insert into public.memberships (organisation_id, user_id, role, custom_role_id)
       values ($1, $2, 'custom', $3)`,
      [owner.orgId, user.id, role as unknown as string],
    );
    expect(await seen(user.client, { workers: [record.guard] })).toEqual([]);
    // Their own still shows in the top bar.
    const mine = await add(user.client);
    expect(await seen(user.client, { members: [await membershipOf(user)] })).toEqual([
      mine.storage_path,
    ]);
    expect(await canOpen(user.client, mine.storage_path)).toBe(true);
  });
});

describe("a manager login linked to an employee record", () => {
  it("shows one picture for both, and removing it clears both", async () => {
    const id = await membershipOf(linked);
    const photo = await add(linked.client);
    expect(await seen(owner.client, { workers: [record.linked] })).toEqual([photo.storage_path]);
    expect(await seen(owner.client, { members: [id] })).toEqual([photo.storage_path]);
    const mine = await linked.client.rpc("my_profile_photo", {
      p_organisation_id: owner.orgId,
      p_version: VERSION,
    });
    expect(mine.data![0]!.storage_path).toBe(photo.storage_path);
    // From the employee's page, HR takes it off the manager's login too.
    expect((await removeFor(hr.client, "Not a face", { worker: record.linked })).error).toBeNull();
    expect(await seen(owner.client, { workers: [record.linked], members: [id] })).toEqual([]);
  });
});

describe("a link that no longer stands (review L2, L4)", () => {
  /** What a copy of this record's data would hold of these pictures. */
  async function copyHolds(workerId: string, path: string): Promise<boolean> {
    const begun = await owner.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: workerId,
      p_with_files: true,
    });
    expect(begun.error).toBeNull();
    const files = await owner.client.rpc("data_export_worker_files", { p_export_id: begun.data! });
    expect(files.error).toBeNull();
    return files.data!.some((f) => f.name === path);
  }

  it("keeps a manager's picture on their login alone once the linked record ends", async () => {
    const id = await membershipOf(linked);
    const before = await add(linked.client);
    expect(await copyHolds(record.linked, before.storage_path)).toBe(true);
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [record.linked],
    );
    expect(await seen(owner.client, { members: [id] })).toEqual([before.storage_path]);
    expect(await seen(owner.client, { workers: [record.linked] })).toEqual([]);
    // They still work here: they may change it, and the daily job leaves it alone.
    const after = await add(linked.client);
    await sweep();
    const { rows } = await db.query(
      "select status, hidden_since from public.profile_photos where id = $1",
      [after.photo_id],
    );
    expect(rows).toEqual([{ status: "current", hidden_since: null }]);
    expect(await copyHolds(record.linked, after.storage_path)).toBe(false);
    await asTableOwner(
      "update public.workers set status = 'active', end_date = null where id = $1",
      [record.linked],
    );
  });

  it("leaves a picture added while linked out of the record's copy after an unlink", async () => {
    const photo = await add(linked.client);
    expect(await copyHolds(record.linked, photo.storage_path)).toBe(true);
    const unlinked = await owner.client.rpc("unlink_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: record.linked,
    });
    expect(unlinked.error).toBeNull();
    expect(await copyHolds(record.linked, photo.storage_path)).toBe(false);
    expect(await seen(owner.client, { workers: [record.linked] })).toEqual([]);
    expect(await seen(owner.client, { members: [await membershipOf(linked)] })).toEqual([
      photo.storage_path,
    ]);
  });

  it.each([
    { how: "by leaving", unlinkFirst: false, held: true },
    { how: "by an unlink before leaving", unlinkFirst: true, held: false },
  ])("a removed manager whose link ended $how: held in the copy $held", async (c) => {
    const user = await createTestUser(`pp-gone-${c.unlinkFirst ? "unlinked" : "linked"}`);
    const id = await worker("Gone", { email: user.email });
    await member(user, "ops_manager");
    await link(user, id);
    const photo = await add(user.client);
    if (c.unlinkFirst) {
      const unlinked = await owner.client.rpc("unlink_manager_clock_link", {
        p_organisation_id: owner.orgId,
        p_worker_id: id,
      });
      expect(unlinked.error).toBeNull();
    }
    // With the triggers on: taking the login out closes a link that still stands.
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      owner.orgId,
      user.id,
    ]);
    const { rows } = await db.query(
      "select close_reason from public.manager_clock_links where worker_id = $1",
      [id],
    );
    expect(rows).toEqual([{ close_reason: c.unlinkFirst ? "unlinked" : "membership_removed" }]);
    expect(await copyHolds(id, photo.storage_path)).toBe(c.held);
  });
});

describe("a large company (review H1)", () => {
  const PEOPLE = 300;
  /** Well under the 8 seconds the API allows; written inline, 300 pictures took 3.8 to 6.7. */
  const LIMIT_MS = 1_500;

  it("reads the top bar and a whole People page quickly, with the answers unchanged", async () => {
    const big = await createTenantUser("pp-big", "Picture Large");
    // Everything below is rolled back: these logins exist for this read only.
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      const { rows } = await db.query<{ worker_id: string; user_id: string }>(
        `with made as (
           insert into public.workers
             (organisation_id, staff_id, first_name, last_name, employment_type, start_date, status,
              end_date)
           select $1, 'BIG-' || n, 'Person', n::text, 'permanent', '2025-01-06',
             (case when n % 25 = 0 then 'ended' else 'active' end)::public.worker_status,
             case when n % 25 = 0 then current_date - 1 end
           from generate_series(1, $2::int) n returning id
         ),
         joined as (
           insert into public.memberships (organisation_id, user_id, role, worker_id, packs)
           select $1, gen_random_uuid(), 'worker', id, '{worker}' from made
           returning user_id, worker_id
         )
         select worker_id, user_id from joined`,
        [big.orgId, PEOPLE],
      );
      await db.query(
        `insert into public.profile_photos
           (id, organisation_id, user_id, worker_id, file_ext, storage_path, size_bytes,
            notice_version, status, shown_at)
         select x.id, $1::uuid, x.user_id, x.worker_id, 'webp',
           $1::text || '/' || x.id::text || '.webp', 1000, '0.1', 'current', now()
         from (select gen_random_uuid() as id, u.user_id, u.worker_id
               from unnest($2::uuid[], $3::uuid[]) u(user_id, worker_id)) x`,
        [
          big.orgId,
          [...rows.map((r) => r.user_id), big.id],
          [...rows.map((r) => r.worker_id), null],
        ],
      );
      await db.query("set local session_replication_role = origin");

      // The same function written inline, as it was: the same people, the same pictures.
      const { rows: def } = await db.query<{ sql: string }>(
        `select pg_get_functiondef('private.profile_photo_faces_in(uuid[], uuid)'::regprocedure) as sql`,
      );
      const inline = def[0]!.sql
        .replace("private.profile_photo_faces_in", "pg_temp.faces_inline")
        .replaceAll(/\bas materialized\b/g, "as");
      expect(inline).not.toContain("materialized");
      await db.query(inline);
      const faces = async (name: string) =>
        (
          await db.query<{ row: string }>(
            `select f::text as row from ${name}(array[$1]::uuid[], null) f order by 1`,
            [big.orgId],
          )
        ).rows;
      const now = await faces("private.profile_photo_faces_in");
      expect(now).toHaveLength(PEOPLE - Math.floor(PEOPLE / 25) + 1);
      expect(now).toEqual(await faces("pg_temp.faces_inline"));

      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, { sub: big.id, role: "authenticated" }),
      ]);
      await db.query("set local role authenticated");
      const timed = async (sql: string, params: unknown[]) => {
        const from = performance.now();
        const result = await db.query(sql, params);
        expect(performance.now() - from).toBeLessThan(LIMIT_MS);
        return result.rows;
      };
      expect(
        await timed("select storage_path from public.my_profile_photo($1, '0.1')", [big.orgId]),
      ).toHaveLength(1);
      expect(
        await timed("select * from public.people_photos($1, $2, null)", [
          big.orgId,
          rows.map((r) => r.worker_id),
        ]),
      ).toHaveLength(PEOPLE - Math.floor(PEOPLE / 25));
      expect(await timed("select id from public.profile_photos", [])).toHaveLength(now.length);
    } finally {
      await db.query("rollback");
    }
  }, 90_000);
});

describe("removing somebody else's", () => {
  it("is for owner, admin and HR, with a reason in plain words", async () => {
    await add(guard.client);
    for (const who of [finance, lead, linked, colleague]) {
      expect(
        (await removeFor(who.client, "Not a face", { worker: record.guard })).error?.code,
      ).toBe("42501");
    }
    expect(
      (await removeFor(other.client, "Not a face", { worker: record.guard })).error?.code,
    ).toBe("42501");
    for (const reason of [
      "",
      "  a ",
      "x".repeat(201),
      "see https://x.example",
      "call 08031234410",
    ]) {
      expect((await removeFor(hr.client, reason, { worker: record.guard })).error?.code).toBe(
        "MLPH5",
      );
    }
    const done = await removeFor(hr.client, "  Not a   face ", { worker: record.guard });
    expect(done.data).toHaveLength(1);
    expect(await seen(hr.client, { workers: [record.guard] })).toEqual([]);
    expect((await removeFor(hr.client, "Not a face", { worker: record.guard })).error?.code).toBe(
      "MLPH7",
    );
    const mine = await guard.client.rpc("my_profile_photo", {
      p_organisation_id: owner.orgId,
      p_version: VERSION,
    });
    expect(mine.data![0]!.removed_reason).toBe("Not a face");
    const { rows } = await db.query(
      `select actor_id, reason from public.audit_log
       where entity = 'profile_photos' and entity_id = $1 and action = 'people.profile_photo_removed'`,
      [done.data![0]!.photo_id],
    );
    expect(rows).toEqual([{ actor_id: hr.id, reason: "Not a face" }]);
  });

  it("says nothing about the company when the person removed it themselves", async () => {
    await add(guard.client);
    expect(
      (await guard.client.rpc("remove_my_profile_photo", { p_organisation_id: owner.orgId })).data,
    ).toHaveLength(1);
    const mine = await guard.client.rpc("my_profile_photo", {
      p_organisation_id: owner.orgId,
      p_version: VERSION,
    });
    expect(mine.data![0]).toMatchObject({ storage_path: null, removed_reason: null });
  });

  it("removes a manager's by their place in the team", async () => {
    await add(finance.client);
    const id = await membershipOf(finance);
    expect(await seen(owner.client, { members: [id] })).toHaveLength(1);
    expect((await removeFor(owner.client, "Not a face", { member: id })).data).toHaveLength(1);
    expect(await seen(owner.client, { members: [id] })).toEqual([]);
  });
});

describe("leaving, the daily job and the history", () => {
  it("stops showing at once, comes back within 30 days, and is deleted after", async () => {
    const user = await createTestUser("pp-leaver");
    const id = await worker("Leaver");
    await member(user, "worker", id);
    const photo = await add(user.client);
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [id],
    );
    expect(await seen(owner.client, { workers: [id] })).toEqual([]);
    expect(await canOpen(owner.client, photo.storage_path)).toBe(false);
    expect((await begin(user.client)).error?.code).toBe("MLPH2");

    expect((await sweep()).error).toBeNull();
    const state = async () =>
      (
        await db.query<{ status: string; hidden: boolean; gone: boolean }>(
          `select status, hidden_since is not null as hidden, file_deleted_at is not null as gone
           from public.profile_photos where id = $1`,
          [photo.photo_id],
        )
      ).rows[0];
    expect(await state()).toEqual({ status: "current", hidden: true, gone: false });
    // Taken back on: shown again, and the count starts over.
    await asTableOwner(
      "update public.workers set status = 'active', end_date = null where id = $1",
      [id],
    );
    await sweep();
    expect(await state()).toMatchObject({ hidden: false });
    expect(await seen(owner.client, { workers: [id] })).toEqual([photo.storage_path]);
    // Gone for good.
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [id],
    );
    await sweep();
    await db.query("begin");
    await db.query("alter table public.profile_photos disable trigger profile_photos_forward");
    await db.query(
      "update public.profile_photos set hidden_since = now() - interval '31 days' where id = $1",
      [photo.photo_id],
    );
    await db.query(
      "alter table public.profile_photos enable always trigger profile_photos_forward",
    );
    await db.query("commit");
    const due = (await sweep()).data!;
    expect(due.map((p) => p.storage_path)).toContain(photo.storage_path);
    // The stamp waits for the file to be gone.
    await admin.rpc("profile_photo_files_deleted", { p_photo_ids: [photo.photo_id] });
    expect(await state()).toMatchObject({ status: "expired", gone: false });
    await admin.storage.from(BUCKET).remove(due.map((p) => p.storage_path));
    await admin.rpc("profile_photo_files_deleted", { p_photo_ids: due.map((p) => p.photo_id) });
    expect(await state()).toMatchObject({ status: "expired", gone: true });
    expect((await sweep()).data!.map((p) => p.photo_id)).not.toContain(photo.photo_id);
  });

  it("stops showing a manager's once their login is taken out of the company", async () => {
    const user = await createTestUser("pp-exmanager");
    await member(user, "finance");
    const photo = await add(user.client);
    const id = await membershipOf(user);
    await asTableOwner("delete from public.memberships where id = $1", [id]);
    expect(await seen(owner.client, { members: [id] })).toEqual([]);
    expect(await canOpen(owner.client, photo.storage_path)).toBe(false);
    expect(await canOpen(user.client, photo.storage_path)).toBe(false);
  });

  it("is the server's job alone", async () => {
    for (const who of [owner.client, guard.client]) {
      expect((await who.rpc("sweep_profile_photos", {})).error?.code).toBe("42501");
      expect(
        (await who.rpc("profile_photo_files_deleted", { p_photo_ids: [randomUUID()] })).error?.code,
      ).toBe("42501");
    }
  });

  it("never rewrites or deletes a row", async () => {
    const photo = await add(guard.client);
    for (const sql of [
      "update public.profile_photos set user_id = gen_random_uuid() where id = $1",
      "update public.profile_photos set status = 'started', shown_at = null where id = $1",
      "delete from public.profile_photos where id = $1",
    ]) {
      await expect(db.query(sql, [photo.photo_id])).rejects.toMatchObject({ code: "MLPH1" });
    }
    await expect(
      db.query("delete from public.profile_photo_notices where user_id = $1", [guard.id]),
    ).rejects.toMatchObject({ code: "MLPH9" });
  });
});

describe("copies of data", () => {
  it("puts the picture in the person's own copy, and leaves the bucket out of the company's", async () => {
    const [mine] = await seen(guard.client, { workers: [record.guard] });
    const begun = await owner.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: record.guard,
      p_with_files: true,
    });
    expect(begun.error).toBeNull();
    const files = await owner.client.rpc("data_export_worker_files", {
      p_export_id: begun.data!,
    });
    expect(files.error).toBeNull();
    expect(files.data).toContainEqual(
      expect.objectContaining({ name: mine, source: "profile_photo" }),
    );
    const { rows } = await db.query<{ left_out: boolean }>(
      `select pg_get_functiondef(p.oid) not like '%profile-photos%' as left_out
       from pg_proc p where p.pronamespace = 'private'::regnamespace
         and p.proname = 'data_export_buckets'`,
    );
    expect(rows).toEqual([{ left_out: true }]);
  });
});
