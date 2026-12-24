/**
 * Slice 2.2a, letters, against the real database (docs/PHASE_12_WAVE_2.md "2.2a"):
 * - who writes, sends, sees and opens which letter, through every route: tables, lists, log, exports;
 * - blanks come from the record when it is sent, in one pass; a missing one stops the send, or leaves only
 *   that person out;
 * - what was signed never changes, by any writer; the signature needs the PDF they were shown, their name
 *   and the server's check of their PIN, for that session, once;
 * - nobody handles their own; leavers, people who join, reminders, paper, a letter that replaces another;
 * - a signed copy in Documents under a type nobody can open to more;
 * - off, Lira, limits, deletion, no pay rate touched, and 1,500 people.
 */
import { createHash, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";

import { createClient } from "@supabase/supabase-js";
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  freshSession,
  insertMembership,
  loadLocalEnv,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const today = lagosToday();
const FIGURE = "150,000";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
type Login = { client: Client; userId: string; email: string };
const people = {} as Record<"musa" | "chidi" | "ngozi", string>;
const logins = {} as Record<"musa" | "chidi", Login>;
const templates = {} as Record<"contract" | "warning" | "policy" | "secretPolicy", string>;
let department: string;
let subDepartment: string;
let counter = 0;
let letters = 0;

const sha = (b: Buffer | string) => createHash("sha256").update(b).digest("hex");

async function addWorker(org: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: org,
      staff_id: `LT-${String(counter).padStart(5, "0")}`,
      first_name: "Person",
      last_name: `Number ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function workerLogin(org: string, workerId: string): Promise<Login> {
  const email = `rls-lt-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const created = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  expect(created.error).toBeNull();
  const membership = await admin.from("memberships").insert({
    organisation_id: org,
    user_id: created.data.user!.id,
    role: "worker",
    worker_id: workerId,
  });
  expect(membership.error).toBeNull();
  await markPasswordTrusted(created.data.user!.id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return { client, userId: created.data.user!.id, email };
}

const pay = (org: string, workerId: string, basic = 15_000_000) =>
  db.query(
    `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo,
       other_allowances_kobo, effective_from) values ($1, $2, 'monthly', $3, 0, 0, 0, '2025-01-06')`,
    [org, workerId, basic],
  );

interface TemplateFields {
  name: string;
  kind: "sign" | "confirm";
  isPrivate: boolean;
  contract: boolean;
  body: string;
  id: string;
}
const save = (client: Client, f: Partial<TemplateFields>, org = owner.orgId) =>
  client.rpc("save_letter_template", {
    p_organisation_id: org,
    p_template_id: f.id,
    p_name:
      f.name ??
      `Letter ${randomUUID().replace(/[^a-f]/g, "")} ${(letters += 1)
        .toString()
        .split("")
        .map((d) => "abcdefghij"[Number(d)])
        .join("")}`,
    p_kind: f.kind ?? "sign",
    p_private: f.isPrivate ?? true,
    p_is_contract: f.contract ?? false,
    p_body: f.body ?? "Dear {{first_name}}, this is a letter.",
  });

async function template(f: Partial<TemplateFields>, by: Client = staff.hr.client) {
  const { data, error } = await save(by, f);
  expect(error).toBeNull();
  return data as { id: string; version_id: string; version: number };
}

const versionOf = async (templateId: string) =>
  (
    await db.query<{ id: string }>(
      "select id from public.letter_template_versions where template_id = $1 order by version desc limit 1",
      [templateId],
    )
  ).rows[0]!.id;

interface SendFields {
  to: string[];
  audience: string;
  departments: string[];
  categories: string[];
  dueDays: number;
  joiners: boolean;
  leaveOut: boolean;
  replaces: string;
  version: string;
}
async function send(client: Client, templateId: string, f: Partial<SendFields>) {
  return client.rpc("send_letter", {
    p_organisation_id: owner.orgId,
    p_template_id: templateId,
    p_version_id: f.version ?? (await versionOf(templateId)),
    p_audience: f.audience ?? "people",
    p_worker_ids: f.to,
    p_department_ids: f.departments,
    p_categories: f.categories as never,
    p_due_days: f.dueDays,
    p_new_joiners: f.joiners,
    p_leave_out_missing: f.leaveOut,
    p_replaces: f.replaces,
  });
}

/** The newest letter of a template for a person. */
const letterOf = async (templateId: string, workerId: string) =>
  (
    await db.query<{ id: string; status: string; policy_send_id: string | null }>(
      "select id, status, policy_send_id from public.letters where template_id = $1 and worker_id = $2 order by sent_at desc, id limit 1",
      [templateId, workerId],
    )
  ).rows[0];

async function sent(templateId: string, workerId: string, f: Partial<SendFields> = {}) {
  const { error } = await send(staff.hr.client, templateId, { to: [workerId], ...f });
  expect(error).toBeNull();
  return (await letterOf(templateId, workerId))!.id;
}

const statusOf = async (id: string) =>
  (await db.query<{ s: string }>("select status as s from public.letters where id = $1", [id]))
    .rows[0]!.s;

/** What the server does when a letter is opened: store a PDF once and record its fingerprint. */
async function makePdf(letterId: string, which: "sent" | "signed" = "sent", org = owner.orgId) {
  const bytes = Buffer.from(`%PDF-1.4\n${which} ${letterId}\n%%EOF\n`);
  await admin.storage
    .from("staff-letters")
    .upload(`${org}/${letterId}-${which}.pdf`, bytes, { contentType: "application/pdf" });
  const { data, error } = await admin.rpc("record_letter_pdf", {
    p_organisation_id: org,
    p_letter_id: letterId,
    p_which: which,
    p_sha256: sha(bytes),
    p_size_bytes: bytes.length,
  });
  expect(error).toBeNull();
  expect(data).toBe(sha(bytes));
  return sha(bytes);
}

async function sessionOf(client: Client): Promise<string> {
  const token = (await client.auth.getSession()).data.session!.access_token;
  return (
    JSON.parse(Buffer.from(token.split(".")[1]!, "base64url").toString()) as { session_id: string }
  ).session_id;
}

const checked = async (by: Login, letterId: string, how = "pin", org = owner.orgId) =>
  admin.rpc("record_letter_check", {
    p_organisation_id: org,
    p_letter_id: letterId,
    p_user_id: by.userId,
    p_session_id: await sessionOf(by.client),
    p_checked_with: how,
  });

const nameOf = async (workerId: string) =>
  (
    await db.query<{ n: string }>(
      "select first_name || ' ' || last_name as n from public.workers where id = $1",
      [workerId],
    )
  ).rows[0]!.n;

const signCall = (client: Client, letterId: string, pdf: string, name: string, agreed = true) =>
  client.rpc("sign_letter", {
    p_organisation_id: owner.orgId,
    p_letter_id: letterId,
    p_pdf_sha256: pdf,
    p_typed_name: name,
    p_agreed: agreed,
  });

/** Opens, checks and signs. */
async function sign(by: Login, letterId: string, workerId: string) {
  const pdf = await makePdf(letterId);
  expect((await checked(by, letterId)).error).toBeNull();
  const r = await signCall(by.client, letterId, pdf, await nameOf(workerId));
  expect(r.error).toBeNull();
  expect(r.data).toBe("signed");
  return pdf;
}

const list = async (client: Client, extra: Record<string, unknown> = {}) => {
  const { data, error } = await client.rpc("letters_list", {
    p_organisation_id: owner.orgId,
    p_list: "all",
    p_limit: 200,
    ...extra,
  });
  return {
    error,
    ids: ((data as { rows: { id: string }[] } | null)?.rows ?? []).map((r) => r.id),
    data: data as { counts: Record<string, number>; total: number } | null,
  };
};

const asManager = (client: Client, fn: string, args: Record<string, unknown>) =>
  client.rpc(
    fn as never,
    { p_organisation_id: owner.orgId, ...args } as never,
  ) as unknown as PromiseLike<{
    data: unknown;
    error: { code: string; message: string } | null;
  }>;

const setPart = (client: Client, org: string, part: string, on: boolean) =>
  client.rpc("set_staff_part", { p_organisation_id: org, p_part: part, p_enabled: on });

/** An accepted clock-in link: the manager's login speaks for the record too (MC.1). */
async function linkManager(user: TestUser, workerId: string) {
  await db.query("set session_replication_role = replica");
  try {
    await db.query(
      `insert into public.manager_clock_links
         (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at, accepted_at)
       select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days', null
       from public.memberships m where m.organisation_id = $1 and m.user_id = $3`,
      [owner.orgId, workerId, user.id, owner.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [workerId],
    );
    await db.query(
      "update public.memberships set worker_id = $3 where organisation_id = $1 and user_id = $2",
      [owner.orgId, user.id, workerId],
    );
  } finally {
    await db.query("set session_replication_role = origin");
  }
}

/** A client whose requests say they come from a card Lira's person confirmed. */
async function throughLira(client: Client): Promise<Client> {
  const env = loadLocalEnv();
  const token = (await client.auth.getSession()).data.session!.access_token;
  return createClient(env.apiUrl, env.publishableKey, {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { headers: { Authorization: `Bearer ${token}`, "x-metalira-lira-card": randomUUID() } },
  }) as unknown as Client;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("lt-owner", "Letters Org");
  other = await createTenantUser("lt-other", "Other Letters Org");
  await db.query("update public.profiles set full_name = 'Ada Owner' where user_id = any($1)", [
    [owner.id, other.id],
  ]);
  const roles = {
    superAdmin: "super_admin",
    hr: "hr",
    admin: "admin",
    ops: "ops_manager",
    finance: "finance",
    lineManager: "line_manager",
  } as const;
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`lt-${key}`, `Mgr ${key}`);
    await db.query(
      `insert into public.profiles (user_id, full_name) values ($1, $2)
       on conflict (user_id) do update set full_name = excluded.full_name`,
      [staff[key].id, `Mgr ${key}`],
    );
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
  const lm = await db.query<{ id: string }>(
    "select id from public.memberships where organisation_id = $1 and user_id = $2",
    [owner.orgId, staff.lineManager.id],
  );
  const dep = await db.query<{ id: string }>(
    "insert into public.departments (organisation_id, name) values ($1, 'Guards') returning id",
    [owner.orgId],
  );
  department = dep.rows[0]!.id;
  const sub = await db.query<{ id: string }>(
    "insert into public.departments (organisation_id, name, parent_id) values ($1, 'Night guards', $2) returning id",
    [owner.orgId, department],
  );
  subDepartment = sub.rows[0]!.id;
  people.musa = await addWorker(owner.orgId, {
    first_name: "Musa",
    last_name: "Ibrahim",
    job_title: "Guard",
    department_id: subDepartment,
    line_manager_membership_id: lm.rows[0]!.id,
  });
  people.chidi = await addWorker(owner.orgId, {
    first_name: "Chídì",
    last_name: "Okeke",
    job_title: "Cleaner",
  });
  people.ngozi = await addWorker(owner.orgId, { first_name: "Ngozi", last_name: "Bello" });
  await pay(owner.orgId, people.musa);
  await pay(owner.orgId, people.chidi, 9_000_000);
  logins.musa = await workerLogin(owner.orgId, people.musa);
  logins.chidi = await workerLogin(owner.orgId, people.chidi);
  for (const t of [owner, other]) {
    for (const part of ["letters", "documents"]) {
      expect((await setPart(t.client, t.orgId, part, true)).error).toBeNull();
    }
  }
  templates.contract = (
    await template({
      name: "Employment contract",
      contract: true,
      body: "Dear {{full_name}},\n\nYou work as {{job_title}} from {{start_date}} for {{pay}}.\n\n{{signed_by}}",
    })
  ).id;
  templates.warning = (await template({ name: "Final warning" })).id;
  templates.policy = (
    await template({
      name: "Leave policy",
      kind: "confirm",
      isPrivate: false,
      body: "Ask 14 days before.",
    })
  ).id;
  templates.secretPolicy = (
    await template({ name: "Lay-off notice", kind: "confirm", body: "Read this, {{first_name}}." })
  ).id;
});

afterAll(async () => {
  await db?.end();
});

describe("who sees what", () => {
  const ids = {} as Record<"contract" | "policy" | "secretPolicy", string>;
  beforeAll(async () => {
    ids.contract = await sent(templates.contract, people.musa);
    ids.policy = await sent(templates.policy, people.musa);
    ids.secretPolicy = await sent(templates.secretPolicy, people.musa);
    await sign(logins.musa, ids.contract, people.musa);
    // On file in Documents too, where an admin mustn't meet it either.
    await fileCopy(ids.contract);
  });

  it.each([
    ["owner", { contract: "text", policy: "text", secretPolicy: "text" }],
    ["superAdmin", { contract: "text", policy: "text", secretPolicy: "text" }],
    ["hr", { contract: "text", policy: "text", secretPolicy: "text" }],
    ["admin", { contract: null, policy: "row", secretPolicy: null }],
    ["ops", { contract: null, policy: "row", secretPolicy: null }],
    ["finance", { contract: null, policy: null, secretPolicy: null }],
    ["lineManager", { contract: null, policy: null, secretPolicy: null }],
    ["other", { contract: null, policy: null, secretPolicy: null }],
    ["musa", { contract: "text", policy: "text", secretPolicy: "text" }],
    ["chidi", { contract: null, policy: null, secretPolicy: null }],
  ] as const)("%s", async (who, may) => {
    const own = who === "musa" || who === "chidi";
    const client =
      who === "owner"
        ? owner.client
        : who === "other"
          ? other.client
          : own
            ? logins[who].client
            : staff[who].client;
    for (const key of Object.keys(ids) as (keyof typeof ids)[]) {
      const row = await client.from("letters").select("id").eq("id", ids[key]);
      expect(row.data!.length === 1, `${key} row`).toBe(may[key] !== null);
      const text = await client
        .from("letter_contents")
        .select("letter_id")
        .eq("letter_id", ids[key]);
      // By their own session only the person reads the text; a manager's opening goes through the file.
      expect(text.data!.length === 1, `${key} text`).toBe(own && may[key] === "text");
      const file = await client.rpc("open_letter_file", {
        p_organisation_id: owner.orgId,
        p_letter_id: ids[key],
        p_which: "sent",
        p_own: own,
      });
      expect(!file.error, `${key} file`).toBe(may[key] === "text");
      const facts = await client.rpc("letter_facts", {
        p_organisation_id: owner.orgId,
        p_letter_id: ids[key],
      });
      expect(!facts.error, `${key} facts`).toBe(!own && may[key] !== null);
    }
    const direct = await client.storage
      .from("staff-letters")
      .download(`${owner.orgId}/${ids.contract}-sent.pdf`);
    expect(direct.error).not.toBeNull();
  });

  it("an admin and an ops manager find no salary, and no sign that a private letter exists, anywhere", async () => {
    for (const who of ["admin", "ops"] as const) {
      const c = staff[who].client;
      const seen = [
        await c.from("letters").select("*"),
        await c.from("letter_contents").select("*"),
        await c.from("letter_signatures").select("*"),
        await c.from("letter_templates").select("*"),
        await c.from("letter_template_versions").select("*"),
        await c.from("policy_sends").select("*"),
        await c.from("audit_log").select("*").like("action", "letter%"),
        await c.rpc("letters_list", { p_organisation_id: owner.orgId, p_list: "all" }),
        await c.rpc("letters_by_template", { p_organisation_id: owner.orgId }),
        await c.rpc("letter_sends", { p_organisation_id: owner.orgId }),
        await c.from("inbox_items").select("*").in("kind", ["letter", "letter_reminder"]),
        await c
          .from("audit_log")
          .select("*")
          .eq("entity", "inbox_items")
          .or("after->>kind.eq.letter,after->>kind.eq.letter_reminder"),
        await c.from("document_types").select("*").eq("for_letters", true),
        await c.rpc("person_documents", {
          p_organisation_id: owner.orgId,
          p_worker_id: people.musa,
        }),
        await c.rpc("unanswered_letters", { p_organisation_id: owner.orgId }),
        await c.rpc("change_history", { p_organisation_id: owner.orgId } as never),
      ].map((r) => JSON.stringify(r.data));
      for (const text of seen) {
        expect(text ?? "").not.toMatch(
          /150,000|15000000|Employment contract|Final warning|Lay-off/,
        );
      }
      expect(seen[0]).toContain("Leave policy");
    }
    const log = await staff.admin.client
      .from("audit_log")
      .select("entity_id")
      .in("entity_id", [ids.contract, ids.secretPolicy]);
    expect(log.data).toEqual([]);
    const open = await staff.admin.client
      .from("audit_log")
      .select("action")
      .eq("entity_id", ids.policy);
    expect(open.data!.map((r) => r.action)).toContain("letter.sent");
  });

  it("the change log holds only that something happened, for owners too", async () => {
    const { rows } = await db.query<{ t: string }>(
      `select a.action || ' ' || coalesce(a.before::text, '') || coalesce(a.after::text, '') || coalesce(a.reason, '') as t
       from public.audit_log a where a.organisation_id = $1 and a.action like 'letter%'`,
      [owner.orgId],
    );
    expect(rows.length).toBeGreaterThan(8);
    for (const r of rows) {
      expect(r.t).not.toMatch(
        /150,000|Dear|Employment contract|Final warning|body|sha256|typed_name/,
      );
    }
    const seen = await owner.client
      .from("audit_log")
      .select("action")
      .eq("entity_id", ids.contract);
    expect(seen.data!.map((r) => r.action)).toEqual(
      expect.arrayContaining(["letter.sent", "letter.signed", "letter.opened"]),
    );
  });

  it("the notice in the app says nothing of the letter", async () => {
    const { rows } = await db.query<{ t: string }>(
      "select title || ' ' || body as t from public.inbox_items where worker_id = $1 and kind = 'letter'",
      [people.musa],
    );
    expect(rows.length).toBeGreaterThan(2);
    for (const r of rows)
      expect(r.t).toMatch(/^You have a letter to (sign|read) Open it in the app\.$/);
  });

  it("no direct write by anyone, the secret key included", async () => {
    for (const c of [owner.client, staff.hr.client, logins.musa.client, admin]) {
      for (const t of [
        "letters",
        "letter_templates",
        "letter_template_versions",
        "policy_sends",
        "letter_signatures",
      ] as const) {
        expect(
          (await c.from(t).delete().eq("organisation_id", owner.orgId)).error,
          t,
        ).not.toBeNull();
        expect(
          (await c.from(t).insert({ organisation_id: owner.orgId } as never)).error,
          t,
        ).not.toBeNull();
      }
      expect(
        (await c.from("letter_contents").update({ body: "x" }).eq("letter_id", ids.contract)).error,
      ).not.toBeNull();
    }
  });
});

describe("wording", () => {
  it("only an owner, a super admin and HR write it", async () => {
    for (const c of [owner.client, staff.superAdmin.client, staff.hr.client]) {
      expect((await save(c, {})).error).toBeNull();
    }
    for (const c of [
      staff.admin.client,
      staff.ops.client,
      staff.finance.client,
      logins.musa.client,
      other.client,
    ]) {
      expect((await save(c, { kind: "confirm", isPrivate: false, body: "x" })).error?.code).toBe(
        "42501",
      );
    }
  });

  it.each([
    ["an unknown blank", { body: "Hi {{salary}}" }],
    ["an open brace", { body: "Hi {{full_name}" }],
    ["nested braces", { body: "Hi {{{full_name}}}" }],
    ["a personal blank in a policy", { kind: "confirm", body: "For {{job_title}}" }],
    ["pay in a policy", { kind: "confirm", body: "You get {{pay}}" }],
    ["pay in a letter that isn't private", { isPrivate: false, body: "You get {{pay}}" }],
    ["a typed amount in one that isn't private", { isPrivate: false, body: "You get ₦150,000" }],
    ["NGN typed", { isPrivate: false, body: "You get NGN 5000" }],
    ["naira in words", { isPrivate: false, body: "You get 5000 naira" }],
    ["nothing", { body: "  \n " }],
    ["too long", { body: "a".repeat(20_001) }],
  ] as const)("refuses %s", async (_what, f) => {
    expect((await save(staff.hr.client, f)).error?.code).toBe("MLLT3");
  });

  it("a name with an amount in it is refused", async () => {
    expect((await save(staff.hr.client, { name: "Raise to 200,000" })).error?.code).toBe("23514");
  });

  it("a change is a new version; a sent letter keeps its own text and version", async () => {
    const t = await template({ body: "One {{first_name}}" });
    const id = await sent(t.id, people.ngozi);
    const before = (
      await db.query("select * from public.letter_contents where letter_id = $1", [id])
    ).rows[0];
    const next = (
      await save(staff.hr.client, { id: t.id, name: "Renamed", body: "Two {{first_name}}" })
    ).data as { version: number };
    expect(next.version).toBe(2);
    expect(
      (await db.query("select * from public.letter_contents where letter_id = $1", [id])).rows[0],
    ).toEqual(before);
    expect(before!.body).toBe("One Ngozi");
    const again = (
      await save(staff.hr.client, { id: t.id, name: "Renamed", body: "Two {{first_name}}" })
    ).data as { version: number };
    expect(again.version).toBe(2);
    // Sending what was looked at before the change is refused.
    const old = await send(staff.hr.client, t.id, { to: [people.chidi], version: t.version_id });
    expect(old.error?.code).toBe("MLLT5");
  });

  it("a part still to write stops the send", async () => {
    const t = await template({ body: "Notice: [Write the notice period]" });
    expect((await send(staff.hr.client, t.id, { to: [people.chidi] })).error?.code).toBe("MLLT3");
  });

  it("50 at most, and archived ones aren't sent", async () => {
    const t = await template({});
    expect(
      (
        await staff.hr.client.rpc("archive_letter_template", {
          p_organisation_id: owner.orgId,
          p_template_id: t.id,
          p_archive: true,
        })
      ).error,
    ).toBeNull();
    expect((await send(staff.hr.client, t.id, { to: [people.chidi] })).error?.code).toBe("MLLT2");
    await db.query("begin");
    try {
      await db.query(
        `insert into public.letter_templates (organisation_id, name, kind, created_by)
         select $1, 'Fill ' || g, 'sign', $2 from generate_series(1, 60) g`,
        [owner.orgId, owner.id],
      );
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({
          sub: staff.hr.id,
          role: "authenticated",
          session_id: await sessionOf(staff.hr.client),
        }),
      ]);
      await expect(
        db.query("select public.save_letter_template($1, 'One more', 'sign', true, false, 'x')", [
          owner.orgId,
        ]),
      ).rejects.toMatchObject({ code: "MLLT9" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("sending", () => {
  it("fills every blank from the record as it is then, in one pass", async () => {
    // A job title that looks like a blank must not pull the pay in.
    const w = await addWorker(owner.orgId, {
      first_name: "Tunde",
      last_name: "Ade",
      job_title: "Guard {{pay}}",
      department_id: department,
      line_manager_worker_id: people.musa,
    });
    await db.query(
      "update public.organisations set address = '1 Main Road, Lagos', legal_name = 'Letters Org Ltd' where id = $1",
      [owner.orgId],
    );
    await pay(owner.orgId, w, 7_654_321);
    const t = await template({
      body: "{{full_name}}|{{first_name}}|{{job_title}}|{{department}}|{{start_date}}|{{line_manager}}|{{pay}}|{{company_name}}|{{company_address}}|{{letter_date}}|{{signed_by}}",
    });
    const id = await sent(t.id, w);
    const { rows } = await db.query<{ body: string; body_sha256: string }>(
      "select body, body_sha256 from public.letter_contents where letter_id = $1",
      [id],
    );
    const [y, m, d] = today.split("-").map(Number);
    const month = new Date(Date.UTC(y!, m! - 1, d)).toLocaleString("en-GB", {
      month: "long",
      timeZone: "UTC",
    });
    expect(rows[0]!.body).toBe(
      `Tunde Ade|Tunde|Guard pay|Guards|6 January 2025|Musa Ibrahim|₦76,543.21 a month|Letters Org Ltd|1 Main Road, Lagos|${d} ${month} ${y}|Mgr hr`,
    );
    expect(rows[0]!.body_sha256).toBe(sha(rows[0]!.body));
    await db.query("update public.workers set job_title = 'Boss' where id = $1", [w]);
    const after = await db.query("select body from public.letter_contents where letter_id = $1", [
      id,
    ]);
    expect(after.rows[0]!.body).toBe(rows[0]!.body);
  });

  it("a missing detail stops it by name, and can be left out", async () => {
    const t = await template({ body: "{{first_name}} {{job_title}} {{pay}}" });
    const one = await send(staff.hr.client, t.id, { to: [people.ngozi] });
    expect(one.error?.code).toBe("MLLT4");
    expect(one.error?.message).toBe(
      "Ngozi Bello has no job title or pay rate. Add it on their page, or send to the others.",
    );
    const both = await send(staff.hr.client, t.id, { to: [people.ngozi, people.musa] });
    expect(both.error?.code).toBe("MLLT4");
    expect(await letterOf(t.id, people.musa)).toBeUndefined();
    const preview = await staff.hr.client.rpc("letter_preview", {
      p_organisation_id: owner.orgId,
      p_template_id: t.id,
      p_audience: "people",
      p_worker_ids: [people.ngozi, people.musa],
    });
    expect(preview.data).toMatchObject({
      send: 1,
      missing: 1,
      missing_people: [
        { worker_id: people.ngozi, name: "Ngozi Bello", missing: ["job title", "pay rate"] },
      ],
      example: {
        name: "Musa Ibrahim",
        body: "Musa Guard ₦150,000 a month",
        pay: "₦150,000 a month",
      },
    });
    const others = await send(staff.hr.client, t.id, {
      to: [people.ngozi, people.musa],
      leaveOut: true,
    });
    expect(others.data).toMatchObject({ sent: 1, missing: 1 });
    expect(await letterOf(t.id, people.ngozi)).toBeUndefined();
  });

  it("says who can't sign in to the app", async () => {
    const preview = await staff.hr.client.rpc("letter_preview", {
      p_organisation_id: owner.orgId,
      p_template_id: templates.warning,
      p_audience: "people",
      p_worker_ids: [people.ngozi, people.musa],
    });
    expect(preview.data).toMatchObject({
      no_login: 1,
      no_login_people: [{ worker_id: people.ngozi }],
    });
  });

  it("admins and ops managers send only what people read, and never a private one", async () => {
    for (const who of ["admin", "ops"] as const) {
      const w = await addWorker(owner.orgId);
      expect((await send(staff[who].client, templates.policy, { to: [w] })).error).toBeNull();
      for (const t of ["contract", "warning", "secretPolicy"] as const) {
        expect((await send(staff[who].client, templates[t], { to: [w] })).error?.code).toBe(
          "MLLT2",
        );
        const p = await staff[who].client.rpc("letter_preview", {
          p_organisation_id: owner.orgId,
          p_template_id: templates[t],
          p_audience: "people",
          p_worker_ids: [w],
        });
        expect(p.error?.code).toBe("MLLT2");
      }
    }
    for (const c of [
      staff.finance.client,
      staff.lineManager.client,
      logins.musa.client,
      other.client,
    ]) {
      expect((await send(c, templates.policy, { to: [people.ngozi] })).error?.code).toBe("42501");
    }
  });

  it("people of another company, leavers and people who have it waiting are left out", async () => {
    const t = await template({});
    const theirs = await addWorker(other.orgId);
    expect((await send(staff.hr.client, t.id, { to: [theirs] })).error?.code).toBe("MLLT2");
    const left = await addWorker(owner.orgId);
    await db.query("update public.workers set status = 'ended', end_date = $2 where id = $1", [
      left,
      today,
    ]);
    await sent(t.id, people.ngozi);
    const r = await send(staff.hr.client, t.id, { to: [left, people.ngozi, people.chidi] });
    expect(r.data).toMatchObject({ sent: 1, left: 1, waiting: 1 });
  });

  it("two sends at once give one letter", async () => {
    const t = await template({});
    const r = await Promise.all(
      [1, 2].map(() => send(staff.hr.client, t.id, { to: [people.chidi] })),
    );
    expect(r.filter((x) => !x.error)).toHaveLength(1);
  });

  it("a letter to sign never goes to a group; dates and numbers are checked", async () => {
    expect(
      (await send(staff.hr.client, templates.warning, { audience: "everyone" })).error?.code,
    ).toBe("MLLT3");
    expect(
      (await send(staff.hr.client, templates.policy, { to: [people.chidi], dueDays: 0 })).error
        ?.code,
    ).toBe("MLLT3");
    expect((await send(staff.hr.client, templates.policy, { to: [] })).error?.code).toBe("MLLT9");
    expect(
      (
        await send(staff.hr.client, templates.policy, {
          audience: "departments",
          departments: [randomUUID()],
        })
      ).error?.code,
    ).toBe("MLLT3");
  });
});

describe("signing", () => {
  it("keeps what they saw: name, time, fingerprints, session; twice pressed is signed once", async () => {
    const id = await sent(templates.warning, people.musa);
    const pdf = await makePdf(id);
    await checked(logins.musa, id);
    const name = "  musa   IBRAHIM ";
    const both = await Promise.all([
      signCall(logins.musa.client, id, pdf, name),
      signCall(logins.musa.client, id, pdf, name),
    ]);
    expect(both.map((r) => r.data).sort()).toEqual(["already", "signed"]);
    const { rows } = await db.query(
      `select s.*, c.sent_pdf_sha256, c.body_sha256 as now_sha, c.body from public.letter_signatures s
       join public.letter_contents c on c.letter_id = s.letter_id where s.letter_id = $1`,
      [id],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      answer: "signed",
      typed_name: "musa IBRAHIM",
      statement: "I agree to this letter",
      pdf_sha256: pdf,
      sent_pdf_sha256: pdf,
      checked_with: "pin",
      user_id: logins.musa.userId,
      session_id: await sessionOf(logins.musa.client),
      signed_in_with: "password",
    });
    expect(rows[0]!.body_sha256).toBe(sha(rows[0]!.body));
    expect(rows[0]!.now_sha).toBe(rows[0]!.body_sha256);
  });

  it("accents and order in a typed name don't matter; another name does", async () => {
    const id = await sent((await template({})).id, people.chidi);
    const pdf = await makePdf(id);
    await checked(logins.chidi, id);
    const wrong = await signCall(logins.chidi.client, id, pdf, "Musa Ibrahim");
    expect(wrong.error?.code).toBe("MLLT7");
    expect((await signCall(logins.chidi.client, id, pdf, "")).error?.code).toBe("MLLT7");
    expect((await signCall(logins.chidi.client, id, pdf, "Okeke Chidi")).data).toBe("signed");
  });

  it("needs the PDF they were shown, the tick, and the server's check of this letter, session and minute", async () => {
    const id = await sent((await template({})).id, people.musa);
    const name = "Musa Ibrahim";
    const c = logins.musa.client;
    expect((await signCall(c, id, sha("nothing"), name)).error?.code).toBe("MLLT6");
    const pdf = await makePdf(id);
    expect((await signCall(c, id, sha("another"), name)).error?.code).toBe("MLLT6");
    expect((await signCall(c, id, pdf, name, false)).error?.code).toBe("MLLT7");
    expect((await signCall(c, id, pdf, name)).error?.code).toBe("MLLT7");
    // The check of another letter.
    const second = await sent((await template({})).id, people.musa);
    await checked(logins.musa, second);
    expect((await signCall(c, id, pdf, name)).error?.code).toBe("MLLT7");
    // Another session of the same login.
    const elsewhere = await freshSession(logins.musa.email);
    await checked({ ...logins.musa, client: elsewhere }, id);
    expect((await signCall(c, id, pdf, name)).error?.code).toBe("MLLT7");
    // Too long ago.
    await checked(logins.musa, id);
    await db.query(
      "update private.letter_checks set at = now() - interval '4 minutes' where letter_id = $1",
      [id],
    );
    expect((await signCall(c, id, pdf, name)).error?.code).toBe("MLLT7");
    // Nobody signed in can say it was checked, and the server only for the person themselves.
    const self = await logins.musa.client.rpc("record_letter_check", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
      p_user_id: logins.musa.userId,
      p_session_id: await sessionOf(c),
      p_checked_with: "pin",
    });
    expect(self.error?.code).toBe("42501");
    expect((await checked(logins.chidi, id)).error?.code).toBe("MLLT2");
    expect((await checked(logins.musa, id, "password")).error?.code).toBe("MLLT2");
    expect(await statusOf(id)).toBe("sent");
  });

  it("nobody else answers it: another person, HR, an owner, another company", async () => {
    const id = await sent((await template({})).id, people.musa);
    const pdf = await makePdf(id);
    for (const c of [logins.chidi.client, staff.hr.client, owner.client, other.client]) {
      expect((await signCall(c, id, pdf, "Musa Ibrahim")).error).not.toBeNull();
      const r = await c.rpc("decline_letter", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_reason: "No",
      });
      expect(r.error).not.toBeNull();
    }
    expect(await statusOf(id)).toBe("sent");
  });

  it("a session ended half way signs nothing", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Sade", last_name: "Cole" });
    const login = await workerLogin(owner.orgId, w);
    const id = await sent(templates.warning, w);
    const pdf = await makePdf(id);
    await checked(login, id);
    await db.query("delete from auth.sessions where user_id = $1", [login.userId]);
    expect((await signCall(login.client, id, pdf, "Sade Cole")).error).not.toBeNull();
    expect(await statusOf(id)).toBe("sent");
  });

  it("declines with a reason that only HR, owners and the person read", async () => {
    const id = await sent(
      (await template({ name: "Move to Ibadan", isPrivate: false })).id,
      people.chidi,
    );
    const none = await logins.chidi.client.rpc("decline_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
      p_reason: " ",
    });
    expect(none.error?.code).toBe("MLLT7");
    const r = await logins.chidi.client.rpc("decline_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
      p_reason: "My family is here",
    });
    expect(r.data).toBe("declined");
    const facts = (c: Client) =>
      c.rpc("letter_facts", { p_organisation_id: owner.orgId, p_letter_id: id });
    expect(JSON.stringify((await facts(staff.hr.client)).data)).toContain("My family is here");
    const asAdmin = await facts(staff.admin.client);
    expect(asAdmin.error).toBeNull();
    expect(JSON.stringify(asAdmin.data)).not.toContain("My family");
    const pdf = await makePdf(id);
    expect((await signCall(logins.chidi.client, id, pdf, "Chidi Okeke")).error?.code).toBe("MLLT2");
  });

  it("a policy is read, not signed or declined", async () => {
    const id = await sent((await template({ kind: "confirm", body: "Rules" })).id, people.musa);
    const c = logins.musa.client;
    const read = await c.rpc("my_letter", { p_organisation_id: owner.orgId, p_letter_id: id });
    const shown = (read.data as { body: string; body_sha256: string }).body_sha256;
    expect(
      (
        await c.rpc("decline_letter", {
          p_organisation_id: owner.orgId,
          p_letter_id: id,
          p_reason: "No",
        })
      ).error?.code,
    ).toBe("MLLT2");
    expect((await signCall(c, id, shown, "Musa Ibrahim")).error?.code).toBe("MLLT2");
    const confirm = (s: string) =>
      c.rpc("confirm_letter", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_body_sha256: s,
      });
    expect((await confirm(sha("other"))).error?.code).toBe("MLLT6");
    expect((await confirm(shown)).data).toBe("confirmed");
    expect((await confirm(shown)).data).toBe("already");
  });

  it("nothing signed is changed or deleted, by the database owner either", async () => {
    const id = (await letterOf(templates.contract, people.musa))!.id;
    for (const q of [
      "update public.letters set name = 'x' where id = $1",
      "update public.letters set signer_name = 'x' where id = $1",
      "update public.letters set status = 'sent', answered_at = null where id = $1",
      "update public.letters set status = 'withdrawn', reason = 'x' where id = $1",
      "update public.letters set answered_at = now() where id = $1",
      "update public.letters set worker_id = organisation_id where id = $1",
      "delete from public.letters where id = $1",
      "update public.letter_contents set body = 'x' where letter_id = $1",
      "update public.letter_contents set sent_pdf_sha256 = repeat('a', 64) where letter_id = $1",
      "update public.letter_contents set sent_pdf_object = 'x' where letter_id = $1",
      "update public.letter_contents set signed_pdf_sha256 = null, signed_pdf_bytes = null, signed_pdf_at = null, signed_pdf_object = null where letter_id = $1",
      "delete from public.letter_contents where letter_id = $1",
      "update public.letter_signatures set typed_name = 'x y' where letter_id = $1",
      "delete from public.letter_signatures where letter_id = $1",
      "update public.letter_template_versions set body = 'x' where id = (select template_version_id from public.letters where id = $1)",
    ]) {
      await expect(db.query(q, [id]), q).rejects.toMatchObject({
        code: expect.stringMatching(/^MLLT[12]$/),
      });
    }
    // Nor can a letter be called signed without its signature.
    const open = await sent((await template({})).id, people.ngozi);
    await expect(
      db.query("update public.letters set status = 'signed', answered_at = now() where id = $1", [
        open,
      ]),
    ).rejects.toMatchObject({ code: "MLLT2" });
    // A PDF recorded again keeps the first fingerprint.
    const first = await makePdf(open);
    const again = await admin.rpc("record_letter_pdf", {
      p_organisation_id: owner.orgId,
      p_letter_id: open,
      p_which: "sent",
      p_sha256: sha("tampered"),
      p_size_bytes: 5,
    });
    expect(again.data).toBe(first);
  });

  it("a signed copy needs a signature, and the stored file", async () => {
    const id = await sent((await template({})).id, people.ngozi);
    const record = (which: string) =>
      admin.rpc("record_letter_pdf", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_which: which,
        p_sha256: sha("x"),
        p_size_bytes: 1,
      });
    expect((await record("signed")).error?.code).toBe("MLLT2");
    expect((await record("sent")).error?.code).toBe("MLLT6");
    expect(
      (
        await owner.client.rpc("record_letter_pdf", {
          p_organisation_id: owner.orgId,
          p_letter_id: id,
          p_which: "sent",
          p_sha256: sha("x"),
          p_size_bytes: 1,
        })
      ).error?.code,
    ).toBe("42501");
  });

  it("no pay rate changes, whatever was signed", async () => {
    const { rows } = await db.query<{ n: number; k: string }>(
      "select count(*)::int as n, sum(basic_kobo)::text as k from public.pay_rates where worker_id = $1",
      [people.musa],
    );
    expect(rows[0]).toEqual({ n: 1, k: "15000000" });
  });
});

