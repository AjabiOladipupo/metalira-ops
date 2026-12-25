/**
 * Slice 4.5, ready-made reminders, against the real database (docs/PHASE_12_WAVE_4.md "4.5"): all
 * off at first; only an owner or an admin switches them, never through Lira; Home and the morning
 * email count the same; and a person is told once that their own paper expires soon.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { ALL_MODULES_ON } from "@/lib/modules";
import { plainSay } from "@/lib/words";
import { loadTodayList } from "@/server/home/today";
import { managerMemberships } from "@/server/identity/active-org";
import { loadMemberships } from "@/server/identity/session";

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

const today = lagosToday();
let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let companyAdmin: TestUser;
let hr: TestUser;
let person: string;

const set = (client: Client, kind: string, on = true, org = owner.orgId) =>
  client.rpc("set_reminder", { p_organisation_id: org, p_kind: kind, p_on: on });

const switches = async () =>
  (
    await db.query<{ reminders_on: string[] }>(
      "select reminders_on from public.organisations where id = $1",
      [owner.orgId],
    )
  ).rows[0]!.reminders_on;

async function home(user: TestUser | TenantUser) {
  const active = managerMemberships(await loadMemberships(user.client, user.id)).find(
    (m) => m.organisationId === owner.orgId,
  )!;
  const list = await loadTodayList({
    supabase: user.client,
    organisationId: owner.orgId,
    userId: user.id,
    access: active.access,
    modules: ALL_MODULES_ON,
    payCycleStartDay: 1,
    payDay: 28,
    say: plainSay,
  });
  expect(list.unavailable).toEqual([]);
  return list.rows.filter((r) => r.key.startsWith("remind_"));
}

const counts = async (keys: string[], user = owner.id) => {
  const { data, error } = await admin.rpc("reminder_digest_counts", {
    p_organisation_id: owner.orgId,
    p_user_id: user,
    p_keys: keys,
    p_decides_all: true,
    p_pay_start: `${today.slice(0, 7)}-01`,
    p_pay_end: `${today.slice(0, 7)}-28`,
  });
  expect(error).toBeNull();
  return data as Record<string, number>;
};

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("rm-a", `Reminders ${randomUUID().slice(0, 6)}`);
  other = await createTenantUser("rm-b", "Reminders B");
  companyAdmin = await createTestUser("rm-admin");
  hr = await createTestUser("rm-hr");
  for (const [user, role] of [
    [companyAdmin, "admin"],
    [hr, "hr"],
  ] as const) {
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role,
    });
    expect(error).toBeNull();
  }
  const made = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: "RM-00001",
      first_name: "Ada",
      last_name: "Quill",
      employment_type: "permanent",
      start_date: "2025-01-06",
    })
    .select("id")
    .single();
  expect(made.error).toBeNull();
  person = made.data!.id;
  const client = (
    await db.query<{ id: string }>(
      "insert into public.clients (organisation_id, name) values ($1, 'Harbour') returning id",
      [owner.orgId],
    )
  ).rows[0]!.id;
  const contract = (
    await db.query<{ id: string }>(
      `insert into public.contracts (organisation_id, client_id, name, type, start_date, end_date)
       values ($1, $2, 'Guards', 'manned_post', $3, $4) returning id`,
      [owner.orgId, client, addDays(today, -100), addDays(today, 20)],
    )
  ).rows[0]!.id;
  await db.query("update public.contracts set status = 'active' where id = $1", [contract]);
});

afterAll(async () => {
  await db.end();
});

describe("the switches", () => {
  it("starts with every reminder off and nothing on Home", async () => {
    expect(await switches()).toEqual([]);
    expect(await home(owner)).toEqual([]);
    expect(await counts(["contract_ending", "pay_details_missing"])).toEqual({});
  });

  it("are switched by owners and admins only, never through Lira or by hand", async () => {
    expect((await set(hr.client, "contract_ending")).error?.code).toBe("42501");
    expect((await set(other.client, "contract_ending")).error?.code).toBe("42501");
    expect((await set(owner.client, "nonsense")).error?.code).toBe("MLRN1");
    const lira = await owner.client
      .rpc("set_reminder", {
        p_organisation_id: owner.orgId,
        p_kind: "contract_ending",
        p_on: true,
      })
      .setHeader("x-metalira-lira-card", "1");
    expect(lira.error?.code).toBe("MLRN0");
    const direct = await owner.client
      .from("organisations")
      .update({ reminders_on: ["contract_ending"] })
      .eq("id", owner.orgId);
    expect(direct.error).not.toBeNull();
    expect(await switches()).toEqual([]);

    expect((await set(companyAdmin.client, "contract_ending")).data).toBe(true);
    expect((await set(owner.client, "contract_ending")).data).toBe(false);
    expect((await set(owner.client, "pay_details_missing")).data).toBe(true);
    expect(await switches()).toEqual(["contract_ending", "pay_details_missing"]);
    const logged = await db.query(
      `select 1 from public.audit_log
       where organisation_id = $1 and entity = 'organisations' and after ? 'reminders_on'
         and after -> 'reminders_on' ? 'contract_ending'`,
      [owner.orgId],
    );
    expect(logged.rowCount).toBeGreaterThan(0);
  });
});

describe("what a manager is told", () => {
  it("counts the same on Home and in the morning email", async () => {
    const rows = await home(owner);
    const figures = new Map(rows.map((r) => [r.key, r.figure]));
    expect(figures.get("remind_contracts")).toBe("1");
    // One person with no rate and no bank details, while the pay day is within 7 days.
    expect(["2", undefined]).toContain(figures.get("remind_pay"));
    expect(await counts(["contract_ending", "pay_details_missing"])).toEqual({
      contract_ending: 1,
      pay_no_rate: 1,
      pay_no_bank: 1,
    });
    // HR opens no client screen.
    expect((await home(hr)).map((r) => r.key)).not.toContain("remind_contracts");
  });

  it("answers the morning email's counts to the server only", async () => {
    const { error } = await owner.client.rpc("reminder_digest_counts", {
      p_organisation_id: owner.orgId,
      p_user_id: owner.id,
      p_keys: ["contract_ending"],
      p_decides_all: true,
    });
    expect(error?.code).toBe("42501");
  });

  it("names a place with no rota for next week, from Thursday", async () => {
    expect((await set(owner.client, "rota_unpublished")).error).toBeNull();
    const { data, error } = await owner.client.rpc("reminder_rota_places", {
      p_organisation_id: owner.orgId,
    });
    expect(error).toBeNull();
    // No shifts yet, so no place is in use.
    expect(data).toEqual({ count: 0, names: [] });
    expect(
      (await other.client.rpc("reminder_rota_places", { p_organisation_id: owner.orgId })).data,
    ).toEqual({ count: 0, names: [] });
  });
});

describe("a person's own paper", () => {
  const send = async () => {
    const { data, error } = await admin.rpc("send_document_expiry_reminders", { p_limit: 100 });
    expect(error).toBeNull();
    return (data as { organisationId: string }[]).filter((s) => s.organisationId === owner.orgId);
  };

  const paper = async (name: string, hrOnly: boolean, expires: string) => {
    const type = (
      await db.query<{ id: string }>(
        `insert into public.document_types (organisation_id, name, restricted, hr_only, created_by)
         values ($1, $2, $3, $3, $4) returning id`,
        [owner.orgId, name, hrOnly, owner.id],
      )
    ).rows[0]!.id;
    const file = randomUUID();
    await db.query(
      `with file as (
         insert into public.worker_document_files
           (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
         values ($1, $2, 'pdf', 'application/pdf', $3, 1024, $4, $5) returning id)
       insert into public.worker_documents
         (organisation_id, worker_id, document_type_id, file_id, source, status, created_by, expires_on)
       select $2, $6, $7, file.id, 'manager', 'active', $5, $8 from file`,
      [
        file,
        owner.orgId,
        `${owner.orgId}/${file}.pdf`,
        "a".repeat(64),
        owner.id,
        person,
        type,
        expires,
      ],
    );
  };

  it("is reminded once, only while the company has the switch on, and never for HR's own papers", async () => {
    await db.query("update public.organisations set documents_enabled = true where id = $1", [
      owner.orgId,
    ]);
    await paper("Licence", false, addDays(today, 10));
    await paper("Far off", false, addDays(today, 200));
    await paper("For HR", true, addDays(today, 10));
    expect(await send()).toEqual([]);
    expect((await set(owner.client, "document_expiring")).error).toBeNull();
    expect(await send()).toHaveLength(1);
    expect(await send()).toEqual([]);
    const items = await db.query<{ title: string; body: string }>(
      "select title, body from public.inbox_items where worker_id = $1 and kind = 'document_expiring'",
      [person],
    );
    expect(items.rows).toHaveLength(1);
    expect(items.rows[0]!.body).not.toContain("Licence");
    // Only owners and HR read which paper it was.
    const read = (who: Client) =>
      who.from("document_expiry_reminders").select("id").eq("organisation_id", owner.orgId);
    expect((await read(hr.client)).data).toHaveLength(1);
    expect((await read(companyAdmin.client)).data).toHaveLength(0);
    expect((await read(other.client)).data).toHaveLength(0);
    const guard = await db
      .query("delete from public.document_expiry_reminders where organisation_id = $1", [
        owner.orgId,
      ])
      .then(
        () => null,
        (e: { code: string }) => e.code,
      );
    expect(guard).toBe("MLRN2");
  });

  it("can't be run by a signed-in person", async () => {
    const { error } = await owner.client.rpc("send_document_expiry_reminders", { p_limit: 5 });
    expect(error?.code).toBe("42501");
  });
});
