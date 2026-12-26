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
  });
const look = async () => (await admin.rpc("public_job_opening", { p_code: code })).data;
const address = () => createHash("sha256").update(randomUUID()).digest("hex");
const claim = async (from = address()) =>
  (await admin.rpc("claim_public_application", { p_code: code, p_address: from })).data;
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
      "update public.job_openings set public_code = $2, privacy_email = 'p@example.test' where id = $1",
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
      privacy_url: null,
      notice_version: "9.9",
    });
  });

  it("records one application an address, with its CV, and logs no details", async () => {
    expect(await claim()).toBe(owner.orgId);
    const fileId = randomUUID();
    const bytes = Buffer.from("%PDF-1.4\n%%EOF\n");
    const path = `${owner.orgId}/${fileId}.pdf`;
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
    for (let i = 0; i < 5; i += 1) expect(await claim(from)).toBe(owner.orgId);
    expect(await claim(from)).toBeNull();
    expect(await claim()).toBe(owner.orgId);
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