describe("one's own", () => {
  let mine: string;
  let hrLogin: Login;
  beforeAll(async () => {
    mine = await addWorker(owner.orgId, {
      first_name: "Mgr",
      last_name: "Hr",
      job_title: "HR lead",
    });
    await pay(owner.orgId, mine);
    await linkManager(staff.hr, mine);
    hrLogin = { client: staff.hr.client, userId: staff.hr.id, email: staff.hr.email };
  });

  it("HR doesn't send to, see, withdraw or remind themselves, and signs their own with a password", async () => {
    expect((await send(staff.hr.client, templates.contract, { to: [mine] })).error?.code).toBe(
      "MLLTA",
    );
    const group = await send(
      staff.hr.client,
      (await template({ kind: "confirm", body: "All" })).id,
      { audience: "everyone" },
    );
    expect(group.data).toMatchObject({ own: 1 });

    expect((await send(owner.client, templates.contract, { to: [mine] })).error).toBeNull();
    const id = (await letterOf(templates.contract, mine))!.id;
    expect((await list(staff.hr.client)).ids).not.toContain(id);
    expect((await list(owner.client)).ids).toContain(id);
    const facts = await staff.hr.client.rpc("letter_facts", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
    });
    expect(facts.error?.code).toBe("MLLT2");
    const back = await staff.hr.client.rpc("withdraw_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
      p_reason: "x",
    });
    expect(back.error?.code).toBe("MLLTA");
    const open = (own: boolean) =>
      staff.hr.client.rpc("open_letter_file", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_which: "sent",
        p_own: own,
      });
    expect((await open(false)).error?.code).toBe("MLLT2");
    expect((await open(true)).error).toBeNull();

    const pdf = await makePdf(id);
    expect((await checked(hrLogin, id, "pin")).error?.code).toBe("MLLT2");
    expect((await checked(hrLogin, id, "password")).error).toBeNull();
    expect((await signCall(staff.hr.client, id, pdf, "Mgr Hr")).data).toBe("signed");
  });

  it("a super admin's log and copy leave out their own letters; an owner's don't", async () => {
    const own = await addWorker(owner.orgId, { first_name: "Super", last_name: "Admin" });
    await linkManager(staff.superAdmin, own);
    const id = await sent(templates.warning, own);
    await makePdf(id);
    const log = (c: Client) => c.from("audit_log").select("id").eq("entity_id", id);
    expect((await log(staff.superAdmin.client)).data).toEqual([]);
    expect((await log(owner.client)).data!.length).toBeGreaterThan(0);
    for (const [who, has] of [
      [staff.superAdmin.client, false],
      [owner.client, true],
    ] as const) {
      const begun = await who.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "company",
        p_with_files: true,
      } as never);
      expect(begun.error).toBeNull();
      const files = await who.rpc("data_export_storage_objects", {
        p_export_id: begun.data!,
      } as never);
      expect(files.error).toBeNull();
      const names = (files.data as unknown as { name: string }[]).map((f) => f.name);
      expect(names.includes(`${owner.orgId}/${id}-sent.pdf`)).toBe(has);
      // On the table route too, while Letters is off.
      expect((await setPart(owner.client, owner.orgId, "letters", false)).error).toBeNull();
      try {
        const rows = await who.rpc("data_export_rows", {
          p_export_id: begun.data!,
          p_kind: "company",
          p_table: "letter_contents",
        } as never);
        expect(rows.error).toBeNull();
        const text = JSON.stringify(rows.data);
        expect(text.includes(id)).toBe(has);
        expect(text).toContain(FIGURE);
      } finally {
        expect((await setPart(owner.client, owner.orgId, "letters", true)).error).toBeNull();
      }
    }
  });
});

