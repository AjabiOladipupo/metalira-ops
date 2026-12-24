/**
 * Slice 2.2b, job offers by an emailed link, against the real database (docs/PHASE_12_WAVE_2.md "2.2b"):
 * - who knows of offers at all, through every route: tables, lists, log, emails, exports, Home, Lira;
 * - the public side says null for every reason a link doesn't open, counts wrong addresses, and never uses a
 *   link up by itself;
 * - what was accepted never changes, by any writer, and nobody in the company can give a link its secret;
 * - joining: only the record whose address is proven, by choice, with the very same text;
 * - the same address twice, somebody who works here, a leaver, taken back while they read, a wrong address;
 * - off, paused, limits, and a closed company's deletion.
 */
import { createHash, randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  markPasswordTrusted,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

const FIGURE = "150,000";
const sha = (v: Buffer | string) => createHash("sha256").update(v).digest("hex");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<
  "superAdmin" | "hr" | "admin" | "ops" | "finance" | "lineManager",
  TestUser
>;
let wording: { id: string; version_id: string };
let count = 0;

const person = (more: Record<string, unknown> = {}) => ({
  first_name: "Adébáyọ̀",
  last_name: "Ọkẹkẹ́",
  email: `cand-${(count += 1)}-${randomUUID().slice(0, 8)}@example.test`,
  job_title: "Baker",
  start_date: "2027-02-01",
  pay_kobo: "15000000",
  pay_per: "month",
  ...more,
});
/** Where a try comes from: another network address each time, unless a test says so. */
const from = () => sha(randomUUID());
const CAP = 5000;

const send = (client: Client, p: Record<string, unknown>, w = wording, org = owner.orgId) =>
  client.rpc("send_offer", {
    p_organisation_id: org,
    p_template_id: w.id,
    p_version_id: w.version_id,
    p_person: p as never,
  });

interface Offer {
  id: string;
  link: string;
  hash: string;
  email: string;
}
/** Sends one and gives its link a secret, as the server does. */
async function offer(more: Record<string, unknown> = {}, w = wording): Promise<Offer> {
  const p = person(more);
  const { data, error } = await send(staff.hr.client, p, w);
  expect(error).toBeNull();
  const made = data as { id: string; link_id: string };
  const hash = sha(randomBytes(32));
  const armed = await admin.rpc("arm_offer_link", {
    p_link_id: made.link_id,
    p_token_hash: hash,
    p_platform_cap: CAP,
  });
  expect(armed.error).toBeNull();
  await admin.rpc("record_offer_delivery", { p_link_id: made.link_id, p_delivery: "sent" });
  return { id: made.id, link: made.link_id, hash, email: p.email };
}

const open = async (
  o: Offer,
  email = o.email,
  more: { hash?: string; address?: string | null } = {},
) => {
  const { data, error } = await admin.rpc("open_offer", {
    p_link_id: o.link,
    p_token_hash: more.hash ?? o.hash,
    p_email: email,
    p_address: (more.address === undefined ? from() : more.address) as string,
  });
  expect(error).toBeNull();
  return data as null | Record<string, string | null>;
};

async function makePdf(o: Offer, which: "sent" | "signed" = "sent"): Promise<string> {
  const bytes = Buffer.from(`%PDF-1.4\n${which} ${o.id}\n%%EOF\n`);
  await admin.storage
    .from("staff-letters")
    .upload(`${owner.orgId}/${o.id}-${which}.pdf`, bytes, { contentType: "application/pdf" });
  const { data, error } = await admin.rpc("record_offer_pdf", {
    p_offer_id: o.id,
    p_which: which,
    p_sha256: sha(bytes),
    p_size_bytes: bytes.length,
  });
  expect(error).toBeNull();
  return data!;
}

async function answer(o: Offer, more: Record<string, unknown> = {}) {
  const seen = await open(o);
  const pdf = await makePdf(o);
  const { data, error } = await admin.rpc("answer_offer", {
    p_link_id: o.link,
    p_token_hash: o.hash,
    p_email: o.email,
    p_address: from(),
    p_answer: "accepted",
    p_typed_name: "adebayo okeke",
    p_agreed: true,
    p_body_sha256: seen?.body_sha256 ?? "",
    p_pdf_sha256: pdf,
    ...more,
  } as never);
  expect(error).toBeNull();
  return data;
}

const row = async (o: Offer) =>
  (await db.query("select * from public.job_offers where id = $1", [o.id])).rows[0]!;
const asHr = (fn: string, args: Record<string, unknown>, client: Client = staff.hr.client) =>
  client.rpc(
    fn as never,
    { p_organisation_id: owner.orgId, ...args } as never,
  ) as unknown as Promise<{
    data: unknown;
    error: { code: string; message: string } | null;
  }>;

async function addWorker(fields: Record<string, unknown> = {}): Promise<string> {
  count += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: owner.orgId,
      staff_id: `OF-${count}`,
      first_name: "Adebayo",
      last_name: "Okeke",
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}
/** Their PIN was set from an invite emailed (or printed) for that record. */
async function joinedApp(worker: string, via: "email" | "print" = "email") {
  const email = `rls-of-${randomUUID()}@example.test`;
  const password = `${randomUUID()}a1`;
  const user = await admin.auth.admin.createUser({ email, password, email_confirm: true });
  const id = user.data.user!.id;
  await admin
    .from("memberships")
    .insert({ organisation_id: owner.orgId, user_id: id, role: "worker", worker_id: worker });
  await db.query(
    `insert into public.worker_invites (organisation_id, worker_id, token_hash, sent_via, created_by, created_at, used_at)
     values ($1, $2::uuid, encode(extensions.gen_random_bytes(32), 'hex'), $3, $4, now() - interval '1 minute', now())`,
    [owner.orgId, worker, via, staff.hr.id],
  );
  await db.query(
    `insert into public.worker_credentials (organisation_id, worker_id, auth_user_id, pin_set_at, privacy_notice_accepted_at)
     select $1, $2::uuid, $3, i.used_at, now() from public.worker_invites i where i.worker_id = $2::uuid`,
    [owner.orgId, worker, id],
  );
  await markPasswordTrusted(id);
  const client = anonClient();
  expect((await client.auth.signInWithPassword({ email, password })).error).toBeNull();
  return client;
}
const join = (o: Offer, worker: string, client?: Client, otherName = false) =>
  asHr("join_offer", { p_offer_id: o.id, p_worker_id: worker, p_other_name: otherName }, client);

/** Time passing: the guards hold for every writer, so a test sets one aside, in one transaction. */
async function aside(
  table: "job_offers" | "letter_links" | "onboarding_invites",
  sql: string,
  params: unknown[],
) {
  await db.query("begin");
  try {
    await db.query(`alter table public.${table} disable trigger ${table}_guard`);
    await db.query(sql, params);
    await db.query(`alter table public.${table} enable always trigger ${table}_guard`);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("of-owner", "Offers Org");
  other = await createTenantUser("of-other", "Other Offers Org");
  await db.query("update public.profiles set full_name = 'Ada Owner' where user_id = $1", [
    owner.id,
  ]);
  await db.query("update public.organisations set address = '1 Marina Road, Lagos' where id = $1", [
    owner.orgId,
  ]);
  for (const [name, role] of [
    ["superAdmin", "super_admin"],
    ["hr", "hr"],
    ["admin", "admin"],
    ["ops", "ops_manager"],
    ["finance", "finance"],
    ["lineManager", "line_manager"],
  ] as const) {
    staff[name] = await createTestUser(`of-${role}`);
    if (role === "super_admin") {
      await db.query(
        "insert into public.memberships (organisation_id, user_id, role) values ($1, $2, 'super_admin')",
        [owner.orgId, staff[name].id],
      );
    } else {
      await insertMembership(admin, {
        organisation_id: owner.orgId,
        user_id: staff[name].id,
        role,
      });
    }
    await db.query("update public.profiles set full_name = $2 where user_id = $1", [
      staff[name].id,
      `Mgr ${role.replace("_", " ")}`,
    ]);
  }
  for (const o of [owner, other]) {
    for (const p_part of ["letters", "documents"]) {
      const on = await o.client.rpc("set_staff_part", {
        p_organisation_id: o.orgId,
        p_part,
        p_enabled: true,
      });
      expect(on.error).toBeNull();
    }
  }
  // Paying, so 20 offers a day. The other company is on trial.
  await db.query("begin");
  await db.query("set local session_replication_role = replica");
  await db.query(
    "update public.company_subscriptions set status = 'active' where organisation_id = $1",
    [owner.orgId],
  );
  await db.query("commit");
  const t = await staff.hr.client.rpc("save_letter_template", {
    p_organisation_id: owner.orgId,
    p_name: "Offer of a job",
    p_kind: "sign",
    p_private: true,
    p_is_contract: true,
    p_body:
      "Dear {{full_name}}, we offer you work as {{job_title}} from {{start_date}} at {{pay}}.",
  });
  expect(t.error).toBeNull();
  wording = t.data as typeof wording;
}, 120_000);

afterAll(async () => {
  await db.end();
});

// The day's 20 offers are tested on their own.
beforeEach(async () => {
  await db.query("delete from private.offer_emails");
  await aside(
    "job_offers",
    "update public.job_offers set sent_at = sent_at - interval '2 days' where organisation_id = $1 and sent_at > now() - interval '1 day'",
    [owner.orgId],
  );
});

describe("sending", () => {
  it("fills in what was typed, fixes it, and never returns a link", async () => {
    const o = await offer();
    const { rows } = await db.query(
      "select body, body_sha256, person_name from public.job_offer_contents where offer_id = $1",
      [o.id],
    );
    expect(rows[0].body).toBe(
      `Dear Adébáyọ̀ Ọkẹkẹ́, we offer you work as Baker from 1 February 2027 at ₦${FIGURE} a month.`.normalize(
        "NFC",
      ),
    );
    expect(rows[0].body_sha256).toBe(sha(rows[0].body));
    expect(await row(o)).toMatchObject({
      status: "sent",
      contains_pay: true,
      signer_name: "Mgr hr",
      job_title: "Baker",
    });
    const facts = await asHr("offer_facts", { p_offer_id: o.id });
    expect(facts.error).toBeNull();
    expect(JSON.stringify(facts.data)).not.toMatch(/hash|token|150,000|15000000/);
  });

  it("asks for a blank left empty, and shows it filled in first", async () => {
    const p = person({ job_title: "" });
    const seen = await asHr("offer_preview", { p_template_id: wording.id, p_person: p });
    expect(seen.data).toMatchObject({
      missing: ["job title"],
      address: null,
      left_today: expect.any(Number),
    });
    const r = await send(staff.hr.client, p);
    expect(r.error).toMatchObject({
      code: "MLJF4",
      message: "The letter gives a job title. Fill it in.",
    });
  });

  it.each([
    [{ email: "аda@example.test" }, "MLJF3"],
    [{ email: "ada@exämple.test" }, "MLJF3"],
    [{ email: "ada eze@example.test" }, "MLJF3"],
    [{ email: "ada\u200b@example.test" }, "MLJF3"],
    [{ email: "ada@localhost" }, "MLJF3"],
    [{ first_name: "Li 文" }, "MLJF4"],
    [{ first_name: "" }, "MLJF3"],
    [{ first_name: "Go to www.example.test" }, "MLJF3"],
    [{ job_title: "Chef 😀" }, "MLJF4"],
    [{ start_date: "soon" }, "MLJF3"],
    [{ pay_kobo: "-5" }, "MLJF3"],
    [{ pay_kobo: "1.5" }, "MLJF3"],
  ])("refuses %j", async (more, code) => {
    expect((await send(staff.hr.client, person(more))).error?.code).toBe(code);
  });

  it("keeps the address in one form: capitals and spaces around it make no other person", async () => {
    const email = `case-${randomUUID().slice(0, 8)}@example.test`;
    const o = await offer({ email: `  ${email.toUpperCase()} ` });
    expect((await row(o)).email).toBe(email);
    const twice = await send(staff.hr.client, person({ email }));
    expect(twice.error?.code).toBe("MLJF7");
    expect(twice.error?.message).toContain("still waiting");
    expect(await open({ ...o, email: ` ${email.toUpperCase()}` })).toMatchObject({
      status: "sent",
    });
  });

  it("refuses the address of somebody who works here or signs in here; says that a leaver used to; says a name twice", async () => {
    const works = `works-${randomUUID().slice(0, 8)}@example.test`;
    const w = await addWorker({ email: works });
    expect((await send(staff.hr.client, person({ email: works }))).error?.message).toContain(
      "belongs to somebody in your company",
    );
    expect((await send(staff.hr.client, person({ email: staff.finance.email }))).error?.code).toBe(
      "MLJF7",
    );
    expect((await send(staff.hr.client, person({ email: staff.hr.email }))).error?.code).toBe(
      "MLJF7",
    );
    await db.query(
      "update public.workers set status = 'ended', end_date = current_date where id = $1",
      [w],
    );
    const seen = await asHr("offer_preview", {
      p_template_id: wording.id,
      p_person: person({ email: works }),
    });
    expect(seen.data).toMatchObject({ address: "left" });
    await offer({ email: works });
    const again = await asHr("offer_preview", { p_template_id: wording.id, p_person: person() });
    expect(again.data).toMatchObject({ same_name: true });
  });

  it("takes only a private letter to sign without a staff ID, in the wording that was looked at", async () => {
    for (const [body, kind, isPrivate] of [
      ["Staff {{staff_id}}.", "sign", true],
      ["Rules.", "confirm", true],
      ["Hello.", "sign", false],
    ] as const) {
      const t = await staff.hr.client.rpc("save_letter_template", {
        p_organisation_id: owner.orgId,
        p_name: `Other ${kind} ${isPrivate} ${body.length > 8 ? "id" : "none"}`,
        p_kind: kind,
        p_private: isPrivate,
        p_is_contract: false,
        p_body: body,
      });
      expect(t.error).toBeNull();
      expect((await send(staff.hr.client, person(), t.data as never)).error?.code).toBe("MLJF3");
    }
    const old = await send(staff.hr.client, person(), { ...wording, version_id: randomUUID() });
    expect(old.error?.code).toBe("MLLT5");
  });
});

describe("who knows of offers", () => {
  it("an owner, a super admin and HR; not an admin, ops, Finance, a line manager or another company, by any route", async () => {
    const o = await offer();
    await answer(o);
    for (const who of [owner, staff.superAdmin, staff.hr]) {
      expect((await who.client.from("job_offers").select("id").eq("id", o.id)).data).toHaveLength(
        1,
      );
      expect((await who.client.from("job_offer_contents").select("offer_id")).data).toEqual([]);
      expect((await who.client.from("letter_links").select("token_hash" as "id")).error?.code).toBe(
        "42501",
      );
      expect((await asHr("offer_facts", { p_offer_id: o.id }, who.client)).error).toBeNull();
    }
    for (const who of [staff.admin, staff.ops, staff.finance, staff.lineManager, other]) {
      for (const t of [
        "job_offers",
        "letter_links",
        "job_offer_answers",
        "job_offer_contents",
      ] as const) {
        expect((await who.client.from(t).select("organisation_id")).data, t).toEqual([]);
      }
      for (const [fn, args] of [
        ["offers_list", { p_list: "all" }],
        ["offer_facts", { p_offer_id: o.id }],
        ["offer_counts", {}],
        ["open_offer_file", { p_offer_id: o.id, p_which: "sent" }],
        ["offer_person_copy", { p_offer_id: o.id, p_checked: true }],
        ["ask_offer_link", { p_offer_id: o.id }],
        ["withdraw_offer", { p_offer_id: o.id, p_reason: "x" }],
        ["offer_preview", { p_template_id: wording.id, p_person: person() }],
      ] as const) {
        expect((await asHr(fn, args, who.client)).error?.code, fn).toBe("42501");
      }
    }
    const log = await staff.admin.client
      .from("audit_log")
      .select("action")
      .like("action", "offer.%");
    expect(log.data).toEqual([]);
    const mine = await owner.client
      .from("audit_log")
      .select("action, after, before")
      .eq("entity_id", o.id);
    expect(mine.data!.map((r) => r.action).sort()).toEqual([
      "offer.accepted",
      "offer.link_sent",
      "offer.sent",
    ]);
    expect(JSON.stringify(mine.data)).not.toMatch(/150|okeke|Baker|example\.test|Offer of/i);
    const emails = await db.query(
      "select 1 from public.manager_emails where organisation_id = $1",
      [owner.orgId],
    );
    expect(emails.rowCount).toBe(0);
  });

  it("lists without pay or text, and Home's counts follow", async () => {
    const list = await asHr("offers_list", { p_list: "all" });
    expect(JSON.stringify(list.data)).not.toMatch(/150|a month|body/);
    expect((list.data as { counts: { all: number } }).counts.all).toBeGreaterThan(1);
    expect((await asHr("offer_counts", {})).data).toMatchObject({
      todo: 1,
      answered: 1,
      no_answer: 0,
    });
  });

  it("nobody through Lira", async () => {
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("select set_config('request.jwt.claims', $1, true)", [
        JSON.stringify({ sub: owner.id, role: "authenticated" }),
      ]);
      await expect(
        db.query("select private.offers_list($1, 'all', 10, 0)", [owner.orgId]),
      ).rejects.toMatchObject({ code: "MLJF0" });
    } finally {
      await db.query("rollback");
    }
  });
});

