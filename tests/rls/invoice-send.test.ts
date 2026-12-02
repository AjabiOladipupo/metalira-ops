/**
 * Slice 6.3: invoice PDF and email, against the real database (migration
 * 20261127150000_invoice_send) and Storage, through the server's own code:
 * - The accept line: posting INV-0412 makes a PDF in the private `invoices` bucket with the
 *   company's account in full and "Use INV-0412 as the transfer narration"; "Send" claims the
 *   billing caps and records an invoice_sends row naming the client's billing contacts by id with
 *   a copy to the invoice email; a send over a cap is refused with the message and recorded as
 *   refused_cap (never dropped).
 * - Caps: per company, per client, the platform ceiling and one reminder per invoice a day,
 *   counted in recipients.
 * - Roles: owner and Finance send; an ops manager, hr and a line manager can't; owner, Finance
 *   and an ops manager open the PDF (audited), an admin can't; another company sees nothing.
 *   Nobody signed in records a PDF, claims or finishes a send, or touches the bucket.
 * - Kept as written: invoice_documents never change; a send's outcome is written once; nothing is
 *   deleted or truncated, for the database owner too and in replica mode.
 * - Never logged: no account number or contact address in any log line or in audit_log through a
 *   PDF and a send.
 */
import { randomBytes } from "node:crypto";

import type pg from "pg";
import { getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { makeInvoiceDocument } from "@/server/business/invoicing/invoice-documents";
import {
  CAP_MESSAGE,
  makeInvoicePdfSpec,
  postAndSendSpec,
  sendInvoiceSpec,
} from "@/server/business/invoicing/invoice-sends";
import { createDraftsSpec, postInvoiceSpec } from "@/server/business/invoicing/invoices";
import { MutationError, runMutation } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

import { seedGoldenUnbilled, type GoldenUnbilled } from "./helpers/unbilled";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  loadLocalEnv,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const ACCOUNT = "0123454410";
const INVOICE_EMAIL = "invoices@adebayo.example";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let adminUser: TestUser;
let hr: TestUser;
let lineManager: TestUser;
let seed: GoldenUnbilled;
let today: string;
let inv0412: string;
let inv0413: string;
const logged: string[] = [];

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await admin
    .from("memberships")
    .insert({ organisation_id: orgId, user_id: user.id, role });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role, orgId = owner.orgId) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: orgId,
  role,
});

async function draftOf(contractId: string) {
  const { rows } = await db.query<{ id: string; sha: string }>(
    `select id::text, inputs_sha256 as sha from public.invoices
     where organisation_id = $1 and contract_id = $2 and lifecycle = 'draft'
     order by created_at desc limit 1`,
    [owner.orgId, contractId],
  );
  return rows[0]!;
}

async function refusal(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return `${error.code}:${error.message}`;
    return (error as { code?: string }).code;
  }
}

async function pdfText(bytes: Uint8Array): Promise<string> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const parts: string[] = [];
  for (let n = 1; n <= doc.numPages; n += 1) {
    const content = await (await doc.getPage(n)).getTextContent();
    parts.push(content.items.map((item) => ("str" in item ? item.str : "")).join(" "));
  }
  await doc.destroy();
  // One space between words, whatever the PDF's runs were; pdf.js splits a kerned amount into
  // two items ("₦597" ",500.00") that sit on one line, so no space goes before a comma.
  return parts.join(" ").replace(/\s+/g, " ").replace(/ ,/g, ",");
}