describe("after sending", () => {
  it("withdrawn: closed to the person, kept, with the reason they read; signed ones stay", async () => {
    const id = await sent((await template({ name: "Wrong one" })).id, people.musa);
    const back = (c: Client, reason = "Sent by mistake") =>
      c.rpc("withdraw_letter", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_reason: reason,
      });
    expect((await back(staff.admin.client)).error?.code).toBe("MLLT2");
    expect((await back(staff.hr.client, " ")).error?.code).toBe("22023");
    expect((await back(staff.hr.client)).error).toBeNull();
    expect((await back(staff.hr.client)).error?.code).toBe("MLLT2");
    const mine = await logins.musa.client.rpc("my_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
    });
    expect(mine.data).toMatchObject({ status: "withdrawn", reason: "Sent by mistake", body: null });
    expect(
      (await logins.musa.client.from("letter_contents").select("letter_id").eq("letter_id", id))
        .data,
    ).toEqual([]);
    const signed = (await letterOf(templates.contract, people.musa))!.id;
    const no = await staff.hr.client.rpc("withdraw_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: signed,
      p_reason: "x",
    });
    expect(no.error?.code).toBe("MLLT2");
  });

  it("a newer letter takes the place of a signed one only when it is signed too, in Documents as well", async () => {
    const w = await addWorker(owner.orgId, {
      first_name: "Bola",
      last_name: "Ojo",
      job_title: "Guard",
    });
    await pay(owner.orgId, w);
    const login = await workerLogin(owner.orgId, w);
    const first = await sent(templates.contract, w);
    await sign(login, first, w);
    await fileCopy(first);
    const second = await sent(templates.contract, w, { replaces: first });
    expect(await statusOf(first)).toBe("signed");
    await sign(login, second, w);
    expect(await statusOf(first)).toBe("replaced");
    await fileCopy(second);
    const { rows } = await db.query<{ status: string; source: string; letter: string }>(
      `select d.status, d.source, l.id as letter from public.worker_documents d join public.letters l on l.document_id = d.id
       where d.worker_id = $1`,
      [w],
    );
    expect(Object.fromEntries(rows.map((r) => [r.letter, r.status]))).toEqual({
      [first]: "replaced",
      [second]: "active",
    });
    // One that isn't signed, or another person's, can't be replaced.
    const wrong = await send(staff.hr.client, templates.contract, { to: [w], replaces: first });
    expect(wrong.error?.code).toBe("MLLT2");
  });

  it("a leaver's unanswered letters are cancelled with their last day; what they signed stays", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Kemi", last_name: "Alao" });
    const login = await workerLogin(owner.orgId, w);
    const done = await sent((await template({})).id, w);
    await sign(login, done, w);
    const open = await sent((await template({})).id, w);
    const pdf = await makePdf(open);
    await db.query("update public.workers set status = 'ended', end_date = $2 where id = $1", [
      w,
      today,
    ]);
    expect(await statusOf(open)).toBe("cancelled");
    expect(await statusOf(done)).toBe("signed");
    const again = await freshSession(login.email);
    expect((await signCall(again, open, pdf, "Kemi Alao")).error).not.toBeNull();
    expect((await again.from("letter_contents").select("letter_id")).data).toEqual([]);
  });

  it("ending employment works while Letters is off, and the daily job closes the letters", async () => {
    const w = await addWorker(owner.orgId);
    const id = await sent(templates.warning, w);
    expect((await setPart(owner.client, owner.orgId, "letters", false)).error).toBeNull();
    try {
      const { error } = await owner.client
        .from("workers")
        .update({ status: "ended", end_date: today })
        .eq("id", w);
      expect(error).toBeNull();
      expect(await statusOf(id)).toBe("sent");
      expect((await admin.rpc("letters_daily")).error).toBeNull();
      expect(await statusOf(id)).toBe("cancelled");
    } finally {
      expect((await setPart(owner.client, owner.orgId, "letters", true)).error).toBeNull();
    }
  });

  it("signed on paper: only with a restricted scan of theirs added since; taken off, it waits again", async () => {
    const id = await sent(templates.warning, people.ngozi);
    const scan = async (workerId: string, restricted: boolean, at = "now()") => {
      const file = randomUUID();
      const { rows } = await db.query<{ id: string }>(
        `with t as (select id from public.document_types where organisation_id = $1 and restricted = $4 and not for_letters order by name limit 1),
           f as (insert into public.worker_document_files (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
             values ($2::uuid, $1, 'pdf', 'application/pdf', $1::text || '/' || $2::text || '.pdf', 10, repeat('a', 64), $5) returning id)
         insert into public.worker_documents (organisation_id, worker_id, document_type_id, file_id, source, status, created_by, created_at)
         select $1, $3, t.id, f.id, 'manager', 'active', $5, ${at} from t, f returning id`,
        [owner.orgId, file, workerId, restricted, staff.hr.id],
      );
      return rows[0]!.id;
    };
    const paper = (doc: string, c = staff.hr.client) =>
      c.rpc("letter_signed_on_paper", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_document_id: doc,
      });
    expect((await paper(await scan(people.musa, true))).error?.code).toBe("MLLT3");
    expect((await paper(await scan(people.ngozi, false))).error?.code).toBe("MLLT3");
    expect(
      (await paper(await scan(people.ngozi, true, "now() - interval '1 day'"))).error?.code,
    ).toBe("MLLT3");
    const good = await scan(people.ngozi, true);
    expect((await paper(good, staff.admin.client)).error?.code).toBe("42501");
    expect((await paper(good)).error).toBeNull();
    expect(await statusOf(id)).toBe("paper");
    const wrong = await staff.hr.client.rpc("correct_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: good,
      p_kind: "wrong_file",
      p_reason: "Not this one",
    });
    expect(wrong.error).toBeNull();
    expect(await statusOf(id)).toBe("sent");
  });

  it("reminds once in 3 days, only of letters the manager may know of", async () => {
    const t = await template({ kind: "confirm", body: "Old" });
    const id = await sent(t.id, people.musa);
    const remind = (c: Client) =>
      c.rpc("remind_letters", { p_organisation_id: owner.orgId, p_letter_ids: [id] });
    expect((await remind(staff.hr.client)).data).toEqual([]);
    await backdate(id, "4 days");
    expect((await remind(staff.admin.client)).data).toEqual([]);
    expect((await remind(staff.finance.client)).error?.code).toBe("42501");
    expect((await remind(staff.hr.client)).data).toHaveLength(1);
    expect((await remind(staff.hr.client)).data).toEqual([]);
  });
});

