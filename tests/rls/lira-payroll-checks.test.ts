/**
 * Slice L2.4: Lira's payroll checks against the real database (docs/LIRA.md decision 16).
 *
 * - public.lira_run_sign_in_counts gives owner, hr and finance two counts for one regular run of
 *   their company: the workers it pays more than ₦0 and how many have no worker-app sign-in on
 *   record. It counts a login never used as never signed in, and stops counting a worker once
 *   they sign in. Finance can't read worker_credentials, so this is how finance gets the count.
 * - admin, ops_manager and line_manager are refused (42501), as is anyone outside the company;
 *   another company's run, or no run, is refused (22023). The anonymous key can't call it.
 * - public.lira_run_never_signed_in (slice L2.R follow-up) gives the same roles the exact count and
 *   the first names (first name, last name and staff ID only) of those workers, refused alike.
 * - The shared-account check reads workers.bank_account_enc with the member's own client:
 *   owner, hr and finance read the ciphertext under RLS (the server decrypts it in memory,
 *   src/server/payroll/checks.ts), and a line manager reads no worker rows at all.
 */
import { randomBytes, randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { seedPayrollRun, type SeededRun } from "./helpers/payroll";
import {
  adminClient,
  anonClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TenantUser,
  type TestUser,
  insertMembership,
} from "./helpers/supabase";

type Role = "hr" | "finance" | "admin" | "ops_manager" | "line_manager";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let outsider: TenantUser;
let outsiderRun: SeededRun;
let run: SeededRun;
const staff = {} as Record<Role, TestUser>;
let banked: string;

async function addMember(user: TestUser, role: Role, orgId: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
  });
  expect(error).toBeNull();
}

const counts = (client: Client, orgId: string, runId: string) =>
  client.rpc("lira_run_sign_in_counts", { p_organisation_id: orgId, p_run_id: runId });

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("lira-pc-owner", "Lira Payroll Checks Org");
  outsider = await createTenantUser("lira-pc-outsider", "Lira Payroll Checks Other Org");
  for (const role of ["hr", "finance", "admin", "ops_manager", "line_manager"] as const) {
    staff[role] = await createTestUser(`lira-pc-${role}`);
    await addMember(staff[role], role, owner.orgId);
  }
  run = await seedPayrollRun(admin, owner);
  outsiderRun = await seedPayrollRun(admin, outsider);

  banked = randomUUID();
  const { error } = await admin.from("workers").insert({
    id: banked,
    organisation_id: owner.orgId,
    staff_id: `LPC-${banked.slice(0, 6)}`,
    first_name: "Ada",
    last_name: "Obi",
    employment_type: "permanent",
    start_date: "2025-01-06",
    bank_name: "Access Bank",
    account_name: "Ada Obi",
    bank_account_enc: `\\x${randomBytes(48).toString("hex")}`,
    bank_account_last4: "1234",
  });
  expect(error).toBeNull();
});

afterAll(async () => {
  await db?.end();
});

describe("lira_run_sign_in_counts", () => {
  it("counts the run's paid workers with no sign-in, for owner, hr and finance", async () => {
    for (const client of [owner.client, staff.hr.client, staff.finance.client]) {
      const { data, error } = await counts(client, owner.orgId, run.runId);
      expect(error).toBeNull();
      expect(data).toEqual({ workers: 1, never_signed_in: 1 });
    }
  });

  it("counts a login never used as never signed in, and a used one as signed in", async () => {
    const login = await createTestUser("lira-pc-worker-login");
    await db.query(
      `insert into public.worker_credentials
         (organisation_id, worker_id, auth_user_id, privacy_notice_accepted_at)
       values ($1, $2, $3, now())`,
      [owner.orgId, run.workerId, login.id],
    );
    const before = await counts(staff.finance.client, owner.orgId, run.runId);
    expect(before.data).toEqual({ workers: 1, never_signed_in: 1 });

    await db.query(
      "update public.worker_credentials set last_sign_in_at = now() where worker_id = $1",
      [run.workerId],
    );
    const after = await counts(staff.finance.client, owner.orgId, run.runId);
    expect(after.data).toEqual({ workers: 1, never_signed_in: 0 });
  });

  it("refuses admin, ops manager and line manager", async () => {
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      const { data, error } = await counts(staff[role].client, owner.orgId, run.runId);
      expect(data, role).toBeNull();
      expect(error?.code, role).toBe("42501");
    }
  });

  it("refuses another company's members and runs", async () => {
    const foreign = await counts(outsider.client, owner.orgId, run.runId);
    expect(foreign.error?.code).toBe("42501");
    const wrongRun = await counts(owner.client, owner.orgId, outsiderRun.runId);
    expect(wrongRun.error?.code).toBe("22023");
    const noRun = await counts(owner.client, owner.orgId, randomUUID());
    expect(noRun.error?.code).toBe("22023");
  });

  it("can't be called with the anonymous key", async () => {
    const { data, error } = await counts(anonClient(), owner.orgId, run.runId);
    expect(data).toBeNull();
    expect(error).not.toBeNull();
  });
});

