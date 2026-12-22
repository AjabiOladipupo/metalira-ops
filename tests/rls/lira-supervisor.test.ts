/**
 * Slice L2.21 S.1: Lira for crew supervisors, against the real database
 * (supabase/migrations/20261204170000_lira_supervisors.sql).
 * - lira_begin_supervisor_question: a worker login who supervises a crew, in a company with Lira
 *   on; 10 an hour and 30 a day counted on the supervisor's own questions only, inside the
 *   company's 300 a day across every audience. A worker who supervises nobody, a manager and
 *   another company are refused.
 * - Supervisor cards: only the secret key issues and takes them; a supervisor's card is never
 *   taken as a manager's and the reverse (MLLC1). The `lira` audit channel works while armed.
 * - record_crew_punch_on_site: inside the geofence only, accuracy 100 m or better, the
 *   supervisor's own consent, their own crew. Outside, near, no point, a poor fix and a site
 *   with no geofence are each refused and write nothing.
 * - crew_today and crew_day_clients: a supervisor's own crew only; refused for anyone else.
 * - S.2's cards, confirmed: one Work Unit per approved day on the `lira` channel, none for a
 *   rejected day, never the supervisor's own day (MLTA1), `posted` for a day in an approved run,
 *   and leave step 1 left for HR with the certificate not seen.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import type { Database, Json } from "@/types/db";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const PIN_HASH = `s1$k1$${"A".repeat(22)}$${"B".repeat(43)}`;
const CENTRE = { lat: 6.4474, lng: 3.3611 };
// About 150 m north of the centre: outside a 100 m fence even with a 10 m fix.
const OUTSIDE = { lat: 6.4488, lng: 3.3611 };
// About 105 m north: outside the fence, within the fix's accuracy of it ("near").
const NEAR = { lat: 6.44835, lng: 3.3611 };
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];

const sha = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");
const secret = () => randomBytes(32).toString("base64url");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let ops: TestUser;
let site: string;
let bareSite: string;
let otherSite: string;
let post: string;
let counter = 0;

interface Worker {
  id: string;
  userId: string;
  client: Client;
}

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

/** A worker, invited and signed in, with the consents given. */
async function addWorker(
  options: {
    consents?: ("location" | "selfie")[];
    lineManager?: string;
  } = {},
): Promise<Worker> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `LS-${String(counter).padStart(4, "0")}`,
      first_name: "Musa",
      last_name: `Ibrahim ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...(options.lineManager ? { line_manager_worker_id: options.lineManager } : {}),
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const workerId = data!.id;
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
  for (const kind of options.consents ?? ["location", "selfie"]) {
    const consent = await client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: kind,
      p_notice_version: "1.0",
    });
    expect(consent.error).toBeNull();
  }
  return { id: workerId, userId: login.data.user!.id, client };
}

async function assign(workerId: string) {
  const { error } = await ops.client.rpc("assign_worker_to_shift", {
    p_organisation_id: owner.orgId,
    p_post_id: post,
    p_shift_date: lagosToday(),
    p_worker_id: workerId,
  });
  expect(error).toBeNull();
}

/** A worker-supervisor on shift and `size` crew members on shift. */
async function crewOf(size: number, supervisorConsents?: ("location" | "selfie")[]) {
  const supervisor = await addWorker(supervisorConsents ? { consents: supervisorConsents } : {});
  await assign(supervisor.id);
  const crew: Worker[] = [];
  for (let i = 0; i < size; i += 1) {
    const w = await addWorker({ lineManager: supervisor.id });
    await assign(w.id);
    crew.push(w);
  }
  return { supervisor, crew };
}

function onSite(
  client: Client,
  args: {
    workers: string[];
    site?: string;
    point?: { lat: number; lng: number } | null;
    accuracy?: number;
    org?: string;
  },
) {
  const point = args.point === undefined ? CENTRE : args.point;
  return client.rpc("record_crew_punch_on_site", {
    p_organisation_id: args.org ?? owner.orgId,
    p_client_batch_id: randomUUID(),
    p_site_id: args.site ?? site,
    p_device_time: new Date().toISOString(),
    p_worker_ids: args.workers,
    p_client_event_ids: args.workers.map(() => randomUUID()),
    p_latitude: (point?.lat ?? null) as number,
    p_longitude: (point?.lng ?? null) as number,
    p_accuracy_m: (point ? (args.accuracy ?? 10) : null) as number,
  });
}

async function punchCount(workerIds: string[]): Promise<number> {
  const { rows } = await db.query(
    "select count(*)::int as n from public.punches where worker_id = any($1)",
    [workerIds],
  );
  return rows[0].n as number;
}

function begin(client: Client, orgId = owner.orgId) {
  return client.rpc("lira_begin_supervisor_question", {
    p_organisation_id: orgId,
    p_model: "test/model",
    p_finish_hash: sha(randomUUID()),
  });
}

/** The person's own session, sending the card header as the app server does inside a card. */
async function withCard(client: Client, armToken: string): Promise<Client> {
  const { data } = await client.auth.getSession();
  const token = data.session?.access_token;
  if (!token) throw new Error("no session");
  const { apiUrl, publishableKey } = loadLocalEnv();
  return createClient<Database>(apiUrl, publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: {
      headers: {
        Authorization: `Bearer ${token}`,
        "x-metalira-channel": "worker_app",
        "x-metalira-lira-card": armToken,
      },
    },
  });
}

const CARD_INPUT = { site: "Apapa Warehouse 3" };

function issueSupervisorCard(userId: string, tokenSecret: string, client = admin) {
  return client.rpc("lira_supervisor_card_issue", {
    p_organisation_id: owner.orgId,
    p_user_id: userId,
    p_capability: "crew.lira_clock_in",
    p_input: CARD_INPUT,
    p_input_sha256: sha(JSON.stringify(CARD_INPUT)),
    p_token_sha256: sha(tokenSecret),
  });
}

function takeSupervisorCard(cardId: string, userId: string, tokenSecret: string, arm: string) {
  return admin.rpc("lira_supervisor_card_take", {
    p_card_id: cardId,
    p_organisation_id: owner.orgId,
    p_user_id: userId,
    p_token_sha256: sha(tokenSecret),
    p_arm_sha256: sha(arm),
  });
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ls-owner", "Lira Supervisor Org");
  other = await createTenantUser("ls-other", "Other Supervisor Org");
  hr = await createTestUser("ls-hr");
  ops = await createTestUser("ls-ops");
  await addMember(hr, "hr");
  await addMember(ops, "ops_manager");
  for (const t of [owner, other]) {
    const on = await t.client.rpc("set_company_lira", {
      p_organisation_id: t.orgId,
      p_enabled: true,
    });
    expect(on.error).toBeNull();
  }

  const client = await owner.client.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(client.error).toBeNull();
  // One insert each: a multi-row insert would send the bare site's missing columns as nulls.
  const fenced = await admin
    .from("sites")
    .insert({
      organisation_id: owner.orgId,
      client_id: client.data!,
      name: "Apapa Warehouse 3",
      centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`,
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  expect(fenced.error).toBeNull();
  site = fenced.data!.id;
  const bare = await admin
    .from("sites")
    .insert({ organisation_id: owner.orgId, client_id: client.data!, name: "Ikeja Office" })
    .select("id")
    .single();
  expect(bare.error).toBeNull();
  bareSite = bare.data!.id;

  const otherClient = await other.client.rpc("create_client", {
    p_organisation_id: other.orgId,
    p_name: "Elsewhere Ltd",
    p_contact_name: "Ada Obi",
    p_contact_email: "ops@elsewhere.example",
  });
  expect(otherClient.error).toBeNull();
  const otherSites = await admin
    .from("sites")
    .insert({
      organisation_id: other.orgId,
      client_id: otherClient.data!,
      name: "Other Gate",
      centre: `SRID=4326;POINT(${CENTRE.lng} ${CENTRE.lat})`,
      radius_m: 100,
    } as never)
    .select("id")
    .single();
  expect(otherSites.error).toBeNull();
  otherSite = otherSites.data!.id;

  const today = lagosToday();
  const { data: contract, error } = await ops.client.rpc("create_contract", {
    p_organisation_id: owner.orgId,
    p_contract: {
      client_id: client.data!,
      name: "Crew guarding",
      type: "manned_post",
      start_date: today,
    } as Json,
    p_site_ids: [site],
  });
  expect(error).toBeNull();
  const card = await ops.client.rpc("save_draft_rate_card", {
    p_organisation_id: owner.orgId,
    p_contract_id: contract!,
    p_effective_from: today,
    p_lines: [{ role: "Guard", band: "Day", unit: "shift", rate_kobo: "1250000" }] as Json,
  });
  expect(card.error).toBeNull();
  const headcount = await ops.client.from("headcount_requirements").insert({
    organisation_id: owner.orgId,
    contract_id: contract!,
    site_id: site,
    role: "Guard",
    unit: "shift",
    days_of_week: EVERY_DAY,
    required_count: 60,
    post_name: "Floor crew",
    band: "Day",
    start_time: "00:00",
    end_time: "23:45",
  } as never);
  expect(headcount.error).toBeNull();
  const live = await ops.client.rpc("activate_contract", {
    p_organisation_id: owner.orgId,
    p_contract_id: contract!,
    p_send_welcome: false,
  });
  expect(live.error).toBeNull();
  const found = await admin
    .from("posts")
    .select("id")
    .eq("contract_id", contract!)
    .eq("name", "Floor crew · Day")
    .single();
  expect(found.error).toBeNull();
  post = found.data!.id;
});