/** Tests only: a letter sent some time ago (the row's own guard refuses it to everyone). */
async function backdate(id: string, ago: string, dueOn: string | null = null) {
  await db.query("begin");
  await db.query("alter table public.letters disable trigger letters_guard");
  await db.query(
    "update public.letters set sent_at = now() - $2::interval, due_on = $3 where id = $1",
    [id, ago, dueOn],
  );
  await db.query("alter table public.letters enable always trigger letters_guard");
  await db.query("commit");
}

async function fileCopy(letterId: string) {
  await makePdf(letterId, "signed");
  const bytes = Buffer.from(`%PDF-1.4\nsigned ${letterId}\n%%EOF\n`);
  const put = await admin.storage
    .from("staff-documents")
    .upload(`${owner.orgId}/${letterId}.pdf`, bytes, { contentType: "application/pdf" });
  expect(put.error).toBeNull();
  const { data, error } = await admin.rpc("file_signed_letter", {
    p_organisation_id: owner.orgId,
    p_letter_id: letterId,
  });
  expect(error).toBeNull();
  return data!;
}

describe("signed copies in Documents", () => {
  it("go under a type nobody changes, and stay as they are", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Ife", last_name: "Oni" });
    const login = await workerLogin(owner.orgId, w);
    const id = await sent(templates.warning, w);
    await sign(login, id, w);
    const waiting = await list(staff.hr.client);
    expect(waiting.data!.counts.unfiled).toBeGreaterThan(0);
    const doc = await fileCopy(id);
    const again = await admin.rpc("file_signed_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
    });
    expect(again.data).toBe(doc);
    const { rows } = await db.query<{ id: string; name: string; restricted: boolean }>(
      "select id, name, restricted from public.document_types where organisation_id = $1 and for_letters",
      [owner.orgId],
    );
    expect(rows).toEqual([{ id: rows[0]!.id, name: "Signed letters", restricted: true }]);
    const type = rows[0]!.id;
    const change = (f: Record<string, unknown>) =>
      owner.client.rpc("save_document_type", {
        p_organisation_id: owner.orgId,
        p_type_id: type,
        p_name: "Signed letters",
        p_restricted: true,
        p_hr_only: false,
        p_manager_reads: false,
        p_needs_expiry: false,
        p_required_of: "nobody",
        p_files_seen: 99,
        ...f,
      });
    for (const f of [
      { p_restricted: false },
      { p_name: "Notes" },
      { p_required_of: "everyone" },
      { p_hr_only: true },
    ]) {
      expect((await change(f)).error?.code).toBe("MLLT8");
    }
    const gone = await owner.client.rpc("archive_document_type", {
      p_organisation_id: owner.orgId,
      p_type_id: type,
      p_archive: true,
    });
    expect(gone.error?.code).toBe("MLLT8");
    const start = await staff.hr.client.rpc("start_worker_document_upload", {
      p_organisation_id: owner.orgId,
      p_worker_id: w,
      p_type_id: type,
      p_file_ext: "pdf",
    });
    expect(start.error?.code).toBe("MLLT8");
    const ask = await staff.hr.client.rpc("request_worker_documents", {
      p_organisation_id: owner.orgId,
      p_worker_ids: [w],
      p_type_ids: [type],
    });
    expect(ask.error?.code).toBe("MLSD3");
    for (const kind of ["wrong_person", "wrong_details", "wrong_file"]) {
      const c = await owner.client.rpc("correct_worker_document", {
        p_organisation_id: owner.orgId,
        p_document_id: doc,
        p_kind: kind,
        p_reason: "x",
        p_to_worker_id: kind === "wrong_person" ? people.musa : undefined,
      });
      expect(c.error?.code, kind).toBe("MLLT8");
    }
    const open = (c: Client, own: boolean) =>
      c.rpc("open_worker_document", {
        p_organisation_id: owner.orgId,
        p_document_id: doc,
        p_own: own,
      });
    expect((await open(login.client, true)).error).toBeNull();
    expect((await open(staff.hr.client, false)).error).toBeNull();
    expect((await open(staff.admin.client, false)).error?.code).toBe("MLSD2");
    const mine = await login.client.rpc("my_documents", { p_organisation_id: owner.orgId });
    expect(JSON.stringify(mine.data)).toContain(doc);
  });

  it("wait while Documents is off, and are listed for the daily job once it is on", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Uche", last_name: "Obi" });
    const login = await workerLogin(owner.orgId, w);
    const id = await sent(templates.warning, w);
    await sign(login, id, w);
    await makePdf(id, "signed");
    const listed = async () =>
      ((await admin.rpc("letters_to_finish", { p_limit: 500 })).data ?? []).some(
        (r) => r.letter_id === id,
      );
    expect((await setPart(owner.client, owner.orgId, "documents", false)).error).toBeNull();
    try {
      const file = await admin.rpc("file_signed_letter", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
      });
      expect(file.error?.code).toBe("MLAR1");
      expect(await listed()).toBe(false);
    } finally {
      expect((await setPart(owner.client, owner.orgId, "documents", true)).error).toBeNull();
    }
    expect(await listed()).toBe(true);
  });
});