describe("a link", () => {
  it("nobody signed in can give one its secret, and one without a secret opens nothing", async () => {
    const { data } = await send(staff.hr.client, person());
    const made = data as { id: string; link_id: string };
    for (const c of [staff.hr.client, owner.client, anonClient()]) {
      const r = await c.rpc("arm_offer_link", {
        p_link_id: made.link_id,
        p_token_hash: "a".repeat(64),
        p_platform_cap: CAP,
      });
      expect(r.error?.code).toBe("42501");
      const o = await c.rpc("open_offer", {
        p_link_id: made.link_id,
        p_token_hash: "a".repeat(64),
        p_email: "x",
        p_address: from(),
      });
      expect(o.error?.code).toBe("42501");
    }
    const none = await admin.rpc("open_offer", {
      p_link_id: made.link_id,
      p_token_hash: null as never,
      p_email: "x",
      p_address: from(),
    });
    expect(none.data).toBeNull();
    // Once only, and only while it is fresh.
    await admin.rpc("arm_offer_link", {
      p_link_id: made.link_id,
      p_token_hash: sha("one"),
      p_platform_cap: CAP,
    });
    const again = await admin.rpc("arm_offer_link", {
      p_link_id: made.link_id,
      p_token_hash: sha("two"),
      p_platform_cap: CAP,
    });
    expect(again.error?.code).toBe("MLJF2");
  });

  it("opens for the address it went to, as often as they like, and changes nothing", async () => {
    const o = await offer();
    for (let i = 0; i < 3; i += 1) {
      expect(await open(o)).toMatchObject({
        status: "sent",
        company_name: "Offers Org",
        body: expect.stringContaining(FIGURE),
      });
    }
    expect((await row(o)).status).toBe("sent");
    const { rows } = await db.query(
      "select failed_checks, opened_at from public.letter_links where id = $1",
      [o.link],
    );
    expect(rows[0]).toMatchObject({ failed_checks: 0, opened_at: expect.any(Date) });
  });

  it("says the same nothing for every reason it doesn't open", async () => {
    const o = await offer();
    expect(await open(o, o.email, { hash: sha("wrong") })).toBeNull();
    expect(await open({ ...o, link: randomUUID() })).toBeNull();
    expect(await open(o, "someone@example.test")).toBeNull();
    expect(await open(o, "")).toBeNull();
    expect(await open(o, o.email, { address: null })).toBeNull();
    // Only the wrong addresses, with the right secret, were counted.
    const { rows } = await db.query("select failed_checks from public.letter_links where id = $1", [
      o.link,
    ]);
    expect(rows[0].failed_checks).toBe(2);
    await aside(
      "letter_links",
      "update public.letter_links set created_at = now() - interval '20 days', expires_at = now() - interval '6 days' where id = $1",
      [o.link],
    );
    expect(await open(o)).toBeNull();
    expect(await answer(o)).toBeNull();
  });

  it("ends after 5 wrong addresses; a new link from HR opens, and the old one stays shut", async () => {
    const o = await offer();
    for (let i = 0; i < 5; i += 1) expect(await open(o, `guess${i}@example.test`)).toBeNull();
    expect(await open(o)).toBeNull();
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      state: "locked",
      status: "sent",
    });
    const link = (await asHr("ask_offer_link", { p_offer_id: o.id })).data as string;
    const hash = sha(randomBytes(32));
    await admin.rpc("arm_offer_link", {
      p_link_id: link,
      p_token_hash: hash,
      p_platform_cap: CAP,
    });
    await admin.rpc("record_offer_delivery", { p_link_id: link, p_delivery: "sent" });
    expect(await open({ ...o, link, hash })).toMatchObject({ status: "sent" });
    expect(await open(o)).toBeNull();
  });

  /** Another link for it: armed, and its email said to have gone (or not). */
  async function another(o: Offer, delivery: string | null = "sent", cap = CAP) {
    const link = (await asHr("ask_offer_link", { p_offer_id: o.id })).data as string;
    const hash = sha(randomBytes(32));
    const armed = await admin.rpc("arm_offer_link", {
      p_link_id: link,
      p_token_hash: hash,
      p_platform_cap: cap,
    });
    expect(armed.error).toBeNull();
    if (delivery) {
      await admin.rpc("record_offer_delivery", { p_link_id: link, p_delivery: delivery });
    }
    return { ...o, link, hash, armed: armed.data !== null };
  }
  const facts = async (o: Offer) =>
    (await asHr("offer_facts", { p_offer_id: o.id })).data as Record<string, unknown>;

  it("M1: with the day's emails used up, the link they have goes on and nothing is used up", async () => {
    const o = await offer();
    expect(await open(o)).not.toBeNull();
    const before = await facts(o);
    // The platform's count, then the company's own.
    const capped = await another(o, null, 1);
    expect(capped.armed).toBe(false);
    await db.query(
      "insert into private.offer_emails (organisation_id, kind, ref) select $1, 'link', gen_random_uuid() from generate_series(1, 20)",
      [owner.orgId],
    );
    expect((await another(o, null)).armed).toBe(false);
    expect(await open(o)).not.toBeNull();
    expect(await open(capped)).toBeNull();
    expect(await facts(o)).toMatchObject({
      state: "opened",
      links_left: before.links_left,
      emails_left: 0,
    });
    const r = await send(staff.hr.client, person());
    expect(r.error?.message).toContain("Today's emails about offers are used up");
  });

  it("M1: only once a new link's email has gone does the one before end; only sent ones count, 5 an offer", async () => {
    const o = await offer();
    await another(o, "failed");
    expect(await open(o)).not.toBeNull();
    expect(await facts(o)).toMatchObject({ state: "opened", links_left: 4 });
    const armed = await another(o, null);
    expect(await open(o)).not.toBeNull();
    await admin.rpc("record_offer_delivery", { p_link_id: armed.link, p_delivery: "sent" });
    expect(await open(o)).toBeNull();
    expect(await open(armed)).not.toBeNull();
    for (let i = 0; i < 3; i += 1) await another(o);
    expect(await facts(o)).toMatchObject({ links_left: 0 });
    expect((await asHr("ask_offer_link", { p_offer_id: o.id })).error?.code).toBe("MLJF9");
  });

  it("M2: whoever has the link and the address is never refused because others share their network", async () => {
    const shared = from();
    const o = await offer();
    // Right answers aren't counted.
    for (let i = 0; i < 3; i += 1)
      expect(await open(o, o.email, { address: shared })).not.toBeNull();
    const failures = async () =>
      (
        await db.query<{ n: number }>(
          "select count(*)::integer as n from private.offer_attempts where key = $1",
          [`ip:${shared}`],
        )
      ).rows[0]!.n;
    expect(await failures()).toBe(0);
    expect(await open({ ...o, link: randomUUID() }, "x", { address: shared })).toBeNull();
    expect(await failures()).toBe(1);
    await db.query(
      "insert into private.offer_attempts (key) select $1 from generate_series(1, 299)",
      [`ip:${shared}`],
    );
    expect(await open(o, o.email, { address: shared })).toMatchObject({ status: "sent" });
    // Past the limit a failure isn't written down again.
    expect(await open(o, "guess@example.test", { address: shared })).toBeNull();
    expect(await failures()).toBe(300);
    // N1: but on a link that is there it always counts, so filling up an address buys no more guesses.
    for (let i = 0; i < 4; i += 1)
      expect(await open(o, `guess-${i}@example.test`, { address: shared })).toBeNull();
    expect(await failures()).toBe(300);
    const { rows } = await db.query(
      "select failed_checks, ended_at is not null as ended from public.letter_links where id = $1",
      [o.link],
    );
    expect(rows[0]).toEqual({ failed_checks: 5, ended: true });
    expect(await open(o)).toBeNull();
  });

  it("20 tries an hour on one link, right ones too; tries on links that aren't there leave no trace of them", async () => {
    const o = await offer();
    for (let i = 0; i < 20; i += 1) expect(await open(o)).not.toBeNull();
    expect(await open(o)).toBeNull();
    const nowhere = randomUUID();
    await open({ ...o, link: nowhere });
    const { rowCount } = await db.query("select 1 from private.offer_attempts where key like $1", [
      `%${nowhere}%`,
    ]);
    expect(rowCount).toBe(0);
  });

  it("stops while Letters is off, the company is suspended or read-only, or support paused such links", async () => {
    const o = await offer();
    const without = async (sql: string) => {
      await db.query("begin");
      try {
        await db.query("set local session_replication_role = replica");
        await db.query(sql);
        await db.query("set local session_replication_role = origin");
        await db.query(
          `select set_config('request.jwt.claims', '{"role":"service_role"}', true), set_config('request.jwt.claim.role', 'service_role', true)`,
        );
        const { rows } = await db.query("select private.open_offer($1, $2, $3, $4) as v", [
          o.link,
          o.hash,
          o.email,
          from(),
        ]);
        return rows[0].v;
      } finally {
        await db.query("rollback");
      }
    };
    expect(await without("select 1")).not.toBeNull();
    for (const sql of [
      `update public.organisations set letters_enabled = false where id = '${owner.orgId}'`,
      `update public.organisations set people_enabled = false, payroll_enabled = false, shifts_enabled = false where id = '${owner.orgId}'`,
      `update public.company_subscriptions set status = 'read_only' where organisation_id = '${owner.orgId}'`,
      `insert into private.platform_feature_kills (feature, subject_organisation_id, killed, reason, set_by) values ('job_offers', '${owner.orgId}', true, 'A test', gen_random_uuid())`,
      `insert into private.platform_company_holds (subject_organisation_id, kind, reason, placed_by) values ('${owner.orgId}', 'suspend', 'A test', gen_random_uuid())`,
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on) values ('${owner.orgId}', gen_random_uuid(), current_date, (current_date + interval '12 months')::date)`,
    ]) {
      expect(await without(sql), sql).toBeNull();
    }
  });
});

describe("answering", () => {
  it("accepting keeps the name, the time, the address and both fingerprints; twice is once", async () => {
    const o = await offer();
    expect(await answer(o)).toBe("accepted");
    expect(await answer(o)).toBe("already");
    const { rows } = await db.query("select * from public.job_offer_answers where offer_id = $1", [
      o.id,
    ]);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      answer: "accepted",
      typed_name: "adebayo okeke",
      email: o.email,
      link_id: o.link,
      statement: "I accept this offer",
    });
    expect(rows[0].pdf_sha256).toMatch(/^[0-9a-f]{64}$/);
    // The same link still gives them their copy.
    expect(await open(o)).toMatchObject({ status: "accepted", typed_name: "adebayo okeke" });
  });

  it("two presses at once make one answer", async () => {
    const o = await offer();
    const seen = await open(o);
    const pdf = await makePdf(o);
    const press = () =>
      admin.rpc("answer_offer", {
        p_link_id: o.link,
        p_token_hash: o.hash,
        p_email: o.email,
        p_address: from(),
        p_answer: "accepted",
        p_typed_name: "Adebayo Okeke",
        p_agreed: true,
        p_body_sha256: seen!.body_sha256!,
        p_pdf_sha256: pdf,
      });
    const got = (await Promise.all([press(), press(), press()])).map((r) => r.data).sort();
    expect(got).toEqual(["accepted", "already", "already"]);
  });

  it("needs their name, the tick, and the very text and PDF they were shown", async () => {
    const o = await offer();
    expect(await answer(o, { p_typed_name: "Somebody Else" })).toBe("name");
    expect(await answer(o, { p_agreed: false })).toBe("name");
    expect(await answer(o, { p_typed_name: "Adebayo Okeke 😀" })).toBe("unprintable");
    expect(await answer(o, { p_body_sha256: sha("other") })).toBe("changed");
    expect(await answer(o, { p_pdf_sha256: sha("other") })).toBe("changed");
    expect(await answer(o, { p_answer: "signed" })).toBeNull();
    // A stored file that was swapped isn't the one that was sent.
    await admin.storage.from("staff-letters").remove([`${owner.orgId}/${o.id}-sent.pdf`]);
    await admin.storage
      .from("staff-letters")
      .upload(`${owner.orgId}/${o.id}-sent.pdf`, Buffer.from("%PDF-1.4 other"), {
        contentType: "application/pdf",
      });
    expect(await answer(o)).toBe("changed");
    expect((await row(o)).status).toBe("sent");
  });

  it("declining asks for a reason, and HR may offer again", async () => {
    const o = await offer();
    expect(await answer(o, { p_answer: "declined", p_reason: "  " })).toBe("reason");
    expect(await answer(o, { p_answer: "declined", p_reason: "Too\n far <b>" })).toBe("declined");
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      state: "declined",
      answer: { reason: "Too far b" },
    });
    await offer({ email: o.email });
  });

  it("taken back while they read: said plainly to whoever passed the check; a wrong address says nothing", async () => {
    const o = await offer();
    await open(o);
    expect(
      (await asHr("withdraw_offer", { p_offer_id: o.id, p_reason: "The post is filled" })).error,
    ).toBeNull();
    expect(await answer(o)).toBe("withdrawn");
    expect(await open(o)).toEqual({ status: "withdrawn" });
    const w = await offer();
    await open(w);
    await asHr("withdraw_offer", {
      p_offer_id: w.id,
      p_reason: "Typed wrongly",
      p_wrong_address: true,
    });
    expect(await open(w)).toBeNull();
    expect(await answer(w)).toBeNull();
  });

  it("L1: answered by a stranger: every link ends, the answer stays, and it can't be joined; closing one leaves the person their copy", async () => {
    for (const said of ["accepted", "declined"]) {
      const o = await offer();
      await answer(o, { p_answer: said, p_reason: said === "declined" ? "Not me" : null });
      expect(await open(o)).not.toBeNull();
      const args = { p_offer_id: o.id, p_reason: "Typed wrongly", p_wrong_address: true };
      expect((await asHr("withdraw_offer", args)).error).toBeNull();
      expect(await open(o)).toBeNull();
      expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
        status: said,
        state: "wrong_address",
        misdirected_note: "Typed wrongly",
        answer: { answer: said },
      });
      expect((await asHr("withdraw_offer", args)).error?.code).toBe("MLJF2");
      const w = await addWorker({ email: o.email });
      await joinedApp(w);
      expect((await join(o, w)).error?.code).toBe("MLJF2");
      expect((await asHr("close_offer", { p_offer_id: o.id, p_note: "No" })).error?.code).toBe(
        "MLJF2",
      );
      await expect(
        db.query(
          "update public.job_offers set misdirected_at = null, misdirected_by = null, misdirected_note = null where id = $1",
          [o.id],
        ),
      ).rejects.toMatchObject({ code: "MLJF1" });
    }
    const c = await offer();
    await answer(c);
    // N5: "not joining" leaves the person their copy.
    expect(
      (await asHr("close_offer", { p_offer_id: c.id, p_note: "Not joining" })).error,
    ).toBeNull();
    expect(await open(c)).toMatchObject({
      status: "accepted",
      body: expect.stringContaining(FIGURE),
    });
  });

  it("what was accepted is fixed for every writer, and can't be withdrawn", async () => {
    const o = await offer();
    await answer(o);
    expect((await asHr("withdraw_offer", { p_offer_id: o.id, p_reason: "No" })).error?.code).toBe(
      "MLJF2",
    );
    for (const sql of [
      "update public.job_offers set first_name = 'X' where id = $1",
      "update public.job_offers set status = 'declined' where id = $1",
      "update public.job_offers set status = 'sent', answered_at = null where id = $1",
      "delete from public.job_offers where id = $1",
      "update public.job_offer_contents set body = 'X' where offer_id = $1",
      "update public.job_offer_contents set sent_pdf_sha256 = repeat('a', 64) where offer_id = $1",
      "delete from public.job_offer_contents where offer_id = $1",
      "update public.job_offer_answers set typed_name = 'X Y' where offer_id = $1",
      "delete from public.job_offer_answers where offer_id = $1",
      "update public.letter_links set expires_at = now() + interval '1 year' where offer_id = $1",
      "update public.letter_links set token_hash = repeat('b', 64) where offer_id = $1",
      "delete from public.letter_links where offer_id = $1",
    ]) {
      await expect(db.query(sql, [o.id]), sql).rejects.toMatchObject({ code: "MLJF1" });
    }
    const waits = await offer();
    await expect(
      db.query(
        "update public.job_offers set status = 'accepted', answered_at = now() where id = $1",
        [waits.id],
      ),
    ).rejects.toMatchObject({ code: "MLJF1" });
    await expect(db.query("truncate public.job_offers cascade")).rejects.toBeTruthy();
  });

  it("not joining after all: closed with a note, once", async () => {
    const o = await offer();
    expect((await asHr("close_offer", { p_offer_id: o.id, p_note: "x" })).error?.code).toBe(
      "MLJF2",
    );
    await answer(o);
    expect(
      (await asHr("close_offer", { p_offer_id: o.id, p_note: "Took another job" })).error,
    ).toBeNull();
    expect((await asHr("close_offer", { p_offer_id: o.id, p_note: "Again" })).error?.code).toBe(
      "MLJF2",
    );
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      state: "closed",
      closed_note: "Took another job",
    });
  });
});

describe("joining", () => {
  it("only a record whose address is proven, and the very same text goes to them to sign", async () => {
    const o = await offer();
    await answer(o);
    const typed = await addWorker({ email: o.email });
    const printed = await addWorker({ email: o.email, first_name: "Ade" });
    await joinedApp(printed, "print");
    const stranger = await addWorker({ email: "stranger@example.test" });
    await joinedApp(stranger);
    for (const w of [typed, printed, stranger])
      expect((await join(o, w)).error?.code).toBe("MLJF5");
    const facts = (await asHr("offer_facts", { p_offer_id: o.id })).data as {
      people: { worker_id: string; proven: boolean }[];
    };
    expect(facts.people.map((p) => p.proven)).toEqual([false, false]);
    expect(facts.people.map((p) => p.worker_id)).not.toContain(stranger);

    const client = await joinedApp(typed);
    const made = await join(o, typed);
    expect(made.error).toBeNull();
    expect((await join(o, typed)).error?.code).toBe("MLJF2");
    const { rows } = await db.query(
      `select l.offer_id, l.private, l.contains_pay, l.is_contract, l.signer_name, c.body_sha256 = x.body_sha256 as same
       from public.letters l join public.letter_contents c on c.letter_id = l.id join public.job_offer_contents x on x.offer_id = l.offer_id
       where l.id = $1`,
      [made.data],
    );
    expect(rows[0]).toEqual({
      offer_id: o.id,
      private: true,
      contains_pay: true,
      is_contract: true,
      signer_name: "Mgr hr",
      same: true,
    });
    const mine = await client.rpc("my_letters", { p_organisation_id: owner.orgId });
    expect(mine.data).toMatchObject([{ id: made.data, status: "sent", kind: "sign" }]);
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      state: "joining",
    });
    expect(
      (await db.query("select 1 from public.pay_rates where worker_id = $1", [typed])).rowCount,
    ).toBe(0);
  });

  it("L3: a record with another name is joined only once somebody ticks that it is the same person", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: o.email, first_name: "Musa", last_name: "Bello" });
    await joinedApp(w);
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      people: [{ worker_id: w, proven: true, same_name: false }],
    });
    const no = await join(o, w);
    expect(no.error?.code).toBe("MLJF3");
    expect(no.error?.message).toBe(
      "The offer names Adébáyọ̀ Ọkẹkẹ́, and this record is Musa Bello. Tick that they are the same person.",
    );
    expect((await join(o, w, undefined, true)).error).toBeNull();
    // N8: the tick is on record, without the names.
    const { rows } = await db.query(
      "select after from public.audit_log where action = 'offer.joined' and entity_id = $1",
      [o.id],
    );
    expect(rows).toEqual([{ after: { names_differ: true } }]);
  });

  it("L5: an offer to an address of one's own, before anybody joined it, is for an owner alone", async () => {
    const byLogin = await offer();
    const byRecord = await offer();
    await answer(byLogin);
    await answer(byRecord);
    const made = await createTestUser("of-new-hr");
    await db.query("update auth.users set email = $2 where id = $1", [made.id, byLogin.email]);
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: made.id, role: "hr" });
    const w = await addWorker({ email: byRecord.email });
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at)
       select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days' from public.memberships m
       where m.organisation_id = $1 and m.user_id = $3`,
      [owner.orgId, w, made.id, owner.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [w],
    );
    const own = [byLogin.id, byRecord.id];
    const seen = async () =>
      (await made.client.from("job_offers").select("id").in("id", own)).data!.map((x) => x.id);
    // N4: an address somebody typed on their record hides nothing from them.
    expect(await seen()).toEqual([byRecord.id]);
    await aside(
      "onboarding_invites",
      `insert into public.onboarding_invites (organisation_id, email, role, job_title, on_payroll, token_hash, status, created_by, worker_id, submitted_at, decided_at, decided_by)
       values ($1, $2, 'staff', 'Baker', true, $3, 'approved', $4, $5, now(), now(), $4)`,
      [owner.orgId, byRecord.email, sha(randomUUID()), staff.hr.id, w],
    );
    expect((await made.client.from("job_offers").select("id").in("id", own)).data).toEqual([]);
    expect(
      (await made.client.from("job_offer_answers").select("id").in("offer_id", own)).data,
    ).toEqual([]);
    expect(
      JSON.stringify((await asHr("offers_list", { p_list: "all" }, made.client)).data),
    ).not.toMatch(new RegExp(own.join("|")));
    for (const id of own) {
      for (const [fn, args] of [
        ["offer_facts", {}],
        ["open_offer_file", { p_which: "sent" }],
        ["offer_person_copy", { p_checked: true }],
        ["close_offer", { p_note: "No" }],
        ["withdraw_offer", { p_reason: "No", p_wrong_address: true }],
        ["ask_offer_link", {}],
      ] as const) {
        const r = await asHr(fn, { p_offer_id: id, ...args }, made.client);
        expect(r.error?.code, fn).toBe("MLJF2");
      }
    }
    expect((await owner.client.from("job_offers").select("id").in("id", own)).data).toHaveLength(2);
  });

  it("N3: a super admin's company export leaves out an offer to their own address that nobody tied", async () => {
    const o = await offer();
    await answer(o);
    const others = await offer();
    await makePdf(others);
    const was = (
      await db.query<{ email: string }>("select email from auth.users where id = $1", [
        staff.superAdmin.id,
      ])
    ).rows[0]!.email;
    await db.query("update auth.users set email = $2 where id = $1", [
      staff.superAdmin.id,
      o.email,
    ]);
    try {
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
        const names = (files.data as unknown as { name: string }[]).map((f) => f.name).join();
        expect(names.includes(o.id)).toBe(has);
        expect(names).toContain(others.id);
        for (const table of ["job_offers", "job_offer_contents", "job_offer_answers"]) {
          const rows = await who.rpc("data_export_rows", {
            p_export_id: begun.data!,
            p_kind: "company",
            p_table: table,
          } as never);
          expect(rows.error, table).toBeNull();
          expect(JSON.stringify(rows.data).includes(o.id), table).toBe(has);
        }
      }
    } finally {
      await db.query("update auth.users set email = $2 where id = $1", [staff.superAdmin.id, was]);
    }
  });

  it("an address changed on the record after they joined proves nothing", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: "before@example.test" });
    await joinedApp(w);
    await admin.from("workers").update({ email: o.email }).eq("id", w);
    expect((await join(o, w)).error?.code).toBe("MLJF5");
  });

  it("an invite sent to that address, and approved, proves it; one's own record never", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: o.email });
    await aside(
      "onboarding_invites",
      `insert into public.onboarding_invites (organisation_id, email, role, job_title, on_payroll, token_hash, status, created_by, worker_id, submitted_at, decided_at, decided_by)
       values ($1, $2, 'staff', 'Baker', true, encode(extensions.gen_random_bytes(32), 'hex'), 'approved', $3, $4, now(), now(), $3)`,
      [owner.orgId, o.email, staff.hr.id, w],
    );
    // The super admin whose own record it is, or was once.
    await db.query(
      `insert into public.manager_clock_links (organisation_id, worker_id, membership_id, manager_user_id, status, requested_by, expires_at)
       select $1, $2, m.id, $3, 'pending', $4, now() + interval '7 days' from public.memberships m
       where m.organisation_id = $1 and m.user_id = $3`,
      [owner.orgId, w, staff.superAdmin.id, owner.id],
    );
    await db.query(
      "update public.manager_clock_links set status = 'accepted', accepted_at = now() where worker_id = $1",
      [w],
    );
    expect((await join(o, w, staff.superAdmin.client)).error?.code).toBe("MLLTA");
    expect((await join(o, w)).error).toBeNull();
  });

  it("they don't agree in the app: nothing is filed, and HR may choose again; the text can't differ", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: o.email });
    const client = await joinedApp(w);
    const first = (await join(o, w)).data as string;
    await makePdf(o, "signed");
    expect((await admin.rpc("file_accepted_offer", { p_offer_id: o.id })).error?.code).toBe(
      "MLJF2",
    );
    const no = await client.rpc("decline_letter", {
      p_organisation_id: owner.orgId,
      p_letter_id: first,
      p_reason: "Not mine",
    });
    expect(no.error).toBeNull();
    expect((await asHr("offer_facts", { p_offer_id: o.id })).data).toMatchObject({
      state: "accepted",
    });
    expect((await join(o, w)).error).toBeNull();
    expect(
      (await db.query("select 1 from public.worker_documents where worker_id = $1", [w])).rowCount,
    ).toBe(0);
    await expect(
      db.query(
        `insert into public.letter_contents (letter_id, organisation_id, worker_id, body, body_sha256, company_name, person_name, staff_id)
         select l.id, l.organisation_id, l.worker_id, 'Other', encode(extensions.digest('Other', 'sha256'), 'hex'), 'C', 'P', 'S'
         from public.letters l where l.offer_id = $1 and l.status = 'sent'`,
        [o.id],
      ),
    ).rejects.toMatchObject({ code: "MLJF1" });
  });

  it("once they sign it, the accepted offer goes on their file, and in their own copy", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: o.email });
    await joinedApp(w);
    const letter = (await join(o, w)).data as string;
    const signed = await makePdf(o, "signed");
    // As 2.2a's tests prove it, signing itself is the person's own; here only that it was.
    await db.query("begin");
    await db.query("alter table public.letters disable trigger letters_guard");
    await db.query(
      "update public.letters set status = 'signed', answered_at = now() where id = $1",
      [letter],
    );
    await db.query("alter table public.letters enable always trigger letters_guard");
    await db.query("commit");
    const todo = await admin.rpc("offers_to_finish", { p_limit: 500 });
    expect(todo.data!.find((r) => r.offer_id === o.id)).toMatchObject({ file: true });
    expect((await admin.rpc("file_accepted_offer", { p_offer_id: o.id })).error?.code).toBe(
      "MLJF6",
    );
    const bytes = Buffer.from(`%PDF-1.4\nsigned ${o.id}\n%%EOF\n`);
    await admin.storage
      .from("staff-documents")
      .upload(`${owner.orgId}/${o.id}.pdf`, bytes, { contentType: "application/pdf" });
    const filed = await admin.rpc("file_accepted_offer", { p_offer_id: o.id });
    expect(filed.error).toBeNull();
    expect((await admin.rpc("file_accepted_offer", { p_offer_id: o.id })).data).toBe(filed.data);
    const { rows } = await db.query(
      `select f.sha256, t.for_letters, d.source from public.worker_documents d join public.worker_document_files f on f.id = d.file_id
       join public.document_types t on t.id = d.document_type_id where d.id = $1`,
      [filed.data],
    );
    expect(rows[0]).toEqual({ sha256: signed, for_letters: true, source: "letter" });
    const begun = await staff.hr.client.rpc("begin_data_export", {
      p_organisation_id: owner.orgId,
      p_kind: "worker",
      p_worker_id: w,
    });
    expect(begun.error).toBeNull();
    const copy = await staff.hr.client.rpc("data_export_worker_offers", {
      p_export_id: begun.data!,
    });
    expect(JSON.stringify(copy.data)).toContain(FIGURE);
    expect(copy.data).toMatchObject({ elsewhere: 0 });
    const files = await staff.hr.client.rpc("data_export_worker_files", {
      p_export_id: begun.data!,
    });
    expect(JSON.stringify(files.data)).toContain(`${o.id}-signed.pdf`);
  });
});

