/**
 * Slice L2.8 (docs/LIRA.md stage 2 decision 34): public.no_show_nudge against the real database.
 * - The worker's own line manager nudges a reportee who is a no-show on a published shift: one
 *   inbox item with the fixed words, linked to the assignment. A second nudge for that shift is
 *   refused (MLNN5).
 * - Refused: a worker who isn't the caller's reportee (an owner or HR who isn't their line
 *   manager included, 42501; another line manager's reportee isn't on the board, MLNN2), an unpublished week (MLNN3), a late worker (MLNN4), a shift that
 *   isn't on the caller's board (MLNN2), another company, finance and anon.
 * - The nudge column never changes (MLIB1), and an item can only name its own worker's shift,
 *   whoever inserts it (MLNN1).
 *
 * Shifts are seeded as the database owner with triggers off for the transaction only, as in
 * attendance-board.test.ts.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { noShowNudgeBody } from "@/lib/no-show-nudge";
import { mondayOf } from "@/lib/roster";
import type { Database } from "@/types/db";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const MIN = 60_000;
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "finance" | "lineManager" | "otherManager", TestUser>;
let lmMembershipId: string;
let apapa: string;
let lekki: string;
let counter = 0;
const W = {} as Record<"noShow" | "late" | "unpublished" | "notMine", string>;
const A = {} as Record<keyof typeof W, string>;
let noShowStartsAt: number;

async function addMember(user: TestUser, role: Role): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: user.id, role })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function addSite(name: string): Promise<string> {
  const { data: clientId, error } = await admin.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: `${name} client`,
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@client.example",
  });
  expect(error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: clientId!, name, centre: CENTRE } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  return site.data!.id;
}

async function addWorker(name: string, lineManager: string | null): Promise<string> {
  counter += 1;
  const [first, last] = name.split(" ");
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `NN-${String(counter).padStart(4, "0")}`,
      first_name: first!,
      last_name: last!,
      phone: `0803124${String(4400 + counter).padStart(4, "0")}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      line_manager_membership_id: lineManager,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** A post, a shift and an assignment from `startsAt` to `endsAt`, triggers off. */
async function rostered(siteId: string, workerId: string, startsAt: number, endsAt: number) {
  const day = lagosToday(new Date(startsAt));
  const post = randomUUID();
  const shift = randomUUID();
  const assignment = randomUUID();
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
      [post, owner.orgId, randomUUID(), siteId, `Gate ${counter} · Day`, day],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
      [shift, owner.orgId, post, randomUUID(), siteId, day, new Date(startsAt), new Date(endsAt)],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
      [assignment, owner.orgId, shift, siteId, day, workerId, new Date(startsAt), new Date(endsAt)],
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  return assignment;
}

const nudge = (client: Client, assignmentId: string, orgId = owner.orgId) =>
  client.rpc("no_show_nudge", { p_organisation_id: orgId, p_assignment_id: assignmentId });

async function itemsFor(assignmentId: string) {
  const { rows } = await db.query(
    `select id, worker_id, kind, title, body, link_path from public.inbox_items
     where no_show_assignment_id = $1`,
    [assignmentId],
  );
  return rows as {
    id: string;
    worker_id: string;
    kind: string;
    title: string;
    body: string;
    link_path: string;
  }[];
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("nn-owner", "Nudge Org");
  other = await createTenantUser("nn-other", "Other Nudge Org");
  staff.hr = await createTestUser("nn-hr");
  staff.finance = await createTestUser("nn-finance");
  staff.lineManager = await createTestUser("nn-lm");
  staff.otherManager = await createTestUser("nn-lm2");
  await addMember(staff.hr, "hr");
  await addMember(staff.finance, "finance");
  lmMembershipId = await addMember(staff.lineManager, "line_manager");
  const otherLm = await addMember(staff.otherManager, "line_manager");

  apapa = await addSite("Apapa Warehouse 5");
  lekki = await addSite("Lekki Estate");

  const now = Math.floor(Date.now() / 1000) * 1000;
  noShowStartsAt = now - 90 * MIN;
  W.noShow = await addWorker("Sule Musa", lmMembershipId);
  A.noShow = await rostered(apapa, W.noShow, noShowStartsAt, now + 6 * 60 * MIN);
  W.late = await addWorker("Daniel Okon", lmMembershipId);
  A.late = await rostered(apapa, W.late, now - 20 * MIN, now + 8 * 60 * MIN);
  W.notMine = await addWorker("Rita Ojo", otherLm);
  A.notMine = await rostered(apapa, W.notMine, now - 90 * MIN, now + 6 * 60 * MIN);
  W.unpublished = await addWorker("Chidi Obi", lmMembershipId);
  A.unpublished = await rostered(lekki, W.unpublished, now - 90 * MIN, now + 6 * 60 * MIN);

  // Apapa's week is published with its three assignments; Lekki's isn't. The shifts start 90 and
  // 20 minutes ago, so near midnight on a Sunday (Lagos) they fall in two weeks: publish every week
  // an Apapa shift's day falls in, so the test passes whatever the day and time.
  const weeks = new Set(
    [noShowStartsAt, now - 20 * MIN].map((t) => mondayOf(lagosToday(new Date(t)))),
  );
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  for (const week of weeks) {
    await db.query(
      `insert into public.roster_publications (organisation_id, site_id, week_start, version, snapshot)
       values ($1, $2, $3, 1, $4::jsonb)`,
      [
        owner.orgId,
        apapa,
        week,
        JSON.stringify([
          { a: A.noShow, w: W.noShow },
          { a: A.late, w: W.late },
          { a: A.notMine, w: W.notMine },
        ]),
      ],
    );
  }
  await db.query("commit");
});

