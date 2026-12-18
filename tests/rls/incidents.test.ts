/**
 * Slice L2.17: the incident log against the real database.
 * - Kinds: six seeded per company, archived never deleted, at least one active.
 * - report_incident: the session's own worker, at a site they're mapped to (or on a shift at),
 *   within 14 days, plain words; a resend is the same incident; another queue is refused.
 * - log_incident: owner, admin and ops anywhere; a line manager only at their team's sites.
 * - Incidents, notes and photos are append-only: no direct insert, update or delete for anyone
 *   signed in; corrections, closing, reopening and sharing are notes with an actor and a reason.
 * - Closing is for owner, admin and ops; sharing for owner and ops, with a summary.
 * - Reads: owner and ops every incident; a line manager their team's sites; workers never the
 *   table: a worker's own reports by title through my_worker_incidents, and a crew supervisor the
 *   app reports at their crew's sites (same company, mapped today) with words and photos, never a
 *   manager's log (owner, 4 Dec 2026); notes never to a worker; another company nothing.
 * - Security review fixes: the incident emails' own cap (M2), office incidents never shared (L1),
 *   kind names kept once used (L2), the sha256 fingerprint (L3), the reporter's photo window (L4)
 *   and long numbers across joiners and scripts (L6).
 * - Photos: the object must be uploaded first; a signed URL only for a reader.
 * - The client service report's read gives shared incidents only, with the summary, never the
 *   report's words.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { hasLongNumber } from "@/lib/incidents";
import { INCIDENT_PHOTO_CONSENT_KIND, INCIDENT_PHOTO_NOTICE } from "@/lib/messages/consent";
import type { Database } from "@/types/db";
import { loadSharedIncidentsForClient } from "@/server/workforce/incidents-data";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  liveClaims,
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

async function membershipOf(userId: string): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", userId)
    .single();
  expect(error).toBeNull();
  return data!.id;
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
  about?: boolean;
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
    ...(args.about !== undefined ? { p_about_supervisor: args.about } : {}),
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

interface WorkerListRow {
  id: string;
  mine: boolean;
  description: string | null;
  photos: { id: string; position: number }[];
}

/** The worker app's list, read with the worker's own session (my_worker_incidents). */
async function workerList(w: { client: Client; org: string }): Promise<WorkerListRow[]> {
  const { data, error } = await w.client.rpc("my_worker_incidents", { p_organisation_id: w.org });
  expect(error).toBeNull();
  return data as unknown as WorkerListRow[];
}

/**
 * A worker added with the secret key: mapped to `site` from `from` (no mapping when null),
 * reporting to `lineManagerWorker`, and signed in with a password when `login`.
 */
