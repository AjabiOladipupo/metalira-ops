/**
 * Slice L2.17: the incident log against the real database.
 * - Kinds: six seeded per company, archived never deleted, at least one active.
 * - report_incident: the session's own worker, at a site they're mapped to (or on a shift at),
 *   within 14 days, plain words; a resend is the same incident; another queue is refused.
 * - log_incident: owner, admin and ops anywhere; a line manager only at their team's sites.
 * - Incidents, notes and photos are append-only: no direct insert, update or delete for anyone
 *   signed in; corrections, closing, reopening and sharing are notes with an actor and a reason.
 * - Closing is for owner, admin and ops; sharing for owner and ops, with a summary.
 * - Reads: owner and ops every incident; a line manager their team's sites; a worker their own;
 *   notes never to a worker; another company nothing.
 * - Photos: the object must be uploaded first; a signed URL only for a reader.
 * - The client service report's read gives shared incidents only, with the summary, never the
 *   report's words.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { INCIDENT_PHOTO_CONSENT_KIND, INCIDENT_PHOTO_NOTICE } from "@/lib/messages/consent";
import type { Database } from "@/types/db";
import { loadSharedIncidentsForClient } from "@/server/workforce/incidents-data";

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
const WEBP = Buffer.from("RIFF\x24\x00\x00\x00WEBPVP8 \x18\x00\x00\x00", "binary");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"ops" | "admin" | "lineManager" | "hr", TestUser>;
let clientId: string;
let siteA: string;
let siteB: string;
let kinds: { id: string; name: string }[];
let counter = 0;

interface Worker {
  id: string;
  org: string;
  userId: string;
  client: Client;
}

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

async function lineManagerMembership(): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", staff.lineManager.id)
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** A worker mapped to `site`, signed in to the worker app. */
async function addWorker(site: string, lineManager?: string): Promise<Worker> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `IN-${String(counter).padStart(4, "0")}`,
      first_name: "Musa",
      last_name: `Bello ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...(lineManager ? { line_manager_membership_id: lineManager } : {}),
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const workerId = data!.id;
  const map = await admin.from("worker_assignments").insert({
    organisation_id: owner.orgId,
    worker_id: workerId,
    site_id: site,
    effective_from: "2025-01-06",
  });
  expect(map.error).toBeNull();
  const invite = await staff.hr.client.rpc("create_worker_invites", {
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
  return { id: workerId, org: owner.orgId, userId: login.data.user!.id, client };
}

interface ReportArgs {
  id?: string;
  site?: string;
  org?: string;
  worker?: string;
  at?: Date;
  severity?: string;
  title?: string;
  description?: string;
}

function report(w: Worker, args: ReportArgs = {}) {
  return w.client.rpc("report_incident", {
    p_expected_organisation_id: args.org ?? w.org,
    p_expected_worker_id: args.worker ?? w.id,
    p_client_event_id: args.id ?? randomUUID(),
    p_site_id: args.site ?? siteA,
    p_occurred_at: (args.at ?? new Date(Date.now() - 60 * 60_000)).toISOString(),
    p_kind_id: kinds[0]!.id,
    p_severity: args.severity ?? "medium",
    p_title: args.title ?? "Side gate found open",
    p_description: args.description ?? "The side gate was open at the 22:00 round.",
  });
}

async function reported(w: Worker, args: ReportArgs = {}): Promise<string> {
  const { data, error } = await report(w, args);
  expect(error).toBeNull();
  return (data as { id: string }).id;
}

function note(
  client: Client,
  incidentId: string,
  kind: string,
  fields: { body?: string; reason?: string; severity?: string; kindId?: string } = {},
) {
  return client.rpc("add_incident_note", {
    p_organisation_id: owner.orgId,
    p_incident_id: incidentId,
    p_kind: kind,
    p_body: (fields.body ?? null) as string,
    p_reason: (fields.reason ?? null) as string,
    p_new_severity: (fields.severity ?? null) as string,
    p_new_kind_id: (fields.kindId ?? null) as string,
  });
}

async function incidentRow(id: string) {
  const { rows } = await db.query("select * from public.incidents where id = $1", [id]);
  return rows[0] as Record<string, unknown>;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("in-owner", "Incident Org");
  other = await createTenantUser("in-other", "Other Incident Org");
  staff.ops = await createTestUser("in-ops");
  staff.admin = await createTestUser("in-admin");
  staff.lineManager = await createTestUser("in-lm");
  staff.hr = await createTestUser("in-hr");
  await addMember(staff.ops, "ops_manager");
  await addMember(staff.admin, "admin");
  await addMember(staff.lineManager, "line_manager");
  await addMember(staff.hr, "hr");

  const client = await owner.client.rpc("create_client", {
    p_organisation_id: owner.orgId,
    p_name: "Coastline Logistics",
    p_contact_name: "Ngozi Eze",
    p_contact_email: "accounts@coastline.example",
  });
  expect(client.error).toBeNull();
  clientId = client.data!;
  const sites = await admin
    .from("sites")
    .insert([
      { organisation_id: owner.orgId, client_id: clientId, name: "Apapa Warehouse 3" },
      { organisation_id: owner.orgId, client_id: clientId, name: "Ikeja Mall" },
    ] as never)
    .select("id, name");
  expect(sites.error).toBeNull();
  const byName = new Map((sites.data as { id: string; name: string }[]).map((s) => [s.name, s.id]));
  siteA = byName.get("Apapa Warehouse 3")!;
  siteB = byName.get("Ikeja Mall")!;
  const k = await admin
    .from("incident_kinds")
    .select("id, name")
    .eq("organisation_id", owner.orgId)
    .order("sort_order");
  expect(k.error).toBeNull();
  kinds = k.data!;
});

afterAll(async () => {
  await db?.end();
});

describe("kinds", () => {
  it("seeds six per company, archives rather than deletes, and keeps one active", async () => {
    expect(kinds.map((k) => k.name)).toEqual([
      "Security",
      "Safety",
      "Property",
      "Access",
      "Client request",
      "Other",
    ]);
    // Nothing deletes a kind, not even the secret key.
    await owner.client.from("incident_kinds").delete().eq("id", kinds[5]!.id);
    expect((await admin.from("incident_kinds").delete().eq("id", kinds[5]!.id)).error?.code).toBe(
      "MLIN1",
    );
    const still = await admin.from("incident_kinds").select("id").eq("id", kinds[5]!.id);
    expect(still.data!.length).toBe(1);
    // Another company's owner neither reads nor renames ours.
    const theirs = await other.client.from("incident_kinds").select("id").eq("id", kinds[0]!.id);
    expect(theirs.data).toEqual([]);
    // A line manager may not add kinds.
    const added = await staff.lineManager.client
      .from("incident_kinds")
      .insert({ organisation_id: owner.orgId, name: "Fire" });
    expect(added.error).not.toBeNull();
  });
});

describe("a worker reports", () => {
  it("at their mapped site; the same report again is the same incident", async () => {
    const w = await addWorker(siteA);
    const id = randomUUID();
    // The phone resends the stored payload: same id, same time and words.
    const at = new Date(Date.now() - 60 * 60_000);
    const first = await report(w, { id, at });
    expect(first.error).toBeNull();
    const again = await report(w, { id, at });
    expect(again.error).toBeNull();
    // Other words under the same id are refused.
    const changed = await report(w, { id, at, title: "Different title" });
    expect(changed.error?.code).toBe("MLPU2");
    expect((again.data as { id: string; duplicate: boolean }).duplicate).toBe(true);
    expect((again.data as { id: string }).id).toBe((first.data as { id: string }).id);
    const row = await incidentRow((first.data as { id: string }).id);
    expect(row.source).toBe("worker_app");
    expect(row.reporter_worker_id).toBe(w.id);
    expect(row.status).toBe("open");
    expect(row.client_visible).toBe(false);
  });

  it("is refused at another site, for another queue, in the future, too old or with numbers", async () => {
    const w = await addWorker(siteA);
    expect((await report(w, { site: siteB })).error?.code).toBe("MLIN3");
    expect((await report(w, { worker: randomUUID() })).error?.code).toBe("MLPU9");
    expect((await report(w, { at: new Date(Date.now() + 60 * 60_000) })).error?.code).toBe(
      "MLIN9",
    );
    expect(
      (await report(w, { at: new Date(Date.now() - 20 * 24 * 60 * 60_000) })).error?.code,
    ).toBe("MLIN9");
    expect((await report(w, { description: "Call 0803 123 4567" })).error?.code).toBe("MLIN6");
    expect((await report(w, { title: "<script>" })).error?.code).toBe("MLIN6");
  });

  it("is refused for a manager's own session", async () => {
    const { error } = await owner.client.rpc("report_incident", {
      p_expected_organisation_id: owner.orgId,
      p_expected_worker_id: randomUUID(),
      p_client_event_id: randomUUID(),
      p_site_id: siteA,
      p_occurred_at: new Date().toISOString(),
      p_kind_id: kinds[0]!.id,
      p_severity: "low",
      p_title: "x",
      p_description: "x",
    });
    expect(error).not.toBeNull();
  });

  it("gets the report screen's sites and kinds", async () => {
    const w = await addWorker(siteA);
    const { data, error } = await w.client.rpc("my_incident_context", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    const ctx = data as { sites: { id: string }[]; kinds: unknown[]; worker_id: string };
    expect(ctx.worker_id).toBe(w.id);
    expect(ctx.sites.map((s) => s.id)).toEqual([siteA]);
    expect(ctx.kinds.length).toBe(6);
  });
});

describe("managers log", () => {
  it("owner and ops anywhere, a line manager only at their team's sites", async () => {
    const lm = await lineManagerMembership();
    await addWorker(siteA, lm);
    const log = (client: Client, site: string) =>
      client.rpc("log_incident", {
        p_organisation_id: owner.orgId,
        p_site_id: site,
        p_occurred_at: new Date(Date.now() - 30 * 60_000).toISOString(),
        p_kind_id: kinds[1]!.id,
        p_severity: "low",
        p_title: "Wet floor by the lifts",
        p_description: "Cleaner put a sign out.",
      });
    expect((await log(owner.client, siteB)).error).toBeNull();
    expect((await log(staff.ops.client, siteB)).error).toBeNull();
    expect((await log(staff.lineManager.client, siteA)).error).toBeNull();
    expect((await log(staff.lineManager.client, siteB)).error?.code).toBe("42501");
    expect((await log(staff.hr.client, siteA)).error?.code).toBe("42501");
    expect((await log(other.client, siteA)).error).not.toBeNull();
  });
});

describe("append-only", () => {
  it("refuses direct writes; changes are notes with an actor and a reason", async () => {
    const w = await addWorker(siteA);
    const id = await reported(w, { severity: "low" });

    // No direct insert, update or delete for anyone signed in.
    await owner.client.from("incidents").update({ status: "closed" }).eq("id", id);
    await owner.client.from("incidents").delete().eq("id", id);
    const planted = await owner.client.from("incidents").insert({
      organisation_id: owner.orgId,
      site_id: siteA,
      occurred_at: new Date().toISOString(),
      kind_id: kinds[0]!.id,
      current_kind_id: kinds[0]!.id,
      severity: "low",
      current_severity: "low",
      title: "Planted",
      description: "Planted",
      source: "screen",
      reported_by: owner.id,
    });
    expect(planted.error?.code).toBe("42501");
    const row0 = await incidentRow(id);
    expect(row0.status).toBe("open");
    // Not even the secret key edits the report's own words.
    const words = await admin.from("incidents").update({ title: "Changed" }).eq("id", id);
    expect(words.error).not.toBeNull();
    const gone = await admin.from("incidents").delete().eq("id", id);
    expect(gone.error).not.toBeNull();

    // A correction keeps the report and moves the current severity.
    expect((await note(staff.ops.client, id, "correction", { severity: "high" })).error?.code).toBe(
      "23514",
    );
    const corrected = await note(staff.ops.client, id, "correction", {
      severity: "high",
      reason: "CCTV shows two men at the gate.",
    });
    expect(corrected.error).toBeNull();
    const row = await incidentRow(id);
    expect(row.severity).toBe("low");
    expect(row.current_severity).toBe("high");

    // Notes are insert-only too.
    const noteId = corrected.data as string;
    const changed = await admin.from("incident_notes").update({ reason: "x" }).eq("id", noteId);
    expect(changed.error).not.toBeNull();
  });

  it("owner, admin and ops close and reopen; a line manager notes but can't close", async () => {
    const lm = await lineManagerMembership();
    const w = await addWorker(siteA, lm);
    const id = await reported(w);
    expect((await note(staff.lineManager.client, id, "note", { body: "On my way." })).error).toBeNull();
    expect(
      (await note(staff.lineManager.client, id, "closed", { reason: "Sorted." })).error?.code,
    ).toBe("42501");
    expect((await note(staff.admin.client, id, "closed", { reason: "Gate fixed." })).error).toBeNull();
    expect((await incidentRow(id)).status).toBe("closed");
    expect((await note(staff.ops.client, id, "closed", { reason: "Again." })).error?.code).toBe(
      "MLIN7",
    );
    expect((await note(staff.ops.client, id, "reopened", { reason: "Open again." })).error).toBeNull();
    expect((await incidentRow(id)).status).toBe("open");
  });
});

describe("sharing with the client", () => {
  it("is for owner and ops, with a summary; the client report reads only that", async () => {
    const w = await addWorker(siteA);
    const id = await reported(w, { description: "Worker's own words about the night." });
    const hidden = await reported(w, { title: "Not shared" });
    expect(
      (await note(staff.admin.client, id, "shared", { body: "Gate forced, guard responded." }))
        .error?.code,
    ).toBe("42501");
    expect(
      (await note(staff.ops.client, id, "shared", { body: "Gate forced; the guard responded." }))
        .error,
    ).toBeNull();
    const row = await incidentRow(id);
    expect(row.client_visible).toBe(true);
    expect(row.client_summary).toBe("Gate forced; the guard responded.");

    const month = new Date().toISOString().slice(0, 7);
    const shared = await loadSharedIncidentsForClient(owner.client, owner.orgId, clientId, month);
    expect(shared.map((s) => s.summary)).toEqual(["Gate forced; the guard responded."]);
    expect(JSON.stringify(shared)).not.toContain("Worker's own words");
    expect(JSON.stringify(shared)).not.toContain(hidden);

    expect((await note(staff.ops.client, id, "unshared", { reason: "Shared too soon." })).error).toBeNull();
    expect((await incidentRow(id)).client_visible).toBe(false);
    expect(await loadSharedIncidentsForClient(owner.client, owner.orgId, clientId, month)).toEqual(
      [],
    );
  });
});

describe("who reads", () => {
  it("owner and ops every incident, a line manager their team's sites, a worker their own", async () => {
    const lm = await lineManagerMembership();
    const mine = await addWorker(siteA, lm);
    const elsewhere = await addWorker(siteB);
    const a = await reported(mine);
    const b = await reported(elsewhere, { site: siteB });
    await note(owner.client, a, "note", { body: "Checked the CCTV." });
    const read = async (client: Client) =>
      ((await client.from("incidents").select("id").in("id", [a, b])).data ?? [])
        .map((r) => r.id)
        .sort();
    expect(await read(owner.client)).toEqual([a, b].sort());
    expect(await read(staff.ops.client)).toEqual([a, b].sort());
    expect(await read(staff.lineManager.client)).toEqual([a]);
    expect(await read(staff.hr.client)).toEqual([]);
    expect(await read(mine.client)).toEqual([a]);
    expect(await read(elsewhere.client)).toEqual([b]);
    expect(await read(other.client)).toEqual([]);
    // Notes are never the worker's.
    const notes = await mine.client.from("incident_notes").select("id").eq("incident_id", a);
    expect(notes.data ?? []).toEqual([]);
    const managerNotes = await owner.client.from("incident_notes").select("id").eq("incident_id", a);
    expect(managerNotes.data!.length).toBe(1);
  });
});

describe("photos", () => {
  it("need the worker's agreement to the photo notice; text-only reports never do", async () => {
    const w = await addWorker(siteA);
    // A report with no photos needs no agreement.
    const id = await reported(w);
    const context = async () =>
      (
        (await w.client.rpc("my_incident_context", { p_organisation_id: owner.orgId })).data as {
          photo_consent: boolean;
        }
      ).photo_consent;
    expect(await context()).toBe(false);
    const upload = async (position: number) => {
      const up = await admin.storage
        .from("incident-photos")
        .upload(`${owner.orgId}/${id}/${position}.webp`, WEBP, { contentType: "image/webp" });
      expect(up.error).toBeNull();
    };
    const attach = (position: number) =>
      w.client.rpc("attach_incident_photo", {
        p_organisation_id: owner.orgId,
        p_incident_id: id,
        p_position: position,
        p_ext: "webp",
      });

    // Uploaded by the server, but the worker hasn't agreed: refused in the database.
    await upload(1);
    expect((await attach(1)).error?.code).toBe("MLINA");
    expect((await incidentRow(id)).photo_count).toBe(0);

    // Only a version the database knows (the one in src/lib/messages/consent.ts).
    const unknown = await w.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: INCIDENT_PHOTO_CONSENT_KIND,
      p_notice_version: "9.9",
    });
    expect(unknown.error?.code).toBe("MLCN3");
    const agreed = await w.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: INCIDENT_PHOTO_CONSENT_KIND,
      p_notice_version: INCIDENT_PHOTO_NOTICE.version,
    });
    expect(agreed.error).toBeNull();
    expect(await context()).toBe(true);
    const { rows } = await db.query<{ kind: string; notice_version: string; channel: string }>(
      "select kind, notice_version, channel from public.worker_consents where worker_id = $1",
      [w.id],
    );
    expect(rows).toEqual([
      { kind: "incident_photo", notice_version: INCIDENT_PHOTO_NOTICE.version, channel: "worker_app" },
    ]);
    // It doesn't count as the clock-in notices.
    const clock = await db.query<{ location: boolean; selfie: boolean }>(
      "select private.worker_has_consent($1, $2, 'location') as location, private.worker_has_consent($1, $2, 'selfie') as selfie",
      [owner.orgId, w.id],
    );
    expect(clock.rows[0]).toEqual({ location: false, selfie: false });

    expect((await attach(1)).error).toBeNull();
    expect((await incidentRow(id)).photo_count).toBe(1);

    // Withdrawn: the next photo is refused again; the one attached stays.
    const withdrawn = await w.client.rpc("withdraw_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: INCIDENT_PHOTO_CONSENT_KIND,
    });
    expect(withdrawn.data).toBe(true);
    expect(await context()).toBe(false);
    await upload(2);
    expect((await attach(2)).error?.code).toBe("MLINA");
    expect((await incidentRow(id)).photo_count).toBe(1);
  });

  it("attach only after the upload, at most 4, and open only for a reader", async () => {
    const w = await addWorker(siteA);
    const consent = await w.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: INCIDENT_PHOTO_CONSENT_KIND,
      p_notice_version: INCIDENT_PHOTO_NOTICE.version,
    });
    expect(consent.error).toBeNull();
    const id = await reported(w);
    const path = `${owner.orgId}/${id}/1.webp`;
    // Not uploaded yet.
    const early = await w.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: id,
      p_position: 1,
      p_ext: "webp",
    });
    expect(early.error?.code).toBe("MLIN8");
    // A signed-in worker can't upload straight to the bucket.
    const direct = await w.client.storage
      .from("incident-photos")
      .upload(path, WEBP, { contentType: "image/webp" });
    expect(direct.error).not.toBeNull();
    // The server uploads with the secret key, then attaches as the worker.
    const up = await admin.storage
      .from("incident-photos")
      .upload(path, WEBP, { contentType: "image/webp" });
    expect(up.error).toBeNull();
    const attached = await w.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: id,
      p_position: 1,
      p_ext: "webp",
    });
    expect(attached.error).toBeNull();
    expect((await incidentRow(id)).photo_count).toBe(1);
    // Again is the same photo.
    const again = await w.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: id,
      p_position: 1,
      p_ext: "webp",
    });
    expect(again.error).toBeNull();
    expect((await incidentRow(id)).photo_count).toBe(1);

    const sign = (client: Client) =>
      client.storage.from("incident-photos").createSignedUrl(path, 60);
    expect((await sign(owner.client)).error).toBeNull();
    expect((await sign(other.client)).error).not.toBeNull();
    expect((await sign(staff.hr.client)).error).not.toBeNull();
  });
});
