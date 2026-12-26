/**
 * Slice 5.4b, the public application page, against the real database (docs/PHASE_12_WAVE_5.md): locked
 * until the notice is approved, the secret key only, one rule for whether a link takes applications, the
 * limits and what is kept. The approval is stood in for by restating its one function, and put back.
 */
import { createHash, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  anonClient,
  createTenantUser,
  pgClient,
  type Client,
  type TenantUser,
} from "./helpers/supabase";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let opening: string;
let code: string;

const approve = (version: string | null) =>
  db.query(
    `create or replace function private.applicant_notice_version() returns text language sql immutable
     set search_path = '' as $f$ select ${version ? `'${version}'` : "null"}::text $f$`,
  );
const publish = (on = true) =>
  owner.client.rpc("set_opening_public", {
    p_organisation_id: owner.orgId,
    p_opening_id: opening,
    p_on: on,
    p_privacy_email: "Privacy@Example.test",
    p_privacy_url: "https://example.test/applicants",
  });
const look = async () => (await admin.rpc("public_job_opening", { p_code: code })).data;
const address = () => createHash("sha256").update(randomUUID()).digest("hex");
const claim = async (from = address(), bytes = 0, network = address()) =>
  (
    await admin.rpc("claim_public_application", {
      p_code: code,
      p_address: from,
      p_cv_bytes: bytes,
      p_network: network,
    })
  ).data as { organisation_id: string; file_id: string | null } | null;
const fill = (
  rows: number,
  org = owner.orgId,
  opening_: string = randomUUID(),
  bytes: number | null = null,
) =>
  db.query(
    `insert into private.applicant_tries (opening_id, organisation_id, address, file_id, cv_bytes)
     select $3::uuid, $2::uuid, md5(random()::text) || md5('x'),
       case when $4::integer is not null then gen_random_uuid() end, $4::integer
     from generate_series(1, $1)`,
    [rows, org, opening_, bytes],
  );
const empty = () => db.query("delete from private.applicant_tries");
const send = (email: string, over: Record<string, unknown> = {}) =>
  admin.rpc("record_public_application", {
    p_code: code,
    p_notice_version: "9.9",
    p_first_name: "Zainab",
    p_last_name: "Quill",
    p_email: email,
    p_summary: "Five years on gates.",
    ...over,
  });
const count = async () =>
  (await db.query("select 1 from public.job_applicants where opening_id = $1", [opening])).rowCount;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("ap-owner", "Applying Org");
  expect(
    (
      await owner.client.rpc("set_staff_part", {
        p_organisation_id: owner.orgId,
        p_part: "hiring",
        p_enabled: true,
      })
    ).error,
  ).toBeNull();
  const made = await owner.client.rpc("save_job_opening", {
    p_organisation_id: owner.orgId,
    p_title: "Guard",
  });
  expect(made.error).toBeNull();
  opening = made.data!;
}, 120_000);

afterAll(async () => {
  if (db) {
    await approve(null);
    await db.query("delete from private.applicant_tries");
    await db.end();
  }
});

describe("locked", () => {
  it("makes no link, and a code written past it opens nothing", async () => {
    expect((await publish()).error?.code).toBe("MLHG6");
    code = "lockedlockedlockedlock";
    await db.query(
      `update public.job_openings set public_code = $2, privacy_email = 'p@example.test',
       privacy_url = 'https://example.test/n' where id = $1`,
      [opening, code],
    );
    expect(await look()).toBeNull();
    expect(await claim()).toBeNull();
    expect((await send("a@example.test", { p_notice_version: "0.1" })).data).toBe("closed");
    expect(await count()).toBe(0);
    expect((await publish(false)).error).toBeNull();
  });
});