describe("somebody who never joined", () => {
  it("what is held about them, for HR who says they checked who asks; logged, and nobody else's", async () => {
    const o = await offer();
    await answer(o, { p_answer: "declined", p_reason: "No" });
    const mine = await offer({ email: o.email });
    await offer();
    expect(
      (await asHr("offer_person_copy", { p_offer_id: o.id, p_checked: false })).error?.code,
    ).toBe("MLJF3");
    const { data, error } = await asHr("offer_person_copy", { p_offer_id: o.id, p_checked: true });
    expect(error).toBeNull();
    const copy = data as { email: string; offers: { id: string; text: string }[] };
    expect(copy.email).toBe(o.email);
    expect(copy.offers.map((x) => x.id)).toEqual([o.id, mine.id]);
    expect(copy.offers[0]!.text).toContain(FIGURE);
    const log = await db.query(
      "select 1 from public.audit_log where action = 'offer.copied' and entity_id = $1",
      [o.id],
    );
    expect(log.rowCount).toBe(1);
  });

  it("N2: an offer that went there by mistake is only said to have: no name, wording or PDF of somebody else's", async () => {
    const answered = await offer();
    await answer(answered, { p_answer: "declined", p_reason: "I am not this person" });
    const waiting = await offer({ email: answered.email });
    for (const x of [answered, waiting])
      expect(
        (
          await asHr("withdraw_offer", {
            p_offer_id: x.id,
            p_reason: "Typed wrongly",
            p_wrong_address: true,
          })
        ).error,
      ).toBeNull();
    const { data } = await asHr("offer_person_copy", { p_offer_id: answered.id, p_checked: true });
    expect(data).toMatchObject({
      email: answered.email,
      offers: [],
      by_mistake: [
        { answer: "declined", their_reason: "I am not this person" },
        { answer: null, answered_at: null, their_reason: null },
      ],
    });
    expect(JSON.stringify(data)).not.toMatch(
      new RegExp(`${FIGURE}|Adébáyọ̀|Ọkẹkẹ́|Baker|${answered.id}|${waiting.id}|Typed wrongly`),
    );
  });

  it("N6: links and answers told are counted apart, a company's and the platform's; one that fails gives its place back", async () => {
    await db.query("delete from private.offer_emails");
    const claim = async (
      cap: number,
      kind = "link",
      ref: string = randomUUID(),
      org = owner.orgId,
    ) =>
      (
        await admin.rpc("claim_offer_email", {
          p_organisation_id: org,
          p_kind: kind,
          p_ref: ref,
          p_platform_cap: cap,
        })
      ).data;
    const fill = (kind: string, n: number) =>
      db.query(
        "insert into private.offer_emails (organisation_id, kind, ref) select $1, $2, gen_random_uuid() from generate_series(1, $3::integer)",
        [owner.orgId, kind, n],
      );
    const one = randomUUID();
    expect(await claim(2, "link", one)).toBe(true);
    expect(await claim(2)).toBe(true);
    expect(await claim(2)).toBe(false);
    expect(await claim(2, "answer")).toBe(true);
    await admin.rpc("release_offer_email", { p_kind: "link", p_ref: one });
    expect(await claim(2)).toBe(true);
    await fill("link", 18);
    expect(await claim(5000)).toBe(false);
    // Nobody misses that somebody answered because the links are used up.
    await fill("answer", 18);
    expect(await claim(5000, "answer")).toBe(true);
    expect(await claim(5000, "answer")).toBe(false);
    // On trial, 8.
    for (let i = 0; i < 8; i += 1)
      expect(await claim(5000, "link", randomUUID(), other.orgId)).toBe(true);
    expect(await claim(5000, "link", randomUUID(), other.orgId)).toBe(false);
    // A link whose email failed uses nothing up.
    await db.query("delete from private.offer_emails");
    const o = await offer();
    const link = (await asHr("ask_offer_link", { p_offer_id: o.id })).data as string;
    await admin.rpc("arm_offer_link", {
      p_link_id: link,
      p_token_hash: sha(link),
      p_platform_cap: CAP,
    });
    const left = async () =>
      (await db.query<{ n: number }>("select private.offer_emails_left($1) as n", [owner.orgId]))
        .rows[0]!.n;
    expect(await left()).toBe(18);
    await admin.rpc("record_offer_delivery", { p_link_id: link, p_delivery: "failed" });
    expect(await left()).toBe(19);
    expect(
      (
        await db.query("select 1 from public.manager_emails where organisation_id = $1", [
          owner.orgId,
        ])
      ).rowCount,
    ).toBe(0);
    for (const refused of [
      staff.hr.client.rpc("claim_offer_email", {
        p_organisation_id: owner.orgId,
        p_kind: "link",
        p_ref: randomUUID(),
        p_platform_cap: 9,
      }),
      staff.hr.client.rpc("release_offer_email", { p_kind: "link", p_ref: link }),
    ])
      expect((await refused).error?.code).toBe("42501");
  });

  it("N8: 40 presses say so, not that 5 links went", async () => {
    const o = await offer();
    await db.query(
      "insert into public.letter_links (organisation_id, offer_id, created_by) select $1, $2, $3 from generate_series(1, 39)",
      [owner.orgId, o.id, staff.hr.id],
    );
    expect((await asHr("ask_offer_link", { p_offer_id: o.id })).error).toMatchObject({
      code: "MLJF9",
      message: expect.stringContaining("asked for 40 times"),
    });
  });
});

