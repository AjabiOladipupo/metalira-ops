/**
 * Slice PDF.1 (owner, 17 Dec 2026), against the real database (migration
 * 20261217110000_company_document_styles):
 * - set_company_document_style: owners and super admins only (admin, HR, Finance and another
 *   company's owner refused, MLDS1), never through Lira (MLDS0); a known style (MLDS2), #RRGGBB
 *   colours (MLDS3) that read (MLDS4 Main, MLDS5 Accent, MLDS6 Soft), the same checks as
 *   src/lib/pdf-theme.ts over a sweep of colours; the same choice again adds no row; audited.
 * - company_document_styles: insert-only for everyone, the table owner included (MLDS7, truncate
 *   MLTRN); read by every member of the company, never another company.
 * - set_at is clock_timestamp() (review L2); members never read set_by (review nit).
 * - The renderers' read (`loadDocumentStyle`) takes the version in force at a document's moment,
 *   so a PDF made late for an earlier document keeps the look it had; with no version, the
 *   defaults.
 * - Through the server's spec: the roles and the colour checks before the database.
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { DEFAULT_DOCUMENT_STYLE, colourProblem, type DocumentColour } from "@/lib/pdf-theme";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { documentMoment, loadDocumentStyle, styleOnly } from "@/server/pdf/document-style";
import { setDocumentStyleSpec } from "@/server/pdf/document-style-specs";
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
let companyAdmin: TestUser;
let hr: TestUser;
let finance: TestUser;
let superAdmin: TestUser;

const TEAL = { style: "bold", main: "#0F4C5C", accent: "#C2410C", soft: "#EEF6F4" } as const;

const set = (
  user: TestUser,
  choice: { style: string; main: string; accent: string; soft: string } = TEAL,
  org = owner.orgId,
) =>
  user.client.rpc("set_company_document_style", {
    p_organisation_id: org,
    p_style: choice.style,
    p_main: choice.main,
    p_accent: choice.accent,
    p_soft: choice.soft,
  });

async function rowsFor(orgId: string) {
  const { rows } = await db.query<{ style: string; main: string; by: string }>(
    `select style, main_colour as main, set_by::text as by from public.company_document_styles
     where organisation_id = $1 order by set_at, id`,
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
  owner = await createTenantUser("pdfstyle-owner", "PDF Style Co");
  other = await createTenantUser("pdfstyle-other", "Other PDF Style Co");
  companyAdmin = await createTestUser("pdfstyle-admin");
  hr = await createTestUser("pdfstyle-hr");
  finance = await createTestUser("pdfstyle-finance");
  superAdmin = await createTestUser("pdfstyle-super");
  await addMember(companyAdmin, "admin");
  await addMember(hr, "hr");
  await addMember(finance, "finance");
  await addMember(superAdmin, "super_admin");
}, 60_000);

afterAll(async () => {
  await db?.end();
});

describe("the colour checks", () => {
  it("agree with src/lib/pdf-theme.ts over a sweep of colours", async () => {
    const colours: string[] = [];
    for (let r = 0; r <= 255; r += 51) {
      for (let g = 0; g <= 255; g += 51) {
        for (let b = 0; b <= 255; b += 85) {
          colours.push(
            `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase(),
          );
        }
      }
    }
    colours.push("#777777", "#767676", "#FFFF00", "#3F3F46", "#6D4CFF", "#0A0A0A", "#F4F4F5");
    const kinds: DocumentColour[] = ["main", "accent", "soft"];
    const { rows } = await db.query<{ kind: string; hex: string; code: string | null }>(
      `select k as kind, h as hex, private.document_colour_problem(k, h) as code
       from unnest($1::text[]) k cross join unnest($2::text[]) h`,
      [kinds, colours],
    );
    expect(rows).toHaveLength(kinds.length * colours.length);
    for (const r of rows) {
      const ts = colourProblem(r.kind as DocumentColour, r.hex);
      expect(r.code === null, `${r.kind} ${r.hex}`).toBe(ts === null);
    }
    const bad = await db.query<{ code: string }>(
      "select private.document_colour_problem('main', '#FFF') as code",
    );
    expect(bad.rows[0]!.code).toBe("MLDS3");
  });
});

describe("setting the style", () => {
  it("is refused to anyone but an owner or super admin of the company", async () => {
    for (const user of [companyAdmin, hr, finance]) {
      expect((await set(user)).error?.code).toBe("MLDS1");
    }
    expect((await set(other, TEAL, owner.orgId)).error?.code).toBe("MLDS1");
    await expect(
      runMutation(
        { supabase: hr.client, userId: hr.id, organisationId: owner.orgId, role: "hr" },
        setDocumentStyleSpec,
        TEAL,
      ),
    ).rejects.toBeInstanceOf(MutationError);
    expect(await rowsFor(owner.orgId)).toEqual([]);
  });

  it("refuses an unknown style and colours that don't read", async () => {
    expect((await set(owner, { ...TEAL, style: "fancy" })).error?.code).toBe("MLDS2");
    expect((await set(owner, { ...TEAL, main: "teal" })).error?.code).toBe("MLDS3");
    expect((await set(owner, { ...TEAL, main: "#777777" })).error?.code).toBe("MLDS4");
    expect((await set(owner, { ...TEAL, accent: "#FFFF00" })).error?.code).toBe("MLDS5");
    expect((await set(owner, { ...TEAL, soft: "#3F3F46" })).error?.code).toBe("MLDS6");
    // The spec refuses the same before the database, on the field.
    await expect(
      runMutation(
        { supabase: owner.client, userId: owner.id, organisationId: owner.orgId, role: "owner" },
        setDocumentStyleSpec,
        { ...TEAL, accent: "#FFFF00" },
      ),
    ).rejects.toMatchObject({ code: "invalid", fieldErrors: { accent: expect.any(String) } });
    expect(await rowsFor(owner.orgId)).toEqual([]);
  });

  it("is never made through Lira", async () => {
    await db.query("begin");
    try {
      const claims = await liveClaims(db, { sub: owner.id, role: "authenticated" });
      await db.query("select set_config('request.jwt.claims', $1, true)", [claims]);
      await db.query("select set_config('metalira.audit_channel', 'lira', true)");
      await db.query("set local role authenticated");
      await expect(
        db.query(
          "select public.set_company_document_style($1, 'bold', '#0F4C5C', '#C2410C', '#EEF6F4')",
          [owner.orgId],
        ),
      ).rejects.toMatchObject({ code: "MLDS0" });
    } finally {
      await db.query("rollback");
    }
  });

  let firstId = "";
  let firstAt = "";

  it("records an owner's choice, upper case, and audits it", async () => {
    const { data, error } = await set(owner, { ...TEAL, main: "#0f4c5c" });
    expect(error).toBeNull();
    const saved = data as { id: string; set_at: string; unchanged: boolean };
    expect(saved.unchanged).toBe(false);
    firstId = saved.id;
    firstAt = saved.set_at;
    expect(await rowsFor(owner.orgId)).toEqual([{ style: "bold", main: "#0F4C5C", by: owner.id }]);
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where organisation_id = $1 and entity = 'company_document_styles' and entity_id = $2`,
      [owner.orgId, firstId],
    );
    expect(rows[0]!.n).toBeGreaterThanOrEqual(1);
  });

  it("adds no row for the same choice, and a new version for a super admin's change", async () => {
    const again = await set(owner);
    expect(again.error).toBeNull();
    expect(again.data).toMatchObject({ id: firstId, unchanged: true });
    // Reset to Metalira's defaults through the spec, as the screen does.
    const result = await runMutation(
      {
        supabase: superAdmin.client,
        userId: superAdmin.id,
        organisationId: owner.orgId,
        role: "super_admin",
      },
      setDocumentStyleSpec,
      DEFAULT_DOCUMENT_STYLE,
    );
    expect(result).toMatchObject({ ...DEFAULT_DOCUMENT_STYLE, unchanged: false });
    expect(await rowsFor(owner.orgId)).toEqual([
      { style: "bold", main: "#0F4C5C", by: owner.id },
      { style: "classic", main: "#0A0A0A", by: superAdmin.id },
    ]);
  });

  it("gives each document the version in force at its own moment", async () => {
    // Before any version: the defaults.
    const before = await loadDocumentStyle(admin, owner.orgId, "2000-01-01T00:00:00Z");
    expect(styleOnly(before)).toEqual(DEFAULT_DOCUMENT_STYLE);
    // At the first version's moment: Bold header in teal (a late PDF of a document posted then).
    const atFirst = await loadDocumentStyle(admin, owner.orgId, firstAt);
    expect(styleOnly(atFirst)).toEqual({ ...TEAL });
    // Now: the defaults again (the super admin's reset).
    expect(styleOnly(await loadDocumentStyle(admin, owner.orgId))).toEqual(DEFAULT_DOCUMENT_STYLE);
    // A legacy document with no posting time: its issue date, never the latest (review L1).
    expect(
      styleOnly(await loadDocumentStyle(admin, owner.orgId, documentMoment(null, "2000-01-01"))),
    ).toEqual(DEFAULT_DOCUMENT_STYLE);
    // Another company never had one.
    expect(styleOnly(await loadDocumentStyle(admin, other.orgId))).toEqual(DEFAULT_DOCUMENT_STYLE);
  });

  it("is read by every member of the company, never another company", async () => {
    for (const user of [owner, companyAdmin, hr, finance, superAdmin]) {
      const { data, error } = await user.client
        .from("company_document_styles")
        .select("style")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect(data).toHaveLength(2);
    }
    // Who set it stays out of members' reads (review nit).
    const who = await hr.client
      .from("company_document_styles")
      .select("set_by")
      .eq("organisation_id", owner.orgId);
    expect(who.error).not.toBeNull();
    const { data } = await other.client
      .from("company_document_styles")
      .select("style")
      .eq("organisation_id", owner.orgId);
    expect(data ?? []).toEqual([]);
    // The member's own read gives the current version too.
    expect(styleOnly(await loadDocumentStyle(hr.client, owner.orgId))).toEqual(
      DEFAULT_DOCUMENT_STYLE,
    );
  });

  it("is kept as set: no member writes it, and even the table owner can't change it", async () => {
    const insert = await owner.client.from("company_document_styles").insert({
      organisation_id: owner.orgId,
      style: "minimal",
      main_colour: "#000000",
      accent_colour: "#6D4CFF",
      soft_colour: "#FFFFFF",
      set_by: owner.id,
    } as never);
    expect(insert.error).not.toBeNull();
    const update = await owner.client
      .from("company_document_styles")
      .update({ main_colour: "#111111" } as never)
      .eq("organisation_id", owner.orgId)
      .select("id");
    expect(update.data ?? []).toEqual([]);
    await expect(
      db.query(
        "update public.company_document_styles set style = 'minimal' where organisation_id = $1",
        [owner.orgId],
      ),
    ).rejects.toMatchObject({ code: "MLDS7" });
    await expect(
      db.query("delete from public.company_document_styles where organisation_id = $1", [
        owner.orgId,
      ]),
    ).rejects.toMatchObject({ code: "MLDS7" });
    await expect(db.query("truncate public.company_document_styles")).rejects.toMatchObject({
      code: "MLTRN",
    });
    expect(await rowsFor(owner.orgId)).toHaveLength(2);
  });
});
