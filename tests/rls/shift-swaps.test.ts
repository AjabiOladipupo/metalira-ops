/**
 * Slice 3.1: shift swaps and open shifts against the real database.
 * - Off until a company switches it on; notice hours apply.
 * - Give away, swap (the other person accepts first) and open shifts, each approved by someone who can
 *   change that rota, made with the rota's own functions, and published without anything else in the draft.
 * - Only people mapped to the site and free; never the person asking; not after the shift starts.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { isoWeekday } from "@/lib/headcount";
import { ALL_MODULES_ON } from "@/lib/modules";
import { plainSay } from "@/lib/words";
import { managerMemberships } from "@/server/identity/active-org";
import { loadMemberships } from "@/server/identity/session";
import { loadInbox } from "@/server/home/inbox";
import type { Database, Json } from "@/types/db";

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

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let hr: TestUser;
let finance: TestUser;
let lead: TestUser;
let boss: TestUser;
let siteId: string;
const post = {} as Record<"day" | "night", string>;
const worker = {} as Record<"a" | "b" | "c" | "d", string>;
const session = {} as Record<"a" | "b" | "c" | "d", Client>;
let counter = 0;

const today = lagosToday();
/** The Monday after next, so every shift is well beyond the notice. */
const monday = addDays(today, 15 - isoWeekday(today));
const day = (n: number) => addDays(monday, n);

async function addMember(orgId: string, user: TestUser, role: Role, workerId?: string) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role, worker_id: workerId ?? null });
  expect(error).toBeNull();
}

async function addWorker(orgId: string, name: string, site: string | null): Promise<string> {
  counter += 1;
  const [first, last] = name.split(" ");
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `RP-${String(counter).padStart(4, "0")}`,
      first_name: first!,
      last_name: last!,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  if (site) {
    const map = await admin.from("worker_assignments").insert({
      organisation_id: orgId,
      worker_id: data!.id,
      site_id: site,
      effective_from: "2025-01-06",
    });
    expect(map.error).toBeNull();
  }
  return data!.id;
}

/** An invited worker who has set a PIN, with a session opened the way the server does it. */
async function workerSession(workerId: string): Promise<Client> {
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
  expect(login.error).toBeNull();
  const accepted = await admin.rpc("accept_worker_invite", {
    p_token: invite.data![0]!.token,
    p_auth_user_id: login.data.user!.id,
    p_pin_hash: PIN_HASH,
  });
  expect(accepted.error).toBeNull();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  expect(link.error).toBeNull();
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  return client;
}