afterAll(async () => {
  await db?.end();
});

describe("lira_begin_supervisor_question", () => {
  it("lets a supervisor ask and records the question as a supervisor's", async () => {
    const { supervisor } = await crewOf(1);
    const { data, error } = await begin(supervisor.client);
    expect(error).toBeNull();
    const { rows } = await db.query(
      "select audience, user_id from public.lira_usage where id = $1",
      [data],
    );
    expect(rows[0]).toEqual({ audience: "supervisor", user_id: supervisor.userId });
  });

  it("refuses a worker who supervises nobody, a manager and another company", async () => {
    const { crew } = await crewOf(1);
    expect((await begin(crew[0]!.client)).error?.code).toBe("42501");
    expect((await begin(ops.client)).error?.code).toBe("42501");
    expect((await begin(owner.client)).error?.code).toBe("42501");
    const { supervisor } = await crewOf(1);
    expect((await begin(supervisor.client, other.orgId)).error?.code).toBe("42501");
  });

  it("refuses with Lira off for the company", async () => {
    const { supervisor } = await crewOf(1);
    await owner.client.rpc("set_company_lira", {
      p_organisation_id: owner.orgId,
      p_enabled: false,
    });
    try {
      expect((await begin(supervisor.client)).error?.code).toBe("MLLI1");
    } finally {
      await owner.client.rpc("set_company_lira", {
        p_organisation_id: owner.orgId,
        p_enabled: true,
      });
    }
  });

  it("stops a supervisor at 10 an hour and 30 a day, counting only their supervisor questions", async () => {
    const hour = await crewOf(1);
    // Manager-audience rows for the same person don't count towards the supervisor caps.
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience) select $1, $2, 'answered', 'manager' from generate_series(1, 15)",
      [owner.orgId, hour.supervisor.userId],
    );
    expect((await begin(hour.supervisor.client)).error).toBeNull();
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience) select $1, $2, 'answered', 'supervisor' from generate_series(1, 9)",
      [owner.orgId, hour.supervisor.userId],
    );
    expect((await begin(hour.supervisor.client)).error?.code).toBe("MLLI2");

    const day = await crewOf(1);
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience, created_at) select $1, $2, 'answered', 'supervisor', now() - interval '3 hours' from generate_series(1, 30)",
      [owner.orgId, day.supervisor.userId],
    );
    expect((await begin(day.supervisor.client)).error?.code).toBe("MLLI3");
  });

  it("stops a supervisor when the company has asked 300 today, across every audience", async () => {
    const { supervisor } = await crewOf(1);
    const { rows } = await db.query(
      "select count(*)::int as n from public.lira_usage where organisation_id = $1 and created_at > now() - interval '1 day'",
      [owner.orgId],
    );
    const fill = Math.max(300 - (rows[0].n as number), 0);
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience, created_at) select $1, $2, 'answered', 'manager', now() - interval '2 hours' from generate_series(1, $3::int)",
      [owner.orgId, owner.id, fill],
    );
    try {
      expect((await begin(supervisor.client)).error?.code).toBe("MLLI4");
    } finally {
      await db.query("delete from public.lira_usage where organisation_id = $1", [owner.orgId]);
    }
  });

  it("keeps supervisors to 150 of the company's 300 a day, counting supervisor questions only", async () => {
    const { supervisor } = await crewOf(1);
    // 149 supervisor questions (by another login, so no personal cap applies) and 100 office
    // questions: still under both caps.
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience, created_at) select $1, $2, 'answered', 'supervisor', now() - interval '2 hours' from generate_series(1, 149)",
      [owner.orgId, ops.id],
    );
    await db.query(
      "insert into public.lira_usage (organisation_id, user_id, status, audience, created_at) select $1, $2, 'answered', 'manager', now() - interval '2 hours' from generate_series(1, 100)",
      [owner.orgId, ops.id],
    );
    try {
      expect((await begin(supervisor.client)).error).toBeNull();
      // That was the 150th supervisor question: the next one is refused.
      const capped = await begin(supervisor.client);
      expect(capped.error?.code).toBe("MLLI4");
      expect(capped.error?.message).toBe(
        "Your company's supervisors have asked 150 questions today.",
      );
      // The office still has its own room under the 300.
      const office = await owner.client.rpc("lira_begin_question", {
        p_organisation_id: owner.orgId,
        p_model: "test/model",
        p_finish_hash: sha(randomUUID()),
      });
      expect(office.error).toBeNull();
    } finally {
      await db.query("delete from public.lira_usage where organisation_id = $1", [owner.orgId]);
    }
  });

  it("refuses anon", async () => {
    expect((await begin(anonClient())).error).not.toBeNull();
  });
});