async function plainWorker(opts: {
  org?: string;
  site: string | null;
  from?: string;
  lineManagerWorker?: string;
  login?: boolean;
}): Promise<Worker> {
  counter += 1;
  const org = opts.org ?? owner.orgId;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `IP-${String(counter).padStart(4, "0")}`,
      first_name: "Ada",
      last_name: `Okafor ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...(opts.lineManagerWorker ? { line_manager_worker_id: opts.lineManagerWorker } : {}),
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  const workerId = data!.id;
  if (opts.site) {
    const map = await admin.from("worker_assignments").insert({
      organisation_id: org,
      worker_id: workerId,
      site_id: opts.site,
      effective_from: opts.from ?? "2025-01-06",
    });
    expect(map.error).toBeNull();
  }
  if (!opts.login) return { id: workerId, org, userId: "", client: anonClient() };
  // A worker-app login (app_metadata.login), signed in by an emailed link as addWorker's.
  const email = `w-${workerId}@workers.metalira.invalid`;
  const created = await admin.auth.admin.createUser({
    email,
    email_confirm: true,
    app_metadata: { login: "worker" },
  });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: org,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  const link = await admin.auth.admin.generateLink({ type: "magiclink", email });
  expect(link.error).toBeNull();
  const client = anonClient();
  const verified = await client.auth.verifyOtp({
    type: "email",
    token_hash: link.data.properties!.hashed_token,
  });
  expect(verified.error).toBeNull();
  return { id: workerId, org, userId: created.data.user!.id, client };
}

/** A worker-app report inserted with the secret key (for a worker with no login). */
async function seededReport(
  org: string,
  site: string,
  workerId: string,
  reportedAt?: Date,
): Promise<string> {
  const kind = await admin
    .from("incident_kinds")
    .select("id")
    .eq("organisation_id", org)
    .order("sort_order")
    .limit(1)
    .single();
  expect(kind.error).toBeNull();
  const { data, error } = await admin
    .from("incidents")
    .insert({
      organisation_id: org,
      site_id: site,
      occurred_at: new Date(Date.now() - 30 * 60_000).toISOString(),
      kind_id: kind.data!.id,
      current_kind_id: kind.data!.id,
      severity: "medium",
      current_severity: "medium",
      title: "Seeded report",
      description: "Seeded words.",
      source: "worker_app",
      reported_by: owner.id,
      reporter_worker_id: workerId,
      client_event_id: randomUUID(),
      ...(reportedAt
        ? {
            reported_at: reportedAt.toISOString(),
            occurred_at: new Date(reportedAt.getTime() - 10 * 60_000).toISOString(),
          }
        : {}),
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

/** An incident a manager logged on screen. */
async function logged(client: Client, site: string): Promise<string> {
  const { data, error } = await client.rpc("log_incident", {
    p_organisation_id: owner.orgId,
    p_site_id: site,
    p_occurred_at: new Date(Date.now() - 20 * 60_000).toISOString(),
    p_kind_id: kinds[2]!.id,
    p_severity: "low",
    p_title: "Logged by a manager",
    p_description: "Manager's own words.",
  });
  expect(error).toBeNull();
  return data as string;
}

/** Puts a photo at position 1 with the secret key and records its row, as the server would. */
async function seededPhoto(org: string, incidentId: string): Promise<{ id: string; path: string }> {
  const path = `${org}/${incidentId}/1.webp`;
  const up = await admin.storage
    .from("incident-photos")
    .upload(path, WEBP, { contentType: "image/webp" });
  expect(up.error).toBeNull();
  const { data, error } = await admin
    .from("incident_photos")
    .insert({
      organisation_id: org,
      incident_id: incidentId,
      position: 1,
      storage_path: path,
      content_type: "image/webp",
      size_bytes: WEBP.length,
      uploaded_by: owner.id,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return { id: data!.id, path };
}

/** What a session sees of a photo: its row and a signed link. */
async function photoAccess(client: Client, photo: { id: string; path: string }) {
  const row = await client.from("incident_photos").select("id").eq("id", photo.id);
  const signed = await client.storage.from("incident-photos").createSignedUrl(photo.path, 60);
  return {
    row: (row.data ?? []).length === 1,
    link: !signed.error && Boolean(signed.data?.signedUrl),
  };
}

/** A company day (Lagos, UTC+1) as YYYY-MM-DD, `days` from today. */
function lagosDay(days: number): string {
  return new Date(Date.now() + 60 * 60_000 + days * 24 * 60 * 60_000).toISOString().slice(0, 10);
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
    expect((await report(w, { at: new Date(Date.now() + 60 * 60_000) })).error?.code).toBe("MLIN9");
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
    expect(
      (await note(staff.lineManager.client, id, "note", { body: "On my way." })).error,
    ).toBeNull();
    expect(
      (await note(staff.lineManager.client, id, "closed", { reason: "Sorted." })).error?.code,
    ).toBe("42501");
    expect(
      (await note(staff.admin.client, id, "closed", { reason: "Gate fixed." })).error,
    ).toBeNull();
    expect((await incidentRow(id)).status).toBe("closed");
    expect((await note(staff.ops.client, id, "closed", { reason: "Again." })).error?.code).toBe(
      "MLIN7",
    );
    expect(
      (await note(staff.ops.client, id, "reopened", { reason: "Open again." })).error,
    ).toBeNull();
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

    expect(
      (await note(staff.ops.client, id, "unshared", { reason: "Shared too soon." })).error,
    ).toBeNull();
    expect((await incidentRow(id)).client_visible).toBe(false);
    expect(await loadSharedIncidentsForClient(owner.client, owner.orgId, clientId, month)).toEqual(
      [],
    );
  });
});

describe("who reads", () => {
  it("owner and ops every incident, a line manager their team's sites, a worker their own titles", async () => {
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
    // HR reads every incident (owner, 4 Dec 2026, FU.1: "Managers and HR still see everything").
    expect(await read(staff.hr.client)).toEqual([a, b].sort());
    // Workers never read the table itself (security review M1): their own reports come through
    // my_worker_incidents, title only, never the words or the client's summary.
    expect(await read(mine.client)).toEqual([]);
    expect(await read(elsewhere.client)).toEqual([]);
    expect(await read(other.client)).toEqual([]);
    const own = await workerList(mine);
    expect(own.map((r) => r.id)).toEqual([a]);
    expect(own[0]).toMatchObject({ mine: true, description: null, photos: [] });
    expect(JSON.stringify(own)).not.toContain("client_summary");
    expect((await workerList(elsewhere)).map((r) => r.id)).toEqual([b]);
    // Only for the session's own worker membership in that company.
    const notMine = await owner.client.rpc("my_worker_incidents", {
      p_organisation_id: owner.orgId,
    });
    expect(notMine.error?.code).toBe("MLPU1");
    // Notes are never the worker's.
    const notes = await mine.client.from("incident_notes").select("id").eq("incident_id", a);
    expect(notes.data ?? []).toEqual([]);
    const managerNotes = await owner.client
      .from("incident_notes")
      .select("id")
      .eq("incident_id", a);
    expect(managerNotes.data!.length).toBe(1);
  });
});

describe("crew supervisors (owner, 4 Dec 2026; security review M1)", () => {
  it("read workers' app reports at their crew's sites with the words and photos, never a manager's log", async () => {
    const sup = await plainWorker({ site: siteA, login: true });
    const crew = await plainWorker({ site: siteA, lineManagerWorker: sup.id, login: true });
    const crewReport = await reported(crew, { description: "The crew member's own words." });
    const managerLog = await logged(owner.client, siteA);
    const opsLog = await logged(staff.ops.client, siteA);

    const list = await workerList(sup);
    const ids = list.map((r) => r.id);
    expect(ids).toContain(crewReport);
    expect(ids).not.toContain(managerLog);
    expect(ids).not.toContain(opsLog);
    const row = list.find((r) => r.id === crewReport)!;
    expect(row).toMatchObject({ mine: false, description: "The crew member's own words." });

    // Never through the table, and never the notes.
    const direct = await sup.client
      .from("incidents")
      .select("id")
      .in("id", [crewReport, managerLog]);
    expect(direct.data ?? []).toEqual([]);
    expect(
      (await note(owner.client, crewReport, "note", { body: "Manager's note." })).error,
    ).toBeNull();
    const notes = await sup.client
      .from("incident_notes")
      .select("id")
      .eq("incident_id", crewReport);
    expect(notes.data ?? []).toEqual([]);
    expect(JSON.stringify(await workerList(sup))).not.toContain("Manager's note.");

    // A worker's report at a site with none of their crew isn't theirs.
    const away = await plainWorker({ site: siteB });
    const awayReport = await seededReport(owner.orgId, siteB, away.id);
    expect((await workerList(sup)).map((r) => r.id)).not.toContain(awayReport);

    // The crew member isn't a supervisor: their own report only, by its title.
    const crewList = await workerList(crew);
    expect(crewList.map((r) => r.id)).toEqual([crewReport]);
    expect(crewList[0]).toMatchObject({ mine: true, description: null, photos: [] });

    // Photos follow the same rule: the row, the link and the list agree.
    const crewPhoto = await seededPhoto(owner.orgId, crewReport);
    const managerPhoto = await seededPhoto(owner.orgId, managerLog);
    const awayPhoto = await seededPhoto(owner.orgId, awayReport);
    expect(await photoAccess(sup.client, crewPhoto)).toEqual({ row: true, link: true });
    expect(await photoAccess(sup.client, managerPhoto)).toEqual({ row: false, link: false });
    expect(await photoAccess(sup.client, awayPhoto)).toEqual({ row: false, link: false });
    expect((await workerList(sup)).find((r) => r.id === crewReport)!.photos).toEqual([
      { id: crewPhoto.id, position: 1 },
    ]);
    expect(await photoAccess(crew.client, crewPhoto)).toEqual({ row: false, link: false });
    expect(await photoAccess(owner.client, managerPhoto)).toEqual({ row: true, link: true });
    expect(await photoAccess(other.client, crewPhoto)).toEqual({ row: false, link: false });
  });

  it("supervising a crew in one company reads nothing in another", async () => {
    const sup = await plainWorker({ site: siteA, login: true });
    await plainWorker({ site: siteA, lineManagerWorker: sup.id });
    // The same login is a plain worker, with no crew, at the other company's office.
    const office = await admin
      .from("sites")
      .insert({ organisation_id: other.orgId, kind: "office", name: "Lekki office" } as never)
      .select("id")
      .single();
    expect(office.error).toBeNull();
    const otherSite = (office.data as { id: string }).id;
    const there = await plainWorker({ org: other.orgId, site: otherSite });
    const joined = await admin.from("memberships").insert({
      organisation_id: other.orgId,
      user_id: sup.userId,
      role: "worker",
      worker_id: there.id,
    });
    expect(joined.error).toBeNull();
    const colleague = await plainWorker({ org: other.orgId, site: otherSite });
    const theirReport = await seededReport(other.orgId, otherSite, colleague.id);
    const theirPhoto = await seededPhoto(other.orgId, theirReport);

    expect(await workerList({ client: sup.client, org: other.orgId })).toEqual([]);
    expect(await photoAccess(sup.client, theirPhoto)).toEqual({ row: false, link: false });
    const direct = await sup.client.from("incidents").select("id").eq("id", theirReport);
    expect(direct.data ?? []).toEqual([]);
  });

  it("a crew mapping that starts tomorrow grants nothing today", async () => {
    const sup = await plainWorker({ site: siteA, login: true });
    await plainWorker({ site: siteB, from: lagosDay(1), lineManagerWorker: sup.id });
    const away = await plainWorker({ site: siteB });
    const report = await seededReport(owner.orgId, siteB, away.id);
    const photo = await seededPhoto(owner.orgId, report);
    expect((await workerList(sup)).map((r) => r.id)).not.toContain(report);
    expect(await photoAccess(sup.client, photo)).toEqual({ row: false, link: false });

    // A crew member mapped there from today brings it in.
    await plainWorker({ site: siteB, from: lagosDay(0), lineManagerWorker: sup.id });
    expect((await workerList(sup)).map((r) => r.id)).toContain(report);
    expect(await photoAccess(sup.client, photo)).toEqual({ row: true, link: true });
  });
});

describe("high-severity emails (security review M2)", () => {
  it("have their own cap of 5 incidents a company a day and never use the shared caps", async () => {
    const ids: string[] = [];
    for (let i = 0; i < 6; i += 1) ids.push(await logged(staff.ops.client, siteB));
    const shared = async () =>
      (
        await db.query<{ company: number }>("select company from private.emails_sent_24h($1)", [
          owner.orgId,
        ])
      ).rows[0]!.company;
    const before = await shared();
    const claim = (id: string, org = owner.orgId) =>
      admin.rpc("claim_incident_high_email", {
        p_organisation_id: org,
        p_incident_id: id,
        p_recipients: 5,
      });
    for (const id of ids.slice(0, 5)) expect((await claim(id)).data).toBe(true);
    // Once per incident, and the sixth that day is left to the in-app banner.
    expect((await claim(ids[0]!)).data).toBe(false);
    expect((await claim(ids[5]!)).data).toBe(false);
    // Payroll, leave and worker notices keep their whole shared cap.
    expect(await shared()).toBe(before);
    // Another company's id never claims ours.
    expect((await claim(ids[5]!, other.orgId)).data).toBe(false);
    // The shared claim refuses the kind; nobody signed in claims at all.
    const viaShared = await admin.rpc("claim_manager_email", {
      p_organisation_id: owner.orgId,
      p_kind: "incident_high",
      p_ref_id: ids[5]!,
      p_recipients: 1,
      p_org_cap: 30,
      p_global_cap: 80,
    });
    expect(viaShared.error?.code).toBe("22023");
    const signedIn = await owner.client.rpc("claim_incident_high_email", {
      p_organisation_id: owner.orgId,
      p_incident_id: ids[5]!,
      p_recipients: 1,
    });
    expect(signedIn.error).not.toBeNull();
  });
});

describe("security review lows", () => {
  it("never shares an office's incident with a client (L1)", async () => {
    const office = await admin
      .from("sites")
      .insert({
        organisation_id: owner.orgId,
        kind: "office",
        name: "Incident test office",
      } as never)
      .select("id")
      .single();
    expect(office.error).toBeNull();
    const id = await logged(owner.client, (office.data as { id: string }).id);
    const shared = await note(staff.ops.client, id, "shared", { body: "A short summary." });
    expect(shared.error?.code).toBe("MLINP");
    expect((await incidentRow(id)).client_visible).toBe(false);
  });

  it("keeps the name of a kind that incidents use (L2)", async () => {
    await logged(owner.client, siteB);
    const used = kinds[2]!;
    const renamed = await owner.client
      .from("incident_kinds")
      .update({ name: "Renamed" })
      .eq("id", used.id)
      .select("id");
    expect(renamed.error?.code).toBe("MLINQ");
    // Archiving and restoring it is fine; a kind nobody used yet can be renamed.
    const archive = (status: "archived" | "active") =>
      owner.client.from("incident_kinds").update({ status }).eq("id", used.id);
    expect((await archive("archived")).error).toBeNull();
    expect((await archive("active")).error).toBeNull();
    const fresh = await owner.client
      .from("incident_kinds")
      .insert({ organisation_id: owner.orgId, name: "Fire alarm" })
      .select("id")
      .single();
    expect(fresh.error).toBeNull();
    const freshRename = await owner.client
      .from("incident_kinds")
      .update({ name: "Fire" })
      .eq("id", fresh.data!.id);
    expect(freshRename.error).toBeNull();
  });

  it("fingerprints a resend with sha256 over the fields as a JSON array (L3)", async () => {
    const w = await addWorker(siteA);
    const id = await reported(w);
    expect((await incidentRow(id)).payload_hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("lets the reporter add photos only to an open, unshared report within 24 hours (L4)", async () => {
    const w = await plainWorker({ site: siteA, login: true });
    const consent = await w.client.rpc("accept_worker_consent", {
      p_organisation_id: owner.orgId,
      p_kind: INCIDENT_PHOTO_CONSENT_KIND,
      p_notice_version: INCIDENT_PHOTO_NOTICE.version,
    });
    expect(consent.error).toBeNull();
    const id = await reported(w);
    const open = async (incident = id) =>
      (
        await w.client.rpc("my_incident_photo_open", {
          p_organisation_id: owner.orgId,
          p_incident_id: incident,
        })
      ).data;
    const attach = (incident: string, position: number) =>
      w.client.rpc("attach_incident_photo", {
        p_organisation_id: owner.orgId,
        p_incident_id: incident,
        p_position: position,
        p_ext: "webp",
      });
    const upload = async (incident: string, position: number) => {
      const up = await admin.storage
        .from("incident-photos")
        .upload(`${owner.orgId}/${incident}/${position}.webp`, WEBP, {
          contentType: "image/webp",
        });
      expect(up.error).toBeNull();
    };
    expect(await open()).toBe(true);

    // Closed: refused; reopened: allowed again.
    expect(
      (await note(staff.ops.client, id, "closed", { reason: "Gate fixed." })).error,
    ).toBeNull();
    expect(await open()).toBe(false);
    await upload(id, 1);
    expect((await attach(id, 1)).error?.code).toBe("42501");
    expect((await note(staff.ops.client, id, "reopened", { reason: "Again." })).error).toBeNull();
    expect(await open()).toBe(true);

    // Shared with the client: refused.
    expect((await note(staff.ops.client, id, "shared", { body: "Summary." })).error).toBeNull();
    expect(await open()).toBe(false);
    expect((await attach(id, 1)).error?.code).toBe("42501");
    expect((await incidentRow(id)).photo_count).toBe(0);

    // More than 24 hours after the report: refused.
    const late = await seededReport(
      owner.orgId,
      siteA,
      w.id,
      new Date(Date.now() - 25 * 60 * 60_000),
    );
    expect(await open(late)).toBe(false);
    await upload(late, 1);
    expect((await attach(late, 1)).error?.code).toBe("42501");

    // Someone else's report: never.
    const theirs = await reported(await addWorker(siteA));
    expect(await open(theirs)).toBe(false);
  });

  it("treats dots, slashes, brackets and other scripts' digits as part of a long number (L6)", async () => {
    const w = await addWorker(siteA);
    for (const description of [
      "Call (0803) 123.4567",
      "Account 0123/456/789",
      "Call ٠٨٠٣١٢٣٤٥٦٧",
      "Call ０８０３ １２３ ４５６７",
      "Call 0803​1234567",
    ]) {
      expect((await report(w, { description })).error?.code).toBe("MLIN6");
    }
    expect((await report(w, { description: "Seen at 22:30 on 4/12/2026." })).error).toBeNull();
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
      {
        kind: "incident_photo",
        notice_version: INCIDENT_PHOTO_NOTICE.version,
        channel: "worker_app",
      },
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

  it("count a reading of notice 1.0 only for incidents reported before 18 Dec 2026 (PE.1 security re-review L-2)", async () => {
    const w = await addWorker(siteA);
    // A worker who read 1.0 before the lawyer's 2.0 (recorded as then, past today's version rule).
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.worker_consents (organisation_id, worker_id, kind, notice_version, channel)
         values ($1, $2, 'incident_photo', '1.0', 'worker_app')`,
        [owner.orgId, w.id],
      );
      await db.query("commit");
    } catch (error) {
      await db.query("rollback");
      throw error;
    }
    // The rule itself, at fixed dates so the test doesn't expire: the 1.0 reading counts for an
    // incident reported on 10 December (before 18 Dec 2026) and not for one on 20 December.
    // Photos can only be added within 24 hours of a report, so a real "before" attach can't be
    // made once 18 Dec 2026 has passed; the attach below checks today's report is refused.
    const rule = async (at: string) =>
      (
        await db.query<{ read: boolean }>(
          "select private.incident_photo_notice_read($1, $2, $3::timestamptz) as read",
          [owner.orgId, w.id, at],
        )
      ).rows[0]?.read;
    expect(await rule("2026-12-10 09:00:00+01")).toBe(true);
    expect(await rule("2026-12-20 09:00:00+01")).toBe(false);
    // Reported now, which is on or after 18 Dec 2026: the 1.0 reading no longer counts.
    const after = await reported(w);
    const attach = async (id: string) => {
      const up = await admin.storage
        .from("incident-photos")
        .upload(`${owner.orgId}/${id}/1.webp`, WEBP, { contentType: "image/webp" });
      expect(up.error).toBeNull();
      return w.client.rpc("attach_incident_photo", {
        p_organisation_id: owner.orgId,
        p_incident_id: id,
        p_position: 1,
        p_ext: "webp",
      });
    };
    expect((await attach(after)).error?.code).toBe("MLINA");
    // The form asks for 2.0 all the same.
    const context = (await w.client.rpc("my_incident_context", { p_organisation_id: owner.orgId }))
      .data as { photo_consent: boolean };
    expect(context.photo_consent).toBe(false);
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
    expect((await sign(staff.hr.client)).error).toBeNull();
  });
});

