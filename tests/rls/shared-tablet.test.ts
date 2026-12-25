/**
 * Slice 3.4: the shared clock-in tablet against the real database.
 * - Off until a company switches it on; a code works once; the tablet's secret is never readable.
 * - A punch needs the worker's PIN (counted and locked as on the phone), is made by the worker app's own
 *   function with no session opened, works only at the tablet's site, and is marked as from a tablet.
 * - Switched off, or a signed-in person calling the server's functions: refused.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { sealForServer } from "@/lib/tablet/envelope";
import { CONSENT_NOTICES } from "@/lib/messages/consent";
import { hashPin } from "@/server/identity/pin";
import { databaseSignInStore } from "@/server/identity/worker-sign-in";
import { codeHash, devicePublicKey, newCode, secretHash } from "@/server/tablet/keys";
import { runTabletPunch, type TabletDevice } from "@/server/tablet/punch";
import type { Database, Json } from "@/types/db";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

process.env.PII_ENCRYPTION_KEY ??= Buffer.alloc(32, 7).toString("base64");
// The photo upload and the ban check make their own server client, as in production.
const local = loadLocalEnv();
process.env.NEXT_PUBLIC_SUPABASE_URL = local.apiUrl;
process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = local.publishableKey;
process.env.SUPABASE_SECRET_KEY = local.secretKey;

type Role = Database["public"]["Enums"]["membership_role"];

const PIN = "482913";
const CENTRE = "SRID=4326;POINT(3.3611 6.4474)";
const EVERY_DAY = [1, 2, 3, 4, 5, 6, 7];
/** A real JPEG of one pixel. */
const JPEG = Buffer.from(
  "/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAAMCAgICAgMCAgIDAwMDBAYEBAQEBAgGBgUGCQgKCgkICQkKDA8MCgsOCwkJDRENDg8QEBEQCgwSExIQEw8QEBD/wAALCAABAAEBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAACf/EABQQAQAAAAAAAAAAAAAAAAAAAAD/2gAIAQEAAD8AKp//2Q==",
  "base64",
);

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let ops: TestUser;
let hr: TestUser;
let finance: TestUser;
let siteId: string;
let otherSiteId: string;
let companyCode: string;
const worker = {} as Record<"a" | "b" | "c" | "d", { id: string; staffId: string; userId: string }>;
let counter = 0;
const today = lagosToday();

async function addMember(orgId: string, user: TestUser, role: Role) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

/** An invited worker who set their PIN, mapped to a site. */
async function addWorker(site: string, name: string) {
  counter += 1;
  const [first, last] = name.split(" ");
  const staffId = `TB-${String(counter).padStart(4, "0")}`;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: staffId,
      first_name: first!,
      last_name: last!,
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const map = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: data!.id,
    site_id: site,
    effective_from: "2025-01-06",
  });
  expect(map.error).toBeNull();
  const invite = await hr.client.rpc("create_worker_invites", {
    p_organisation_id: owner.orgId,
    p_worker_ids: [data!.id],
    p_sent_via: "print",
  });
  expect(invite.error).toBeNull();
  const login = await admin.auth.admin.createUser({
    email: `w-${data!.id}@workers.metalira.invalid`,
    email_confirm: true,
    app_metadata: { login: "worker" },
  });
  expect(login.error).toBeNull();
  const accepted = await admin.rpc("accept_worker_invite", {
    p_token: invite.data![0]!.token,
    p_auth_user_id: login.data.user!.id,
    p_pin_hash: await hashPin(PIN),
  });
  expect(accepted.error).toBeNull();
  return { id: data!.id, staffId, userId: login.data.user!.id };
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

const sessionsOf = async (userId: string) =>
  Number(
    (await db.query("select count(*) from auth.sessions where user_id = $1", [userId])).rows[0]
      .count,
  );

const punchesOf = async (workerId: string) =>
  (
    await db.query(
      `select p.kind, p.source, p.site_id, p.selfie_path, t.device_id
       from public.punches p left join public.tablet_punches t on t.punch_id = p.id
       where p.worker_id = $1 order by p.recorded_at`,
      [workerId],
    )
  ).rows;