describe("supervisor cards", () => {
  it("are issued and taken only with the secret key", async () => {
    const { supervisor } = await crewOf(1);
    const s = secret();
    expect(
      (await issueSupervisorCard(supervisor.userId, s, supervisor.client)).error,
    ).not.toBeNull();
    const issued = await issueSupervisorCard(supervisor.userId, s);
    expect(issued.error).toBeNull();
    const taken = await supervisor.client.rpc("lira_supervisor_card_take", {
      p_card_id: issued.data!,
      p_organisation_id: owner.orgId,
      p_user_id: supervisor.userId,
      p_token_sha256: sha(s),
      p_arm_sha256: sha(secret()),
    });
    expect(taken.error).not.toBeNull();
  });

  it("are issued only for a supervisor", async () => {
    const { crew } = await crewOf(1);
    expect((await issueSupervisorCard(crew[0]!.userId, secret())).error?.code).toBe("42501");
    expect((await issueSupervisorCard(ops.id, secret())).error?.code).toBe("42501");
  });

  it("are never taken as a manager's card, nor a manager's as a supervisor's (MLLC1)", async () => {
    const { supervisor } = await crewOf(1);
    const s = secret();
    const issued = await issueSupervisorCard(supervisor.userId, s);
    expect(issued.error).toBeNull();
    const asManager = await admin.rpc("lira_card_take", {
      p_card_id: issued.data!,
      p_organisation_id: owner.orgId,
      p_user_id: supervisor.userId,
      p_token_sha256: sha(s),
      p_arm_sha256: sha(secret()),
    });
    expect(asManager.error?.code).toBe("MLLC1");

    const m = secret();
    const managerCard = await admin.rpc("lira_card_issue", {
      p_organisation_id: owner.orgId,
      p_user_id: ops.id,
      p_capability: "clients.quick_add",
      p_input: { name: "Coastline" },
      p_input_sha256: sha(JSON.stringify({ name: "Coastline" })),
      p_token_sha256: sha(m),
    });
    expect(managerCard.error).toBeNull();
    const asSupervisor = await takeSupervisorCard(managerCard.data!, ops.id, m, secret());
    expect(asSupervisor.error?.code).toBe("MLLC1");

    // The supervisor's own card still takes once.
    expect(
      (await takeSupervisorCard(issued.data!, supervisor.userId, s, secret())).error,
    ).toBeNull();
    expect(
      (await takeSupervisorCard(issued.data!, supervisor.userId, s, secret())).error?.code,
    ).toBe("MLLC3");
  });
});