describe("reports about a supervisor (owner, 4 Dec 2026, FU.1)", () => {
  it("hides them from every crew supervisor, the one named included; managers see them", async () => {
    const sup = await plainWorker({ site: siteA, login: true });
    const peer = await plainWorker({ site: siteA, login: true });
    await plainWorker({ site: siteA, lineManagerWorker: peer.id });
    const crew = await plainWorker({ site: siteA, lineManagerWorker: sup.id, login: true });
    const about = await reported(crew, { about: true, description: "The supervisor shouted." });
    const plain = await reported(crew, { description: "A plain report." });

    const row = await incidentRow(about);
    expect(row).toMatchObject({
      about_supervisor: true,
      about_worker_id: sup.id,
      about_membership_id: null,
      about_user_id: sup.userId,
    });
    expect(await incidentRow(plain)).toMatchObject({
      about_supervisor: false,
      about_worker_id: null,
    });

    for (const who of [sup, peer]) {
      const ids = (await workerList(who)).map((r) => r.id);
      expect(ids).toContain(plain);
      expect(ids).not.toContain(about);
      expect(JSON.stringify(await workerList(who))).not.toContain("The supervisor shouted.");
    }
    // The reporter still sees their own report by its title.
    expect((await workerList(crew)).map((r) => r.id)).toContain(about);

    // Photos follow the same rule: no row, no link.
    const photo = await seededPhoto(owner.orgId, about);
    for (const who of [sup, peer]) {
      expect(await photoAccess(who.client, photo)).toEqual({ row: false, link: false });
    }
    // Managers and HR see every report, with its notes and photo.
    expect((await note(owner.client, about, "note", { body: "Spoke to both." })).error).toBeNull();
    for (const who of [owner, staff.ops, staff.admin, staff.hr]) {
      const seen = await who.client
        .from("incidents")
        .select("id, about_supervisor")
        .eq("id", about);
      expect(seen.data).toEqual([{ id: about, about_supervisor: true }]);
      const notes = await who.client.from("incident_notes").select("body").eq("incident_id", about);
      expect(notes.data).toEqual([{ body: "Spoke to both." }]);
      expect(await photoAccess(who.client, photo)).toEqual({ row: true, link: true });
    }
  });

  it("never reach the person they name, whatever their role, unless an owner (review M1, L2, L6)", async () => {
    const opsNamed = await createTestUser("in-ops-named");
    const adminNamed = await createTestUser("in-admin-named");
    const superNamed = await createTestUser("in-super-named");
    await addMember(opsNamed, "ops_manager");
    await addMember(adminNamed, "admin");
    expect(
      (
        await insertMembership(admin, {
          organisation_id: owner.orgId,
          user_id: superNamed.id,
          role: "super_admin",
        })
      ).error,
    ).toBeNull();
    const auditLog = (who: { client: Client }) => ({
      incident: (id: string) =>
        who.client.from("audit_log").select("id").eq("entity", "incidents").eq("entity_id", id),
      notes: (id: string) =>
        who.client
          .from("audit_log")
          .select("id")
          .eq("entity", "incident_notes")
          .eq("after->>incident_id", id),
      photos: (id: string) =>
        who.client
          .from("audit_log")
          .select("id")
          .eq("entity", "incident_photos")
          .eq("after->>incident_id", id),
    });
    const photoRefusal = await staff.ops.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: randomUUID(),
      p_position: 1,
      p_ext: "webp",
    });
    expect(photoRefusal.error?.code).toBe("42501");
    // The refusal for an incident they can't change at all: the person named gets the same one.
    const generic = await note(staff.ops.client, randomUUID(), "note", { body: "Hello." });
    expect(generic.error?.code).toBe("42501");

    for (const named of [staff.hr, opsNamed, adminNamed, superNamed]) {
      const membership = await membershipOf(named.id);
      const w = await addWorker(siteB, membership);
      const about = await reported(w, { site: siteB, about: true });
      const plain = await reported(w, { site: siteB });
      expect(await incidentRow(about)).toMatchObject({
        about_supervisor: true,
        about_worker_id: null,
        about_membership_id: membership,
        about_user_id: named.id,
      });
      expect((await note(owner.client, about, "note", { body: "Owner's note." })).error).toBeNull();
      const photo = await seededPhoto(owner.orgId, about);

      // No row, no notes, no photo row or link.
      const seen = await named.client.from("incidents").select("id").eq("id", about);
      expect(seen.data ?? []).toEqual([]);
      const notes = await named.client.from("incident_notes").select("id").eq("incident_id", about);
      expect(notes.data ?? []).toEqual([]);
      expect(await photoAccess(named.client, photo)).toEqual({ row: false, link: false });

      // No note of any kind, with the same words as any refused change.
      for (const [kind, fields] of [
        ["note", { body: "About me." }],
        ["correction", { severity: "high", reason: "Not so bad." }],
        ["closed", { reason: "Sorted." }],
        ["reopened", { reason: "Again." }],
        ["shared", { body: "A summary." }],
        ["unshared", { reason: "Too soon." }],
      ] as const) {
        const refused = await note(named.client, about, kind, fields);
        expect(refused.error?.code).toBe("42501");
        expect(refused.error?.message).toBe(generic.error?.message);
      }
      // No photo, even one already uploaded to its path.
      const up = await admin.storage
        .from("incident-photos")
        .upload(`${owner.orgId}/${about}/2.webp`, WEBP, { contentType: "image/webp" });
      expect(up.error).toBeNull();
      const attach = await named.client.rpc("attach_incident_photo", {
        p_organisation_id: owner.orgId,
        p_incident_id: about,
        p_position: 2,
        p_ext: "webp",
      });
      expect(attach.error?.code).toBe("42501");
      expect(attach.error?.message).toBe(photoRefusal.error?.message);
      // Nor a resend of the photo already there (re-review L-1).
      const resend = await named.client.rpc("attach_incident_photo", {
        p_organisation_id: owner.orgId,
        p_incident_id: about,
        p_position: 1,
        p_ext: "webp",
      });
      expect(resend.error?.code).toBe("42501");
      expect(resend.data ?? null).toBeNull();

      // Nor through the audit log (re-review M-1): the report's, its notes' and its photo's rows
      // are hidden from the person named; an owner reads them; other rows stay as they were.
      for (const rows of [
        await auditLog(named).incident(about),
        await auditLog(named).notes(about),
        await auditLog(named).photos(about),
      ]) {
        expect(rows.error).toBeNull();
        expect(rows.data ?? []).toEqual([]);
      }
      expect((await auditLog(owner).incident(about)).data?.length).toBeGreaterThan(0);
      expect((await auditLog(owner).notes(about)).data?.length).toBeGreaterThan(0);
      expect((await auditLog(owner).photos(about)).data?.length).toBeGreaterThan(0);
      if (named === adminNamed || named === superNamed) {
        expect((await auditLog(named).incident(plain)).data?.length).toBeGreaterThan(0);
      }

      // Everyone else who reads every incident still does, with the notes and photo.
      for (const who of [owner, staff.ops, staff.admin, staff.hr].filter((u) => u !== named)) {
        const all = await who.client.from("incidents").select("id").eq("id", about);
        expect(all.data).toEqual([{ id: about }]);
        expect(await photoAccess(who.client, photo)).toEqual({ row: true, link: true });
      }
    }
    expect(
      (await note(staff.hr.client, randomUUID(), "note", { body: "Hello." })).error?.message,
    ).toBe(generic.error?.message);
  });

  it("still reach an owner they name, who can act on them", async () => {
    const membership = await membershipOf(owner.id);
    const w = await addWorker(siteB, membership);
    const about = await reported(w, { site: siteB, about: true });
    expect(await incidentRow(about)).toMatchObject({
      about_membership_id: membership,
      about_user_id: owner.id,
    });
    const seen = await owner.client.from("incidents").select("id").eq("id", about);
    expect(seen.data).toEqual([{ id: about }]);
    expect((await note(owner.client, about, "note", { body: "I'll look." })).error).toBeNull();
    expect((await note(owner.client, about, "closed", { reason: "Handled." })).error).toBeNull();
  });

  it("stay hidden from a line manager who also supervises a crew (review L3)", async () => {
    // A line manager who is also a worker with a crew reporting to their worker record.
    const lmw = await createTestUser("in-lm-crew");
    const own = await plainWorker({ site: siteA });
    const m = await admin
      .from("memberships")
      .insert({
        organisation_id: owner.orgId,
        user_id: lmw.id,
        role: "line_manager",
        worker_id: own.id,
      })
      .select("id")
      .single();
    expect(m.error).toBeNull();
    await plainWorker({ site: siteA, lineManagerWorker: own.id });
    await plainWorker({ site: siteB, lineManagerWorker: own.id });
    // A plain line manager with a reportee at the same site, for comparison.
    await addWorker(siteB, await lineManagerMembership());

    const sup = await plainWorker({ site: siteB });
    const crew = await plainWorker({ site: siteB, lineManagerWorker: sup.id, login: true });
    const about = await reported(crew, { site: siteB, about: true });
    const plain = await reported(crew, { site: siteB });

    const read = async (c: Client) =>
      ((await c.from("incidents").select("id").in("id", [about, plain])).data ?? [])
        .map((r) => r.id)
        .sort();
    expect(await read(lmw.client)).toEqual([plain]);
    expect(await read(staff.lineManager.client)).toEqual([about, plain].sort());

    // Nor do they write to it blind or learn its state (re-review L-2): the generic refusals.
    const generic = await note(lmw.client, randomUUID(), "note", { body: "Hello." });
    const blind = await note(lmw.client, about, "note", { body: "Seen it." });
    expect(blind.error?.code).toBe("42501");
    expect(blind.error?.message).toBe(generic.error?.message);
    expect((await note(lmw.client, plain, "note", { body: "Seen it." })).error).toBeNull();
    const up = await admin.storage
      .from("incident-photos")
      .upload(`${owner.orgId}/${about}/3.webp`, WEBP, { contentType: "image/webp" });
    expect(up.error).toBeNull();
    const attach = await lmw.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: about,
      p_position: 3,
      p_ext: "webp",
    });
    expect(attach.error?.code).toBe("42501");
  });

  it("hides them from the line manager they name, who can't note or add photos to them", async () => {
    const lm = await lineManagerMembership();
    const w = await addWorker(siteB, lm);
    const about = await reported(w, { site: siteB, about: true });
    const plain = await reported(w, { site: siteB });
    expect(await incidentRow(about)).toMatchObject({
      about_supervisor: true,
      about_worker_id: null,
      about_membership_id: lm,
      about_user_id: staff.lineManager.id,
    });

    const seen = await staff.lineManager.client
      .from("incidents")
      .select("id")
      .in("id", [about, plain]);
    expect((seen.data ?? []).map((r) => r.id)).toEqual([plain]);
    expect((await note(owner.client, about, "note", { body: "Manager's note." })).error).toBeNull();
    const notes = await staff.lineManager.client
      .from("incident_notes")
      .select("id")
      .eq("incident_id", about);
    expect(notes.data ?? []).toEqual([]);
    const photo = await seededPhoto(owner.orgId, about);
    expect(await photoAccess(staff.lineManager.client, photo)).toEqual({ row: false, link: false });

    // No note or correction from them on it; on the other report, as before.
    const blind = await note(staff.lineManager.client, about, "note", { body: "Not me." });
    expect(blind.error?.code).toBe("42501");
    expect(
      (await note(staff.lineManager.client, plain, "note", { body: "Seen." })).error,
    ).toBeNull();
    // Nor a photo, even one already uploaded to its path.
    const up = await admin.storage
      .from("incident-photos")
      .upload(`${owner.orgId}/${about}/2.webp`, WEBP, { contentType: "image/webp" });
    expect(up.error).toBeNull();
    const attach = await staff.lineManager.client.rpc("attach_incident_photo", {
      p_organisation_id: owner.orgId,
      p_incident_id: about,
      p_position: 2,
      p_ext: "webp",
    });
    expect(attach.error?.code).toBe("42501");
    // Owner and ops still read it all.
    for (const who of [owner, staff.ops]) {
      const all = await who.client.from("incidents").select("id").eq("id", about);
      expect(all.data).toEqual([{ id: about }]);
    }
  });

  it("is part of the resend fingerprint; reports queued before it resend as the same incident", async () => {
    const w = await addWorker(siteA);
    const at = new Date(Date.now() - 30 * 60_000);
    const id = randomUUID();
    const first = await report(w, { id, at });
    expect(first.error).toBeNull();
    // No flag and false are the same report.
    expect((await report(w, { id, at, about: false })).data).toMatchObject({ duplicate: true });
    expect((await report(w, { id, at, about: true })).error?.code).toBe("MLPU2");

    const other2 = randomUUID();
    expect((await report(w, { id: other2, at, about: true })).error).toBeNull();
    expect((await report(w, { id: other2, at, about: true })).data).toMatchObject({
      duplicate: true,
    });
    expect((await report(w, { id: other2, at })).error?.code).toBe("MLPU2");
  });

  it("never changes once reported, and a manager's log is never about a supervisor", async () => {
    const w = await addWorker(siteA);
    const id = await reported(w, { about: true });
    await db.query("begin");
    try {
      // Even inside the note functions' own window, the reported facts stay.
      await db.query("select set_config('metalira.incident_state', 'on', true)");
      await expect(
        db.query(
          "update public.incidents set about_supervisor = false, about_worker_id = null where id = $1",
          [id],
        ),
      ).rejects.toMatchObject({ code: "MLIN1" });
    } finally {
      await db.query("rollback");
    }
    const kind = kinds[0]!.id;
    await expect(
      db.query(
        `insert into public.incidents (organisation_id, site_id, occurred_at, kind_id,
           current_kind_id, severity, current_severity, title, description, source,
           reported_by, about_supervisor)
         values ($1, $2, now(), $3, $3, 'low', 'low', 'A log', 'Words.', 'screen', $4, true)`,
        [owner.orgId, siteA, kind, owner.id],
      ),
    ).rejects.toMatchObject({ code: "23514" });
  });
});