/** Adds a tablet as `ops` and uses its code, as the register route does. */
async function register(site: string): Promise<TabletDevice & { secret: string }> {
  const code = newCode();
  const added = await ops.client.rpc("add_tablet", {
    p_organisation_id: owner.orgId,
    p_site_id: site,
    p_name: "Gate tablet",
    p_code_hash: codeHash(code),
  });
  expect(added.error).toBeNull();
  const secret = randomUUID() + randomUUID();
  const claim = await admin
    .rpc("claim_tablet", {
      p_code_hash: codeHash(code),
      p_secret_hash: secretHash(secret),
      p_ip_key: createHash("sha256").update(randomUUID()).digest("hex"),
    })
    .single();
  expect(claim.data?.outcome).toBe("ok");
  const again = await admin
    .rpc("claim_tablet", {
      p_code_hash: codeHash(code),
      p_secret_hash: secretHash("another"),
      p_ip_key: createHash("sha256").update(randomUUID()).digest("hex"),
    })
    .single();
  expect(again.data?.outcome).toBe("invalid");
  return {
    deviceId: added.data!,
    secretHash: secretHash(secret),
    secret,
    organisationId: owner.orgId,
    companyCode,
  };
}

async function send(
  device: TabletDevice,
  who: { staffId: string },
  opts: { pin?: string; kind?: "clock_in" | "clock_out"; id?: string; photo?: boolean } = {},
) {
  const id = opts.id ?? randomUUID();
  const kind = opts.kind ?? "clock_in";
  const at = Date.now();
  const envelope = await sealForServer(devicePublicKey(device.deviceId), device.deviceId, {
    s: who.staffId,
    p: opts.pin ?? PIN,
    i: id,
    k: kind,
    t: at,
  });
  const fields = {
    client_event_id: id,
    kind,
    device_time: String(at),
    sent_device_time: String(at),
    elapsed_ms: "0",
    latitude: "6.4474",
    longitude: "3.3611",
    accuracy_m: "10",
    location_notice: CONSENT_NOTICES.location.version,
    selfie_notice: CONSENT_NOTICES.selfie.version,
    envelope: JSON.stringify(envelope),
  };
  const photo =
    opts.photo === false || kind === "clock_out" ? null : new Blob([JPEG], { type: "image/jpeg" });
  return {
    id,
    fields,
    photo,
    answer: await runTabletPunch(
      admin,
      device,
      fields,
      photo,
      databaseSignInStore(admin, "tablet"),
    ),
  };
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("tablet-owner", "Tablet Company");
  other = await createTenantUser("tablet-other", "Other Tablet Company");
  [ops, hr, finance] = await Promise.all([
    createTestUser("tablet-ops"),
    createTestUser("tablet-hr"),
    createTestUser("tablet-finance"),
  ]);
  await addMember(owner.orgId, ops, "ops_manager");
  await addMember(owner.orgId, hr, "hr");
  await addMember(owner.orgId, finance, "finance");
  siteId = (await liveSite(owner.client, owner.orgId, "Factory Gate")).siteId;
  otherSiteId = (await liveSite(owner.client, owner.orgId, "Depot")).siteId;
  companyCode = (
    await db.query("select company_code from public.organisations where id = $1", [owner.orgId])
  ).rows[0].company_code;
  worker.a = await addWorker(siteId, "Amina Yusuf");
  worker.b = await addWorker(siteId, "Bola Ade");
  worker.c = await addWorker(otherSiteId, "Chidi Obi");
  worker.d = await addWorker(siteId, "Dayo Sani");
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("shared clock-in tablet", () => {
  let tablet: TabletDevice & { secret: string };
  const switchOn = (by: Client, on = true) =>
    by.rpc("set_tablet_clock_in", { p_organisation_id: owner.orgId, p_enabled: on });

  it("is off until the company switches it on", async () => {
    const add = await ops.client.rpc("add_tablet", {
      p_organisation_id: owner.orgId,
      p_site_id: siteId,
      p_name: "Gate",
      p_code_hash: codeHash(newCode()),
    });
    expect(add.error?.code).toBe("MLKI2");
    for (const by of [ops, hr, finance, other]) {
      expect((await switchOn(by.client)).error?.code).toBe("42501");
    }
    expect((await switchOn(owner.client)).error).toBeNull();
    tablet = await register(siteId);
  });

  it("is only the server's to use", async () => {
    for (const by of [owner.client, ops.client]) {
      const context = await by.rpc("tablet_context", {
        p_device_id: tablet.deviceId,
        p_secret_hash: tablet.secretHash,
      });
      expect(context.error?.code).toBe("42501");
      const punch = await by.rpc("record_tablet_punch", {
        p_device_id: tablet.deviceId,
        p_secret_hash: tablet.secretHash,
        p_worker_id: worker.a.id,
        p_auth_user_id: worker.a.userId,
        p_location_notice: "1.1",
        p_selfie_notice: "1.1",
        p_client_event_id: randomUUID(),
        p_kind: "in",
        p_device_time: new Date().toISOString(),
        p_sent_device_time: new Date().toISOString(),
        p_elapsed_ms: 0,
      });
      expect(punch.error?.code).toBe("42501");
    }
    const wrongSecret = await admin.rpc("tablet_context", {
      p_device_id: tablet.deviceId,
      p_secret_hash: secretHash("nope"),
    });
    expect(wrongSecret.data).toEqual([]);
  });

  it("clocks a worker in and out as their own phone would, marked, with no session left", async () => {
    const before = await sessionsOf(worker.a.userId);
    const clockIn = await send(tablet, worker.a);
    expect(clockIn.answer.result).toBe("recorded");
    const clockOut = await send(tablet, worker.a, { kind: "clock_out" });
    expect(clockOut.answer.result).toBe("recorded");
    const rows = await punchesOf(worker.a.id);
    expect(rows.map((r) => [r.kind, r.source, r.site_id, r.device_id])).toEqual([
      ["in", "self", siteId, tablet.deviceId],
      ["out", "self", siteId, tablet.deviceId],
    ]);
    expect(rows[0].selfie_path).toMatch(new RegExp(`^${owner.orgId}/`));
    expect(await sessionsOf(worker.a.userId)).toBe(before);
    const readings = await db.query(
      "select kind from public.worker_consents where worker_id = $1 order by 1",
      [worker.a.id],
    );
    expect(readings.rows.map((r) => r.kind)).toEqual(["location", "selfie"]);
  });

  it("takes a resend once, without the PIN again", async () => {
    const first = await send(tablet, worker.b);
    const again = await runTabletPunch(
      admin,
      tablet,
      { ...first.fields, envelope: JSON.stringify({ e: "x", n: "x", c: "x" }) },
      first.photo,
      databaseSignInStore(admin, "tablet"),
    );
    expect(again).toEqual(first.answer);
    expect(await punchesOf(worker.b.id)).toHaveLength(1);
  });

  it("refuses a changed or unsealed punch", async () => {
    const good = await send(tablet, worker.d, { pin: "000001" });
    const moved = await runTabletPunch(
      admin,
      tablet,
      { ...good.fields, client_event_id: randomUUID() },
      null,
      databaseSignInStore(admin, "tablet"),
    );
    expect(moved).toEqual({ result: "refused", reason: "refused" });
  });

  it("works only at its own site", async () => {
    const elsewhere = await send(tablet, worker.c);
    expect(elsewhere.answer).toEqual({ result: "refused", reason: "not_here" });
    expect(await punchesOf(worker.c.id)).toHaveLength(0);
  });

  it("locks a person after 5 wrong PINs, and keeps what was refused for managers", async () => {
    for (let i = 0; i < 4; i += 1) {
      const wrong = await send(tablet, worker.d, { pin: "000002" });
      expect(wrong.answer).toEqual({ result: "refused", reason: "wrong_pin" });
    }
    const locked = await send(tablet, worker.d);
    expect(locked.answer).toEqual({ result: "refused", reason: "locked" });
    expect(await punchesOf(worker.d.id)).toHaveLength(0);
    const seen = await ops.client
      .from("tablet_refusals")
      .select("reason, worker_id")
      .eq("organisation_id", owner.orgId)
      .eq("worker_id", worker.d.id);
    expect(seen.data?.length).toBeGreaterThanOrEqual(4);
    const notTheirs = await other.client.from("tablet_refusals").select("id");
    expect(notTheirs.data).toEqual([]);
    const money = await finance.client
      .from("tablet_refusals")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(money.data).toEqual([]);
  });

  it("never holds a person for wrong PINs at a tablet, however many locks pass", async () => {
    const cred = async () =>
      (
        await db.query(
          "select failed_attempts, locked_until, held_at from public.worker_credentials where worker_id = $1",
          [worker.d.id],
        )
      ).rows[0];
    const audited = async (action: string) =>
      Number(
        (
          await db.query(
            "select count(*) from public.audit_log where action = $1 and entity_id = $2",
            [action, worker.d.id],
          )
        ).rows[0].count,
      );
    /** The 15 minutes pass, and the windows that cap a tablet and a company start again. */
    const later = async () => {
      await db.query(
        "update public.worker_credentials set locked_until = now() - interval '1 second' where worker_id = $1 and locked_until is not null",
        [worker.d.id],
      );
      await db.query("delete from private.auth_throttle");
    };
    for (let round = 0; round < 5; round += 1) {
      await later();
      // A queue drained after the lock: 8 guesses, 5 of them checked, the rest refused unchecked.
      const reasons: string[] = [];
      for (let i = 0; i < 8; i += 1) {
        const { answer } = await send(tablet, worker.d, { pin: "000003", photo: false });
        reasons.push(answer.result === "refused" ? answer.reason : answer.result);
      }
      expect(reasons).toEqual([...Array(5).fill("wrong_pin"), ...Array(3).fill("locked")]);
      expect((await cred()).held_at).toBeNull();
    }
    expect(await audited("worker_auth.locked")).toBe(0);
    expect(await audited("worker_auth.held")).toBe(0);
    expect(await audited("worker_auth.tablet_locked")).toBeGreaterThanOrEqual(5);

    const phone = databaseSignInStore(admin);
    const key = createHash("sha256").update("phone").digest("hex");
    const wrongOnPhone = async () => {
      await phone.begin(companyCode, worker.d.staffId, key);
      return phone.finish(worker.d.id, false, key);
    };
    const wrongOnTablet = () => send(tablet, worker.d, { pin: "000003", photo: false });

    // Four on the phone and the fifth at the tablet: the tablet's try set the lock, so it isn't counted.
    await later();
    for (let i = 0; i < 4; i += 1) await wrongOnPhone();
    await wrongOnTablet();
    expect(await audited("worker_auth.locked")).toBe(0);

    // Four at the tablet and the fifth on the phone: the phone's lock counts, as on the phone alone.
    await later();
    for (let i = 0; i < 4; i += 1) await wrongOnTablet();
    await wrongOnPhone();
    expect(await audited("worker_auth.locked")).toBe(1);
    expect((await cred()).held_at).toBeNull();
    await later();
  });

  it("keeps a refusal's own time, and nobody writes a tablet lock by hand", async () => {
    const at = Date.now() - 3 * 60 * 60_000;
    const id = randomUUID();
    const logged = await admin.rpc("tablet_log_refusal", {
      p_device_id: tablet.deviceId,
      p_secret_hash: tablet.secretHash,
      p_client_event_id: id,
      p_staff_id: worker.a.staffId,
      p_reason: "refused",
      p_device_time: new Date(at).toISOString(),
      p_sent_device_time: new Date().toISOString(),
      p_elapsed_ms: 3 * 60 * 60_000,
    });
    expect(logged.error).toBeNull();
    const { rows } = await db.query(
      "select happened_at, created_at from public.tablet_refusals where client_event_id = $1",
      [id],
    );
    expect(rows[0].created_at.getTime() - rows[0].happened_at.getTime()).toBeGreaterThan(
      2.9 * 60 * 60_000,
    );
    const forged = await owner.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "worker_auth.tablet_locked",
      p_entity: "workers",
      p_entity_id: worker.a.id,
    });
    expect(forged.error?.code).toBe("42501");
  });

  it("says when a tablet's list of refusals is full", async () => {
    await db.query(
      `insert into public.tablet_refusals (organisation_id, device_id, client_event_id, reason)
       select $1, $2, gen_random_uuid(), 'refused' from generate_series(1, 199 - (
         select count(*)::int from public.tablet_refusals where device_id = $2::uuid))`,
      [owner.orgId, tablet.deviceId],
    );
    for (let i = 0; i < 2; i += 1) {
      await admin.rpc("tablet_log_refusal", {
        p_device_id: tablet.deviceId,
        p_secret_hash: tablet.secretHash,
        p_client_event_id: randomUUID(),
        p_staff_id: worker.a.staffId,
        p_reason: "wrong_pin",
      });
    }
    const { rows } = await db.query(
      "select count(*)::int as all, count(*) filter (where reason = 'limit_reached')::int as full from public.tablet_refusals where device_id = $1",
      [tablet.deviceId],
    );
    expect(rows[0]).toEqual({ all: 200, full: 1 });
  });

  it("stops at once when switched off, and nothing was lost from the record", async () => {
    const off = await ops.client.rpc("switch_off_tablet", {
      p_organisation_id: owner.orgId,
      p_device_id: tablet.deviceId,
    });
    expect(off.data).toBe(true);
    const context = await admin
      .rpc("tablet_context", { p_device_id: tablet.deviceId, p_secret_hash: tablet.secretHash })
      .single();
    expect(context.data?.state).toBe("off");
    const after = await send(tablet, worker.b, { kind: "clock_out" });
    expect(after.answer).toEqual({ result: "off" });
    expect(await punchesOf(worker.b.id)).toHaveLength(1);
    const deleted = await db
      .query("delete from public.tablet_devices where id = $1", [tablet.deviceId])
      .then(() => "deleted")
      .catch((e: { code?: string }) => e.code);
    expect(deleted).toBe("42501");
  });
});