describe("lira_run_never_signed_in (L2.R follow-up)", () => {
  const names = (client: Client, orgId: string, runId: string, limit?: number) =>
    client.rpc("lira_run_never_signed_in", {
      p_organisation_id: orgId,
      p_run_id: runId,
      ...(limit === undefined ? {} : { p_limit: limit }),
    });

  it("names the paid workers with no sign-in, name and staff ID only, with the exact count", async () => {
    // The tests above left the run's worker signed in: nobody to name.
    const signedIn = await names(staff.finance.client, owner.orgId, run.runId);
    expect(signedIn.error).toBeNull();
    expect(signedIn.data).toEqual({ never_signed_in: 0, people: [] });

    await db.query(
      "update public.worker_credentials set last_sign_in_at = null where worker_id = $1",
      [run.workerId],
    );
    for (const client of [owner.client, staff.hr.client, staff.finance.client]) {
      const { data, error } = await names(client, owner.orgId, run.runId);
      expect(error).toBeNull();
      const out = data as { never_signed_in: number; people: Record<string, unknown>[] };
      expect(out.never_signed_in).toBe(1);
      expect(out.people).toHaveLength(1);
      expect(Object.keys(out.people[0]!).sort()).toEqual(["first_name", "last_name", "staff_id"]);
      expect(out.people[0]).toMatchObject({ first_name: "Musa", last_name: "Ibrahim" });
    }
  });

  it("keeps the count exact whatever the limit, and clamps the limit", async () => {
    for (const limit of [0, 1, 500]) {
      const { data, error } = await names(owner.client, owner.orgId, run.runId, limit);
      expect(error, String(limit)).toBeNull();
      expect((data as { never_signed_in: number }).never_signed_in).toBe(1);
      expect((data as { people: unknown[] }).people).toHaveLength(1);
    }
  });

  it("refuses admin, ops manager, line manager, other companies and the anonymous key", async () => {
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      const { data, error } = await names(staff[role].client, owner.orgId, run.runId);
      expect(data, role).toBeNull();
      expect(error?.code, role).toBe("42501");
    }
    expect((await names(outsider.client, owner.orgId, run.runId)).error?.code).toBe("42501");
    expect((await names(owner.client, owner.orgId, outsiderRun.runId)).error?.code).toBe("22023");
    expect((await names(owner.client, owner.orgId, randomUUID())).error?.code).toBe("22023");
    const anon = await names(anonClient(), owner.orgId, run.runId);
    expect(anon.data).toBeNull();
    expect(anon.error).not.toBeNull();
  });
});

describe("the shared-account check's read", () => {
  const encOf = (client: Client) =>
    client.from("workers").select("bank_account_enc").eq("id", banked).maybeSingle();

  it("lets owner, hr and finance read the ciphertext the server compares", async () => {
    for (const client of [owner.client, staff.hr.client, staff.finance.client]) {
      const { data, error } = await encOf(client);
      expect(error).toBeNull();
      expect(data?.bank_account_enc).toMatch(/^\\x[0-9a-f]+$/);
    }
  });

  it("gives a line manager and another company nothing", async () => {
    for (const client of [staff.line_manager.client, outsider.client]) {
      const { data, error } = await encOf(client);
      expect(error).toBeNull();
      expect(data).toBeNull();
    }
  });
});