async function sendsOf(invoiceId: string) {
  const { rows } = await db.query<{
    status: string;
    refused_by: string | null;
    contact_ids: string[];
    cc_invoice_email: boolean;
    recipients: number;
  }>(
    `select status, refused_by, contact_ids::text[] as contact_ids, cc_invoice_email, recipients
     from public.invoice_sends where invoice_id = $1 order by created_at`,
    [invoiceId],
  );
  return rows;
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  process.env.PII_ENCRYPTION_KEY ??= randomBytes(32).toString("base64");
  // No Resend key: sends finish as not_configured (the test inbox is the Playwright build's).
  process.env.RESEND_API_KEY = "";
  delete process.env.METALIRA_TEST_EMAIL_SINK;
  for (const level of ["log", "info", "warn", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args: unknown[]) => {
      logged.push(args.map(String).join(" "));
    });
  }
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("send-owner", "Invoice Send Org");
  other = await createTenantUser("send-other", "Other Send Org");
  finance = await createTestUser("send-fin");
  ops = await createTestUser("send-ops");
  adminUser = await createTestUser("send-admin");
  hr = await createTestUser("send-hr");
  lineManager = await createTestUser("send-lm");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(adminUser, "admin");
  await addMember(hr, "hr");
  await addMember(lineManager, "line_manager");
  seed = await seedGoldenUnbilled(owner.orgId, {
    forPosting: { ownerId: owner.id, accountNumber: ACCOUNT, invoiceEmail: INVOICE_EMAIL },
  });
  const { rows } = await db.query<{ d: string }>("select private.org_today($1)::text as d", [
    owner.orgId,
  ]);
  today = rows[0]!.d;
  await runMutation(ctxOf(finance, "finance"), createDraftsSpec, {
    upTo: "2026-10-31",
    clientIds: [seed.coastline.clientId, seed.marina.clientId, seed.greenfield.clientId].join(","),
  });
  const coastline = await draftOf(seed.coastline.contractId);
  const posted = await runMutation(ctxOf(finance, "finance"), postInvoiceSpec, {
    invoiceId: coastline.id,
    expectedSha: coastline.sha,
    issueDate: today,
  });
  expect(posted.number).toBe("INV-0412");
  inv0412 = posted.invoiceId;
});

afterAll(async () => {
  vi.restoreAllMocks();
  await db?.end();
});

describe("the accept line", () => {
  it("makes INV-0412's PDF with the account in full and the narration", async () => {
    const made = await makeInvoiceDocument(owner.orgId, inv0412, { actorId: finance.id });
    expect(made.made).toBe(true);
    const again = await makeInvoiceDocument(owner.orgId, inv0412, { actorId: finance.id });
    expect(again).toEqual({ documentId: made.documentId, made: false });

    const { rows } = await db.query<{ path: string; size: number }>(
      `select storage_path as path, size_bytes as size from public.invoice_documents
       where invoice_id = $1`,
      [inv0412],
    );
    expect(rows).toHaveLength(1);
    expect(rows[0]!.path).toBe(`${owner.orgId}/${inv0412}.pdf`);
    const { data, error } = await admin.storage.from("invoices").download(rows[0]!.path);
    expect(error).toBeNull();
    const bytes = new Uint8Array(await data!.arrayBuffer());
    expect(bytes.length).toBe(rows[0]!.size);
    const text = await pdfText(bytes);
    expect(text).toContain("Use INV-0412 as the transfer narration");
    expect(text.split("0123 454 410").length - 1).toBe(1);
    expect(text).toContain("₦642,312.50");
    expect(text).toContain("TIN 12345678-0001");
  }, 60_000);

  it("sends to the billing contacts with a copy to the invoice email", async () => {
    const result = await runMutation(ctxOf(finance, "finance"), sendInvoiceSpec, {
      invoiceId: inv0412,
    });
    // No Resend key here: recorded as not configured, with who it was for.
    expect(result.status).toBe("not_configured");
    expect(result.recipients).toBe(2);
    const { rows: contacts } = await db.query<{ id: string }>(
      `select id::text from public.client_contacts
       where client_id = $1 and role = 'billing' and status = 'active'`,
      [seed.coastline.clientId],
    );
    const sends = await sendsOf(inv0412);
    expect(sends).toEqual([
      {
        status: "not_configured",
        refused_by: null,
        contact_ids: contacts.map((c) => c.id),
        cc_invoice_email: true,
        recipients: 2,
      },
    ]);
  });

  it("refuses a send over a cap with the message, and records it", async () => {
    process.env.BILLING_EMAIL_PLATFORM_CAP = "0";
    try {
      expect(
        await refusal(() =>
          runMutation(ctxOf(owner, "owner"), sendInvoiceSpec, { invoiceId: inv0412 }),
        ),
      ).toBe(`invalid:${CAP_MESSAGE}`);
    } finally {
      delete process.env.BILLING_EMAIL_PLATFORM_CAP;
    }
    const sends = await sendsOf(inv0412);
    expect(sends.at(-1)).toMatchObject({ status: "refused_cap", refused_by: "platform" });
  });

  it("posts and sends Marina from one action", async () => {
    const marina = await draftOf(seed.marina.contractId);
    const result = await runMutation(ctxOf(finance, "finance"), postAndSendSpec, {
      invoiceId: marina.id,
      expectedSha: marina.sha,
      issueDate: today,
    });
    expect(result.number).toBe("INV-0413");
    expect(result.send.status).toBe("not_configured");
    inv0413 = result.invoiceId;
    const { rows } = await db.query(
      "select 1 from public.invoice_documents where invoice_id = $1",
      [inv0413],
    );
    expect(rows).toHaveLength(1);
  }, 60_000);
});

