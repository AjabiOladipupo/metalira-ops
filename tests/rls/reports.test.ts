/**
 * Slice L2.12 against the real database: the service report (decision 31) and the accountant
 * pack (decision 41), made through `runMutation()` as the person, under their own RLS.
 *
 * - The owner makes both; each writes one `report.downloaded` audit row (no file content).
 * - ops_manager makes the service report without payments (RLS hides them; the PDF says so)
 *   and is refused the pack; Finance makes the pack and is refused the service report; HR, admin
 *   and line managers are refused both.
 * - A company's client is not found from another company, and another company's owner gets
 *   nothing about this one.
 */
import { inflateRawSync } from "node:zlib";

import type pg from "pg";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import { previousMonth } from "@/lib/reports/service-report";
import type { ManagerRole } from "@/lib/roles";
import { runMutation } from "@/server/identity/mutate";
import { REPORT_DOWNLOADS_PER_MINUTE, ReportLimitError } from "@/server/reports/limit";
import { accountantPackSpec, serviceReportSpec } from "@/server/reports/specs";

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

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let outsider: TenantUser;
const staff: Partial<Record<ManagerRole, TestUser>> = {};
let clientId: string;
let outsiderClientId: string;
const today = lagosToday();
const month = previousMonth(today);
const year = today.slice(0, 4);

type Who = { client: Client; id: string; orgId: string; role: ManagerRole };

function ctx(who: Who) {
  return { supabase: who.client, userId: who.id, organisationId: who.orgId, role: who.role };
}

function as(role: ManagerRole): Who {
  if (role === "owner") return { ...owner, role };
  const user = staff[role]!;
  return { client: user.client, id: user.id, orgId: owner.orgId, role };
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent();
    parts.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  await doc.destroy();
  return parts.join(" ").replace(/\s+/g, " ");
}

function zipNames(bytes: Uint8Array): string[] {
  const buf = Buffer.from(bytes);
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  let at = buf.readUInt32LE(end + 16);
  const names: string[] = [];
  for (let i = 0; i < buf.readUInt16LE(end + 10); i++) {
    const nameLen = buf.readUInt16LE(at + 28);
    names.push(buf.subarray(at + 46, at + 46 + nameLen).toString("ascii"));
    at += 46 + nameLen;
  }
  return names;
}

function readmeOf(bytes: Uint8Array): string {
  const buf = Buffer.from(bytes);
  // README.txt is the first entry.
  const nameLen = buf.readUInt16LE(26);
  const size = buf.readUInt32LE(18);
  const start = 30 + nameLen + buf.readUInt16LE(28);
  return inflateRawSync(buf.subarray(start, start + size)).toString("utf8");
}

async function auditRows(
  orgId: string,
  userId: string,
): Promise<{ after: Record<string, unknown> }[]> {
  const { rows } = await db.query<{ after: Record<string, unknown> }>(
    `select after from public.audit_log
      where organisation_id = $1 and actor_id = $2 and action = 'report.downloaded'
      order by at`,
    [orgId, userId],
  );
  return rows;
}

