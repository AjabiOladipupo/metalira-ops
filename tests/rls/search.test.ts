/**
 * Search (slice 4.1a): src/server/search/search.ts run as real signed-in people. Each finds only
 * what they can already open: row-level security decides the rows, and a kind whose page would
 * refuse them is not read at all. Never by phone or email.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { ALL_MODULES_ON } from "@/lib/modules";
import { searchWords } from "@/lib/search";
import { managerMemberships } from "@/server/identity/active-org";
import { loadMemberships } from "@/server/identity/session";
import { searchCompany, type SearchGroup } from "@/server/search/search";

import { seedPostedGoldenInvoices } from "./helpers/payments";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";
import { seedGoldenUnbilled } from "./helpers/unbilled";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let lead: TestUser;
let mine: string;
let notMine: string;
let office: string;

const tag = randomUUID().slice(0, 6);
const PHONE = "08031234567";
const EMAIL = `zainab-${tag}@example.com`;

async function join(user: TestUser, role: "hr" | "line_manager"): Promise<string> {
  const added = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(added.error).toBeNull();
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", owner.orgId)
    .eq("user_id", user.id)
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function worker(first: string, staffId: string, lineManager: string | null) {
  const id = randomUUID();
  const { error } = await owner.client.rpc("create_worker", {
    p_worker: {
      id,
      organisation_id: owner.orgId,
      staff_id: staffId,
      first_name: first,
      last_name: "Quill",
      employment_type: "permanent",
      start_date: "2026-01-05",
      phone: PHONE,
      email: first === "Zainab" ? EMAIL : null,
      ...(lineManager ? { line_manager_membership_id: lineManager } : {}),
    },
  });
  expect(error).toBeNull();
  return id;
}

/** What `user` finds in `orgId`, as the page runs it. */
async function find(user: TestUser, query: string, orgId = owner.orgId) {
  const active = managerMemberships(await loadMemberships(user.client, user.id)).find(
    (m) => m.organisationId === orgId,
  );
  if (!active) throw new Error("not a manager there");
  return searchCompany(
    user.client,
    { organisationId: orgId, access: active.access, modules: ALL_MODULES_ON },
    searchWords(query),
  );
}

const titles = (groups: SearchGroup[], kind: SearchGroup["kind"]) =>
  groups.find((g) => g.kind === kind)?.results.map((r) => r.title) ?? [];
const kinds = (groups: SearchGroup[]) => groups.map((g) => g.kind);

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("search-owner", `Search Org ${tag}`);
  other = await createTenantUser("search-other", `Other Search Org ${tag}`);
  hr = await createTestUser("search-hr");
  lead = await createTestUser("search-lead");
  await join(hr, "hr");
  const leadMembership = await join(lead, "line_manager");

  const seed = await seedGoldenUnbilled(owner.orgId, { forPosting: { ownerId: owner.id } });
  await seedPostedGoldenInvoices(owner.orgId, seed, owner.id);

  mine = await worker("Zainab", `SQ-1-${tag}`, leadMembership);
  notMine = await worker("Yusuf", `SQ-2-${tag}`, null);

  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  office = randomUUID();
  await db.query(
    `insert into public.sites (id, organisation_id, kind, name) values ($1, $2, 'office', $3)`,
    [office, owner.orgId, `Quayside office ${tag}`],
  );
  await db.query("commit");
  const project = await owner.client.rpc("save_project", {
    p_organisation_id: owner.orgId,
    p_name: `Quayside refit ${tag}`,
    p_project_type: "internal",
  } as never);
  expect(project.error).toBeNull();
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("search", () => {
  it("finds people by name or staff ID, in any order", async () => {
    for (const q of ["zainab quill", "Quill Zain", `SQ-1-${tag}`]) {
      const people = (await find(owner, q)).find((g) => g.kind === "people");
      expect(people?.results.map((r) => r.href)).toEqual([`/app/people/${mine}`]);
    }
    expect(titles(await find(owner, "quill"), "people")).toEqual(["Yusuf Quill", "Zainab Quill"]);
  });

  it("never finds anyone by phone or email", async () => {
    for (const q of [PHONE, "8031234567", EMAIL]) {
      expect(await find(owner, q)).toEqual([]);
    }
  });

  it("reads punctuation as text, not as a filter", async () => {
    for (const q of ['x",staff_id.ilike."%', "%%%", "quill),(id.gt.0"]) {
      expect(titles(await find(owner, q), "people")).toEqual([]);
    }
  });

  it("finds clients, their sites, offices, invoices and projects for an owner", async () => {
    const coast = await find(owner, "coastline");
    expect(titles(coast, "clients").length).toBeGreaterThan(0);
    const offices = await find(owner, `quayside ${tag}`);
    expect(offices.find((g) => g.kind === "sites")?.results[0]?.href).toBe(
      `/app/settings/offices/${office}`,
    );
    expect(titles(offices, "projects")).toEqual([`Quayside refit ${tag}`]);
    expect(titles(await find(owner, "INV-0412"), "invoices")).toEqual(["INV-0412"]);
  });

  it("gives HR people and offices, never clients, invoices or projects", async () => {
    expect(kinds(await find(hr, "quill"))).toEqual(["people"]);
    expect(await find(hr, "coastline")).toEqual([]);
    expect(await find(hr, "INV-0412")).toEqual([]);
    expect(kinds(await find(hr, `quayside ${tag}`))).toEqual(["sites"]);
  });

  it("gives a line manager their own reportees and nothing else", async () => {
    const found = await find(lead, "quill");
    expect(titles(found, "people")).toEqual(["Zainab Quill"]);
    expect(found.flatMap((g) => g.results.map((r) => r.id))).not.toContain(notMine);
    for (const q of ["yusuf", "coastline", "INV-0412", `quayside ${tag}`]) {
      expect(await find(lead, q)).toEqual([]);
    }
  });

  it("finds nothing of another company's, even asked for by its id", async () => {
    expect(await find(other, "quill", other.orgId)).toEqual([]);
    const asOwner = managerMemberships(await loadMemberships(owner.client, owner.id))[0]!;
    for (const q of ["quill", "coastline", "INV-0412", "quayside"]) {
      const groups = await searchCompany(
        other.client,
        { organisationId: owner.orgId, access: asOwner.access, modules: ALL_MODULES_ON },
        searchWords(q),
      );
      expect(groups).toEqual([]);
    }
  });

  it("leaves out parts the company has switched off", async () => {
    await db.query("begin");
    await db.query("set local session_replication_role = replica");
    await db.query(
      "update public.organisations set billing_enabled = false, projects_enabled = false where id = $1",
      [owner.orgId],
    );
    await db.query("commit");
    expect(await find(owner, "coastline")).toEqual([]);
    expect(await find(owner, "INV-0412")).toEqual([]);
    expect(kinds(await find(owner, `quayside ${tag}`))).toEqual(["sites"]);
    expect(titles(await find(owner, "quill"), "people")).toHaveLength(2);
  });
});
