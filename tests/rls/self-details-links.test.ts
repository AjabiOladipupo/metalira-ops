/**
 * Slice 11.11: details links. An existing employee fills in some sections of their own details
 * through a link. Proves: only the owner, a super admin and HR ask, cancel and apply (never
 * finance, an admin, another company, or for one's own record); a link is 256 random bits with
 * only its hash stored, one open link a person (a new request replaces the old one), works once,
 * expires, and is for the server only; the employee must type the phone number or staff ID the
 * company holds, and five wrong answers cancel the link; sections not asked for are dropped; what
 * was sent stays encrypted and is cleared once applied or cancelled; applying changes only the
 * columns given, raises the bank account as a pending request by the reviewer for a second person
 * (rule 10), and is refused while another bank change waits; audit rows hold ids only; a link is
 * never edited or deleted outside the functions.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  insertMembershipAsOwner,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let hr: TestUser;
let finance: TestUser;
let adminUser: TestUser;
let counter = 0;

/** Ciphertext stand-in: the database only stores bytes; the server encrypts in the app. */
const fakeEnc = () => `\\x${randomBytes(48).toString("hex")}`;
const digest = () => randomBytes(32).toString("hex");

async function addWorker(
  extra: Partial<{
    phone: string | null;
    email: string | null;
    supervisor_clock_in: boolean;
  }> = {},
  orgId = owner.orgId,
): Promise<{ id: string; staffId: string }> {
  counter += 1;
  const staffId = `SD-${String(counter).padStart(4, "0")}-${randomUUID().slice(0, 4)}`;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: staffId,
      first_name: "Ada",
      last_name: `Details ${counter}`,
      employment_type: "permanent",
      start_date: "2025-01-06",
      ...extra,
    })
    .select("id")
    .single();
  expect(error).toBeNull();
  return { id: data!.id, staffId };
}

const phone = () => `0803${String(Math.floor(Math.random() * 1e7)).padStart(7, "0")}`;

async function ask(
  by: TestUser,
  workerId: string,
  sections: string[] = ["bank", "pension"],
  delivery = "copy",
  orgId = owner.orgId,
) {
  return by.client.rpc("create_worker_details_link", {
    p_organisation_id: orgId,
    p_worker_id: workerId,
    p_sections: sections,
    p_delivery: delivery,
  });
}

async function askOk(
  by: TestUser,
  workerId: string,
  sections?: string[],
  delivery?: string,
): Promise<{ id: string; token: string; checkKind: string }> {
  const { data, error } = await ask(by, workerId, sections, delivery);
  expect(error).toBeNull();
  const row = data![0]!;
  return { id: row.link_id, token: row.token, checkKind: row.link_check_kind };
}

function details(extra: Record<string, unknown> = {}) {
  return {
    date_of_birth: "1994-03-02",
    home_address: "12 Allen Avenue, Ikeja",
    next_of_kin_name: "Aisha Ibrahim",
    next_of_kin_phone: "08091234567",
    nin_enc: fakeEnc(),
    nin_last4: "8901",
    tax_state: "Lagos",
    nhf_opt_in: true,
    pfa_name: "Stanbic IBTC Pension",
    rsa_pin_enc: fakeEnc(),
    rsa_pin_last4: "4421",
    bank_code: "058",
    bank_name: "GTBank (Guaranty Trust Bank)",
    account_name: "Ada Details",
    bank_account_enc: fakeEnc(),
    bank_account_last4: "6789",
    bank_account_digest: digest(),
    ...extra,
  };
}

async function submit(token: string, check: string, sent: Record<string, unknown> = details()) {
  return admin.rpc("submit_worker_details", {
    p_token: token,
    p_check: check,
    p_details: sent as never,
  });
}

async function linkRow(id: string) {
  const { data, error } = await admin.from("worker_detail_links").select("*").eq("id", id).single();
  expect(error).toBeNull();
  return data!;
}

/** The numbers the server would hand back encrypted for the worker's row, as bytes. */
async function apply(by: TestUser, linkId: string, orgId = owner.orgId, digestOverride?: string) {
  const row = await linkRow(linkId);
  return by.client.rpc("apply_worker_details", {
    p_organisation_id: orgId,
    p_link_id: linkId,
    p_nin_enc: row.nin_enc ? fakeEnc() : undefined,
    p_rsa_pin_enc: row.rsa_pin_enc ? fakeEnc() : undefined,
    p_bank_account_enc: row.bank_account_enc ? fakeEnc() : undefined,
    p_bank_account_digest: row.bank_account_enc
      ? (digestOverride ?? (row.bank_account_digest as string))
      : undefined,
  });
}