describe("policies to a group", () => {
  it("reaches a department and those under it, once, and people who join later on their first day", async () => {
    const t = await template({
      name: "Uniform rules",
      kind: "confirm",
      isPrivate: false,
      body: "Wear it, {{first_name}}.",
    });
    const r = await send(staff.ops.client, t.id, {
      audience: "departments",
      departments: [department],
      joiners: true,
      dueDays: 7,
    });
    expect(r.error).toBeNull();
    const got = await db.query<{ worker_id: string }>(
      "select worker_id from public.letters where template_id = $1",
      [t.id],
    );
    const inTree = await db.query<{ id: string }>(
      "select id from public.workers where organisation_id = $1 and department_id = any($2) and status = 'active'",
      [owner.orgId, [department, subDepartment]],
    );
    expect(got.rows.map((x) => x.worker_id).sort()).toEqual(inTree.rows.map((x) => x.id).sort());
    expect(got.rows.map((x) => x.worker_id)).toContain(people.musa);

    const starts = await addWorker(owner.orgId, {
      first_name: "New",
      department_id: subDepartment,
      start_date: today,
    });
    const later = await addWorker(owner.orgId, {
      department_id: subDepartment,
      start_date: addDays(today, 5),
    });
    const elsewhere = await addWorker(owner.orgId, { start_date: today });
    const daily = await admin.rpc("letters_daily");
    expect(daily.error).toBeNull();
    expect((daily.data as { failed: number }).failed).toBe(0);
    const letter = await letterOf(t.id, starts);
    expect(letter).toBeDefined();
    expect(
      (await db.query("select body from public.letter_contents where letter_id = $1", [letter!.id]))
        .rows[0]!.body,
    ).toBe("Wear it, New.");
    expect(await letterOf(t.id, later)).toBeUndefined();
    expect(await letterOf(t.id, elsewhere)).toBeUndefined();
    const before = got.rowCount! + 1;
    await admin.rpc("letters_daily");
    expect(
      (await db.query("select 1 from public.letters where template_id = $1", [t.id])).rowCount,
    ).toBe(before);

    const stop = await staff.ops.client.rpc("stop_policy_send", {
      p_organisation_id: owner.orgId,
      p_policy_send_id: letter!.policy_send_id!,
      p_withdraw: true,
      p_reason: "Out of date",
    });
    expect(stop.data).toBe(before);
    const after = await addWorker(owner.orgId, { department_id: department, start_date: today });
    await admin.rpc("letters_daily");
    expect(await letterOf(t.id, after)).toBeUndefined();
  });

  it("the daily job reminds after 3 days and again on the date, once each, and is the server's alone", async () => {
    expect((await owner.client.rpc("letters_daily")).error?.code).toBe("42501");
    const t = await template({ kind: "confirm", body: "Soon" });
    const id = await sent(t.id, people.chidi);
    const count = async () =>
      (
        await db.query("select 1 from public.inbox_items where link_path = $1", [
          `/m/letters/${id}`,
        ])
      ).rowCount;
    await admin.rpc("letters_daily");
    expect(await count()).toBe(1);
    await backdate(id, "3 days 1 hour", addDays(today, 1));
    await admin.rpc("letters_daily");
    expect(await count()).toBe(2);
    await admin.rpc("letters_daily");
    expect(await count()).toBe(2);
    await backdate(id, "4 days", today);
    await admin.rpc("letters_daily");
    expect(await count()).toBe(3);
    await admin.rpc("letters_daily");
    expect(await count()).toBe(3);
  });
});