describe("record_crew_punch_on_site: inside the geofence only", () => {
  it("records the crew inside the fence as supervisor punches, on the lira channel when armed", async () => {
    const { supervisor, crew } = await crewOf(2);
    const ids = crew.map((w) => w.id);
    const s = secret();
    const arm = secret();
    const issued = await issueSupervisorCard(supervisor.userId, s);
    expect(issued.error).toBeNull();
    expect((await takeSupervisorCard(issued.data!, supervisor.userId, s, arm)).error).toBeNull();

    const { data, error } = await onSite(await withCard(supervisor.client, arm), { workers: ids });
    expect(error).toBeNull();
    expect(data).toMatchObject({ count: 2, duplicate: false });
    const { rows } = await db.query(
      "select id, source, kind from public.punches where worker_id = any($1)",
      [ids],
    );
    expect(rows).toHaveLength(2);
    for (const r of rows) expect(r).toMatchObject({ source: "supervisor", kind: "in" });
    const audit = await db.query(
      "select distinct channel from public.audit_log where entity = 'punches' and entity_id = any($1)",
      [rows.map((r) => r.id)],
    );
    expect(audit.rows.map((r) => r.channel)).toEqual(["lira"]);
  });

  it("without an armed card the channel is the worker app's own", async () => {
    const { supervisor, crew } = await crewOf(1);
    expect((await onSite(supervisor.client, { workers: [crew[0]!.id] })).error).toBeNull();
    const audit = await db.query(
      "select a.channel from public.audit_log a join public.punches p on p.id = a.entity_id where a.entity = 'punches' and p.worker_id = $1",
      [crew[0]!.id],
    );
    expect(audit.rows.map((r) => r.channel)).not.toContain("lira");
  });

  it("refuses outside, near, no point, a poor fix and a site with no geofence, writing nothing", async () => {
    const { supervisor, crew } = await crewOf(1);
    const ids = [crew[0]!.id];
    const outside = await onSite(supervisor.client, { workers: ids, point: OUTSIDE });
    expect(outside.error?.code).toBe("MLCR4");
    expect(outside.error?.message).toMatch(/^You are \d+ m outside the site\./);
    expect((await onSite(supervisor.client, { workers: ids, point: NEAR })).error?.code).toBe(
      "MLCR4",
    );
    expect((await onSite(supervisor.client, { workers: ids, point: null })).error?.code).toBe(
      "MLPU5",
    );
    expect((await onSite(supervisor.client, { workers: ids, accuracy: 101 })).error?.code).toBe(
      "MLPU5",
    );
    expect((await onSite(supervisor.client, { workers: ids, site: bareSite })).error?.code).toBe(
      "MLCR5",
    );
    expect((await onSite(supervisor.client, { workers: ids, site: otherSite })).error?.code).toBe(
      "MLPU7",
    );
    expect(await punchCount(ids)).toBe(0);
  });

  it("needs the supervisor's own location consent (MLPU6)", async () => {
    const { supervisor, crew } = await crewOf(1, ["selfie"]);
    const out = await onSite(supervisor.client, { workers: [crew[0]!.id] });
    expect(out.error?.code).toBe("MLPU6");
    expect(await punchCount([crew[0]!.id])).toBe(0);
  });

  it("refuses a supervisor not on shift at the site (MLCR2)", async () => {
    const supervisor = await addWorker();
    const member = await addWorker({ lineManager: supervisor.id });
    await assign(member.id);
    const out = await onSite(supervisor.client, { workers: [member.id] });
    expect(out.error?.code).toBe("MLCR2");
    expect(await punchCount([member.id])).toBe(0);
  });

  it("refuses anyone outside the crew, oneself, a non-supervisor and a manager (MLCR1)", async () => {
    const a = await crewOf(1);
    const b = await crewOf(1);
    const notMine = await onSite(a.supervisor.client, { workers: [b.crew[0]!.id] });
    expect(notMine.error?.code).toBe("MLCR1");
    const self = await onSite(a.supervisor.client, { workers: [a.supervisor.id] });
    expect(self.error?.code).toBe("MLCR1");
    const member = await onSite(a.crew[0]!.client, { workers: [b.crew[0]!.id] });
    expect(member.error?.code).toBe("MLCR1");
    const manager = await onSite(ops.client, { workers: [a.crew[0]!.id] });
    expect(manager.error?.code).toBe("MLCR1");
    const none = await onSite(a.supervisor.client, { workers: [] });
    expect(none.error?.code).toBe("MLCR1");
    expect(await punchCount([a.crew[0]!.id, b.crew[0]!.id, a.supervisor.id])).toBe(0);
  });
});

