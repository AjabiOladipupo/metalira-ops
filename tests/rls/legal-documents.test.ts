/**
 * Slice 9.3 (docs/PHASE_9.md "What 9.3 built"), against the real database (migration
 * 20261212140000_legal_documents):
 * - dpa_acceptances: only an owner of the company accepts the DPA (admin, HR, Finance, a super
 *   admin and another company's owner refused, MLLG1), never through Lira (MLLG0), only a version
 *   the app ships (MLLG2); one row per company and version (a second owner gets the first row);
 *   insert-only for everyone, the table owner included (MLLG3, truncate MLTRN); audited; read by
 *   the company's owners and admins only, never another company.
 * - Through the server's spec: with the lawyer's approval switch off nothing reaches the database
 *   and no row is recorded; with it on, the owner's acceptance is recorded.
 * - The notice versions the app ships are known to the database, and their majors are unchanged
 *   (nobody is asked again, nobody locked out of clock-in); the legal document versions match
 *   src/lib/legal/documents.ts.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { LEGAL_DOCUMENTS, CUSTOMER_DPA } from "@/lib/legal/documents";
import {
  APP_NOTICE,
  APP_NOTICE_APPROVED,
  CONSENT_KINDS,
  CONSENT_NOTICES,
  consentVersionMajor,
} from "@/lib/messages/consent";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { acceptDpaSpecFor } from "@/server/legal/dpa";
import type { Database } from "@/types/db";

import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  liveClaims,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let secondOwner: TestUser;
let companyAdmin: TestUser;
let hr: TestUser;
let finance: TestUser;
let superAdmin: TestUser;

const accept = (user: TestUser, org = owner.orgId, version = CUSTOMER_DPA.version) =>
  user.client.rpc("accept_customer_dpa", { p_organisation_id: org, p_version: version });

async function rowsFor(orgId: string) {
  const { rows } = await db.query<{ version: string; by: string }>(
    `select document_version as version, accepted_by::text as by from public.dpa_acceptances
     where organisation_id = $1 order by accepted_at`,
    [orgId],
  );
  return rows;
}

async function addMember(user: TestUser, role: Role) {
  const { error } = await insertMembership(admin, {
    organisation_id: owner.orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("dpa-owner", "DPA Co");
  other = await createTenantUser("dpa-other", "Other DPA Co");
  secondOwner = await createTestUser("dpa-owner-2");
  companyAdmin = await createTestUser("dpa-admin");
  hr = await createTestUser("dpa-hr");
  finance = await createTestUser("dpa-finance");
  superAdmin = await createTestUser("dpa-super");
  await addMember(secondOwner, "owner");
  await addMember(companyAdmin, "admin");
  await addMember(hr, "hr");
  await addMember(finance, "finance");
  await addMember(superAdmin, "super_admin");
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("the versions the app ships", () => {
  it("are known to the database, with the notice majors unchanged", async () => {
    for (const kind of CONSENT_KINDS) {
      const { rows } = await db.query<{ known: boolean; major: number }>(
        "select private.consent_notice_known($1, $2) as known, private.consent_notice_major($1) as major",
        [kind, CONSENT_NOTICES[kind].version],
      );
      expect(rows[0], kind).toEqual({ known: true, major: 1 });
    }
    for (const notice of [APP_NOTICE, APP_NOTICE_APPROVED]) {
      const { rows } = await db.query<{ known: boolean; major: number }>(
        "select private.consent_notice_known('app_notice', $1) as known, private.consent_notice_major('app_notice') as major",
        [notice.version],
      );
      // The database's major stays 2: readings of 2.x and 3.0 both count.
      expect(rows[0], notice.version).toEqual({ known: true, major: 2 });
      expect(consentVersionMajor(notice.version)).toBeGreaterThanOrEqual(2);
    }
    // Older versions stay known (phones may hold queued readings of them).
    const { rows } = await db.query<{ known: boolean }>(
      "select bool_and(private.consent_notice_known(k, v)) as known from (values ('location', '1.0'), ('selfie', '1.0'), ('app_notice', '2.0')) t(k, v)",
    );
    expect(rows[0]!.known).toBe(true);
  });

  it("match src/lib/legal/documents.ts", async () => {
    for (const doc of LEGAL_DOCUMENTS) {
      const { rows } = await db.query<{ known: boolean }>(
        "select private.legal_document_known($1, $2) as known",
        [doc.key, doc.version],
      );
      expect(rows[0]!.known, doc.key).toBe(true);
    }
    const { rows } = await db.query<{ known: boolean }>(
      "select private.legal_document_known('customer_dpa', '9.9') as known",
    );
    expect(rows[0]!.known).toBe(false);
  });
});

describe("accepting the DPA", () => {
  it("with the approval switch off, records nothing", async () => {
    const spec = acceptDpaSpecFor(() => false);
    await expect(
      runMutation(
        { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
        spec,
        { version: CUSTOMER_DPA.version, accept: "yes" },
      ),
    ).rejects.toMatchObject({ code: "invalid" });
    expect(await rowsFor(owner.orgId)).toEqual([]);
  });

  it("is refused to anyone but an owner of the company", async () => {
    for (const user of [companyAdmin, hr, finance, superAdmin]) {
      expect((await accept(user)).error?.code).toBe("MLLG1");
    }
    // Another company's owner, for this company.
    expect((await accept(other, owner.orgId)).error?.code).toBe("MLLG1");
    // And on screen: the spec refuses non-owners before the database.
    await expect(
      runMutation(
        { supabase: hr.client, userId: hr.id, organisationId: owner.orgId, role: "hr" },
        acceptDpaSpecFor(() => true),
        { version: CUSTOMER_DPA.version, accept: "yes" },
      ),
    ).rejects.toBeInstanceOf(MutationError);
    expect(await rowsFor(owner.orgId)).toEqual([]);
  });

  it("refuses a version the app doesn't ship", async () => {
    expect((await accept(owner, owner.orgId, "9.9")).error?.code).toBe("MLLG2");
  });

  it("is never made through Lira", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query("select public.accept_customer_dpa($1, $2)", [owner.orgId, CUSTOMER_DPA.version]),
      ).rejects.toMatchObject({ code: "MLLG0" });
    } finally {
      await db.query("rollback");
    }
  });

  it("with the switch on, records the owner's acceptance once per version", async () => {
    const result = await runMutation(
      { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
      acceptDpaSpecFor(() => true),
      { version: CUSTOMER_DPA.version, accept: "yes" },
    );
    expect(result).toMatchObject({ version: CUSTOMER_DPA.version, already: false });
    expect(await rowsFor(owner.orgId)).toEqual([{ version: CUSTOMER_DPA.version, by: owner.id }]);

    // A second owner gets the first row back; nothing new is written.
    const again = await accept(secondOwner);
    expect(again.error).toBeNull();
    expect(again.data).toMatchObject({ id: result.id, already: true });
    expect(await rowsFor(owner.orgId)).toHaveLength(1);

    // Audited.
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity = 'dpa_acceptances' and entity_id = $2`,
      [owner.orgId, result.id],
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(1);

    // The other company has nothing.
    expect(await rowsFor(other.orgId)).toEqual([]);
  });

  it("is read by the company's owners and admins only, never another company", async () => {
    for (const user of [owner, secondOwner, companyAdmin, superAdmin]) {
      const { data, error } = await user.client
        .from("dpa_acceptances")
        .select("document_version")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data).toHaveLength(1);
    }
    for (const user of [hr, finance, other]) {
      const { data } = await user.client
        .from("dpa_acceptances")
        .select("document_version")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
    }
  });

  it("is kept as made: no member writes it, and even the table owner can't change it", async () => {
    const insert = await owner.client.from("dpa_acceptances").insert({
      organisation_id: owner.orgId,
      document_version: "0.2",
      accepted_by: owner.id,
    } as never);
    expect(insert.error).not.toBeNull();
    const update = await owner.client
      .from("dpa_acceptances")
      .update({ document_version: "0.2" } as never)
      .eq("organisation_id", owner.orgId)
      .select("id");
    expect(update.data ?? []).toEqual([]);

    await expect(
      db.query("update public.dpa_acceptances set accepted_at = now() where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLLG3" });
    await expect(
      db.query("delete from public.dpa_acceptances where organisation_id = $1", [owner.orgId]),
    ).rejects.toMatchObject({ code: "MLLG3" });
    await expect(db.query("truncate public.dpa_acceptances")).rejects.toMatchObject({
      code: "MLTRN",
    });
    expect(await rowsFor(owner.orgId)).toHaveLength(1);
  });
});