/** A client, site and contract live from today with Gate A · Day and Night, as `by`. */
async function liveSite(by: Client, orgId: string, siteName: string) {
  const client = await by.rpc("create_client", {
    p_organisation_id: orgId,
    p_name: `Coastline ${siteName}`,
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(client.error).toBeNull();
  const site = await admin
    .from("sites")
    .insert({
      organisation_id: orgId,
      client_id: client.data!,
      name: siteName,
      centre: CENTRE,
    } as never)
    .select("id")
    .single();
  expect(site.error).toBeNull();
  const siteId = site.data!.id;
  const { data: contractId, error } = await by.rpc("create_contract", {
    p_organisation_id: orgId,
    p_contract: {
      client_id: client.data!,
      name: "Coastline guarding",
      type: "manned_post",
      start_date: today,
    } as Json,
    p_site_ids: [siteId],
  });
  expect(error).toBeNull();
  const card = await by.rpc("save_draft_rate_card", {
    p_organisation_id: orgId,
    p_contract_id: contractId!,
    p_effective_from: today,
    p_lines: ["Day", "Night"].map((band) => ({
      role: "Guard",
      band,
      unit: "shift",
      rate_kobo: "1250000",
    })) as Json,
  });
  expect(card.error).toBeNull();
  for (const [band, start, end] of [
    ["Day", "06:00", "18:00"],
    ["Night", "18:00", "06:00"],
  ] as const) {
    const row = await by.from("headcount_requirements").insert({
      organisation_id: orgId,
      contract_id: contractId!,
      site_id: siteId,
      role: "Guard",
      unit: "shift",
      days_of_week: EVERY_DAY,
      required_count: 1,
      post_name: "Gate A",
      band,
      start_time: start,
      end_time: end,
    } as never);
    expect(row.error).toBeNull();
  }
  const live = await by.rpc("activate_contract", {
    p_organisation_id: orgId,
    p_contract_id: contractId!,
    p_send_welcome: false,
  });
  expect(live.error).toBeNull();
  const posts = await admin.from("posts").select("id, name").eq("contract_id", contractId!);
  expect(posts.error).toBeNull();
  const byName = (name: string) => posts.data!.find((p) => p.name === name)!.id;
  return { siteId, day: byName("Gate A · Day"), night: byName("Gate A · Night") };
}

type Offer = {
  id: string;
  kind: string;
  from_name: string | null;
  claim: { id: string; status: string } | null;
};
type Mine = {
  assignment_id: string;
  shift: { date: string };
  offer: { id: string; claims: { id: string; status: string }[] } | null;
};
type Swaps = { enabled: boolean; mine: Mine[]; available: Offer[] };

const org = () => ({ p_organisation_id: owner.orgId });

async function swaps(who: "a" | "b" | "c" | "d"): Promise<Swaps> {
  const { data, error } = await session[who].rpc("my_shift_swaps", org());
  expect(error).toBeNull();
  return data as unknown as Swaps;
}

async function assign(workerId: string, postId: string, date: string): Promise<string> {
  const { data, error } = await ops.client.rpc("assign_worker_to_shift", {
    ...org(),
    p_post_id: postId,
    p_shift_date: date,
    p_worker_id: workerId,
  });
  expect(error).toBeNull();
  return (data as { assignment_id: string }).assignment_id;
}

async function publish(week = monday) {
  const { error } = await ops.client.rpc("publish_roster", {
    ...org(),
    p_site_id: siteId,
    p_week_start: week,
  });
  expect(error).toBeNull();
}

async function onRota(date: string, postId: string): Promise<string[]> {
  const { rows } = await db.query<{ worker_id: string }>(
    `select a.worker_id from public.shift_assignments a join public.shifts s on s.id = a.shift_id
     where s.post_id = $1 and s.shift_date = $2 and a.status = 'assigned' order by 1`,
    [postId, date],
  );
  return rows.map((r) => r.worker_id);
}

async function published(): Promise<{ version: number; ids: string[] }> {
  const { rows } = await db.query<{ version: number; snapshot: { a: string }[] }>(
    `select version, snapshot from public.roster_publications
     where site_id = $1 and week_start = $2 order by version desc limit 1`,
    [siteId, monday],
  );
  return { version: rows[0]!.version, ids: rows[0]!.snapshot.map((e) => e.a) };
}

/** What someone who may not be told a pay type reads instead of who and what. */
const NEUTRAL = [{ neutral: true }];

const decide = (by: Client, claimId: string, approve: boolean, dryRun = false) =>
  by.rpc("decide_shift_claim", {
    ...org(),
    p_claim_id: claimId,
    p_approve: approve,
    p_dry_run: dryRun,
  });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("swap-owner", "Swap Company");
  other = await createTenantUser("swap-other", "Other Company");
  [ops, hr, finance, lead, boss] = await Promise.all([
    createTestUser("swap-ops"),
    createTestUser("swap-hr"),
    createTestUser("swap-finance"),
    createTestUser("swap-lead"),
    createTestUser("swap-admin"),
  ]);
  await addMember(owner.orgId, boss, "admin");
  await addMember(owner.orgId, ops, "ops_manager");
  await addMember(owner.orgId, hr, "hr");
  await addMember(owner.orgId, finance, "finance");
  await addMember(owner.orgId, lead, "line_manager");
  const live = await liveSite(owner.client, owner.orgId, "Apapa Warehouse");
  siteId = live.siteId;
  post.day = live.day;
  post.night = live.night;
  for (const [key, name] of [
    ["a", "Ibrahim Sani"],
    ["b", "Musa Bello"],
    ["c", "Chidi Okafor"],
    ["d", "Dayo Ade"],
  ] as const) {
    worker[key] = await addWorker(owner.orgId, name, key === "d" ? null : siteId);
    session[key] = await workerSession(worker[key]);
  }
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("shift swaps and open shifts", () => {
  let mine: string;

  it("is off until the company switches it on", async () => {
    mine = await assign(worker.a, post.day, day(0));
    await publish();
    expect((await swaps("a")).enabled).toBe(false);
    const offer = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: mine,
      p_kind: "give",
    });
    expect(offer.error?.code).toBe("MLSH1");
    for (const by of [hr, finance, lead, other]) {
      const set = await by.client.rpc("set_shift_swap_settings", {
        ...org(),
        p_enabled: true,
        p_notice_hours: 12,
      });
      expect(set.error?.code).toBe("42501");
    }
    const set = await ops.client.rpc("set_shift_swap_settings", {
      ...org(),
      p_enabled: true,
      p_notice_hours: 12,
    });
    expect(set.error).toBeNull();
  });

  it("needs the company's notice", async () => {
    await ops.client.rpc("set_shift_swap_settings", {
      ...org(),
      p_enabled: true,
      p_notice_hours: 336,
    });
    const soon = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: mine,
      p_kind: "give",
    });
    // The shift is at most two weeks and a morning away.
    if (soon.error) expect(soon.error.code).toBe("MLSH3");
    else await session.a.rpc("withdraw_shift_offer", { ...org(), p_offer_id: soon.data! });
    await ops.client.rpc("set_shift_swap_settings", {
      ...org(),
      p_enabled: true,
      p_notice_hours: 12,
    });
  });

  it("gives a shift away to someone mapped and free, approved by ops", async () => {
    // Chidi is on an overlapping shift.
    await assign(worker.c, post.night, day(0));
    await publish();
    const offer = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: mine,
      p_kind: "give",
    });
    expect(offer.error).toBeNull();
    const forB = (await swaps("b")).available.find((o) => o.id === offer.data);
    expect(forB?.from_name).toBe("Ibrahim Sani");
    expect((await swaps("d")).available).toEqual([]);
    const unmapped = await session.d.rpc("claim_shift", { ...org(), p_offer_id: offer.data! });
    expect(unmapped.error?.code).toBe("MLSH4");

    const claim = await session.b.rpc("claim_shift", { ...org(), p_offer_id: offer.data! });
    expect(claim.error).toBeNull();
    for (const by of [finance, hr, other]) {
      expect((await decide(by.client, claim.data!, true)).error?.code).toBe("42501");
    }
    expect((await decide(session.b, claim.data!, true)).error).not.toBeNull();

    // A change not published yet stays unpublished.
    const draft = await assign(worker.c, post.night, day(3));
    const before = await published();
    const preview = await decide(ops.client, claim.data!, true, true);
    expect(preview.error).toBeNull();
    expect(preview.data).toMatchObject({ problem: null, extra: [] });
    expect(await onRota(day(0), post.day)).toEqual([worker.a]);

    const approved = await decide(ops.client, claim.data!, true);
    expect(approved.error).toBeNull();
    expect(await onRota(day(0), post.day)).toEqual([worker.b]);
    const after = await published();
    expect(after.version).toBe(before.version + 1);
    expect(after.ids).not.toContain(mine);
    expect(after.ids).not.toContain(draft);
    expect((await swaps("b")).mine.map((s) => s.shift.date)).toContain(day(0));
    expect((await swaps("a")).mine).toEqual([]);
    const audit = await db.query(
      "select 1 from public.audit_log where organisation_id = $1 and action = 'shift_swap.approved'",
      [owner.orgId],
    );
    expect(audit.rowCount).toBe(1);
  });

  it("swaps only after the person who offered accepts, and flags a sixth shift", async () => {
    const x = await assign(worker.a, post.day, day(1));
    const y = await assign(worker.b, post.day, day(2));
    await publish();
    const offer = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: x,
      p_kind: "swap",
    });
    expect(offer.error).toBeNull();
    const choices = await session.b.rpc("shift_swap_choices", {
      ...org(),
      p_offer_id: offer.data!,
    });
    expect((choices.data as { assignment_id: string }[]).map((c) => c.assignment_id)).toContain(y);
    const claim = await session.b.rpc("claim_shift", {
      ...org(),
      p_offer_id: offer.data!,
      p_swap_assignment_id: y,
    });
    expect(claim.error).toBeNull();
    expect((await decide(ops.client, claim.data!, true)).error?.code).toBe("MLSH2");
    const wrong = await session.c.rpc("answer_shift_swap", {
      ...org(),
      p_claim_id: claim.data!,
      p_accept: true,
    });
    expect(wrong.error?.code).toBe("MLSH2");
    const yes = await session.a.rpc("answer_shift_swap", {
      ...org(),
      p_claim_id: claim.data!,
      p_accept: true,
    });
    expect(yes.error).toBeNull();
    // The line manager of neither can't; of both, can.
    expect((await decide(lead.client, claim.data!, true)).error?.code).toBe("42501");
    const manage = await db.query(
      `update public.workers set line_manager_membership_id =
         (select id from public.memberships where organisation_id = $1 and user_id = $2)
       where id = any($3::uuid[])`,
      [owner.orgId, lead.id, [worker.a, worker.b]],
    );
    expect(manage.rowCount).toBe(2);
    const approved = await decide(lead.client, claim.data!, true);
    expect(approved.error).toBeNull();
    expect(await onRota(day(1), post.day)).toEqual([worker.b]);
    expect(await onRota(day(2), post.day)).toEqual([worker.a]);
  });

  it("lets the manager pick who takes an open shift", async () => {
    await db.query("update public.organisations set work_days_per_week = 1 where id = $1", [
      owner.orgId,
    ]);
    const rate = await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo,
         transport_kobo, other_allowances_kobo, effective_from)
       values ($1, $2, 'monthly', 10000000, 0, 0, 0, '2025-01-06')`,
      [owner.orgId, worker.b],
    );
    expect(rate.rowCount).toBe(1);
    const posted = await ops.client.rpc("post_open_shift", {
      ...org(),
      p_post_id: post.night,
      p_date: day(4),
    });
    expect(posted.error).toBeNull();
    const first = await session.b.rpc("claim_shift", { ...org(), p_offer_id: posted.data! });
    const second = await session.a.rpc("claim_shift", { ...org(), p_offer_id: posted.data! });
    expect(first.error).toBeNull();
    expect(second.error).toBeNull();

    // Slice 12.9: who is on monthly pay is not for an operations manager or an admin.
    for (const by of [ops, boss]) {
      const seen = await by.client.rpc("shift_swap_board", org());
      const claims = (
        seen.data as unknown as {
          offers: { id: string; claims: { id: string; check: { extra: unknown[] } }[] }[];
        }
      ).offers.find((o) => o.id === posted.data)!.claims;
      expect(claims.find((c) => c.id === first.data)!.check.extra).toEqual(NEUTRAL);
      expect((await decide(by.client, first.data!, true, true)).data).toMatchObject({
        extra: NEUTRAL,
      });
    }
    const board = await owner.client.rpc("shift_swap_board", org());
    expect(board.error).toBeNull();
    const shown = (
      board.data as unknown as {
        offers: { id: string; claims: { id: string; check: { extra: { w: string }[] } }[] }[];
      }
    ).offers.find((o) => o.id === posted.data)!;
    expect(shown.claims).toHaveLength(2);
    expect(shown.claims.find((c) => c.id === first.data)!.check.extra.map((e) => e.w)).toEqual([
      worker.b,
    ]);
    const waiting = await ops.client.rpc("shift_claims_waiting", org());
    expect(waiting.data).toBe(2);
    // Slice 4.1b: the inbox lists both, the one asked first on top, and nothing for Finance.
    const inbox = async (user: TestUser) => {
      const active = managerMemberships(await loadMemberships(user.client, user.id)).find(
        (m) => m.organisationId === owner.orgId,
      )!;
      return loadInbox({
        supabase: user.client,
        organisationId: owner.orgId,
        userId: user.id,
        access: active.access,
        modules: ALL_MODULES_ON,
        say: plainSay,
      });
    };
    const listed = await inbox(ops);
    expect(listed.unavailable).toEqual([]);
    expect(listed.items.filter((i) => i.kind === "shift_swaps").map((i) => i.key)).toEqual([
      `shift:${first.data}`,
      `shift:${second.data}`,
    ]);
    expect((await inbox(finance)).items.filter((i) => i.kind === "shift_swaps")).toEqual([]);
    expect((await finance.client.rpc("shift_swap_board", org())).error?.code).toBe("42501");

    expect((await decide(ops.client, first.data!, true)).error).toBeNull();
    expect(await onRota(day(4), post.night)).toEqual([worker.b]);
    const left = await db.query<{ status: string }>(
      "select status from public.shift_claims where id = $1",
      [second.data],
    );
    expect(left.rows[0]!.status).toBe("not_chosen");
  });

  it("tells colleagues who could take an offer, once a day for the same shift", async () => {
    const x = await assign(worker.a, post.day, day(6));
    await publish();
    const told = async () => {
      const offer = await session.a.rpc("offer_shift", {
        ...org(),
        p_assignment_id: x,
        p_kind: "give",
      });
      expect(offer.error).toBeNull();
      const notice = await admin.rpc("shift_swap_notice", {
        ...org(),
        p_offer_id: offer.data!,
        p_claim_id: null as unknown as string,
        p_event: "offered",
      });
      expect(notice.error).toBeNull();
      await session.a.rpc("withdraw_shift_offer", { ...org(), p_offer_id: offer.data! });
      return (notice.data as { workers: string[] }).workers;
    };
    const first = await told();
    expect(first).toContain(worker.b);
    expect(first).not.toContain(worker.d);
    expect(await told()).toEqual([]);
  });

  const week2 = addDays(monday, 7);
  const later = (n: number) => addDays(week2, n);
  const offerShift = async (who: "a" | "b", assignmentId: string, kind: "give" | "swap") => {
    const offer = await session[who].rpc("offer_shift", {
      ...org(),
      p_assignment_id: assignmentId,
      p_kind: kind,
    });
    expect(offer.error).toBeNull();
    return offer.data!;
  };

  it("never tells a worker why a colleague can't swap; the manager still sees it", async () => {
    const x = await assign(worker.a, post.day, later(0));
    const clash = await assign(worker.b, post.day, later(2));
    const away = await assign(worker.b, post.day, later(3));
    await publish(week2);
    // Ibrahim is busy elsewhere when Musa's first shift is, and on leave on the day of the second.
    const depot = await liveSite(owner.client, owner.orgId, "Ikeja Depot");
    await assign(worker.a, depot.day, later(2));
    const offer = await offerShift("a", x, "swap");
    const onLeave = (on: boolean) =>
      db.query(
        on
          ? `set session_replication_role = replica;
             insert into public.leave_types (organisation_id, code, name)
             values ('${owner.orgId}', 'annual', 'Annual') on conflict do nothing;
             insert into public.leave_requests (organisation_id, worker_id, leave_type_id, leave_year,
               start_date, end_date, days, status)
             select '${owner.orgId}', '${worker.a}', t.id, ${later(3).slice(0, 4)}, '${later(3)}', '${later(3)}',
               1, 'approved'
             from public.leave_types t where t.organisation_id = '${owner.orgId}' limit 1;
             set session_replication_role = origin`
          : `set session_replication_role = replica;
             delete from public.leave_requests where organisation_id = '${owner.orgId}';
             set session_replication_role = origin`,
      );
    const ask = (y: string) =>
      session.b.rpc("claim_shift", { ...org(), p_offer_id: offer, p_swap_assignment_id: y });
    const generic = { code: "MLSH4", message: "Your colleague can't take that shift." };
    expect((await ask(clash)).error).toMatchObject(generic);
    const claim = await ask(away);
    expect(claim.error).toBeNull();
    await onLeave(true);
    const second = await session.b.rpc("withdraw_shift_claim", {
      ...org(),
      p_claim_id: claim.data!,
    });
    expect(second.error).toBeNull();
    expect((await ask(away)).error).toMatchObject(generic);
    await onLeave(false);
    // Waiting for a manager, then the leave is approved: the manager is told why.
    const again = await ask(away);
    expect(again.error).toBeNull();
    await session.a.rpc("answer_shift_swap", { ...org(), p_claim_id: again.data!, p_accept: true });
    await onLeave(true);
    const preview = await decide(ops.client, again.data!, true, true);
    expect((preview.data as { problem: string }).problem).toContain("On approved leave");
    await onLeave(false);
    await session.a.rpc("withdraw_shift_offer", { ...org(), p_offer_id: offer });
  });

  it("emails nobody for the same person asking again, and stops at the day's share", async () => {
    const x = await assign(worker.a, post.day, later(4));
    await publish(week2);
    const offer = await offerShift("a", x, "give");
    const notice = async (claimId: string) => {
      const { data, error } = await admin.rpc("shift_swap_notice", {
        ...org(),
        p_offer_id: null as unknown as string,
        p_claim_id: claimId,
        p_event: "asked",
      });
      expect(error).toBeNull();
      return data as { managers: string[]; repeat: boolean; emails_left: number };
    };
    const ask = async () => {
      const claim = await session.b.rpc("claim_shift", { ...org(), p_offer_id: offer });
      expect(claim.error).toBeNull();
      return claim.data!;
    };
    const first = await ask();
    const before = await notice(first);
    expect(before.repeat).toBe(false);
    expect(before.managers.length).toBeGreaterThan(0);
    await session.b.rpc("withdraw_shift_claim", { ...org(), p_claim_id: first });
    const again = await notice(await ask());
    expect(again.repeat).toBe(true);
    expect(again.managers).toEqual([]);
    await db.query(
      `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
       select $1, 'shift_swap', gen_random_uuid(), 5 from generate_series(1, 3)`,
      [owner.orgId],
    );
    expect((await notice(first)).emails_left).toBe(0);
    await session.a.rpc("withdraw_shift_offer", { ...org(), p_offer_id: offer });
  });

  it("says it costs more when a monthly shift goes to someone paid by the day", async () => {
    await db.query("update public.organisations set work_days_per_week = 6 where id = $1", [
      owner.orgId,
    ]);
    await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, daily_rate_kobo, effective_from)
       values ($1, $2, 'daily', 500000, '2025-01-06')`,
      [owner.orgId, worker.c],
    );
    const x = await assign(worker.b, post.day, later(5));
    await publish(week2);
    const offer = await offerShift("b", x, "give");
    const claim = await session.c.rpc("claim_shift", { ...org(), p_offer_id: offer });
    expect(claim.error).toBeNull();
    for (const by of [ops, boss]) {
      const neutral = await decide(by.client, claim.data!, true, true);
      expect((neutral.data as { extra: unknown[] }).extra).toEqual(NEUTRAL);
    }
    const preview = await decide(owner.client, claim.data!, true, true);
    expect(preview.data).toMatchObject({
      problem: null,
      extra: [{ kind: "paid_day", w: worker.c, from_name: "Musa Bello", minutes: 720 }],
    });
    const approved = await decide(boss.client, claim.data!, true);
    expect((approved.data as { extra: unknown[] }).extra).toEqual(NEUTRAL);
    // The hours the two agreed to have changed: offer it again.
    const y = await assign(worker.b, post.day, later(6));
    await publish(week2);
    const second = await offerShift("b", y, "give");
    const asked = await session.c.rpc("claim_shift", { ...org(), p_offer_id: second });
    expect(asked.error).toBeNull();
    await db.query(
      "update public.shift_offers set starts_at = starts_at - interval '1 hour' where id = $1",
      [second],
    );
    expect((await decide(ops.client, asked.data!, true)).error?.code).toBe("MLSH3");
  });

  it("keeps the tables to the rota's editors and writes to the functions", async () => {
    const theirs = await other.client.from("shift_offers").select("id");
    expect(theirs.data).toEqual([]);
    expect((await session.b.from("shift_offers").select("id")).data).toEqual([]);
    expect((await ops.client.from("shift_offers").select("id")).data!.length).toBeGreaterThan(0);
    const write = await ops.client
      .from("shift_claims")
      .update({ status: "approved" })
      .eq("organisation_id", owner.orgId);
    expect(write.error).not.toBeNull();
    await expect(
      db.query("delete from public.shift_claims where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLSH2" });
    const notice = await ops.client.rpc("shift_swap_notice", {
      ...org(),
      p_offer_id: null as unknown as string,
      p_claim_id: null as unknown as string,
      p_event: "offered",
    });
    expect(notice.error).not.toBeNull();
  });
});