describe("limits, and the company's end", () => {
  it("L7: 5 offers in 24 hours on trial, 20 once a company pays; support has a switch and a count of its own", async () => {
    const t = await other.client.rpc("save_letter_template", {
      p_organisation_id: other.orgId,
      p_name: "Offer",
      p_kind: "sign",
      p_private: true,
      p_is_contract: false,
      p_body: "Hello.",
    });
    expect(t.error).toBeNull();
    await db.query("update public.profiles set full_name = 'Other Owner' where user_id = $1", [
      other.id,
    ]);
    const w = t.data as typeof wording;
    for (let i = 0; i < 5; i += 1)
      expect((await send(other.client, person(), w, other.orgId)).error).toBeNull();
    const sixth = await send(other.client, person(), w, other.orgId);
    expect(sixth.error).toMatchObject({
      code: "MLJF9",
      message: expect.stringContaining("5 offers"),
    });
    for (let i = 0; i < 20; i += 1)
      expect((await send(staff.hr.client, person())).error).toBeNull();
    expect((await send(staff.hr.client, person())).error?.code).toBe("MLJF9");
    const { rows } = await db.query<{ d: string; names: string[] }>(
      "select pg_get_functiondef('private.platform_admin_customer(uuid)'::regprocedure) as d, private.platform_feature_names() as names",
    );
    expect(rows[0]!.names).toContain("job_offers");
    expect(rows[0]!.d).toContain("'job_offers_7'");
    // Counts only: neither who nor what.
    expect(rows[0]!.d.match(/from public\.job_offers o[^)]*\)/g)!.join()).not.toMatch(
      /email|name|body/,
    );
  });

  it("L8: a closed company's offers go with everything else, one filed in Documents included", async () => {
    const o = await offer();
    await answer(o);
    const w = await addWorker({ email: o.email });
    await joinedApp(w);
    const letter = (await join(o, w)).data as string;
    await makePdf(o, "signed");
    await db.query("begin");
    await db.query("alter table public.letters disable trigger letters_guard");
    await db.query(
      "update public.letters set status = 'signed', answered_at = now() where id = $1",
      [letter],
    );
    await db.query("alter table public.letters enable always trigger letters_guard");
    await db.query("commit");
    await admin.storage
      .from("staff-documents")
      .upload(`${owner.orgId}/${o.id}.pdf`, Buffer.from(`%PDF-1.4\nsigned ${o.id}\n%%EOF\n`), {
        contentType: "application/pdf",
      });
    expect((await admin.rpc("file_accepted_offer", { p_offer_id: o.id })).error).toBeNull();
    await db.query(
      `insert into public.company_closures (organisation_id, closed_by, closed_on, deletion_due_on)
       values ($1, $2, current_date - 400, current_date - 35)`,
      [owner.orgId, owner.id],
    );
    const deleted = await admin.rpc("delete_company_data", {
      p_organisation_id: owner.orgId,
      p_confirm: owner.orgId,
    });
    expect(deleted.error).toBeNull();
    for (const table of [
      "job_offers",
      "job_offer_contents",
      "job_offer_answers",
      "letter_links",
      "letters",
      "worker_documents",
    ]) {
      const left = await db.query(`select 1 from public.${table} where organisation_id = $1`, [
        owner.orgId,
      ]);
      expect(left.rowCount, table).toBe(0);
    }
  });
});
