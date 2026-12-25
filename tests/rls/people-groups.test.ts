/**
 * Slice 4.3a, saved groups, against the real database (docs/PHASE_12_WAVE_4.md "4.3a"):
 * who makes and reads them; who is in one (branch, department with those under it, job title,
 * category, together); somebody new is in at once; a group gives nobody a row they couldn't read; a
 * policy sent to a group reaches who joins it later, and deleting the group stops that.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
let ikeja: string;
let lekki: string;
let sales: string;
let tills: string;
let counter = 0;
const people = {} as Record<"ada" | "bola" | "chi" | "gone", string>;

async function addWorker(fields: Record<string, unknown> = {}, site?: string): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `GR-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  if (site) {
    await db.query(
      `insert into public.worker_assignments (organisation_id, worker_id, site_id, effective_from)
       values ($1, $2, $3, '2025-01-06')`,
      [owner.orgId, data!.id, site],
    );
  }
  return data!.id;
}

const make = (client: Client, rules: Record<string, unknown>, org = owner.orgId) =>
  client
    .from("people_groups")
    .insert({ organisation_id: org, name: `Group ${randomUUID().slice(0, 4)}`, ...rules } as never)
    .select("id")
    .single();

const members = async (id: string, client: Client = owner.client) => {
  const { data, error } = await client.rpc("group_worker_ids", {
    p_organisation_id: owner.orgId,
    p_group_id: id,
  });
  expect(error).toBeNull();
  return [...(data ?? [])].sort();
};

beforeAll(async () => {
  loadLocalEnv();
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("gr-a", "Groups A");
  other = await createTenantUser("gr-b", "Groups B");
  for (const [key, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["ops", "ops_manager"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[key] = await createTestUser(`gr-${key}`, "Ada Okafor");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  const site = async (name: string) =>
    (
      await db.query<{ id: string }>(
        `insert into public.sites (organisation_id, name, kind) values ($1, $2, 'office') returning id`,
        [owner.orgId, name],
      )
    ).rows[0]!.id;
  [ikeja, lekki] = [await site("Ikeja"), await site("Lekki")];
  const dept = async (name: string, parent: string | null) =>
    (
      await db.query<{ id: string }>(
        "insert into public.departments (organisation_id, name, parent_id) values ($1, $2, $3) returning id",
        [owner.orgId, name, parent],
      )
    ).rows[0]!.id;
  sales = await dept("Sales", null);
  tills = await dept("Tills", sales);
  people.ada = await addWorker(
    { job_title: "Cashier", department_id: tills, category: "full_time" },
    ikeja,
  );
  people.bola = await addWorker(
    { job_title: "cashier", department_id: sales, category: "intern" },
    lekki,
  );
  people.chi = await addWorker({ job_title: "Driver" }, ikeja);
  people.gone = await addWorker(
    { job_title: "Cashier", status: "ended", end_date: "2025-03-01" },
    ikeja,
  );
});

afterAll(async () => {
  await db.end();
});

describe("who makes and reads a group", () => {
  it("lets owners, super admins, admins and HR make, change and delete one", async () => {
    for (const client of [
      owner.client,
      staff.superAdmin.client,
      staff.admin.client,
      staff.hr.client,
    ]) {
      const made = await make(client, { job_titles: ["Cashier"] });
      expect(made.error).toBeNull();
      const changed = await client
        .from("people_groups")
        .update({ job_titles: ["Driver"] })
        .eq("id", made.data!.id)
        .select("id");
      expect(changed.data).toHaveLength(1);
      const gone = await client.from("people_groups").delete().eq("id", made.data!.id).select("id");
      expect(gone.data).toHaveLength(1);
    }
  });

  it("lets an operations manager read them and nobody else", async () => {
    const made = await make(owner.client, { job_titles: ["Cashier"] });
    const read = async (client: Client) =>
      (await client.from("people_groups").select("id").eq("id", made.data!.id)).data?.length;
    expect(await read(staff.ops.client)).toBe(1);
    for (const client of [staff.finance.client, staff.lineManager.client, other.client]) {
      expect(await read(client)).toBe(0);
      expect(await members(made.data!.id, client)).toEqual([]);
      expect((await make(client, { job_titles: ["Cashier"] })).error?.code).toBe("42501");
    }
    expect((await make(staff.ops.client, { job_titles: ["Cashier"] })).error?.code).toBe("42501");
  });

  it("refuses a group with no rule, and another company's places and departments", async () => {
    expect((await make(owner.client, {})).error?.code).toBe("23514");
    const theirs = (
      await db.query<{ id: string }>(
        "insert into public.departments (organisation_id, name) values ($1, 'Theirs') returning id",
        [other.orgId],
      )
    ).rows[0]!.id;
    expect((await make(owner.client, { department_ids: [theirs] })).error?.code).toBe("MLGP1");
    expect((await make(owner.client, { site_ids: [randomUUID()] })).error?.code).toBe("MLGP1");
  });

  it("keeps an audit row", async () => {
    const made = await make(staff.hr.client, { job_titles: ["Cashier"] });
    const log = await db.query(
      "select actor_id from public.audit_log where entity = 'people_groups' and entity_id = $1",
      [made.data!.id],
    );
    expect(log.rows).toEqual([{ actor_id: staff.hr.id }]);
  });
});

describe("who is in a group", () => {
  const group = async (rules: Record<string, unknown>) => {
    const made = await make(owner.client, rules);
    expect(made.error).toBeNull();
    return made.data!.id;
  };

  it("matches a job title whatever its case and spacing, active people only", async () => {
    const id = await group({ job_titles: ["CASHIER"] });
    expect(await members(id)).toEqual([people.ada, people.bola].sort());
  });

  it("takes a department with those under it, a branch and a category", async () => {
    expect(await members(await group({ department_ids: [sales] }))).toEqual(
      [people.ada, people.bola].sort(),
    );
    expect(await members(await group({ department_ids: [tills] }))).toEqual([people.ada]);
    expect(await members(await group({ site_ids: [ikeja] }))).toEqual(
      [people.ada, people.chi].sort(),
    );
    expect(await members(await group({ categories: ["intern"] }))).toEqual([people.bola]);
  });

  it("needs every kind that is set, any one of each", async () => {
    const id = await group({ site_ids: [ikeja, lekki], job_titles: ["Cashier"] });
    expect(await members(id)).toEqual([people.ada, people.bola].sort());
    const both = await group({ site_ids: [ikeja], job_titles: ["Cashier"] });
    expect(await members(both)).toEqual([people.ada]);
    const joined = await addWorker({ job_title: "Cashier" }, ikeja);
    expect(await members(both)).toEqual([people.ada, joined].sort());
    await db.query(
      "update public.workers set status = 'ended', end_date = current_date where id = $1",
      [joined],
    );
    expect(await members(both)).toEqual([people.ada]);
  });

  it("sends a policy to a group, reaches who joins it later, and stops when the group goes", async () => {
    expect(
      (
        await owner.client.rpc("set_staff_part", {
          p_organisation_id: owner.orgId,
          p_part: "letters",
          p_enabled: true,
        })
      ).error,
    ).toBeNull();
    const template = await staff.hr.client.rpc("save_letter_template", {
      p_organisation_id: owner.orgId,
      p_name: "Till policy",
      p_kind: "confirm",
      p_private: false,
      p_is_contract: false,
      p_body: "Dear {{first_name}}, count the till.",
    });
    expect(template.error).toBeNull();
    const { id: templateId, version_id: versionId } = template.data as {
      id: string;
      version_id: string;
    };
    const id = await group({ site_ids: [ikeja], job_titles: ["Cashier"] });
    const who = {
      p_organisation_id: owner.orgId,
      p_template_id: templateId,
      p_audience: "group",
      p_office_ids: [id],
    };
    const preview = await staff.hr.client.rpc("letter_preview", who);
    expect(preview.error).toBeNull();
    expect((preview.data as { send: number }).send).toBe(1);
    expect(
      (await staff.hr.client.rpc("letter_preview", { ...who, p_office_ids: [randomUUID()] })).error
        ?.code,
    ).toBe("MLLT3");
    const sent = await staff.hr.client.rpc("send_letter", {
      ...who,
      p_version_id: versionId,
      p_new_joiners: true,
    });
    expect(sent.error).toBeNull();
    const joined = await addWorker({ job_title: "Cashier" }, ikeja);
    const notInIt = await addWorker({ job_title: "Driver" }, ikeja);
    expect((await admin.rpc("letters_daily")).error).toBeNull();
    const got = await db.query<{ worker_id: string }>(
      "select worker_id from public.letters where template_id = $1",
      [templateId],
    );
    const workers = got.rows.map((r) => r.worker_id);
    expect(workers).toContain(people.ada);
    expect(workers).toContain(joined);
    expect(workers).not.toContain(notInIt);
    expect((await owner.client.from("people_groups").delete().eq("id", id)).error).toBeNull();
    const send = await db.query<{ stopped: boolean }>(
      "select stopped_at is not null as stopped from public.policy_sends where template_id = $1",
      [templateId],
    );
    expect(send.rows).toEqual([{ stopped: true }]);
  });

  it("keeps a group a private letter follows to the owner and HR", async () => {
    const template = await staff.hr.client.rpc("save_letter_template", {
      p_organisation_id: owner.orgId,
      p_name: "Quiet policy",
      p_kind: "confirm",
      p_private: true,
      p_is_contract: false,
      p_body: "Dear {{first_name}}, read this.",
    });
    expect(template.error).toBeNull();
    const { id: templateId, version_id: versionId } = template.data as {
      id: string;
      version_id: string;
    };
    const id = await group({ job_titles: ["Cashier"] });
    const follows = () =>
      staff.admin.client.rpc("group_letter_follows", {
        p_organisation_id: owner.orgId,
        p_group_id: id,
      });
    expect((await follows()).data).toBe(false);
    const sent = await staff.hr.client.rpc("send_letter", {
      p_organisation_id: owner.orgId,
      p_template_id: templateId,
      p_version_id: versionId,
      p_audience: "group",
      p_office_ids: [id],
      p_new_joiners: true,
    });
    expect(sent.error).toBeNull();
    expect((await follows()).data).toBe(true);
    const audit = await db.query<{ group_id: string }>(
      "select after->>'group_id' as group_id from public.audit_log where entity = 'policy_sends' and entity_id = $1",
      [(sent.data as { policy_send_id: string }).policy_send_id],
    );
    expect(audit.rows).toEqual([{ group_id: id }]);

    const change = (who: TestUser, row: { name?: string; job_titles?: string[] }) =>
      who.client.from("people_groups").update(row).eq("id", id);
    expect((await change(staff.admin, { job_titles: ["Cashier", "Driver"] })).error?.code).toBe(
      "MLGP3",
    );
    expect((await staff.admin.client.from("people_groups").delete().eq("id", id)).error?.code).toBe(
      "MLGP3",
    );
    // A new name, and the same rule in other letters, change who gets nothing.
    expect(
      (await change(staff.admin, { name: "Cashiers again", job_titles: ["cashier"] })).error,
    ).toBeNull();
    expect((await change(staff.hr, { job_titles: ["Cashier", "Driver"] })).error).toBeNull();
    expect((await staff.hr.client.from("people_groups").delete().eq("id", id)).error).toBeNull();
  });

  it("checks job titles as it checks the name", async () => {
    for (const title of ["Call 08031234567", "<b>Cashier</b>", "Cash\tier"]) {
      const { error } = await owner.client
        .from("people_groups")
        .insert({ organisation_id: owner.orgId, name: "Odd titles", job_titles: [title] });
      expect(error?.code, title).toBe("MLGP1");
    }
  });
});