/** Slice 4.2b: an absent operations manager's shift requests. */
describe("a stand-in for shift requests", () => {
  it("decides them for the absent manager, and nothing else on the rota", async () => {
    const x = await assign(worker.a, post.day, day(5));
    await publish();
    const offer = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: x,
      p_kind: "give",
    });
    expect(offer.error).toBeNull();
    const claim = await session.b.rpc("claim_shift", { ...org(), p_offer_id: offer.data! });
    expect(claim.error).toBeNull();
    const financeMembership = (
      await db.query<{ id: string }>(
        "select id from public.memberships where organisation_id = $1 and user_id = $2",
        [owner.orgId, finance.id],
      )
    ).rows[0]!.id;
    const named = await ops.client.rpc("set_stand_in", {
      ...org(),
      p_membership_id: financeMembership,
      p_start: today,
      p_end: addDays(today, 5),
    });
    expect(named.error).toBeNull();
    const waiting = await finance.client.rpc("stand_in_waiting", org());
    expect(waiting.error).toBeNull();
    expect(waiting.data).toContainEqual(expect.objectContaining({ kind: "shift", id: claim.data }));
    expect((await decide(finance.client, claim.data!, true)).error?.code).toBe("42501");
    const approved = await finance.client.rpc("stand_in_decide", {
      ...org(),
      p_stand_in_id: named.data!,
      p_kind: "shift",
      p_id: claim.data!,
      p_approve: true,
    });
    expect(approved.error).toBeNull();
    expect(await onRota(day(5), post.day)).toEqual([worker.b]);
    const direct = await finance.client.rpc("assign_worker_to_shift", {
      ...org(),
      p_post_id: post.day,
      p_shift_date: day(6),
      p_worker_id: worker.a,
    });
    expect(direct.error?.code).toBe("42501");
  });
});