describe("the caps", () => {
  async function contactsOf(clientId: string): Promise<string[]> {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.client_contacts where client_id = $1 and role = 'billing'`,
      [clientId],
    );
    return rows.map((r) => r.id);
  }

  /** The claim as the server makes it: the secret key, through the public wrapper. */
  async function claim(
    caps: { company?: number; client?: number; platform?: number },
    kind = "invoice",
    actor: string | null = finance.id,
    invoice = inv0412,
    contactIds?: string[],
  ): Promise<{ status: string; refused_by: string | null }> {
    const { data, error } = await admin.rpc("claim_billing_email", {
      p_organisation_id: owner.orgId,
      p_invoice_id: invoice,
      p_kind: kind,
      p_contact_ids:
        contactIds ??
        (await contactsOf(invoice === inv0412 ? seed.coastline.clientId : seed.marina.clientId)),
      p_cc_invoice_email: true,
      p_actor: actor as string,
      p_company_cap: caps.company ?? 100000,
      p_client_cap: caps.client ?? 100000,
      p_platform_cap: caps.platform ?? 1000000,
    });
    if (error) throw Object.assign(new Error(error.message), { code: error.code });
    return data as { status: string; refused_by: string | null };
  }

  async function companyCount(): Promise<number> {
    const { rows } = await db.query<{ n: number }>(
      `select coalesce(sum(recipients), 0)::int as n from public.invoice_sends
       where organisation_id = $1 and status in ('pending', 'sent')
         and created_at > now() - interval '24 hours'`,
      [owner.orgId],
    );
    return rows[0]!.n;
  }

  it("counts recipients per company and refuses past the cap", async () => {
    const used = await companyCount();
    expect(await claim({ company: used + 2 })).toMatchObject({
      status: "pending",
      refused_by: null,
    });
    expect(await claim({ company: used + 2 })).toMatchObject({
      status: "refused_cap",
      refused_by: "company",
    });
  });

  it("refuses past the client cap and the platform ceiling", async () => {
    expect(await claim({ client: 0 })).toMatchObject({
      status: "refused_cap",
      refused_by: "client",
    });
    expect(await claim({ platform: 1 })).toMatchObject({
      status: "refused_cap",
      refused_by: "platform",
    });
  });

  it("sends one reminder per invoice a day, and only the server sends one with no person", async () => {
    expect(await claim({}, "reminder", null, inv0413)).toMatchObject({ status: "pending" });
    expect(await claim({}, "reminder", null, inv0413)).toMatchObject({
      status: "refused_cap",
      refused_by: "invoice",
    });
    await expect(claim({}, "invoice", null)).rejects.toMatchObject({ code: "42501" });
  });

  it("refuses a draft, a contact of another client and an ops manager as sender", async () => {
    const greenfield = await draftOf(seed.greenfield.contractId);
    await expect(
      claim({}, "invoice", finance.id, greenfield.id, await contactsOf(seed.greenfield.clientId)),
    ).rejects.toMatchObject({ code: "MLINJ" });
    await expect(
      claim({}, "invoice", finance.id, inv0412, await contactsOf(seed.marina.clientId)),
    ).rejects.toMatchObject({ code: "MLINM" });
    await expect(claim({}, "invoice", ops.id)).rejects.toMatchObject({ code: "42501" });
  });
});

describe("roles", () => {
  it("lets only owner and Finance send or make the PDF", async () => {
    for (const [user, role] of [
      [ops, "ops_manager"],
      [hr, "hr"],
      [lineManager, "line_manager"],
      [adminUser, "admin"],
    ] as const) {
      expect(
        await refusal(() =>
          runMutation(ctxOf(user, role), sendInvoiceSpec, { invoiceId: inv0412 }),
        ),
        role,
      ).toMatch(/^forbidden/);
      expect(
        await refusal(() =>
          runMutation(ctxOf(user, role), makeInvoicePdfSpec, { invoiceId: inv0412 }),
        ),
        role,
      ).toMatch(/^forbidden/);
    }
  });

  it("opens the PDF for owner, Finance and an ops manager, audited; never for admin or hr", async () => {
    for (const user of [owner as TestUser, finance, ops]) {
      const { data, error } = await user.client.rpc("open_invoice_document", {
        p_organisation_id: owner.orgId,
        p_invoice_id: inv0412,
      });
      expect(error).toBeNull();
      expect((data as { number: string }).number).toBe("INV-0412");
    }
    const { rows } = await db.query<{ n: number }>(
      `select count(*)::int as n from public.audit_log
       where entity_id = $1 and action = 'invoice.pdf_downloaded'`,
      [inv0412],
    );
    expect(rows[0]!.n).toBe(3);
    for (const user of [adminUser, hr, lineManager]) {
      const { error } = await user.client.rpc("open_invoice_document", {
        p_organisation_id: owner.orgId,
        p_invoice_id: inv0412,
      });
      expect(error?.code).toBe("42501");
    }
    const { error: otherError } = await other.client.rpc("open_invoice_document", {
      p_organisation_id: owner.orgId,
      p_invoice_id: inv0412,
    });
    expect(otherError?.code).toBe("42501");
  });

  it("reads documents and sends for invoice readers only", async () => {
    for (const user of [finance, ops, adminUser]) {
      const { data } = await user.client
        .from("invoice_sends")
        .select("id")
        .eq("invoice_id", inv0412);
      expect((data ?? []).length).toBeGreaterThan(0);
    }
    for (const user of [hr, lineManager, other as TestUser]) {
      const docs = await user.client
        .from("invoice_documents")
        .select("id")
        .eq("invoice_id", inv0412);
      const sends = await user.client.from("invoice_sends").select("id").eq("invoice_id", inv0412);
      expect(docs.data ?? []).toEqual([]);
      expect(sends.data ?? []).toEqual([]);
    }
  });

  it("keeps the server's functions from signed-in users", async () => {
    const calls = [
      finance.client.rpc("record_invoice_document", {
        p_organisation_id: owner.orgId,
        p_invoice_id: inv0412,
        p_actor: finance.id,
        p_sha256: "a".repeat(64),
        p_size_bytes: 10,
      }),
      finance.client.rpc("claim_billing_email", {
        p_organisation_id: owner.orgId,
        p_invoice_id: inv0412,
        p_kind: "invoice",
        p_contact_ids: [],
        p_cc_invoice_email: false,
        p_actor: finance.id,
        p_company_cap: 1000,
        p_client_cap: 1000,
        p_platform_cap: 1000,
      }),
      finance.client.rpc("finish_invoice_send", {
        p_organisation_id: owner.orgId,
        p_send_id: inv0412,
        p_status: "sent",
        p_message_id: "x",
        p_error_name: "x",
      }),
      finance.client.rpc("invoice_document_bank_at", {
        p_organisation_id: owner.orgId,
        p_invoice_id: inv0412,
      }),
    ];
    for (const { error } of await Promise.all(calls)) {
      expect(error?.code).toBe("42501");
    }
  });

  it("refuses every signed-in role the invoices bucket", async () => {
    const path = `${owner.orgId}/${inv0412}.pdf`;
    for (const user of [owner as TestUser, finance, ops]) {
      const download = await user.client.storage.from("invoices").download(path);
      expect(download.data).toBeNull();
      const list = await user.client.storage.from("invoices").list(owner.orgId);
      expect(list.data ?? []).toEqual([]);
      const signed = await user.client.storage.from("invoices").createSignedUrl(path, 60);
      expect(signed.data).toBeNull();
      const upload = await user.client.storage
        .from("invoices")
        .upload(`${owner.orgId}/${crypto.randomUUID()}.pdf`, new Uint8Array([0x25, 0x50]), {
          contentType: "application/pdf",
        });
      expect(upload.error).not.toBeNull();
    }
  });
});

describe("kept as written", () => {
  it("never changes or deletes a document or a finished send, in replica mode too", async () => {
    const statements = [
      "update public.invoice_documents set size_bytes = 1 where invoice_id = $1",
      "delete from public.invoice_documents where invoice_id = $1",
      "update public.invoice_sends set recipients = 1 where invoice_id = $1",
      "update public.invoice_sends set status = 'sent' where invoice_id = $1",
      "delete from public.invoice_sends where invoice_id = $1",
    ];
    for (const replica of [false, true]) {
      for (const sql of statements) {
        await db.query("begin");
        try {
          if (replica) await db.query("set local session_replication_role = replica");
          await expect(db.query(sql, [inv0412]), sql).rejects.toMatchObject({
            code: expect.stringMatching(/^MLIN[ILN]$/),
          });
        } finally {
          await db.query("rollback");
        }
      }
    }
    for (const table of ["invoice_documents", "invoice_sends"]) {
      await db.query("begin");
      try {
        await expect(db.query(`truncate public.${table} cascade`)).rejects.toMatchObject({
          code: "MLINI",
        });
      } finally {
        await db.query("rollback");
      }
    }
  });

  it("writes a pending send's outcome once", async () => {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.invoice_sends where invoice_id = $1 and status = 'pending' limit 1`,
      [inv0412],
    );
    const id = rows[0]!.id;
    await db.query(
      "update public.invoice_sends set status = 'sent', resend_message_id = 'm1' where id = $1",
      [id],
    );
    await expect(
      db.query(
        "update public.invoice_sends set status = 'failed', error_name = 'x' where id = $1",
        [id],
      ),
    ).rejects.toMatchObject({ code: "MLINN" });
  });

  it("refuses a PDF record for an invoice that isn't posted", async () => {
    const greenfield = await draftOf(seed.greenfield.contractId);
    await expect(
      db.query(
        `insert into public.invoice_documents (organisation_id, invoice_id, storage_path, sha256, size_bytes)
         values ($1, $2, 'x', $3, 10)`,
        [owner.orgId, greenfield.id, "b".repeat(64)],
      ),
    ).rejects.toMatchObject({ code: "MLINJ" });
  });
});

describe("never logged", () => {
  it("keeps the account number and contact addresses out of logs and audit_log", async () => {
    const { rows: emails } = await db.query<{ email: string }>(
      "select email from public.client_contacts where organisation_id = $1",
      [owner.orgId],
    );
    const { rows: audit } = await db.query<{ row: string }>(
      `select (coalesce(before::text, '') || coalesce(after::text, '')) as row
       from public.audit_log where organisation_id = $1`,
      [owner.orgId],
    );
    const secrets = [ACCOUNT, "0123 454 410", INVOICE_EMAIL, ...emails.map((e) => e.email)];
    for (const secret of secrets) {
      expect(logged.join("\n"), secret).not.toContain(secret);
      expect(audit.map((a) => a.row).join("\n"), secret).not.toContain(secret);
    }
    expect(audit.some((a) => a.row.includes("contact_ids"))).toBe(true);
  });
});