describe("once approved", () => {
  beforeAll(async () => {
    await approve("9.9");
    const made = await publish();
    expect(made.error).toBeNull();
    code = made.data!;
    expect(code).toMatch(/^[A-Za-z0-9_-]{22}$/);
  });

  it("is for the server only", async () => {
    for (const client of [anonClient(), owner.client]) {
      expect((await client.rpc("public_job_opening", { p_code: code })).error).not.toBeNull();
      expect(
        (await client.rpc("claim_public_application", { p_code: code, p_address: address() }))
          .error,
      ).not.toBeNull();
      expect(
        (
          await client.rpc("record_public_application", {
            p_code: code,
            p_notice_version: "9.9",
            p_first_name: "A",
            p_last_name: "B",
            p_email: "a@example.test",
          })
        ).error,
      ).not.toBeNull();
    }
  });

  it("shows the job and the contact, and nothing else", async () => {
    expect(await look()).toEqual({
      title: "Guard",
      description: null,
      company_name: "Applying Org",
      privacy_email: "privacy@example.test",
      privacy_url: "https://example.test/applicants",
      cv_open: true,
      notice_version: "9.9",
    });
  });

  it("records one application an address, with its CV, and logs no details", async () => {
    const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
    const got = await claim(address(), bytes.length);
    expect(got?.organisation_id).toBe(owner.orgId);
    const fileId = got!.file_id!;
    const path = `${owner.orgId}/p-${fileId}.pdf`;
    expect(
      (
        await admin.storage
          .from("applicant-cvs")
          .upload(path, bytes, { contentType: "application/pdf" })
      ).error,
    ).toBeNull();
    const added = await send("z@example.test", {
      p_file_id: fileId,
      p_file_name: "cv.pdf",
      p_size_bytes: bytes.length,
      p_sha256: createHash("sha256").update(bytes).digest("hex"),
    });
    expect(added.error).toBeNull();
    expect(added.data).toBe("added");
    expect((await send("Z@example.test")).data).toBe("kept");
    const row = await db.query(
      `select source, notice_version, created_by, stage, cv_path from public.job_applicants
       where opening_id = $1`,
      [opening],
    );
    expect(row.rows).toEqual([
      { source: "public", notice_version: "9.9", created_by: null, stage: "new", cv_path: path },
    ]);
    const log = await db.query<{ actor_id: string | null; text: string }>(
      `select actor_id, to_jsonb(a)::text as text from public.audit_log a
       where a.organisation_id = $1 and a.action = 'applicant.added'`,
      [owner.orgId],
    );
    expect(log.rows.map((r) => r.actor_id)).toEqual([null]);
    expect(log.rows[0]!.text).not.toMatch(/Zainab|Quill|example|gates/);
    // An upload that isn't there is refused.
    expect(
      (
        await send("y@example.test", {
          p_file_id: randomUUID(),
          p_file_name: "cv.pdf",
          p_size_bytes: 10,
          p_sha256: "0".repeat(64),
        })
      ).error?.code,
    ).toBe("MLHG2");
    // Old words are not taken.
    expect((await send("y@example.test", { p_notice_version: "0.1" })).data).toBe("closed");
  });

  it("limits tries from one address", async () => {
    const from = address();
    for (let i = 0; i < 5; i += 1) expect(await claim(from)).not.toBeNull();
    expect(await claim(from)).toBeNull();
    expect(await claim()).not.toBeNull();
  });

  it("answers a bad field the same whether the address has applied or not", async () => {
    for (const over of [
      { p_first_name: "www.example.com" },
      { p_last_name: "1234567890" },
      { p_summary: "<b>" },
      { p_summary: "account 01:234:567:89" },
      { p_phone: "abc" },
      { p_file_id: randomUUID(), p_file_name: "a/b.pdf", p_size_bytes: 5, p_sha256: "x" },
    ]) {
      const known = await send("z@example.test", over);
      const unknown = await send("nobody@example.test", over);
      expect(known.error?.code, JSON.stringify(over)).toBe("MLHG2");
      expect(unknown.error).toEqual(known.error);
      expect(unknown.data).toEqual(known.data);
    }
  });

  it("takes 3 CVs a day from an address and 30 tries from a wider network", async () => {
    await empty();
    const from = address();
    for (let i = 0; i < 3; i += 1) expect((await claim(from, 10))?.file_id).toBeTruthy();
    expect((await claim(from, 10))?.file_id).toBeNull();
    const wide = address();
    for (let i = 0; i < 30; i += 1) expect(await claim(address(), 0, wide)).not.toBeNull();
    expect(await claim(address(), 0, wide)).toBeNull();
    await empty();
  });

  it("records nothing with neither a CV nor words", async () => {
    const empty_ = { p_summary: undefined };
    const known = await send("z@example.test", empty_);
    const unknown = await send("empty@example.test", empty_);
    expect(known.error?.code).toBe("MLHG2");
    expect(unknown.error).toEqual(known.error);
    expect((await send("empty@example.test")).data).toBe("added");
  });

  it("reserves room for a CV, and takes the application without one when there is none", async () => {
    await empty();
    // Reserved and not yet uploaded counts. In its trial a company has 10 MB: 3 of 2 MB reserved, with the
    // file already kept, leave room for one more.
    await fill(3, owner.orgId, randomUUID(), 2097152);
    expect((await claim(address(), 2097152))?.file_id).toBeTruthy();
    const full = await claim(address(), 2097152);
    expect(full?.organisation_id).toBe(owner.orgId);
    expect(full?.file_id).toBeNull();
    expect((await look()) as Record<string, unknown>).toMatchObject({ cv_open: false });
    const room = await owner.client.rpc("opening_cv_room", {
      p_organisation_id: owner.orgId,
      p_opening_id: opening,
    });
    expect(room.data).toBe(false);
    // 30 MB once it pays.
    await db.query(
      "update public.company_subscriptions set status = 'active' where organisation_id = $1",
      [owner.orgId],
    );
    expect((await claim(address(), 2097152))?.file_id).toBeTruthy();
    await empty();
    await fill(14, owner.orgId, randomUUID(), 2097152);
    expect((await claim(address(), 2097152))?.file_id).toBeNull();
    // 30 CVs a day on one opening.
    await empty();
    await fill(30, owner.orgId, opening, 10);
    expect((await claim(address(), 10))?.file_id).toBeNull();
    await empty();
  });

  it("keeps a company its first tries when everyone's day is used up", async () => {
    await empty();
    await fill(1000, randomUUID());
    expect(await claim()).not.toBeNull();
    await fill(9);
    expect(await claim()).toBeNull();
    await empty();
  });

  it("shuts with Hiring off, a read-only plan, or the link turned off for good", async () => {
    const hiring = (on: boolean) =>
      db.query("update public.organisations set hiring_enabled = $2 where id = $1", [
        owner.orgId,
        on,
      ]);
    await hiring(false);
    expect(await look()).toBeNull();
    await hiring(true);
    // The old link stays dead.
    expect(await look()).toBeNull();
    code = (await publish()).data!;
    const part = (on: boolean) =>
      owner.client.rpc("set_staff_part", {
        p_organisation_id: owner.orgId,
        p_part: "hiring",
        p_enabled: on,
      });
    expect((await part(false)).error).toBeNull();
    const stored = await db.query("select public_code from public.job_openings where id = $1", [
      opening,
    ]);
    expect(stored.rows[0]).toEqual({ public_code: null });
    // Off works while Hiring is off.
    expect((await publish(false)).error).toBeNull();
    expect((await part(true)).error).toBeNull();
    code = (await publish()).data!;
    const plan = async (status: string) =>
      db.query("update public.company_subscriptions set status = $2 where organisation_id = $1", [
        owner.orgId,
        status,
      ]);
    const was = (
      await db.query<{ status: string }>(
        "select status from public.company_subscriptions where organisation_id = $1",
        [owner.orgId],
      )
    ).rows[0]!.status;
    await plan("read_only");
    expect(await look()).toBeNull();
    expect((await send("w@example.test")).data).toBe("closed");
    await plan(was);
    expect(await look()).not.toBeNull();
    const closed = await owner.client.rpc("set_job_opening_status", {
      p_organisation_id: owner.orgId,
      p_opening_id: opening,
      p_open: false,
    });
    expect(closed.error).toBeNull();
    expect(await look()).toBeNull();
    await owner.client.rpc("set_job_opening_status", {
      p_organisation_id: owner.orgId,
      p_opening_id: opening,
      p_open: true,
    });
    expect(await look()).toBeNull();
    expect((await publish()).data).not.toBe(code);
  });
});