afterAll(async () => {
  await db?.end();
});

describe("no_show_nudge: the line manager nudges a reportee once", () => {
  it("sends one fixed inbox message linked to the shift", async () => {
    const { data, error } = await nudge(staff.lineManager.client, A.noShow);
    expect(error).toBeNull();
    const body = noShowNudgeBody(
      "Apapa Warehouse 5",
      new Date(noShowStartsAt).toISOString(),
      "Africa/Lagos",
    );
    expect(data).toMatchObject({ worker_id: W.noShow, title: "You haven't clocked in", body });
    const items = await itemsFor(A.noShow);
    expect(items).toEqual([
      {
        id: (data as { item_id: string }).item_id,
        worker_id: W.noShow,
        kind: "no_show_nudge",
        title: "You haven't clocked in",
        body,
        link_path: "/m",
      },
    ]);
  });

  it("refuses a second nudge for the same shift", async () => {
    const { error } = await nudge(staff.lineManager.client, A.noShow);
    expect(error?.code).toBe("MLNN5");
    expect(await itemsFor(A.noShow)).toHaveLength(1);
  });
});

describe("no_show_nudge: what it refuses", () => {
  it("refuses a worker who isn't the caller's reportee, owner and HR included", async () => {
    // Another line manager's reportee isn't on this line manager's board at all.
    expect((await nudge(staff.lineManager.client, A.notMine)).error?.code).toBe("MLNN2");
    for (const client of [owner.client, staff.hr.client]) {
      const { error } = await nudge(client, A.notMine);
      expect(error?.code).toBe("42501");
    }
    for (const client of [owner.client, staff.hr.client]) {
      const { error } = await nudge(client, A.late);
      expect(error?.code).toBe("42501");
    }
    expect(await itemsFor(A.notMine)).toEqual([]);
  });

  it("refuses an unpublished week and a worker who is late, not a no-show", async () => {
    expect((await nudge(staff.lineManager.client, A.unpublished)).error?.code).toBe("MLNN3");
    expect((await nudge(staff.lineManager.client, A.late)).error?.code).toBe("MLNN4");
    expect(await itemsFor(A.unpublished)).toEqual([]);
    expect(await itemsFor(A.late)).toEqual([]);
  });

  it("refuses a shift that isn't on the caller's board", async () => {
    expect((await nudge(staff.lineManager.client, randomUUID())).error?.code).toBe("MLNN2");
  });

  it("refuses finance, another company and anon", async () => {
    expect((await nudge(staff.finance.client, A.notMine)).error).not.toBeNull();
    expect((await nudge(other.client, A.notMine)).error).not.toBeNull();
    expect((await nudge(other.client, A.notMine, other.orgId)).error).not.toBeNull();
    expect((await nudge(anonClient(), A.notMine)).error).not.toBeNull();
    expect(await itemsFor(A.notMine)).toEqual([]);
  });
});

describe("inbox_items: the nudge column", () => {
  it("never changes once written", async () => {
    const [item] = await itemsFor(A.noShow);
    await expect(
      db.query(`update public.inbox_items set no_show_assignment_id = null where id = $1`, [
        item!.id,
      ]),
    ).rejects.toMatchObject({ code: "MLIB1" });
  });

  it("names only its own worker's shift, whoever inserts it", async () => {
    await expect(
      db.query(
        `insert into public.inbox_items (organisation_id, worker_id, kind, title, body, link_path, no_show_assignment_id)
         values ($1, $2, 'no_show_nudge', 'You haven''t clocked in', 'Clock in or tell your line manager.', '/m', $3)`,
        [owner.orgId, W.late, A.notMine],
      ),
    ).rejects.toMatchObject({ code: "MLNN1" });
    expect(await itemsFor(A.notMine)).toEqual([]);
  });
});