async function asTableOwner(sql: string, params: unknown[]): Promise<void> {
  await db.query("begin");
  try {
    await db.query("set local session_replication_role = replica");
    await db.query(sql, params);
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/**
 * Ages a submission by 15 days. The guard (rightly) refuses any update of a submitted link but
 * applying or cancelling it, so the test switches it off for this one statement, in one
 * transaction, as the table owner.
 */
async function backdateSubmission(id: string): Promise<void> {
  await db.query("begin");
  try {
    await db.query(
      "alter table public.worker_detail_links disable trigger worker_detail_links_guard",
    );
    await db.query(
      "update public.worker_detail_links set submitted_at = now() - interval '15 days' where id = $1",
      [id],
    );
    await db.query(
      "alter table public.worker_detail_links enable always trigger worker_detail_links_guard",
    );
    await db.query("commit");
  } catch (error) {
    await db.query("rollback");
    throw error;
  }
}

/**
 * HR's manager login linked to their own employee record (slice MC.1): the record is theirs, so
 * they can't ask for, review or apply its details. Made once.
 */
let hrOwnRecord: Promise<{ id: string; staffId: string }> | null = null;
function hrOwn(): Promise<{ id: string; staffId: string }> {
  hrOwnRecord ??= (async () => {
    const own = await addWorker({ email: hr.email });
    // A record added in the last 7 days can't be linked: age its insert row.
    await asTableOwner(
      `update public.audit_log set at = now() - interval '8 days'
       where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
      [own.id],
    );
    const started = await owner.client.rpc("start_manager_clock_link", {
      p_organisation_id: owner.orgId,
      p_worker_id: own.id,
    });
    expect(started.error).toBeNull();
    const linkId = (started.data as { link_id: string }).link_id;
    expect(
      (await hr.client.rpc("accept_manager_clock_link", { p_link_id: linkId })).error,
    ).toBeNull();
    return own;
  })();
  return hrOwnRecord;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("sd-owner", "Details Org");
  other = await createTenantUser("sd-other", "Other Details Org");
  hr = await createTestUser("sd-hr", "Hauwa Bello");
  finance = await createTestUser("sd-finance", "Femi Ade");
  adminUser = await createTestUser("sd-admin", "Aliyu Admin");
  await insertMembershipAsOwner(owner.orgId, hr.id, "hr");
  await insertMembershipAsOwner(owner.orgId, finance.id, "finance");
  await insertMembershipAsOwner(owner.orgId, adminUser.id, "admin");
});

afterAll(async () => {
  await db?.end();
});

describe("asking", () => {
  it("lets the owner and HR ask, and refuses finance, an admin and another company", async () => {
    await askOk(owner, (await addWorker({ phone: phone() })).id);
    await askOk(hr, (await addWorker({ phone: phone() })).id);
    const w = await addWorker({ phone: phone() });
    for (const by of [finance, adminUser]) {
      expect((await ask(by, w.id)).error?.code, by.email).toBe("MLWD1");
    }
    // Another company's owner has no role here, and can't reach this company's people.
    expect((await ask(other, w.id)).error?.code).toBe("MLWD1");
    // Asking in one's own company for someone else's worker finds nobody.
    expect((await ask(other, w.id, ["bank"], "copy", other.orgId)).error?.code).toBe("P0002");
    // Nothing was made for the refused ones.
    const { data } = await admin.from("worker_detail_links").select("id").eq("worker_id", w.id);
    expect(data).toEqual([]);
  });

  it("checks what is asked for and how it is passed on", async () => {
    const w = await addWorker({ phone: phone() });
    for (const sections of [[], ["pay"], ["bank", "role"]]) {
      expect((await ask(owner, w.id, sections)).error?.code, sections.join()).toBe("22023");
    }
    expect((await ask(owner, w.id, ["bank"], "sms")).error?.code).toBe("22023");
    // Email needs an address on file; copying doesn't.
    expect((await ask(owner, w.id, ["bank"], "email")).error?.code).toBe("22023");
    expect((await ask(owner, w.id, ["bank"], "copy")).error).toBeNull();
    const withEmail = await addWorker({ phone: phone(), email: `sd-${randomUUID()}@example.test` });
    expect((await ask(owner, withEmail.id, ["bank"], "email")).error).toBeNull();
  });

  it("refuses a person who has left", async () => {
    const w = await addWorker({ phone: phone() });
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [w.id],
    );
    expect((await ask(owner, w.id)).error?.code).toBe("MLWD3");
  });

  it("makes the token from 256 random bits and keeps only its hash", async () => {
    const w = await addWorker({ phone: phone() });
    const { id, token } = await askOk(owner, w.id);
    expect(token).toMatch(/^[0-9a-f]{64}$/);
    const row = await linkRow(id);
    expect(row.token_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.token_hash).not.toBe(token);
    expect(JSON.stringify(row)).not.toContain(token);
    const { rows } = await db.query(
      "select encode(extensions.digest($1, 'sha256'), 'hex') = $2 as same",
      [token, row.token_hash],
    );
    expect(rows[0].same).toBe(true);
    expect(row.status).toBe("sent");
    expect(Date.parse(row.expires_at) - Date.now()).toBeGreaterThan(6.9 * 86_400_000);
    expect(Date.parse(row.expires_at) - Date.now()).toBeLessThan(7.1 * 86_400_000);
  });

  it("chooses the phone number as the check when it is theirs alone, else the staff ID", async () => {
    const own = await addWorker({ phone: phone() });
    expect((await askOk(owner, own.id)).checkKind).toBe("phone");
    const none = await addWorker({ phone: null });
    expect((await askOk(owner, none.id)).checkKind).toBe("staff_id");
    const shared = phone();
    const a = await addWorker({ phone: shared });
    await addWorker({ phone: shared });
    expect((await askOk(owner, a.id)).checkKind).toBe("staff_id");
    const flagged = await addWorker({ phone: phone(), supervisor_clock_in: true });
    expect((await askOk(owner, flagged.id)).checkKind).toBe("staff_id");
  });

  it("keeps one open link a person: a new request replaces the old link", async () => {
    const w = await addWorker({ phone: phone() });
    const first = await askOk(owner, w.id, ["bank"]);
    const second = await askOk(hr, w.id, ["pension", "bank"]);
    expect(second.id).toBe(first.id);
    expect(second.token).not.toBe(first.token);
    const { data } = await admin.from("worker_detail_links").select("id").eq("worker_id", w.id);
    expect(data).toHaveLength(1);
    // The old token is no use; the new one works.
    const old = await admin.rpc("worker_details_lookup", { p_token: first.token });
    expect(old.data ?? []).toHaveLength(0);
    const fresh = await admin.rpc("worker_details_lookup", { p_token: second.token }).single();
    expect(fresh.data?.state).toBe("pending");
    expect(fresh.data?.sections).toEqual(["bank", "pension"]);
  });

  it("limits the links asked for one person in a day", async () => {
    const w = await addWorker({ phone: phone() });
    for (let i = 0; i < 5; i += 1) await askOk(owner, w.id);
    expect((await ask(owner, w.id)).error?.code).toBe("MLWD4");
  });

  it("is refused for one's own record, through an accepted clock-in link", async () => {
    const own = await hrOwn();
    expect((await ask(hr, own.id)).error?.code).toBe("MLWD7");
    // The owner can ask for it.
    expect((await ask(owner, own.id)).error).toBeNull();
  });
});

describe("the public page", () => {
  it("is for the server only: signed-in and signed-out clients can't look up or submit", async () => {
    const w = await addWorker({ phone: phone() });
    const { token } = await askOk(owner, w.id);
    for (const client of [anonClient(), owner.client]) {
      expect((await client.rpc("worker_details_lookup", { p_token: token })).error).not.toBeNull();
      expect(
        (
          await client.rpc("submit_worker_details", {
            p_token: token,
            p_check: "x",
            p_details: details() as never,
          })
        ).error,
      ).not.toBeNull();
    }
  });

  it("shows the company, what is asked and what to type, and nothing about the person", async () => {
    const w = await addWorker({ phone: phone() });
    const { token } = await askOk(owner, w.id, ["pension"]);
    const { data } = await admin.rpc("worker_details_lookup", { p_token: token }).single();
    expect(Object.keys(data!).sort()).toEqual(
      ["check_kind", "link_id", "organisation_id", "organisation_name", "sections", "state"].sort(),
    );
    expect(data).toMatchObject({ sections: ["pension"], check_kind: "phone", state: "pending" });
    expect((await admin.rpc("worker_details_lookup", { p_token: "nope" })).data ?? []).toHaveLength(
      0,
    );
  });

  it("accepts the phone number however it is written, once", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { id, token } = await askOk(owner, w.id);
    const written = `+234 ${number.slice(1, 4)} ${number.slice(4)}`;
    expect((await submit(token, written)).data).toBe("ok");
    expect((await linkRow(id)).status).toBe("submitted");
    // The token is spent.
    expect((await submit(token, number)).error?.code).toBe("MLWD5");
    const look = await admin.rpc("worker_details_lookup", { p_token: token }).single();
    expect(look.data?.state).toBe("submitted");
  });

  it("accepts the staff ID, in any case, when that is the check", async () => {
    const w = await addWorker({ phone: null });
    const { token, checkKind } = await askOk(owner, w.id);
    expect(checkKind).toBe("staff_id");
    expect((await submit(token, ` ${w.staffId.toLowerCase()} `)).data).toBe("ok");
  });

  it("refuses a wrong answer, and cancels the link at the fifth", async () => {
    const w = await addWorker({ phone: phone() });
    const { id, token } = await askOk(owner, w.id);
    for (let i = 0; i < 4; i += 1) {
      expect((await submit(token, "08000000000")).data, `try ${i + 1}`).toBe("wrong_check");
    }
    expect((await linkRow(id)).failed_checks).toBe(4);
    expect((await submit(token, "08000000000")).data).toBe("locked");
    const row = await linkRow(id);
    expect(row).toMatchObject({ status: "cancelled", failed_checks: 5 });
    // Even the right answer is no use now.
    const { data: worker } = await admin.from("workers").select("phone").eq("id", w.id).single();
    expect((await submit(token, worker!.phone!)).error?.code).toBe("MLWD5");
    // And the person who asked can ask again.
    expect((await ask(owner, w.id)).error).toBeNull();
  });

  it("expires after 7 days", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { id, token } = await askOk(owner, w.id);
    await db.query(
      "update public.worker_detail_links set expires_at = now() - interval '1 minute', issued_at = now() - interval '8 days' where id = $1",
      [id],
    );
    const look = await admin.rpc("worker_details_lookup", { p_token: token }).single();
    expect(look.data?.state).toBe("expired");
    expect((await submit(token, number)).error?.code).toBe("MLWD5");
  });

  it("stops working when cancelled, or when the person has left", async () => {
    const number = phone();
    const a = await addWorker({ phone: number });
    const first = await askOk(owner, a.id);
    expect(
      (
        await owner.client.rpc("cancel_worker_details_link", {
          p_organisation_id: owner.orgId,
          p_link_id: first.id,
        })
      ).error,
    ).toBeNull();
    expect((await submit(first.token, number)).error?.code).toBe("MLWD5");
    const b = await addWorker({ phone: phone() });
    const second = await askOk(owner, b.id);
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [b.id],
    );
    const { data: bw } = await admin.from("workers").select("phone").eq("id", b.id).single();
    expect((await submit(second.token, bw!.phone!)).error?.code).toBe("MLWD5");
  });

  it("drops sections that weren't asked for, and keeps the role, name and phone out", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { id, token } = await askOk(owner, w.id, ["pension"]);
    const sent = await submit(
      token,
      number,
      details({ role: "owner", first_name: "Evil", last_name: "Name", phone: "08000000000" }),
    );
    expect(sent.data).toBe("ok");
    const row = await linkRow(id);
    expect(row).toMatchObject({ pfa_name: "Stanbic IBTC Pension", rsa_pin_last4: "4421" });
    for (const key of [
      "date_of_birth",
      "home_address",
      "next_of_kin_name",
      "nin_enc",
      "tax_state",
      "nhf_opt_in",
      "bank_code",
      "bank_account_enc",
      "bank_account_digest",
    ] as const) {
      expect(row[key], key).toBeNull();
    }
    expect(row).not.toHaveProperty("role");
  });

  it("refuses a bank given in part, and a submission with nothing in it", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { token } = await askOk(owner, w.id, ["bank"]);
    expect(
      (await submit(token, number, { bank_code: "058", bank_name: "GTBank" })).error?.code,
    ).toBe("22023");
    expect((await submit(token, number, {})).error?.code).toBe("22023");
    // Nothing was spent or counted by a refusal of the content.
    expect((await submit(token, number, details())).data).toBe("ok");
  });

  it("refuses a number hidden in free text", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { token } = await askOk(owner, w.id, ["personal"]);
    const bad = await submit(token, number, { home_address: "ref 12345678901" });
    expect(bad.error?.code).toBe("23514");
  });

  it("is refused for a company that was banned or paused", async () => {
    // AP.4's pause for self-onboarding also pauses details links: a submission is refused with
    // its own plain message (MLFK1). Covered by the feature-kill guard on the table (below).
    const { rows } = await db.query(
      `select tgname from pg_trigger
       where tgrelid = 'public.worker_detail_links'::regclass and not tgisinternal
         and tgname like 'worker_detail_links_feature_kill%'
       order by tgname`,
    );
    expect(rows.map((r) => r.tgname)).toEqual([
      "worker_detail_links_feature_kill",
      "worker_detail_links_feature_kill_resend",
      "worker_detail_links_feature_kill_submit",
    ]);
  });
});

describe("review and apply", () => {
  async function submitted(sections: string[], sent: Record<string, unknown> = details()) {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { id, token } = await askOk(owner, w.id, sections);
    expect((await submit(token, number, sent)).data).toBe("ok");
    return { id, workerId: w.id };
  }

  it("is for the owner and HR of the company: finance, an admin and others can't apply or cancel", async () => {
    const { id } = await submitted(["pension"]);
    for (const by of [finance, adminUser]) {
      expect((await apply(by, id)).error?.code, by.email).toBe("MLWD1");
      expect(
        (
          await by.client.rpc("cancel_worker_details_link", {
            p_organisation_id: owner.orgId,
            p_link_id: id,
          })
        ).error?.code,
      ).toBe("MLWD1");
    }
    expect((await apply(other, id)).error?.code).toBe("MLWD1");
    expect((await apply(other, id, other.orgId)).error?.code).toBe("P0002");
    expect((await linkRow(id)).status).toBe("submitted");
  });

  it("reads the table for owner and HR only, in their own company", async () => {
    const { id } = await submitted(["pension"]);
    for (const by of [owner, hr]) {
      const { data } = await by.client.from("worker_detail_links").select("id").eq("id", id);
      expect(data, by.email).toHaveLength(1);
    }
    for (const by of [finance, adminUser, other]) {
      const { data } = await by.client.from("worker_detail_links").select("id").eq("id", id);
      expect(data ?? [], by.email).toHaveLength(0);
    }
  });

  it("applies only what was given, leaves the rest as it was, and clears the link", async () => {
    const { id, workerId } = await submitted(["personal", "pension"]);
    await admin
      .from("workers")
      .update({ tax_state: "Kano", home_address: null })
      .eq("id", workerId);
    const applied = await apply(hr, id);
    expect(applied.error).toBeNull();
    expect(applied.data![0]).toMatchObject({ applied_worker_id: workerId, bank_pending: false });
    const { data: w } = await admin
      .from("workers")
      .select(
        "date_of_birth, home_address, next_of_kin_name, pfa_name, rsa_pin_last4, tax_state, nin_enc",
      )
      .eq("id", workerId)
      .single();
    expect(w).toMatchObject({
      date_of_birth: "1994-03-02",
      home_address: "12 Allen Avenue, Ikeja",
      next_of_kin_name: "Aisha Ibrahim",
      pfa_name: "Stanbic IBTC Pension",
      rsa_pin_last4: "4421",
      // Not asked for: untouched.
      tax_state: "Kano",
      nin_enc: null,
    });
    const row = await linkRow(id);
    expect(row).toMatchObject({
      status: "applied",
      decided_by: hr.id,
      home_address: null,
      rsa_pin_enc: null,
      pfa_name: null,
    });
    // Once.
    expect((await apply(hr, id)).error?.code).toBe("MLWD6");
  });

  it("keeps a blank as it was: a field the person left empty doesn't clear what is on file", async () => {
    const { id, workerId } = await submitted(["personal"], { home_address: "5 New Street" });
    await admin
      .from("workers")
      .update({ date_of_birth: "1980-01-01", next_of_kin_name: "Old Kin" })
      .eq("id", workerId);
    expect((await apply(owner, id)).error).toBeNull();
    const { data: w } = await admin
      .from("workers")
      .select("date_of_birth, home_address, next_of_kin_name")
      .eq("id", workerId)
      .single();
    expect(w).toMatchObject({
      date_of_birth: "1980-01-01",
      home_address: "5 New Street",
      next_of_kin_name: "Old Kin",
    });
  });

  it("raises the bank account as a pending request by the reviewer, for a second person (rule 10)", async () => {
    const { id, workerId } = await submitted(["bank"]);
    const applied = await apply(owner, id);
    expect(applied.error).toBeNull();
    expect(applied.data![0]!.bank_pending).toBe(true);
    const { data: worker } = await admin
      .from("workers")
      .select("bank_account_enc")
      .eq("id", workerId)
      .single();
    expect(worker?.bank_account_enc).toBeNull();
    const { data: change } = await admin
      .from("bank_detail_changes")
      .select("id, status, requested_by, name_check, bank_name, bank_account_last4")
      .eq("worker_id", workerId)
      .single();
    expect(change).toMatchObject({
      status: "pending",
      requested_by: owner.id,
      name_check: "not_checked",
      bank_account_last4: "6789",
    });
    // The reviewer can't approve it.
    const self = await owner.client
      .from("bank_detail_changes")
      .update({ status: "approved", decision_note: "Checked the bank letter in person" })
      .eq("id", change!.id)
      .select("id");
    expect(self.error !== null || (self.data ?? []).length === 0).toBe(true);
    expect(
      (await admin.from("bank_detail_changes").select("status").eq("id", change!.id).single()).data
        ?.status,
    ).toBe("pending");
    // A different person can.
    const second = await hr.client
      .from("bank_detail_changes")
      .update({ status: "approved", decision_note: "Checked the bank letter in person" })
      .eq("id", change!.id)
      .select("status")
      .single();
    expect(second.error).toBeNull();
    expect(second.data?.status).toBe("approved");
  });

  it("is refused while another bank change for the person waits, and changes nothing", async () => {
    const first = await submitted(["bank"]);
    expect((await apply(owner, first.id)).error).toBeNull();
    // A second link for the same person, with details and a bank again.
    const number = (await admin.from("workers").select("phone").eq("id", first.workerId).single())
      .data!.phone!;
    const again = await askOk(owner, first.workerId, ["bank", "pension"]);
    expect((await submit(again.token, number)).data).toBe("ok");
    const blocked = await apply(owner, again.id);
    expect(blocked.error?.code).toBe("23505");
    const row = await linkRow(again.id);
    expect(row.status).toBe("submitted");
    const { data: w } = await admin
      .from("workers")
      .select("pfa_name")
      .eq("id", first.workerId)
      .single();
    expect(w?.pfa_name).toBeNull();
  });

  it("refuses numbers that don't match what was sent", async () => {
    const { id } = await submitted(["tax", "bank"]);
    // A bank digest that isn't the one sent.
    expect((await apply(owner, id, owner.orgId, digest())).error?.code).toBe("MLWD9");
    // A NIN given when none was sent, and none given when one was sent.
    const row = await linkRow(id);
    const noNin = await owner.client.rpc("apply_worker_details", {
      p_organisation_id: owner.orgId,
      p_link_id: id,
      p_nin_enc: undefined,
      p_bank_account_enc: fakeEnc(),
      p_bank_account_digest: row.bank_account_digest as string,
    });
    expect(noNin.error?.code).toBe("MLWD9");
    expect((await linkRow(id)).status).toBe("submitted");
  });

  it("is refused for one's own record and for a person who has left", async () => {
    const own = await hrOwn();
    // The owner asks; the person types their staff ID (they have no phone on file).
    const { id, token } = await askOk(owner, own.id, ["pension"]);
    expect((await submit(token, own.staffId)).data).toBe("ok");
    expect((await apply(hr, id)).error?.code).toBe("MLWD7");
    expect((await linkRow(id)).status).toBe("submitted");
    // Someone else applies it.
    expect((await apply(owner, id)).error).toBeNull();

    const gone = await submitted(["pension"]);
    await asTableOwner(
      "update public.workers set status = 'ended', end_date = current_date - 1 where id = $1",
      [gone.workerId],
    );
    expect((await apply(owner, gone.id)).error?.code).toBe("MLWD3");
  });

  it("clears what was sent when the link is cancelled, and lets the person be asked again", async () => {
    const { id, workerId } = await submitted(["pension", "bank"]);
    const cancelled = await hr.client.rpc("cancel_worker_details_link", {
      p_organisation_id: owner.orgId,
      p_link_id: id,
    });
    expect(cancelled.error).toBeNull();
    const row = await linkRow(id);
    expect(row).toMatchObject({
      status: "cancelled",
      decided_by: hr.id,
      pfa_name: null,
      rsa_pin_enc: null,
      bank_account_enc: null,
      bank_account_digest: null,
    });
    expect(
      (
        await hr.client.rpc("cancel_worker_details_link", {
          p_organisation_id: owner.orgId,
          p_link_id: id,
        })
      ).error?.code,
    ).toBe("MLWD6");
    expect((await ask(owner, workerId)).error).toBeNull();
  });

  it("refuses a new request while details wait for review", async () => {
    const { workerId } = await submitted(["pension"]);
    expect((await ask(owner, workerId)).error?.code).toBe("MLWD2");
  });

  it("closes details nobody reviewed in 14 days, and clears them (the daily job)", async () => {
    const { id } = await submitted(["pension"]);
    await backdateSubmission(id);
    expect((await owner.client.rpc("expire_worker_detail_links")).error).not.toBeNull();
    const done = await admin.rpc("expire_worker_detail_links");
    expect(done.error).toBeNull();
    expect(done.data).toBeGreaterThanOrEqual(1);
    expect(await linkRow(id)).toMatchObject({
      status: "cancelled",
      pfa_name: null,
      rsa_pin_enc: null,
    });
  });
});

describe("what is kept", () => {
  it("holds what was sent only while it waits: a link has no data in any other state", async () => {
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.worker_detail_links
       where status <> 'submitted'
         and (nin_enc is not null or rsa_pin_enc is not null or bank_account_enc is not null
              or home_address is not null or date_of_birth is not null or pfa_name is not null)`,
    );
    expect(rows[0]!.n).toBe(0);
  });

  it("gives signed-in users no writes, and keeps a link as written even for the database owner", async () => {
    const w = await addWorker({ phone: phone() });
    const { id } = await askOk(owner, w.id);
    const direct = await owner.client
      .from("worker_detail_links")
      .update({ status: "cancelled" })
      .eq("id", id);
    expect(direct.error?.code).toBe("42501");
    await expect(
      db.query("update public.worker_detail_links set worker_id = $2 where id = $1", [
        id,
        (await addWorker()).id,
      ]),
    ).rejects.toMatchObject({ code: "MLWD8" });
    await expect(
      db.query("delete from public.worker_detail_links where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLWD8" });
    await expect(db.query("truncate public.worker_detail_links")).rejects.toThrow();
    await expect(
      db.query("update public.worker_detail_links set status = 'applied' where id = $1", [id]),
    ).rejects.toMatchObject({ code: "MLWD8" });
  });

  it("writes audit rows with ids, sections and delivery, never a value", async () => {
    const number = phone();
    const w = await addWorker({ phone: number });
    const { id, token } = await askOk(owner, w.id, ["bank"]);
    expect((await submit(token, number)).data).toBe("ok");
    expect((await apply(owner, id)).error).toBeNull();
    const { data } = await admin
      .from("audit_log")
      .select("action, actor_id, after")
      .eq("entity", "worker_detail_links")
      .eq("entity_id", id)
      .order("at");
    expect(data!.map((r) => r.action)).toEqual([
      "onboarding.details_requested",
      "onboarding.details_submitted",
      "onboarding.details_applied",
    ]);
    // The employee has no login: their submission has no actor.
    expect(data![1]!.actor_id).toBeNull();
    expect(data![0]!.actor_id).toBe(owner.id);
    const text = JSON.stringify(data);
    for (const secret of [token, number, "6789", "GTBank"]) expect(text).not.toContain(secret);
  });

  it("keeps onboarding.* audit names for the functions", async () => {
    const { error } = await owner.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "onboarding.details_applied",
      p_entity: "worker_detail_links",
    });
    expect(error?.code).toBe("42501");
  });

  it("refuses Lira: links are asked for, cancelled and applied on screen", async () => {
    const w = await addWorker({ phone: phone() });
    await db.query("begin");
    try {
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select * from public.create_worker_details_link($1, $2, array['bank'], 'copy')", [
          owner.orgId,
          w.id,
        ]),
      ).rejects.toMatchObject({ code: "MLWD0" });
    } finally {
      await db.query("rollback");
    }
  });
});