describe("security review re-review lows (FU.1)", () => {
  it("L-B: a kind's rename waits for a report being filed under it, then keeps the name", async () => {
    const fresh = await admin
      .from("incident_kinds")
      .insert({ organisation_id: owner.orgId, name: "Lock race kind" })
      .select("id")
      .single();
    expect(fresh.error).toBeNull();
    const kindId = fresh.data!.id;
    const filer = await pgClient();
    const renamer = await pgClient();
    try {
      await filer.query("begin");
      await filer.query("select set_config('request.jwt.claims', $1, true)", [
        await liveClaims(filer, { sub: owner.id, role: "authenticated" }),
      ]);
      await filer.query("set local role authenticated");
      const logged = await filer.query<{ id: string }>(
        `select public.log_incident($1, $2, now() - interval '5 minutes', $3, 'low',
           'Filed in a race', 'Words.') as id`,
        [owner.orgId, siteA, kindId],
      );
      expect(logged.rows[0]!.id).toBeTruthy();
      // While the log is uncommitted, the rename waits on the kind's row.
      await renamer.query("set lock_timeout = '500ms'");
      await expect(
        renamer.query("update public.incident_kinds set name = 'Renamed in a race' where id = $1", [
          kindId,
        ]),
      ).rejects.toMatchObject({ code: "55P03" });
      await filer.query("commit");
      // Once it commits, the rename sees the incident and keeps the name.
      await expect(
        renamer.query("update public.incident_kinds set name = 'Renamed in a race' where id = $1", [
          kindId,
        ]),
      ).rejects.toMatchObject({ code: "MLINQ" });
    } finally {
      await filer.query("rollback").catch(() => undefined);
      await filer.end();
      await renamer.end();
    }
  });

  it("L-C: commas and low lines join a long number, as on the phone", async () => {
    const w = await addWorker(siteA);
    for (const description of [
      "Call 0803,123,4567",
      "Account 0123_456_789",
      "Call ０８０３，１２３，４５６７",
    ]) {
      expect((await report(w, { description })).error?.code).toBe("MLIN6");
    }
    expect((await report(w, { description: "Gate 3, post 12, 22:30." })).error).toBeNull();
    // The database and src/lib/incidents.ts agree, string by string.
    const samples = [
      "0803,123,4567",
      "0803_123_4567",
      "0803, 123_ 4567",
      "0803﹐123﹐4567",
      "1,500,000,000 naira",
      "150,000,000 naira",
      "Gate 3, post 12, 22:30",
      "Seen at 22:30 on 4/12/2026",
      "(0803) 123.4567",
    ];
    for (const text of samples) {
      const { rows } = await db.query<{ ok: boolean }>(
        "select private.incident_text_ok($1, 4000, true) as ok",
        [text],
      );
      expect(rows[0]!.ok, text).toBe(!hasLongNumber(text));
    }
  });
});