describe("crew_today and crew_day_clients", () => {
  it("lists the supervisor's own crew with their shift and client, and no one else", async () => {
    const a = await crewOf(2);
    const b = await crewOf(1);
    const { data, error } = await a.supervisor.client.rpc("crew_today", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    const today = data as {
      crew_size: number;
      location_consent: boolean;
      my_shift: { site_id: string; client_name: string; has_geofence: boolean } | null;
      crew: { worker_id: string; shift: { client_name: string } | null }[];
    };
    expect(today.crew_size).toBe(2);
    expect(today.location_consent).toBe(true);
    expect(today.my_shift).toMatchObject({
      site_id: site,
      client_name: "Coastline Logistics",
      has_geofence: true,
    });
    expect(today.crew.map((m) => m.worker_id).sort()).toEqual(a.crew.map((w) => w.id).sort());
    expect(today.crew.every((m) => m.shift?.client_name === "Coastline Logistics")).toBe(true);
    expect(JSON.stringify(data)).not.toContain(b.crew[0]!.id);
    // Slice 12.0 review: with Clients and billing off the client isn't named, and the shift stays.
    const setBilling = async (on: boolean) => {
      await db.query("begin");
      await db.query("set local session_replication_role = replica");
      await db.query("update public.organisations set billing_enabled = $2 where id = $1", [
        owner.orgId,
        on,
      ]);
      await db.query("commit");
    };
    await setBilling(false);
    const off = await a.supervisor.client.rpc("crew_today", { p_organisation_id: owner.orgId });
    await setBilling(true);
    expect(off.error).toBeNull();
    expect((off.data as typeof today).my_shift).toMatchObject({ site_id: site, client_name: null });
    expect(JSON.stringify(off.data)).not.toContain("Coastline Logistics");
    // No location and no pay in the answer.
    expect(JSON.stringify(data)).not.toMatch(
      /latitude|longitude|"lat"|"lng"|"centre"|kobo|bank|account/i,
    );
  });

  it("refuses a worker who supervises nobody, a manager, another company and anon", async () => {
    const { supervisor, crew } = await crewOf(1);
    for (const client of [crew[0]!.client, ops.client, owner.client]) {
      const out = await client.rpc("crew_today", { p_organisation_id: owner.orgId });
      expect(out.error?.code).toBe("MLCR1");
      const days = await client.rpc("crew_day_clients", { p_organisation_id: owner.orgId });
      expect(days.error?.code).toBe("MLCR1");
    }
    const foreign = await supervisor.client.rpc("crew_today", { p_organisation_id: other.orgId });
    expect(foreign.error?.code).toBe("MLCR1");
    expect(
      (await anonClient().rpc("crew_today", { p_organisation_id: owner.orgId })).error,
    ).not.toBeNull();
  });

  it("names each crew day's client for the supervisor only", async () => {
    const { supervisor } = await crewOf(1);
    const { data, error } = await supervisor.client.rpc("crew_day_clients", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    for (const row of data ?? []) expect(row.client_name).toBe("Coastline Logistics");
  });
});

// ---------------------------------------------------------------------------
// Slice L2.21 S.2 (money review L2 and M2): what Lira's approve-days, reject-day and leave cards
// do in the database when confirmed. The card path (src/server/lira/supervisor/cards.ts) runs
// the screen's own functions as the supervisor with the card's arm token; this runs the same
// calls the same way.
// ---------------------------------------------------------------------------

let dayBack = 2;

/**
 * A finished 07:00 to 19:00 shift at the fenced site, clocked in and out inside it, `back` days
 * ago (or the next free day), as the database owner with triggers off for the transaction only.
 */
async function workedDay(workerId: string, back?: number): Promise<string> {
  if (back === undefined) dayBack += 1;
  const DAY = addDays(lagosToday(), -(back ?? dayBack));
  const [contract, postId, shift, assignment] = [
    randomUUID(),
    randomUUID(),
    randomUUID(),
    randomUUID(),
  ];
  const startsAt = new Date(`${DAY}T07:00:00+01:00`);
  const endsAt = new Date(`${DAY}T19:00:00+01:00`);
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(
      `insert into public.contracts (id, organisation_id, client_id, reference, name, type, start_date, vat_applies, status)
       values ($1, $2, $3, $4, 'Guarding', 'manned_post', '2025-01-01', false, 'active')`,
      [contract, owner.orgId, randomUUID(), `LA-${contract.slice(0, 8)}`],
    );
    await db.query(
      `insert into public.posts (id, organisation_id, contract_id, site_id, name, role, band, unit, opened_on)
       values ($1, $2, $3, $4, $5, 'Guard', 'Day', 'shift', $6)`,
      [postId, owner.orgId, contract, site, `Gate ${postId.slice(0, 6)} · Day`, DAY],
    );
    await db.query(
      `insert into public.shifts (id, organisation_id, post_id, contract_id, site_id, shift_date, starts_at, ends_at, required_count)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 1)`,
      [shift, owner.orgId, postId, contract, site, DAY, startsAt, endsAt],
    );
    await db.query(
      `insert into public.shift_assignments (id, organisation_id, shift_id, site_id, shift_date, worker_id, starts_at, ends_at, status)
       values ($1, $2, $3, $4, $5, $6, $7, $8, 'assigned')`,
      [assignment, owner.orgId, shift, site, DAY, workerId, startsAt, endsAt],
    );
    for (const [kind, when] of [
      ["in", startsAt],
      ["out", endsAt],
    ] as const) {
      await db.query(
        `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user, client_event_id,
           shift_assignment_id, site_id, device_time, received_at, recorded_at, time_source,
           clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
         values ($1, $2, $3, $4, 'self', $5, $6, $7, $8, $9, $9, $9, 'elapsed', 0, 'inside', '{}',
           md5(gen_random_uuid()::text), $9)`,
        [
          randomUUID(),
          owner.orgId,
          workerId,
          kind,
          randomUUID(),
          randomUUID(),
          assignment,
          site,
          when,
        ],
      );
    }
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
  const refreshed = await owner.client.rpc("refresh_timesheet_lines", {
    p_organisation_id: owner.orgId,
    p_from: DAY,
    p_to: DAY,
    p_worker_ids: [workerId],
  });
  expect(refreshed.error).toBeNull();
  const { rows } = await db.query<{ id: string }>(
    "select id from public.timesheet_lines where shift_assignment_id = $1",
    [assignment],
  );
  expect(rows).toHaveLength(1);
  return rows[0]!.id;
}

/** Issues and takes a supervisor card for `capability`; returns the armed client. */
async function armedCard(supervisor: Worker, capability: string, input: Record<string, unknown>) {
  const s = secret();
  const arm = secret();
  const issued = await admin.rpc("lira_supervisor_card_issue", {
    p_organisation_id: owner.orgId,
    p_user_id: supervisor.userId,
    p_capability: capability,
    p_input: input as Json,
    p_input_sha256: sha(JSON.stringify(input)),
    p_token_sha256: sha(s),
  });
  expect(issued.error).toBeNull();
  expect((await takeSupervisorCard(issued.data!, supervisor.userId, s, arm)).error).toBeNull();
  return withCard(supervisor.client, arm);
}

async function workUnits(lineId: string): Promise<number> {
  const { rows } = await db.query(
    "select count(*)::int as n from public.work_units where timesheet_line_id = $1 and status <> 'cancelled'",
    [lineId],
  );
  return rows[0].n as number;
}

async function lineChannels(lineId: string): Promise<string[]> {
  const { rows } = await db.query(
    "select distinct channel from public.audit_log where entity = 'timesheet_lines' and entity_id = $1",
    [lineId],
  );
  return rows.map((r) => r.channel as string);
}

describe("Lira's crew cards, confirmed (S.2)", () => {
  it("approves each day with one Work Unit on the lira channel; a rejected day has none; never the supervisor's own", async () => {
    const { supervisor, crew } = await crewOf(2);
    const [a1, a2, b1, own] = [
      await workedDay(crew[0]!.id),
      await workedDay(crew[0]!.id),
      await workedDay(crew[1]!.id),
      await workedDay(supervisor.id),
    ];

    const approving = await armedCard(supervisor, "crew_team.approve_days", { worker: "LS" });
    for (const lineId of [a1, a2]) {
      const out = await approving.rpc("approve_timesheet_line", {
        p_organisation_id: owner.orgId,
        p_line_id: lineId,
      });
      expect(out.error).toBeNull();
      expect(await workUnits(lineId)).toBe(1);
      expect(await lineChannels(lineId)).toContain("lira");
    }
    // The supervisor's own day is never theirs to decide, card or not (MLTA1).
    const ownDay = await approving.rpc("approve_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: own,
    });
    expect(ownDay.error?.code).toBe("MLTA1");
    expect(await workUnits(own)).toBe(0);

    const rejecting = await armedCard(supervisor, "crew_team.reject_day", { worker: "LS" });
    const rejected = await rejecting.rpc("reject_timesheet_line", {
      p_organisation_id: owner.orgId,
      p_line_id: b1,
      p_reason: "Left the yard at 15:00 without telling me",
    });
    expect(rejected.error).toBeNull();
    expect(await workUnits(b1)).toBe(0);
    expect(await lineChannels(b1)).toContain("lira");
    const { rows } = await db.query(
      "select id, status from public.timesheet_lines where id = any($1) order by id",
      [[a1, a2, b1, own]],
    );
    expect(Object.fromEntries(rows.map((r) => [r.id, r.status]))).toEqual({
      [a1]: "approved",
      [a2]: "approved",
      [b1]: "rejected",
      [own]: "pending",
    });
  });

  it("says which crew days are in a posted pay period (money review M2)", async () => {
    const { supervisor, crew } = await crewOf(1);
    const back = 30;
    const postedDay = addDays(lagosToday(), -back);
    const posted = await workedDay(crew[0]!.id, back);
    const open = await workedDay(crew[0]!.id);
    // An approved regular run for that one day, seeded inside a transaction that is rolled back:
    // the run guard (enabled always) is off only there, and the read runs as the supervisor.
    await db.query("begin");
    try {
      await db.query("alter table public.payroll_runs disable trigger payroll_runs_guard");
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.payroll_runs (organisation_id, kind, status, period_start, period_end, pay_date,
           rule_set_id, prepared_by, submitted_at, submitted_by, approved_at, approved_by)
         values ($1, 'regular', 'approved', $2, $2, $2, $3, $4, now(), $4, now(), $5)`,
        [owner.orgId, postedDay, randomUUID(), owner.id, ops.id],
      );
      await db.query("set local session_replication_role = origin");
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(db, {
          sub: supervisor.userId,
          role: "authenticated",
          amr: [{ method: "otp" }],
        }),
      ]);
      const { rows } = await db.query<{
        line_id: string;
        client_name: string | null;
        posted: boolean;
      }>("select line_id::text, client_name, posted from public.crew_day_clients($1)", [
        owner.orgId,
      ]);
      const byLine = new Map(rows.map((r) => [r.line_id, r]));
      expect(byLine.get(posted)).toMatchObject({
        posted: true,
        client_name: "Coastline Logistics",
      });
      expect(byLine.get(open)).toMatchObject({ posted: false, client_name: "Coastline Logistics" });
    } finally {
      await db.query("rollback");
    }
    // Outside that transaction nothing is posted.
    const { data, error } = await supervisor.client.rpc("crew_day_clients", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    expect((data ?? []).find((r) => r.line_id === posted)?.posted).toBe(false);
  });

  it("approves leave at step 1 for HR to decide, with the certificate not seen", async () => {
    const preset = await owner.client.rpc("apply_leave_preset", {
      p_organisation_id: owner.orgId,
      p_preset: "B",
    });
    // Another test may have set the preset already; either way the types exist.
    if (preset.error) expect(preset.error.code).not.toBe("42501");
    const types = await admin
      .from("leave_types")
      .select("id, code, needs_certificate")
      .eq("organisation_id", owner.orgId)
      .eq("status", "active");
    const sick = types.data!.find((t) => t.code === "sick")!;
    expect(sick.needs_certificate).toBe(true);

    const { supervisor, crew } = await crewOf(1);
    // The database refuses leave that starts in the past, runs across the new year or belongs to a
    // year not yet started (MLLQ8), so a fixed "next week" date fails in late December. Ask for one
    // working day: the first weekday from today, which stays inside this year.
    const d = new Date(`${lagosToday()}T00:00:00Z`);
    while (d.getUTCDay() === 0 || d.getUTCDay() === 6) d.setUTCDate(d.getUTCDate() + 1);
    const start = d.toISOString().slice(0, 10);
    const asked = await crew[0]!.client.rpc("request_leave", {
      p_organisation_id: owner.orgId,
      p_leave_type_id: sick.id,
      p_start_date: start,
      p_end_date: start,
    });
    expect(asked.error).toBeNull();
    const requestId = String((asked.data as { id: string }).id);

    // Lira's card sends certificateSeen "" (src/server/lira/supervisor/cards.ts): never ticked.
    const deciding = await armedCard(supervisor, "crew_team.decide_leave", { worker: "LS" });
    const decided = await deciding.rpc("decide_leave_line_manager", {
      p_organisation_id: owner.orgId,
      p_request_id: requestId,
      p_decision: "approved",
      p_certificate_seen: false,
    });
    expect(decided.error).toBeNull();
    const { rows } = await db.query(
      "select status, certificate_seen from public.leave_requests where id = $1",
      [requestId],
    );
    expect(rows[0]).toEqual({ status: "pending_hr", certificate_seen: false });
  });
});