/** Review M1: the absent manager ALONE must cover both people and both shifts of a swap. */
describe("a stand-in and a swap across two line managers", () => {
  const week = addDays(monday, 14);

  it("never adds the stand-in's own people to the absent manager's", async () => {
    const lead2 = await createTestUser("swap-lead2");
    await addMember(owner.orgId, lead2, "line_manager");
    const membership = async (userId: string) =>
      (
        await db.query<{ id: string }>(
          "select id from public.memberships where organisation_id = $1 and user_id = $2",
          [owner.orgId, userId],
        )
      ).rows[0]!.id;
    const reports = async (workerId: string, userId: string | null) =>
      db.query("update public.workers set line_manager_membership_id = $2 where id = $1", [
        workerId,
        userId ? await membership(userId) : null,
      ]);
    const nameFor = async (by: TestUser, standIn: TestUser) => {
      const open = await db.query<{ id: string }>(
        `select id from public.stand_ins
         where organisation_id = $1 and principal_user_id = $2 and ended_at is null`,
        [owner.orgId, by.id],
      );
      for (const { id } of open.rows) {
        await by.client.rpc("end_stand_in", { ...org(), p_id: id });
      }
      const named = await by.client.rpc("set_stand_in", {
        ...org(),
        p_membership_id: await membership(standIn.id),
        p_start: today,
        p_end: addDays(today, 5),
      });
      expect(named.error).toBeNull();
      return named.data!;
    };
    const give = (standIn: string, claimId: string) =>
      lead2.client.rpc("stand_in_decide", {
        ...org(),
        p_stand_in_id: standIn,
        p_kind: "shift",
        p_id: claimId,
        p_approve: true,
      });
    const waiting = async () =>
      (await lead2.client.rpc("stand_in_waiting", org())).data as { id: string }[];

    await reports(worker.a, lead.id);
    await reports(worker.b, lead2.id);
    const x = await assign(worker.a, post.day, addDays(week, 1));
    const y = await assign(worker.b, post.day, addDays(week, 2));
    await publish(week);
    const offer = await session.a.rpc("offer_shift", {
      ...org(),
      p_assignment_id: x,
      p_kind: "swap",
    });
    expect(offer.error).toBeNull();
    const claim = await session.b.rpc("claim_shift", {
      ...org(),
      p_offer_id: offer.data!,
      p_swap_assignment_id: y,
    });
    expect(claim.error).toBeNull();
    const yes = await session.a.rpc("answer_shift_swap", {
      ...org(),
      p_claim_id: claim.data!,
      p_accept: true,
    });
    expect(yes.error).toBeNull();

    // lead has a, lead2 has b: neither alone, and naming one stand-in for the other changes nothing.
    const fromLead = await nameFor(lead, lead2);
    expect((await decide(lead.client, claim.data!, true)).error?.code).toBe("42501");
    expect((await decide(lead2.client, claim.data!, true)).error?.code).toBe("42501");
    expect((await give(fromLead, claim.data!)).error?.code).toBe("42501");
    expect(await waiting()).not.toContainEqual(expect.objectContaining({ id: claim.data }));

    // The absent manager's own record (b) in the swap: an operations manager's stand-in is refused,
    // even though the stand-in line manages that person.
    const fromOps = await nameFor(ops, lead2);
    const before = (
      await db.query<{ email: string | null }>("select email from public.workers where id = $1", [
        worker.b,
      ])
    ).rows[0]!.email;
    await db.query(
      "update public.workers set email = (select email from auth.users where id = $2) where id = $1",
      [worker.b, ops.id],
    );
    expect((await give(fromOps, claim.data!)).error?.code).toBe("42501");
    await db.query("update public.workers set email = $2 where id = $1", [worker.b, before]);

    // Once the absent manager has both, the stand-in gets exactly that.
    await reports(worker.b, lead.id);
    const approved = await give(fromLead, claim.data!);
    expect(approved.error).toBeNull();
    expect(
      (approved.data as { result: { publications: object } }).result.publications,
    ).toBeDefined();
    expect(await onRota(addDays(week, 1), post.day)).toEqual([worker.b]);
    expect(await onRota(addDays(week, 2), post.day)).toEqual([worker.a]);
    await reports(worker.a, null);
    await reports(worker.b, null);
  });
});