async function newClient(orgId: string, name: string): Promise<string> {
  const { data, error } = await admin
    .from("clients")
    .insert({ organisation_id: orgId, name })
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("reports-owner", "Reports Org");
  outsider = await createTenantUser("reports-outsider", "Reports Other Org");
  for (const role of ["ops_manager", "finance", "hr", "admin", "line_manager"] as const) {
    staff[role] = await createTestUser(`reports-${role}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[role].id,
      role,
    });
    expect(error).toBeNull();
  }
  clientId = await newClient(owner.orgId, "Coastline Logistics Ltd");
  outsiderClientId = await newClient(outsider.orgId, "Other Client Ltd");
}, 120_000);

afterAll(async () => {
  await db?.end();
});

describe("the service report", () => {
  it("is made by the owner, as a PDF, with one audit row", async () => {
    const out = await runMutation(ctx(as("owner")), serviceReportSpec, { clientId, month });
    expect(out.contentType).toBe("application/pdf");
    expect(out.fileName).toMatch(/^coastline-logistics-ltd-service-report-\d{4}-\d{2}\.pdf$/);
    const text = await pdfText(out.bytes);
    expect(text).toContain("Coastline Logistics Ltd");
    expect(text).toContain("Payments received this month");
    const audit = await auditRows(owner.orgId, owner.id);
    expect(audit).toHaveLength(1);
    expect(audit[0]!.after).toEqual({ report: "service_report", month });
  }, 60_000);

  it("is made by ops_manager without payments, and the PDF says why", async () => {
    const out = await runMutation(ctx(as("ops_manager")), serviceReportSpec, { clientId, month });
    const text = await pdfText(out.bytes);
    expect(text).not.toContain("Payments received this month");
    expect(text).toContain("Payments received are left out");
  }, 60_000);

  it("is refused for finance, hr, admin and line managers", async () => {
    for (const role of ["finance", "hr", "admin", "line_manager"] as const) {
      await expect(
        runMutation(ctx(as(role)), serviceReportSpec, { clientId, month }),
        role,
      ).rejects.toMatchObject({ code: "forbidden" });
      expect(await auditRows(owner.orgId, staff[role]!.id), role).toHaveLength(0);
    }
  });

  it("refuses a future month", async () => {
    const next = `${Number(year) + 1}-01`;
    await expect(
      runMutation(ctx(as("owner")), serviceReportSpec, { clientId, month: next }),
    ).rejects.toMatchObject({ code: "invalid" });
  });

  it("can't reach another company's client or company", async () => {
    await expect(
      runMutation(ctx(as("owner")), serviceReportSpec, { clientId: outsiderClientId, month }),
    ).rejects.toMatchObject({ code: "invalid" });
    // The outsider names this company: RLS shows them nothing, so nothing is made.
    await expect(
      runMutation(
        {
          supabase: outsider.client,
          userId: outsider.id,
          organisationId: owner.orgId,
          role: "owner",
        },
        serviceReportSpec,
        { clientId, month },
      ),
    ).rejects.toBeDefined();
    expect(await auditRows(owner.orgId, outsider.id)).toHaveLength(0);
  });
});

describe("the accountant pack", () => {
  it("is made by the owner and Finance as a ZIP, README first, with an audit row", async () => {
    for (const role of ["owner", "finance"] as const) {
      const who = as(role);
      const out = await runMutation(ctx(who), accountantPackSpec, { year });
      expect(out.contentType).toBe("application/zip");
      expect(out.fileName).toBe(`accountant-pack-${year}.zip`);
      const names = zipNames(out.bytes);
      expect(names[0]).toBe("README.txt");
      expect(names).toContain("invoices.csv");
      expect(names).toContain("vat-by-month.csv");
      expect(names).toContain("payroll-per-worker.csv");
      expect(readmeOf(out.bytes)).toContain(`Accountant pack for ${year}`);
      const audit = await auditRows(owner.orgId, who.id);
      const last = audit.at(-1)!.after;
      expect(last.report).toBe("accountant_pack");
      expect(last.year).toBe(year);
    }
  }, 60_000);

  it("is refused for ops_manager, hr, admin and line managers", async () => {
    for (const role of ["ops_manager", "hr", "admin", "line_manager"] as const) {
      await expect(
        runMutation(ctx(as(role)), accountantPackSpec, { year }),
        role,
      ).rejects.toMatchObject({ code: "forbidden" });
    }
  });

  it("gives another company's owner nothing about this one", async () => {
    await expect(
      runMutation(
        {
          supabase: outsider.client,
          userId: outsider.id,
          organisationId: owner.orgId,
          role: "owner",
        },
        accountantPackSpec,
        { year },
      ),
    ).rejects.toBeDefined();
  });
});

describe("the download limit (security review L2)", () => {
  it("allows 5 builds a minute per person, then refuses with a clear message", async () => {
    const user = await createTestUser("reports-limit");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: user.id,
      role: "finance",
    });
    expect(error).toBeNull();
    const who: Who = { client: user.client, id: user.id, orgId: owner.orgId, role: "finance" };
    for (let i = 0; i < REPORT_DOWNLOADS_PER_MINUTE; i += 1) {
      await runMutation(ctx(who), accountantPackSpec, { year });
    }
    await expect(runMutation(ctx(who), accountantPackSpec, { year })).rejects.toBeInstanceOf(
      ReportLimitError,
    );
    // Another person in the same company is not held up.
    await expect(
      runMutation(ctx(as("finance")), accountantPackSpec, { year }),
    ).resolves.toMatchObject({ contentType: "application/zip" });
  }, 120_000);

  it("keeps the attempts out of reach and refuses a non-member", async () => {
    const refused = await owner.client.rpc("report_download_allowed", {
      p_organisation_id: outsider.orgId,
    });
    expect(refused.error?.code).toBe("42501");
    const { rows } = await db.query<{ ok: boolean }>(
      `select has_table_privilege('authenticated', 'private.report_download_attempts', 'select')
          or has_table_privilege('authenticated', 'private.report_download_attempts', 'insert') as ok`,
    );
    expect(rows[0]!.ok).toBe(false);
  });
});