describe("switched off, Lira, copies and deletion", () => {
  it("off: nothing is read, sent or signed; a person's copy still carries it; on again, it is there", async () => {
    const id = await sent((await template({})).id, people.musa);
    const pdf = await makePdf(id);
    expect((await setPart(owner.client, owner.orgId, "letters", false)).error).toBeNull();
    try {
      for (const t of [
        "letters",
        "letter_contents",
        "letter_templates",
        "letter_signatures",
      ] as const) {
        expect((await owner.client.from(t).select("organisation_id")).data, t).toEqual([]);
        expect((await logins.musa.client.from(t).select("organisation_id")).data, t).toEqual([]);
      }
      expect(
        (await send(staff.hr.client, templates.policy, { to: [people.ngozi] })).error?.code,
      ).toBe("MLAR1");
      expect((await signCall(logins.musa.client, id, pdf, "Musa Ibrahim")).error?.code).toBe(
        "MLAR1",
      );
      expect(
        (await logins.musa.client.rpc("my_letters", { p_organisation_id: owner.orgId })).error
          ?.code,
      ).toBe("MLAR1");
      const maker = await createTestUser("lt-copy");
      await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: maker.id,
        role: "hr",
      });
      const begun = await maker.client.rpc("begin_data_export", {
        p_organisation_id: owner.orgId,
        p_kind: "worker",
        p_worker_id: people.musa,
      });
      expect(begun.error).toBeNull();
      const rows = await maker.client.rpc("data_export_rows", {
        p_export_id: begun.data!,
        p_kind: "worker",
        p_table: "letter_contents",
        p_worker_column: "worker_id",
      });
      expect(rows.error).toBeNull();
      expect(JSON.stringify(rows.data)).toContain(FIGURE);
      const files = await maker.client.rpc("data_export_worker_files", {
        p_export_id: begun.data!,
      });
      expect(files.data!.map((f) => f.name)).toContain(`${owner.orgId}/${id}-sent.pdf`);
    } finally {
      expect((await setPart(owner.client, owner.orgId, "letters", true)).error).toBeNull();
    }
    expect((await list(owner.client)).ids.length).toBeGreaterThan(0);
  });

  it("a role that hides People sees and does nothing", async () => {
    const u = await createTestUser("lt-hides", "Hides People");
    const areas = (
      await db.query<{ a: string[] }>("select array_remove(private.app_areas(), 'people') as a")
    ).rows[0]!.a;
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "No people",
      p_packs: ["hr", "admin"],
      p_areas: areas,
    } as never);
    expect(role.error).toBeNull();
    await db.query(
      "insert into public.memberships (organisation_id, user_id, role, custom_role_id) values ($1, $2, 'custom', $3)",
      [
        owner.orgId,
        u.id,
        typeof role.data === "string" ? role.data : (role.data as unknown as { id: string }).id,
      ],
    );
    expect((await list(u.client)).error?.code).toBe("MLAR1");
    expect((await u.client.from("letters").select("id")).data).toEqual([]);
    expect((await u.client.from("audit_log").select("id").eq("entity", "letters")).data).toEqual(
      [],
    );
  });

  it("through Lira: the one list and the reminder; everything else is refused", async () => {
    const hr = await throughLira(staff.hr.client);
    const musa = await throughLira(logins.musa.client);
    const id = (await letterOf(templates.contract, people.musa))!.id;
    const org = { p_organisation_id: owner.orgId };
    const v = await versionOf(templates.policy);
    const refused: [string, PromiseLike<{ error: { code: string } | null }>][] = [
      ["save", save(hr, {})],
      [
        "archive",
        hr.rpc("archive_letter_template", {
          ...org,
          p_template_id: templates.policy,
          p_archive: true,
        }),
      ],
      [
        "preview",
        hr.rpc("letter_preview", {
          ...org,
          p_template_id: templates.policy,
          p_audience: "everyone",
        }),
      ],
      [
        "send",
        hr.rpc("send_letter", {
          ...org,
          p_template_id: templates.policy,
          p_version_id: v,
          p_audience: "everyone",
        }),
      ],
      ["stop", hr.rpc("stop_policy_send", { ...org, p_policy_send_id: randomUUID() })],
      ["withdraw", hr.rpc("withdraw_letter", { ...org, p_letter_id: id, p_reason: "x" })],
      [
        "paper",
        hr.rpc("letter_signed_on_paper", { ...org, p_letter_id: id, p_document_id: randomUUID() }),
      ],
      ["sends", hr.rpc("letter_sends", org)],
      ["list", hr.rpc("letters_list", { ...org, p_list: "all" })],
      ["facts", hr.rpc("letter_facts", { ...org, p_letter_id: id })],
      ["open", hr.rpc("open_letter_file", { ...org, p_letter_id: id, p_which: "sent" })],
      ["own text", musa.rpc("my_letter", { ...org, p_letter_id: id })],
      ["own list", musa.rpc("my_letters", org)],
      ["sign", signCall(musa, id, sha("x"), "Musa Ibrahim")],
      ["confirm", musa.rpc("confirm_letter", { ...org, p_letter_id: id, p_body_sha256: sha("x") })],
      ["decline", musa.rpc("decline_letter", { ...org, p_letter_id: id, p_reason: "x" })],
    ];
    for (const [what, call] of refused) expect((await call).error?.code, what).toBe("MLLT0");
    const read = await hr.rpc("unanswered_letters", org);
    expect(read.error).toBeNull();
    expect(JSON.stringify(read.data)).not.toMatch(/150,000|body|Dear/);
    expect((await hr.rpc("remind_letters", { ...org, p_letter_ids: [id] })).error).toBeNull();
  });

  it("a closed company's letters go with everything else, their files too", async () => {
    const org = other;
    const w = await addWorker(org.orgId, { first_name: "Last", last_name: "One" });
    const login = await workerLogin(org.orgId, w);
    const t = (await save(org.client, { body: "Bye" }, org.orgId)).data as {
      id: string;
      version_id: string;
    };
    const p = (await save(org.client, { kind: "confirm", body: "Bye" }, org.orgId)).data as {
      id: string;
      version_id: string;
    };
    const go = (x: { id: string; version_id: string }, extra: object) =>
      org.client.rpc("send_letter", {
        p_organisation_id: org.orgId,
        p_template_id: x.id,
        p_version_id: x.version_id,
        p_audience: "people",
        ...extra,
      });
    expect((await go(t, { p_worker_ids: [w] })).error).toBeNull();
    expect((await go(p, { p_audience: "everyone", p_new_joiners: true })).error).toBeNull();
    const signIt = async (id: string) => {
      const pdf = await makePdf(id, "sent", org.orgId);
      await checked(login, id, "pin", org.orgId);
      const r = await login.client.rpc("sign_letter", {
        p_organisation_id: org.orgId,
        p_letter_id: id,
        p_pdf_sha256: pdf,
        p_typed_name: "Last One",
        p_agreed: true,
      });
      expect(r.data).toBe("signed");
    };
    const first = (await letterOf(t.id, w))!.id;
    await signIt(first);
    expect((await go(t, { p_worker_ids: [w], p_replaces: first })).error).toBeNull();
    const second = (
      await db.query<{ id: string }>("select id from public.letters where replaces = $1", [first])
    ).rows[0]!.id;
    await signIt(second);
    // "The PIN was typed again" holds a letter's id and no company's; another company's stays.
    const checks = async () =>
      (
        await db.query<{ id: string }>(
          "select distinct letter_id as id from private.letter_checks where letter_id = any ($1)",
          [[first, second, elsewhere]],
        )
      ).rows.map((r) => r.id);
    const elsewhere = randomUUID();
    await db.query(
      "insert into private.letter_checks (letter_id, user_id, session_id, checked_with) values ($1, $2, $3, 'pin')",
      [elsewhere, owner.id, randomUUID()],
    );
    expect((await checks()).sort()).toEqual([first, second, elsewhere].sort());
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - 400, current_date - 35)`,
      [org.orgId, org.id],
    );
    const deleted = await admin.rpc("delete_company_data", {
      p_organisation_id: org.orgId,
      p_confirm: org.orgId,
    });
    expect(deleted.error).toBeNull();
    expect(await checks()).toEqual([elsewhere]);
    for (const table of [
      "letters",
      "letter_contents",
      "letter_signatures",
      "letter_templates",
      "letter_template_versions",
      "policy_sends",
    ]) {
      expect(
        (await db.query(`select 1 from public.${table} where organisation_id = $1`, [org.orgId]))
          .rowCount,
        table,
      ).toBe(0);
    }
    expect(JSON.stringify((await admin.rpc("company_storage_to_clear")).data)).toContain(org.orgId);
  });
});

describe("the review's findings (24 Dec 2026)", () => {
  it("L1: a stored PDF changed after its fingerprint was taken can't be signed or filed", async () => {
    const id = await sent((await template({})).id, people.musa);
    const pdf = await makePdf(id);
    await checked(logins.musa, id);
    const name = `${owner.orgId}/${id}-sent.pdf`;
    const was = await db.query<{ version: string | null }>(
      "select version from storage.objects where bucket_id = 'staff-letters' and name = $1",
      [name],
    );
    const setVersion = (v: string | null) =>
      db.query(
        "update storage.objects set version = $2 where bucket_id = 'staff-letters' and name = $1",
        [name, v],
      );
    await setVersion("another");
    expect((await signCall(logins.musa.client, id, pdf, "Musa Ibrahim")).error?.code).toBe("MLLT6");
    await setVersion(was.rows[0]!.version);
    expect((await signCall(logins.musa.client, id, pdf, "Musa Ibrahim")).data).toBe("signed");
    // Other bytes of the same size in Documents aren't the signed copy.
    await makePdf(id, "signed");
    const other = Buffer.from(`%PDF-1.4\nSIGNED ${id}\n%%EOF\n`);
    expect(
      (
        await admin.storage
          .from("staff-documents")
          .upload(`${owner.orgId}/${id}.pdf`, other, { contentType: "application/pdf" })
      ).error,
    ).toBeNull();
    const file = await admin.rpc("file_signed_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
    });
    expect(file.error?.code).toBe("MLLT6");
  });

  it("L2: whoever sent a letter never answers it, also when linked to the record later", async () => {
    const boss = await createTestUser("lt-boss", "Second Owner");
    await db.query(
      `insert into public.profiles (user_id, full_name) values ($1, 'Second Owner')
       on conflict (user_id) do update set full_name = excluded.full_name`,
      [boss.id],
    );
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: boss.id, role: "hr" });
    const w = await addWorker(owner.orgId, { first_name: "Second", last_name: "Owner" });
    const policy = await template({ kind: "confirm", body: "Rules" });
    expect((await send(boss.client, templates.warning, { to: [w] })).error).toBeNull();
    expect((await send(boss.client, policy.id, { to: [w] })).error).toBeNull();
    await linkManager(boss, w);
    const letter = (await letterOf(templates.warning, w))!.id;
    const read = (await letterOf(policy.id, w))!.id;
    const pdf = await makePdf(letter);
    await checked({ client: boss.client, userId: boss.id, email: boss.email }, letter, "password");
    const signed = await signCall(boss.client, letter, pdf, "Second Owner");
    expect(signed.error?.code).toBe("MLLTA");
    const { rows } = await db.query<{ s: string }>(
      "select body_sha256 as s from public.letter_contents where letter_id = $1",
      [read],
    );
    const confirmed = await boss.client.rpc("confirm_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: read,
      p_body_sha256: rows[0]!.s,
    });
    expect(confirmed.error?.code).toBe("MLLTA");
  });

  it.each([
    "N150000",
    "#150000",
    "150k",
    "150 000",
    "NGN: 150000",
    "12345",
    "₦5",
    "2.5 million",
    "one hundred and fifty thousand naira",
    "ten naira",
  ])("L3: takes %s for an amount", async (text) => {
    const r = await save(staff.hr.client, { isPrivate: false, body: `You get ${text} from now.` });
    expect(r.error?.code).toBe("MLLT3");
  });

  it("L3: a date or a short number isn't an amount; an open letter to sign with one is saved with a warning", async () => {
    const r = await save(staff.hr.client, {
      isPrivate: false,
      body: "# 1. Hours\nYou start on 6 January 2027 at 8.",
    });
    expect(r.error).toBeNull();
    expect(r.data).toMatchObject({ number_in_open_letter: true });
    const closed = await save(staff.hr.client, { body: "You start on 6 January 2027." });
    expect(closed.data).toMatchObject({ number_in_open_letter: false });
  });

  it("L4: opening a letter to more people never opens its old wording", async () => {
    const t = await template({
      name: "Warning A",
      kind: "confirm",
      body: "You took diesel at Apapa",
    });
    await template({
      id: t.id,
      name: "Notice A",
      kind: "confirm",
      isPrivate: false,
      body: "Close the gate",
    });
    const seen = async () =>
      (
        (
          await staff.ops.client
            .from("letter_template_versions")
            .select("body")
            .eq("template_id", t.id)
        ).data ?? []
      ).map((v) => v.body);
    expect(await seen()).toEqual(["Close the gate"]);
    // Opened with the words unchanged: what was written while it was private stays closed too.
    const same = await template({ kind: "confirm", body: "The same words" });
    const again = await template({
      id: same.id,
      kind: "confirm",
      isPrivate: false,
      body: "The same words",
    });
    expect(again.version).toBe(2);
    const versions = await staff.ops.client
      .from("letter_template_versions")
      .select("version")
      .eq("template_id", same.id);
    expect(versions.data).toEqual([{ version: 2 }]);
  });

  it("L5: a signed letter is in force again when what replaced it falls away", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Dele", last_name: "Ojo" });
    const login = await workerLogin(owner.orgId, w);
    const first = await sent(templates.warning, w);
    await sign(login, first, w);
    const second = await sent(templates.warning, w, { replaces: first });
    const file = randomUUID();
    const scan = await db.query<{ id: string }>(
      `with t as (select id from public.document_types where organisation_id = $1 and restricted and not for_letters order by name limit 1),
         f as (insert into public.worker_document_files (id, organisation_id, file_ext, mime_type, storage_path, size_bytes, sha256, uploaded_by)
           values ($2::uuid, $1, 'pdf', 'application/pdf', $1::text || '/' || $2::text || '.pdf', 10, repeat('a', 64), $4) returning id)
       insert into public.worker_documents (organisation_id, worker_id, document_type_id, file_id, source, status, created_by)
       select $1, $3, t.id, f.id, 'manager', 'active', $4 from t, f returning id`,
      [owner.orgId, file, w, staff.hr.id],
    );
    const paper = await staff.hr.client.rpc("letter_signed_on_paper", {
      p_organisation_id: owner.orgId,
      p_letter_id: second,
      p_document_id: scan.rows[0]!.id,
    });
    expect(paper.error).toBeNull();
    expect(await statusOf(first)).toBe("replaced");
    const wrong = await staff.hr.client.rpc("correct_worker_document", {
      p_organisation_id: owner.orgId,
      p_document_id: scan.rows[0]!.id,
      p_kind: "wrong_file",
      p_reason: "Not this one",
    });
    expect(wrong.error).toBeNull();
    expect(await statusOf(second)).toBe("sent");
    expect(await statusOf(first)).toBe("signed");
    // And another can take its place.
    await staff.hr.client.rpc("withdraw_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: second,
      p_reason: "Again",
    });
    const third = await sent(templates.warning, w, { replaces: first });
    await sign(login, third, w);
    expect(await statusOf(first)).toBe("replaced");
  });

  it("L6: a policy whose sender lost the role stops going to people who join, and HR is told", async () => {
    const gone = await createTestUser("lt-gone", "Gone Manager");
    await db.query(
      `insert into public.profiles (user_id, full_name) values ($1, 'Gone Manager')
       on conflict (user_id) do update set full_name = excluded.full_name`,
      [gone.id],
    );
    await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: gone.id,
      role: "ops_manager",
    });
    const t = await template({
      name: "Gate rules",
      kind: "confirm",
      isPrivate: false,
      body: "Shut it",
    });
    expect(
      (
        await send(gone.client, t.id, {
          audience: "departments",
          departments: [department],
          joiners: true,
        })
      ).error,
    ).toBeNull();
    const paused = async () =>
      (
        (await asManager(staff.hr.client, "letter_sends", {})).data as {
          name: string;
          paused: boolean;
        }[]
      ).find((s) => s.name === "Gate rules")!.paused;
    const count = async () =>
      ((await asManager(staff.hr.client, "letter_counts", {})).data as { paused: number }).paused;
    expect(await paused()).toBe(false);
    const before = await count();
    await db.query("delete from public.memberships where organisation_id = $1 and user_id = $2", [
      owner.orgId,
      gone.id,
    ]);
    const joiner = await addWorker(owner.orgId, { department_id: department, start_date: today });
    expect((await admin.rpc("letters_daily")).error).toBeNull();
    expect(await letterOf(t.id, joiner)).toBeUndefined();
    expect(await paused()).toBe(true);
    expect(await count()).toBe(before + 1);
  });

  it("L7: a read-only company sends nothing; what was sent is still read and signed", async () => {
    const id = await sent((await template({})).id, people.musa);
    const old = await db.query<{ s: string }>(
      "select status::text as s from public.company_subscriptions where organisation_id = $1",
      [owner.orgId],
    );
    await db.query("begin");
    try {
      await db.query("set local session_replication_role = replica");
      await db.query(
        "update public.company_subscriptions set status = 'read_only' where organisation_id = $1",
        [owner.orgId],
      );
      await db.query("set local session_replication_role = origin");
      const claims = JSON.stringify({
        sub: staff.hr.id,
        role: "authenticated",
        session_id: await sessionOf(staff.hr.client),
      });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("savepoint s");
      await expect(
        db.query("select public.send_letter($1, $2, $3, 'people', array[$4::uuid])", [
          owner.orgId,
          templates.policy,
          await versionOf(templates.policy),
          await addWorker(owner.orgId),
        ]),
      ).rejects.toMatchObject({ code: "MLSU1" });
      await db.query("rollback to savepoint s");
      const me = JSON.stringify({
        sub: logins.musa.userId,
        role: "authenticated",
        session_id: await sessionOf(logins.musa.client),
      });
      await db.query("select set_config('request.jwt.claims', $1, true)", [me]);
      const said = await db.query<{ r: string }>(
        "select public.decline_letter($1, $2, 'No') as r",
        [owner.orgId, id],
      );
      expect(said.rows[0]!.r).toBe("declined");
    } finally {
      await db.query("rollback");
    }
    expect(old.rows).toHaveLength(1);
  });

  it("L8: the letter keeps the login behind the sender's name", async () => {
    const id = await sent((await template({})).id, people.chidi);
    const { rows } = await db.query<{ e: string }>(
      "select signer_email as e from public.letters where id = $1",
      [id],
    );
    expect(rows[0]!.e).toBe(staff.hr.email);
    // One to read doesn't: a policy would give everybody a manager's sign-in email.
    const read = await sent((await template({ kind: "confirm" })).id, people.chidi);
    const { rows: policy } = await db.query<{ e: string | null; n: string }>(
      "select signer_email as e, signer_name as n from public.letters where id = $1",
      [read],
    );
    expect(policy[0]).toEqual({ e: null, n: "Mgr hr" });
  });

  it("L9: one sent to the wrong person is left out of that person's copy: text, PDF, record and log", async () => {
    const kept = await sent((await template({ body: "KEPT WORDS" })).id, people.chidi);
    const wrong = await sent((await template({ body: "ABOUT SOMEBODY ELSE" })).id, people.chidi);
    await makePdf(wrong);
    await makePdf(kept);
    for (const [id, other] of [
      [kept, false],
      [wrong, true],
    ] as const) {
      const r = await staff.hr.client.rpc("withdraw_letter", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_reason: "Taken back",
        p_wrong_person: other,
      });
      expect(r.error).toBeNull();
    }
    const maker = await createTestUser("lt-copy9");
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: maker.id, role: "hr" });
    const begun = await maker.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: people.chidi,
    });
    const off = await maker.client.rpc("data_export_off_tables", {
      p_export_id: begun.data!,
      p_kind: "worker",
    });
    expect(off.data!.map((t) => t.table_name)).toEqual(
      expect.arrayContaining(["letters", "letter_contents", "letter_signatures"]),
    );
    let all = "";
    for (const table of ["letters", "letter_contents", "letter_signatures"]) {
      const rows = await maker.client.rpc("data_export_rows", {
        p_export_id: begun.data!,
        p_kind: "worker",
        p_table: table,
        p_worker_column: "worker_id",
      });
      expect(rows.error).toBeNull();
      all += JSON.stringify(rows.data);
    }
    all += JSON.stringify(
      (await maker.client.rpc("data_export_worker_files", { p_export_id: begun.data! })).data,
    );
    all += JSON.stringify(
      (await maker.client.rpc("data_export_worker_audit", { p_export_id: begun.data! })).data,
    );
    expect(all).toContain("KEPT WORDS");
    expect(all).toContain(`${kept}-sent.pdf`);
    expect(all).not.toContain("ABOUT SOMEBODY ELSE");
    expect(all).not.toContain(wrong);
    // It still says that there was one, when and by whom: "wrong person" can't hide a letter.
    const back = await maker.client.rpc("data_export_worker_letters_back", {
      p_export_id: begun.data!,
    });
    expect(back.error).toBeNull();
    expect(back.data).toEqual([
      {
        sent_at: expect.any(String),
        taken_back_at: expect.any(String),
        taken_back_by: "Mgr hr",
      },
    ]);
    // Only whoever began that copy reads it.
    const other = await owner.client.rpc("data_export_worker_letters_back", {
      p_export_id: begun.data!,
    });
    expect(other.error?.code).toBe("MLDX6");
    // The person sees who took each back.
    const mine = await logins.chidi.client.rpc("my_letters", { p_organisation_id: owner.orgId });
    const rows = mine.data as { id: string; taken_back_by: string | null }[];
    expect(rows.find((l) => l.id === wrong)?.taken_back_by).toBe("Mgr hr");
    const one = await logins.chidi.client.rpc("my_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: wrong,
    });
    expect(one.data).toMatchObject({ taken_back_by: "Mgr hr", body: null });
    // Wave 2 sign-off: of the one about somebody else, neither its name nor the reason, anywhere they can read.
    for (const l of [rows.find((x) => x.id === wrong), one.data])
      expect(l).toMatchObject({
        name: "A letter sent to you by mistake",
        status: "withdrawn",
        reason: null,
        due_on: null,
      });
    expect(rows.find((x) => x.id === kept)).toMatchObject({
      name: expect.not.stringContaining("by mistake"),
      reason: "Taken back",
    });
    const own = await logins.chidi.client.from("letters").select("id").in("id", [kept, wrong]);
    expect(own.data).toEqual([{ id: kept }]);
    const { rows: item } = await db.query<{ words: string; name: string }>(
      `select i.title || ' ' || i.body as words, l.name from public.inbox_items i
       join public.letters l on l.inbox_item_id = i.id where l.id = $1`,
      [wrong],
    );
    expect(item[0]!.words).not.toContain(item[0]!.name);
    expect((await staff.hr.client.from("letters").select("reason").eq("id", wrong)).data).toEqual([
      { reason: "Taken back" },
    ]);
  });

  it("L10: each opening by a manager is logged and counted with the other files, 60 an hour", async () => {
    const id = await sent((await template({})).id, people.chidi);
    const reader = await createTestUser("lt-reader");
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: reader.id, role: "hr" });
    expect((await reader.client.from("letter_contents").select("body")).data).toEqual([]);
    const open = () =>
      reader.client.rpc("open_letter_file", {
        p_organisation_id: owner.orgId,
        p_letter_id: id,
        p_which: "sent",
      });
    expect((await open()).error).toBeNull();
    const log = await db.query(
      "select 1 from public.audit_log where action = 'letter.opened' and entity_id = $1 and actor_id = $2",
      [id, reader.id],
    );
    expect(log.rowCount).toBe(1);
    await db.query(
      "insert into private.staff_document_opens (user_id, document_id, own) select $1, gen_random_uuid(), false from generate_series(1, 59)",
      [reader.id],
    );
    expect((await open()).error?.code).toBe("MLLT9");
  });

  it("a new PIN from the letter's sender can't sign it for 24 hours; the signature says when and by whom", async () => {
    const w = await addWorker(owner.orgId, { first_name: "Efe", last_name: "Osa" });
    const login = await workerLogin(owner.orgId, w);
    await db.query(
      `insert into public.worker_credentials (organisation_id, worker_id, auth_user_id, pin_set_at, privacy_notice_accepted_at, created_at)
       values ($1, $2, $3, now(), now(), now() - interval '30 days')`,
      [owner.orgId, w, login.userId],
    );
    await db.query(
      `insert into public.worker_invites (organisation_id, worker_id, token_hash, sent_via, created_by, used_at)
       select $1, $2, encode(extensions.digest(c.worker_id::text, 'sha256'), 'hex'), 'email', $3, c.pin_set_at
       from public.worker_credentials c where c.worker_id = $2`,
      [owner.orgId, w, staff.hr.id],
    );
    const id = await sent(templates.warning, w);
    const pdf = await makePdf(id);
    await checked(login, id);
    const soon = await signCall(login.client, id, pdf, "Efe Osa");
    expect(soon.error?.code).toBe("MLLT7");
    expect(soon.error?.message).toContain("24 hours");
    // Sent by somebody else, it can be signed at once.
    await staff.hr.client.rpc("withdraw_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: id,
      p_reason: "Again",
    });
    expect((await send(owner.client, templates.warning, { to: [w] })).error).toBeNull();
    const second = (await letterOf(templates.warning, w))!.id;
    // A newer invite from somebody else, never used, says nothing about the PIN.
    await db.query(
      `insert into public.worker_invites (organisation_id, worker_id, token_hash, sent_via, created_by, created_at)
       values ($1, $2::uuid, encode(extensions.digest('unused ' || $2::uuid::text, 'sha256'), 'hex'), 'email', $3, now() + interval '1 second')`,
      [owner.orgId, w, owner.id],
    );
    await sign(login, second, w);
    const { rows } = await db.query(
      "select pin_set_at, invite_sent_at, invite_sent_by, invite_by_sender from public.letter_signatures where letter_id = $1",
      [second],
    );
    expect(rows[0]!.pin_set_at).toBeInstanceOf(Date);
    expect(rows[0]!.invite_sent_at).toBeInstanceOf(Date);
    expect(rows[0]!.invite_sent_by).toBe("Mgr hr");
    expect(rows[0]!.invite_by_sender).toBe(false);
    // After the 24 hours the letter's sender may be the one who sent the invite too, and it says so.
    await db.query(
      "update public.worker_credentials set pin_set_at = pin_set_at - interval '2 days' where worker_id = $1",
      [w],
    );
    await db.query(
      "update public.worker_invites i set used_at = k.pin_set_at from public.worker_credentials k where k.worker_id = i.worker_id and i.worker_id = $1 and i.used_at is not null",
      [w],
    );
    const third = await sent((await template({})).id, w);
    await sign(login, third, w);
    const { rows: both } = await db.query(
      "select invite_sent_by, invite_by_sender from public.letter_signatures where letter_id = $1",
      [third],
    );
    expect(both[0]).toEqual({ invite_sent_by: "Mgr hr", invite_by_sender: true });
  });
});

describe("the last review's findings (24 Dec 2026)", () => {
  it("N3: that a letter was declined is no news to an admin: not the email's record, nor its log line", async () => {
    const id = await sent((await template({})).id, people.chidi);
    const others = randomUUID();
    await db.query(
      `insert into public.manager_emails (organisation_id, kind, ref_id, recipients)
       values ($1, 'letter_declined', $2, 1), ($1, 'leave_request', $3, 1)`,
      [owner.orgId, id, others],
    );
    const emails = async (client: Client) =>
      (await client.from("manager_emails").select("kind").in("ref_id", [id, others]))
        .data!.map((r) => r.kind)
        .sort();
    const lines = async (client: Client) =>
      (
        await client
          .from("audit_log")
          .select("after")
          .eq("organisation_id", owner.orgId)
          .eq("entity", "manager_emails")
      ).data!.filter((r) => (r.after as { kind?: string }).kind === "letter_declined").length;
    expect(await emails(staff.admin.client)).toEqual(["leave_request"]);
    expect(await lines(staff.admin.client)).toBe(0);
    for (const who of [owner, staff.superAdmin]) {
      expect(await emails(who.client)).toEqual(["leave_request", "letter_declined"]);
      expect(await lines(who.client)).toBeGreaterThan(0);
    }
  });

  it.each([
    ["☐", "☐ (U+2610)"],
    ["😀", "😀 (U+1F600)"],
    ["مرحبا", "م (U+0645)"],
    ["文", "文 (U+6587)"],
    ["\u202e", "a hidden character (U+202E)"],
    ["a\u200bb", "a hidden character (U+200B)"],
    ["so\u00adft", "a hidden character (U+00AD)"],
    ["x\u0300\u0301", "x\u0300\u0301 (U+0078 U+0300 U+0301)"],
    [" \u0301", " \u0301 (U+0020 U+0301)"],
  ])("N4: a wording with %j is refused, and named", async (text, named) => {
    const r = await save(staff.hr.client, { body: `Rules: ${text} end.` });
    expect(r.error?.code).toBe("MLLT3");
    expect(r.error?.message).toBe(
      `A PDF can't show ${named}. Take it out, or write it another way.`,
    );
    expect((await save(staff.hr.client, { name: `Rules ${text} here` })).error).not.toBeNull();
  });

  it("N4: a real person's name is never refused: they are left out, with the character, and the rest get it", async () => {
    const odd = await addWorker(owner.orgId, { first_name: "Li 文", last_name: "Wei" });
    const fine = await addWorker(owner.orgId, {
      first_name: "Adébáyọ̀".normalize("NFD"),
      last_name: "Ọkẹkẹ́",
    });
    const t = await template({
      kind: "confirm",
      isPrivate: false,
      body: "Dear {{full_name}}, hi.",
    });
    const stop = await send(staff.hr.client, t.id, { to: [odd] });
    expect(stop.error?.code).toBe("MLLT4");
    expect(stop.error?.message).toContain(
      "Li 文 Wei has no name a PDF can show: it has 文 (U+6587).",
    );
    // The name is on every letter, so one without a blank stops too.
    const plain = await template({ kind: "confirm", isPrivate: false, body: "Rules." });
    expect((await send(staff.hr.client, plain.id, { to: [odd] })).error?.code).toBe("MLLT4");
    const id = await sent(t.id, fine);
    const { rows } = await db.query<{ body: string; ok: boolean; person_name: string }>(
      `select body, person_name, body_sha256 = encode(extensions.digest(convert_to(normalize(body, NFC), 'UTF8'), 'sha256'), 'hex') as ok
       from public.letter_contents where letter_id = $1`,
      [id],
    );
    // One form of the accents: what they see, what the PDF prints and what the fingerprint is of.
    expect(rows[0]).toEqual({
      body: "Dear Adébáyọ̀ Ọkẹkẹ́, hi.".normalize("NFC"),
      person_name: "Adébáyọ̀ Ọkẹkẹ́".normalize("NFC"),
      ok: true,
    });
  });

  it("N4: a job title only matters to a letter that gives it", async () => {
    const w = await addWorker(owner.orgId, {
      first_name: "Tola",
      last_name: "Ojo",
      job_title: "Chef 😀",
    });
    const gives = await send(staff.hr.client, (await template({ body: "As {{job_title}}." })).id, {
      to: [w],
    });
    expect(gives.error?.message).toContain("no job title a PDF can show: it has 😀 (U+1F600)");
    await sent((await template({})).id, w);
  });
});

