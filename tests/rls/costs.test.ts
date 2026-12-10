/**
 * Slice 7.1, costs, against the real database (migration 20261210110000_costs), through the
 * server's own specs where there is one:
 * - Roles: owner, super admin, Finance and the operations manager log, reverse and keep the
 *   categories; admin reads only; HR, a line manager and another company read nothing and are
 *   refused (42501). A custom role hiding Costs is refused with MLAR1 and reads nothing.
 * - Insert-only: members hold no write grants; the guards refuse updates and deletes of entries
 *   and evidence files (MLCS1) and deletes of categories (MLCS2), even for the table owner.
 * - Reversals: a new row with the amount negated and the reason; at most once (MLCS5), never of
 *   a reversal (MLCS6); every month of the cost_lines read nets to zero.
 * - The schedule, tag, rebillable and category rules (MLCS2 to MLCS4, MLCS8).
 * - Evidence: an upload is started as the person (20 a day, MLCS9) and only they record it; the
 *   server checks the bytes and records the file and the entry together, the audit rows naming
 *   the person; a file that isn't what it says is refused and deleted; the link opens for a reader.
 * - A category's kind fits the tag (MLCSA).
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { sumKobo } from "@/lib/money";
import { COST_EVIDENCE_BUCKET, totalsBy } from "@/lib/revenue/costs";
import { MutationError, runMutation } from "@/server/identity/mutate";
import {
  costEvidenceLinkSpec,
  startCostEvidenceSpec,
  loadCostLines,
  logCostSpec,
  reverseCostSpec,
  saveCostCategorySpec,
  seedCostCategoriesSpec,
} from "@/server/revenue/costs";
import type { Database } from "@/types/db";

import {
  adminClient,
  type Client,
  createTenantUser,
  createTestUser,
  insertMembership,
  loadLocalEnv,
  pgClient,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
const PDF = Buffer.from("%PDF-1.4\n1 0 obj\n<<>>\nendobj\ntrailer\n<<>>\n%%EOF\n");

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let other: TenantUser;
let finance: TestUser;
let ops: TestUser;
let hr: TestUser;
let companyAdmin: TestUser;
let lineManager: TestUser;
let clientId = "";
let categoryId = "";
let directId = "";

async function addMember(user: TestUser, role: Role, orgId = owner.orgId) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const ctxOf = (user: TestUser, role: Role) => ({
  supabase: user.client,
  userId: user.id,
  organisationId: owner.orgId,
  role,
});

async function refusedCode(run: () => Promise<unknown>): Promise<string | undefined> {
  try {
    await run();
    return undefined;
  } catch (error) {
    if (error instanceof MutationError) return error.code;
    return (error as { code?: string }).code;
  }
}

const logRpc = (
  user: TestUser,
  args: Partial<Database["public"]["Functions"]["log_cost_entry"]["Args"]> = {},
) =>
  user.client.rpc("log_cost_entry", {
    p_organisation_id: owner.orgId,
    p_category_id: categoryId,
    p_amount_kobo: "150000",
    p_entry_date: "2026-10-15",
    p_schedule: "one_off",
    p_tag_kind: "overhead",
    p_description: "Diesel for the generator",
    ...args,
  });

async function dbCode(sql: string, params: unknown[]): Promise<string | undefined> {
  try {
    await db.query(sql, params);
    return undefined;
  } catch (error) {
    return (error as { code?: string }).code;
  }
}

beforeAll(async () => {
  const env = loadLocalEnv();
  process.env.NEXT_PUBLIC_SUPABASE_URL = env.apiUrl;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = env.publishableKey;
  process.env.SUPABASE_SECRET_KEY = env.secretKey;
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("costs-owner", "Costs Org");
  other = await createTenantUser("costs-other", "Costs Other Org");
  finance = await createTestUser("costs-fin");
  ops = await createTestUser("costs-ops");
  hr = await createTestUser("costs-hr");
  companyAdmin = await createTestUser("costs-admin");
  lineManager = await createTestUser("costs-lm");
  await addMember(finance, "finance");
  await addMember(ops, "ops_manager");
  await addMember(hr, "hr");
  await addMember(companyAdmin, "admin");
  await addMember(lineManager, "line_manager");
  await db.query(`update public.organisations set industry = 'cleaning' where id = $1`, [
    owner.orgId,
  ]);
  const { rows } = await db.query<{ id: string }>(
    `insert into public.clients (organisation_id, name) values ($1, 'Harbour Freight')
     returning id::text`,
    [owner.orgId],
  );
  clientId = rows[0]!.id;
}, 240_000);

afterAll(async () => {
  await db?.end();
});

describe("categories", () => {
  it("adds the suggested ones for the industry once, for writers only", async () => {
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(companyAdmin, "admin"), seedCostCategoriesSpec, {}),
      ),
    ).toBe("forbidden");
    expect(
      (await hr.client.rpc("seed_cost_categories", { p_organisation_id: owner.orgId })).error?.code,
    ).toBe(DENIED);
    const first = await runMutation(ctxOf(finance, "finance"), seedCostCategoriesSpec, {});
    expect(first.added).toBe(15);
    const again = await runMutation(ctxOf(ops, "ops_manager"), seedCostCategoriesSpec, {});
    expect(again.added).toBe(0);
    const { data } = await companyAdmin.client
      .from("cost_categories")
      .select("id, name, kind, sector")
      .eq("organisation_id", owner.orgId);
    expect(data?.map((c) => c.name)).toContain("Cleaning materials");
    expect(data?.find((c) => c.name === "Office rent")?.kind).toBe("overhead");
    categoryId = data!.find((c) => c.name === "Utilities")!.id;
    directId = data!.find((c) => c.name === "Cleaning materials")!.id;
  });

  it("adds, renames and archives the company's own, and never deletes one", async () => {
    const made = await runMutation(ctxOf(ops, "ops_manager"), saveCostCategorySpec, {
      name: "Generator diesel",
      kind: "overhead",
    });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), saveCostCategorySpec, {
          name: "GENERATOR diesel",
          kind: "direct",
        }),
      ),
    ).toBe("invalid");
    await runMutation(ctxOf(finance, "finance"), saveCostCategorySpec, {
      categoryId: made.id,
      archived: "yes",
    });
    const archived = await logRpc(finance, { p_category_id: made.id });
    expect(archived.error?.code).toBe("MLCS2");
    await runMutation(ctxOf(finance, "finance"), saveCostCategorySpec, {
      categoryId: made.id,
      archived: "no",
    });
    expect(await dbCode(`delete from public.cost_categories where id = $1`, [made.id])).toBe(
      "MLCS2",
    );
    expect(
      (await finance.client.from("cost_categories").update({ name: "x" }).eq("id", made.id)).error
        ?.code,
    ).toBe(DENIED);
  });
});

describe("logging and reading", () => {
  it("logs for owner, Finance and the operations manager; refuses admin, HR and line managers", async () => {
    for (const [user, role] of [
      [owner, "owner"],
      [finance, "finance"],
      [ops, "ops_manager"],
    ] as const) {
      const saved = await runMutation(ctxOf(user, role), logCostSpec, {
        categoryId,
        amount: "1,500.00",
        entryDate: "2026-10-15",
        schedule: "one_off",
        tagKind: "overhead",
        description: `Diesel logged by ${role}`,
      });
      expect(saved.id, role).toMatch(/^[0-9a-f-]{36}$/);
    }
    for (const [user, role] of [
      [companyAdmin, "admin"],
      [hr, "hr"],
      [lineManager, "line_manager"],
    ] as const) {
      expect((await logRpc(user)).error?.code, role).toBe(DENIED);
    }
  });

  it("is read by writers and admin, never by HR, a line manager or another company", async () => {
    for (const user of [owner, finance, ops, companyAdmin]) {
      const { data, error } = await user.client
        .from("cost_entries")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(error).toBeNull();
      expect((data ?? []).length).toBeGreaterThanOrEqual(3);
    }
    for (const user of [hr, lineManager, other]) {
      const { data } = await user.client
        .from("cost_entries")
        .select("id")
        .eq("organisation_id", owner.orgId);
      expect(data ?? []).toEqual([]);
    }
    expect((await logRpc(other)).error?.code).toBe(DENIED);
  });

  it("checks the schedule, the tag and rebilling", async () => {
    expect((await logRpc(finance, { p_amount_kobo: "0" })).error?.code).toBe("22023");
    expect((await logRpc(finance, { p_amount_kobo: "12.5" })).error?.code).toBe("22023");
    expect((await logRpc(finance, { p_schedule: "spread", p_spread_months: 61 })).error?.code).toBe(
      "MLCS4",
    );
    expect(
      (
        await logRpc(finance, {
          p_schedule: "recurring_monthly",
          p_end_month: "2026-09-01",
        })
      ).error?.code,
    ).toBe("MLCS4");
    expect(
      (
        await logRpc(finance, {
          p_category_id: directId,
          p_tag_kind: "client",
          p_tag_id: randomUUID(),
        })
      ).error?.code,
    ).toBe("MLCS3");
    expect((await logRpc(finance, { p_tag_kind: "client" })).error?.code).toBe("MLCS3");
    expect((await logRpc(finance, { p_rebillable: true })).error?.code).toBe("MLCS8");
    const ok = await logRpc(finance, {
      p_category_id: directId,
      p_tag_kind: "client",
      p_tag_id: clientId,
      p_rebillable: true,
    });
    expect(ok.error).toBeNull();
  });

  it("fits the category's kind to the tag (MLCSA)", async () => {
    // An overhead category only on overhead.
    const overheadOnClient = await logRpc(finance, { p_tag_kind: "client", p_tag_id: clientId });
    expect(overheadOnClient.error?.code).toBe("MLCSA");
    // A direct category never on overhead.
    const directOnOverhead = await logRpc(finance, { p_category_id: directId });
    expect(directOnOverhead.error?.code).toBe("MLCSA");
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), logCostSpec, {
          categoryId: directId,
          amount: "100",
          entryDate: "2026-10-15",
          schedule: "one_off",
          tagKind: "overhead",
          description: "Mops on overhead",
        }),
      ),
    ).toBe("invalid");
  });

  it("works out spreads and recurring costs by month, to the kobo", async () => {
    const spread = await runMutation(ctxOf(finance, "finance"), logCostSpec, {
      categoryId: directId,
      amount: "10000.01",
      entryDate: "2026-11-03",
      schedule: "spread",
      spreadMonths: "3",
      tagKind: "client",
      tagId: clientId,
      description: "Quarterly cleaning stock",
    });
    await runMutation(ctxOf(finance, "finance"), logCostSpec, {
      categoryId,
      amount: "250",
      entryDate: "2026-11-20",
      schedule: "recurring_monthly",
      endMonth: "2027-01",
      tagKind: "overhead",
      description: "Internet for head office",
    });
    const { lines } = await loadCostLines(finance.client, owner.orgId, {
      from: "2026-11-01",
      to: "2027-02-01",
    });
    const mine = lines.filter((l) => l.entryId === spread.id).map((l) => l.amountKobo);
    expect(mine).toEqual([333_334n, 333_334n, 333_333n]);
    expect(sumKobo(mine)).toBe(1_000_001n);
    const internet = lines.filter((l) => l.amountKobo === 25_000n);
    expect(internet.map((l) => l.month)).toEqual(["2026-11-01", "2026-12-01", "2027-01-01"]);
  });
});

describe("reversals", () => {
  it("nets every month to zero, once, and never reverses a reversal", async () => {
    const original = await runMutation(ctxOf(ops, "ops_manager"), logCostSpec, {
      categoryId,
      amount: "999.99",
      entryDate: "2026-12-05",
      schedule: "spread",
      spreadMonths: "7",
      tagKind: "overhead",
      description: "Logged twice by mistake",
    });
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(companyAdmin, "admin"), reverseCostSpec, {
          entryId: original.id,
          reason: "Not mine to reverse",
        }),
      ),
    ).toBe("forbidden");
    const reversal = await runMutation(ctxOf(finance, "finance"), reverseCostSpec, {
      entryId: original.id,
      reason: "Logged twice",
    });
    const again = await finance.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: original.id,
      p_reason: "Logged twice",
    });
    expect(again.error?.code).toBe("MLCS5");
    const ofReversal = await finance.client.rpc("reverse_cost_entry", {
      p_organisation_id: owner.orgId,
      p_entry_id: reversal.id,
      p_reason: "Undo the reversal",
    });
    expect(ofReversal.error?.code).toBe("MLCS6");

    const { rows } = await db.query<{ amount: string; reason: string; schedule: string }>(
      `select amount_kobo::text as amount, reason, schedule from public.cost_entries where id = $1`,
      [reversal.id],
    );
    expect(rows[0]).toEqual({ amount: "-99999", reason: "Logged twice", schedule: "spread" });
    const { lines } = await loadCostLines(owner.client, owner.orgId, {
      from: "2026-12-01",
      to: "2027-11-01",
    });
    const pair = lines.filter((l) => l.originalId === original.id);
    expect(pair.length).toBe(14);
    for (const t of totalsBy(pair, (l) => l.month)) expect(t.amountKobo, t.key).toBe(0n);
  });

  it("keeps entries and files as written, even for the table owner", async () => {
    const { rows } = await db.query<{ id: string }>(
      `select id::text from public.cost_entries where organisation_id = $1 limit 1`,
      [owner.orgId],
    );
    const id = rows[0]!.id;
    expect(await dbCode(`update public.cost_entries set amount_kobo = 1 where id = $1`, [id])).toBe(
      "MLCS1",
    );
    expect(await dbCode(`delete from public.cost_entries where id = $1`, [id])).toBe("MLCS1");
    expect(
      (await finance.client.from("cost_entries").update({ description: "x" }).eq("id", id)).error
        ?.code,
    ).toBe(DENIED);
    expect((await finance.client.from("cost_entries").delete().eq("id", id)).error?.code).toBe(
      DENIED,
    );
  });
});

describe("evidence", () => {
  /** Starts the upload as the person (recorded, capped), then puts the bytes at its path. */
  async function upload(user: TestUser, role: Role, bytes: Buffer, fileName = "receipt.pdf") {
    const started = await runMutation(ctxOf(user, role), startCostEvidenceSpec, {
      fileName,
      size: bytes.length,
    });
    const up = await admin.storage
      .from(COST_EVIDENCE_BUCKET)
      .upload(started.path, bytes, { contentType: started.contentType });
    expect(up.error).toBeNull();
    return started.fileId;
  }

  it("records a checked file with its entry and opens it for a reader", async () => {
    const fileId = await upload(finance, "finance", PDF);
    const saved = await runMutation(ctxOf(finance, "finance"), logCostSpec, {
      categoryId,
      amount: "40000",
      entryDate: "2026-10-02",
      schedule: "one_off",
      tagKind: "overhead",
      description: "Insurance premium",
      fileId,
      fileExt: "pdf",
      fileName: "premium.pdf",
    });
    const { rows } = await db.query<{ file: string; by: string }>(
      `select e.evidence_file_id::text as file, f.uploaded_by::text as by
       from public.cost_entries e join public.cost_evidence_files f on f.id = e.evidence_file_id
       where e.id = $1`,
      [saved.id],
    );
    expect(rows[0]).toEqual({ file: fileId, by: finance.id });
    // The secret-key path names the person in the audit rows (review L2).
    const audit = await db.query<{ entity: string; actor: string | null }>(
      `select entity, actor_id::text as actor from public.audit_log
       where entity_id in ($1, $2) and action like '%.insert' order by entity`,
      [saved.id, fileId],
    );
    expect(audit.rows).toEqual([
      { entity: "cost_entries", actor: finance.id },
      { entity: "cost_evidence_files", actor: finance.id },
      { entity: "cost_evidence_uploads", actor: finance.id },
    ]);
    const link = await runMutation(ctxOf(companyAdmin, "admin"), costEvidenceLinkSpec, {
      entryId: saved.id,
    });
    expect(link.path).toBe(`${owner.orgId}/${fileId}.pdf`);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(hr, "hr"), costEvidenceLinkSpec, { entryId: saved.id }),
      ),
    ).toBe("forbidden");
    // Signed in, nobody records a file; the secret key only.
    const direct = await finance.client.rpc("record_cost_entry_with_evidence", {
      p_actor: finance.id,
      p_organisation_id: owner.orgId,
      p_category_id: categoryId,
      p_amount_kobo: "100",
      p_entry_date: "2026-10-02",
      p_schedule: "one_off",
      p_tag_kind: "overhead",
      p_description: "Direct call",
      p_file_id: randomUUID(),
      p_file_ext: "pdf",
      p_file_name: "x.pdf",
      p_size_bytes: 10,
      p_sha256: "c".repeat(64),
    });
    expect(direct.error?.code).toBe(DENIED);
  });

  it("never lets a colleague claim or delete someone else's upload (review L1)", async () => {
    const fileId = await upload(finance, "finance", PDF);
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(ops, "ops_manager"), logCostSpec, {
          categoryId,
          amount: "100",
          entryDate: "2026-10-02",
          schedule: "one_off",
          tagKind: "overhead",
          description: "Claimed receipt",
          fileId,
          fileExt: "pdf",
          fileName: "claimed.pdf",
        }),
      ),
    ).toBe("invalid");
    const left = await admin.storage
      .from(COST_EVIDENCE_BUCKET)
      .list(owner.orgId, { search: fileId });
    expect(left.data?.length).toBe(1);
    // A person reads only the uploads they started.
    const theirs = await ops.client.from("cost_evidence_uploads").select("id").eq("id", fileId);
    expect(theirs.data ?? []).toEqual([]);
    const mine = await finance.client.from("cost_evidence_uploads").select("id").eq("id", fileId);
    expect(mine.data?.length).toBe(1);
  });

  it("caps started uploads at 20 a person a day (MLCS9) and keeps them as written", async () => {
    const busy = await createTestUser("costs-busy");
    await addMember(busy, "finance");
    for (let i = 0; i < 20; i += 1) {
      const { error } = await busy.client.rpc("start_cost_evidence_upload", {
        p_organisation_id: owner.orgId,
        p_file_ext: "pdf",
      });
      expect(error).toBeNull();
    }
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(busy, "finance"), startCostEvidenceSpec, {
          fileName: "one-more.pdf",
          size: 100,
        }),
      ),
    ).toBe("invalid");
    expect(
      (
        await busy.client.rpc("start_cost_evidence_upload", {
          p_organisation_id: owner.orgId,
          p_file_ext: "pdf",
        })
      ).error?.code,
    ).toBe("MLCS9");
    expect(
      (
        await hr.client.rpc("start_cost_evidence_upload", {
          p_organisation_id: owner.orgId,
          p_file_ext: "pdf",
        })
      ).error?.code,
    ).toBe(DENIED);
    expect(
      await dbCode(`delete from public.cost_evidence_uploads where uploaded_by = $1`, [busy.id]),
    ).toBe("MLCS1");
  });

  it("refuses a file that isn't what its name says, and deletes it", async () => {
    const fileId = await upload(finance, "finance", Buffer.from("not a pdf at all, just text"));
    expect(
      await refusedCode(() =>
        runMutation(ctxOf(finance, "finance"), logCostSpec, {
          categoryId,
          amount: "100",
          entryDate: "2026-10-02",
          schedule: "one_off",
          tagKind: "overhead",
          description: "Fake receipt",
          fileId,
          fileExt: "pdf",
          fileName: "fake.pdf",
        }),
      ),
    ).toBe("invalid");
    const left = await admin.storage
      .from(COST_EVIDENCE_BUCKET)
      .list(owner.orgId, { search: fileId });
    expect(left.data ?? []).toEqual([]);
  });
});

describe("areas (CR.4)", () => {
  it("refuses a custom role that hides Costs, and shows it nothing", async () => {
    const areas = [
      "roster",
      "attendance",
      "timesheets",
      "people",
      "team",
      "leave",
      "payroll",
      "clients",
      "projects",
      "unbilled",
      "invoices",
      "collections",
      "revenue",
      "settings",
    ];
    const made = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "Books without costs",
      p_packs: ["finance"],
      p_areas: areas,
    });
    expect(made.error).toBeNull();
    const user = await createTestUser("costs-custom");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: made.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    expect((await logRpc(user)).error?.code).toBe("MLAR1");
    const { data } = await user.client
      .from("cost_entries")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(data ?? []).toEqual([]);
    const cats = await user.client
      .from("cost_categories")
      .select("id")
      .eq("organisation_id", owner.orgId);
    expect(cats.data ?? []).toEqual([]);
  });
});
