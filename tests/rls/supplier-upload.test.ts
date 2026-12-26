/**
 * Slice 6.3c against the real database: the confirmed upload goes through the typed entry's own
 * functions, all or nothing; an account is only a request for a second person; column titles are
 * remembered; nobody outside the bill roles can call it.
 */
import { randomUUID } from "node:crypto";

import { beforeAll, describe, expect, it } from "vitest";

import {
  adminClient,
  createTenantUser,
  createTestUser,
  insertMembership,
  type TenantUser,
  type TestUser,
} from "./helpers/supabase";

let owner: TenantUser;
let ops: TestUser;
let adminUser: TestUser;
const enc = `\\x01${"ab".repeat(38)}`;

const newRow = (line: number, over: Record<string, unknown> = {}) => ({
  row: line,
  billId: randomUUID(),
  invoiceNumber: `UP-${line}`,
  invoiceDate: "2026-12-01",
  dueDate: "2026-12-31",
  amountKobo: "100000",
  vatKobo: "7500",
  category: "rent",
  ...over,
});

const supplier = (id: string) => ({
  supplierId: id,
  newSupplier: { name: "Upload Test Ltd", kind: "company", resident: true, state: null, tin: null },
});

const upload = (who: TestUser | TenantUser, rows: unknown[], columns = {}) =>
  who.client.rpc("add_supplier_upload", {
    p_organisation_id: owner.orgId,
    p_columns: columns,
    p_rows: rows as never,
  });

const count = async (table: "supplier_bills" | "contractors" | "contractor_bank_changes") => {
  const { count: n } = await owner.client
    .from(table)
    .select("id", { count: "exact", head: true })
    .eq("organisation_id", owner.orgId);
  return n;
};

beforeAll(async () => {
  const admin = adminClient();
  owner = await createTenantUser("su-owner", "Upload Ltd");
  ops = await createTestUser("su-ops");
  adminUser = await createTestUser("su-admin");
  for (const [who, role] of [
    [ops, "ops_manager"],
    [adminUser, "admin"],
  ] as const) {
    await insertMembership(admin, { organisation_id: owner.orgId, user_id: who.id, role });
  }
  const on = await owner.client.rpc("set_buying", {
    p_organisation_id: owner.orgId,
    p_enabled: true,
  });
  expect(on.error).toBeNull();
}, 120_000);

describe("supplier upload", () => {
  it("saves nothing if one row is refused, and names the row", async () => {
    const id = randomUUID();
    const { error } = await upload(owner, [
      newRow(2, supplier(id)),
      newRow(3, { supplierId: id, dueDate: "2020-01-01" }),
    ]);
    expect(error?.code).toBe("MLBI2");
    expect(error?.message).toContain("Row 3:");
    expect(await count("contractors")).toBe(0);
    expect(await count("supplier_bills")).toBe(0);
  });

  it("adds one supplier for many rows, the account only as a request, once", async () => {
    const id = randomUUID();
    const rows = [
      newRow(2, {
        ...supplier(id),
        account: {
          changeId: randomUUID(),
          bankCode: "058",
          bankName: "Guaranty Trust Bank",
          accountName: "Upload Test Ltd",
          numberEnc: enc,
          last4: "6789",
        },
      }),
      newRow(3, supplier(id)),
    ];
    const saved = await upload(owner, rows, { supplier: "Vendor", junk: "x", tin: "0123456789" });
    expect(saved.error).toBeNull();
    expect(saved.data).toEqual({ bills: 2, suppliers: 1, accounts: 1 });
    const changes = await owner.client
      .from("contractor_bank_changes")
      .select("status")
      .eq("contractor_id", id);
    expect(changes.data).toEqual([{ status: "pending" }]);
    const columns = await ops.client.rpc("supplier_upload_columns", {
      p_organisation_id: owner.orgId,
    });
    expect(columns.data).toEqual({ supplier: "Vendor" });
    // A second press.
    expect((await upload(owner, rows)).error).not.toBeNull();
    expect(await count("supplier_bills")).toBe(2);
  });

  it("gives an operations manager no way to put an account forward, and others nothing", async () => {
    const id = randomUUID();
    const bare = await upload(ops, [newRow(2, supplier(id))]);
    expect(bare.error).toBeNull();
    const withAccount = await upload(ops, [
      newRow(3, {
        supplierId: id,
        account: {
          changeId: randomUUID(),
          bankCode: "058",
          bankName: "Guaranty Trust Bank",
          accountName: "Upload Test Ltd",
          numberEnc: enc,
          last4: "6789",
        },
      }),
    ]);
    expect(withAccount.error?.code).toBe("42501");
    expect((await upload(adminUser, [newRow(4, { supplierId: id })])).error?.code).toBe("42501");
  });

  it("takes 500 rows in one call, within the request's time", async () => {
    const id = randomUUID();
    const rows = Array.from({ length: 500 }, (_, i) => newRow(i + 2, supplier(id)));
    const saved = await upload(owner, rows);
    expect(saved.error).toBeNull();
    expect(saved.data).toMatchObject({ bills: 500, suppliers: 1 });
    expect((await upload(owner, [...rows, rows[0]!])).error?.code).toBe("MLBI2");
  }, 60_000);
});