describe("1,500 people", () => {
  it("is previewed, sent, listed and reminded quickly, with and without fresh statistics", async () => {
    const big = await createTenantUser("lt-big", "Big Letters Org");
    await db.query("update public.profiles set full_name = 'Big Owner' where user_id = $1", [
      big.id,
    ]);
    await setPart(big.client, big.orgId, "letters", true);
    await db.query(
      `insert into public.workers (organisation_id, staff_id, first_name, last_name, job_title, employment_type, start_date)
       select $1, 'B-' || g, 'Person', 'Number ' || g, 'Guard', 'permanent', '2025-01-06' from generate_series(1, 1500) g`,
      [big.orgId],
    );
    await db.query(
      `insert into public.pay_rates (organisation_id, worker_id, pay_type, basic_kobo, housing_kobo, transport_kobo, other_allowances_kobo, effective_from)
       select organisation_id, id, 'monthly', 10000000, 0, 0, 0, '2025-01-06' from public.workers where organisation_id = $1`,
      [big.orgId],
    );
    const times: Record<string, number> = {};
    const timed = async <T>(what: string, run: () => PromiseLike<T>): Promise<T> => {
      const t0 = performance.now();
      const r = await run();
      times[what] = Math.round(performance.now() - t0);
      return r;
    };
    const org = { p_organisation_id: big.orgId };
    for (const round of ["stale", "fresh"]) {
      if (round === "fresh") {
        for (const t of [
          "workers",
          "letters",
          "letter_contents",
          "inbox_items",
          "pay_rates",
          "audit_log",
        ])
          await db.query(`analyze public.${t}`);
      }
      const body = `# Policy ${round}\n\n${"Please read this with care, {{full_name}}. ".repeat(100)}`;
      const t = (await save(big.client, { kind: "confirm", body }, big.orgId)).data as {
        id: string;
        version_id: string;
      };
      const preview = await timed(`${round} preview`, () =>
        big.client.rpc("letter_preview", { ...org, p_template_id: t.id, p_audience: "everyone" }),
      );
      expect(preview.data).toMatchObject({ send: 1500, no_login: 1500 });
      const r = await timed(`${round} send`, () =>
        big.client.rpc("send_letter", {
          ...org,
          p_template_id: t.id,
          p_version_id: t.version_id,
          p_audience: "everyone",
          p_new_joiners: true,
        }),
      );
      expect(r.data).toMatchObject({ sent: 1500 });
      const c = (await save(big.client, { body: `${body} {{pay}} {{job_title}}` }, big.orgId))
        .data as { id: string; version_id: string };
      const ids = (
        await db.query<{ id: string }>(
          "select id from public.workers where organisation_id = $1 limit 500",
          [big.orgId],
        )
      ).rows.map((x) => x.id);
      const s = await timed(`${round} contracts 500`, () =>
        big.client.rpc("send_letter", {
          ...org,
          p_template_id: c.id,
          p_version_id: c.version_id,
          p_audience: "people",
          p_worker_ids: ids,
        }),
      );
      expect(s.data).toMatchObject({ sent: 500 });
      await timed(`${round} list`, () =>
        big.client.rpc("letters_list", { ...org, p_list: "waiting" }),
      );
      await timed(`${round} by template`, () => big.client.rpc("letters_by_template", org));
      await timed(`${round} counts`, () => big.client.rpc("letter_counts", org));
      await timed(`${round} table`, () =>
        big.client.from("letters").select("id").eq("organisation_id", big.orgId).limit(1000),
      );
      const d = await timed(`${round} daily`, () => admin.rpc("letters_daily"));
      expect(d.error).toBeNull();
      const w = await timed(`${round} withdraw 1500`, async () =>
        big.client.rpc("stop_policy_send", {
          ...org,
          p_policy_send_id: (r.data as { policy_send_id: string }).policy_send_id,
          p_withdraw: true,
          p_reason: "Test",
        }),
      );
      expect(w.data).toBe(1500);
    }
    if (process.env.LETTERS_TIMES)
      writeFileSync(process.env.LETTERS_TIMES, JSON.stringify(times, null, 1));
    for (const [what, ms] of Object.entries(times)) expect(ms, what).toBeLessThan(8000);
  }, 120_000);
});
