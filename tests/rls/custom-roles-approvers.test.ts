/**
 * Slice CR.3, review fixes (security M1, L3, L4; money L1, L4): payroll approvers and custom roles
 * against the real database.
 *
 * - No change leaves a payroll run that someone could take forward with nobody but its preparers:
 *   a run in review needs an approver, an approved run someone who can release it (never a toucher
 *   or the maker of its bank file). A custom role's edit, a member's role change and a removal are
 *   each checked under one per-company lock (MLCU5); a reversal waiting for approval counts too.
 * - A custom role with confirmed Finance approves, makes the bank file, releases and marks paid; an
 *   HR and Finance holder who prepared the run is refused on approve and release.
 * - A super admin who moves someone into a Finance custom role leaves them unconfirmed (MLCR6),
 *   and an owner's later pack edit never confirms them (review L3).
 * - The join page's lookup names the custom role (review L4).
 */
import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { lagosToday } from "@/lib/dates";
import type { Database } from "@/types/db";

import {
  approveRun,
  download,
  giveBankDetails,
  makeBatch,
  payAll,
  release,
  seedSubmittedRun,
  type PlanRow,
} from "./helpers/payout";
import {
  adminClient,
  createTenantUser,
  createTestUser,
  pgClient,
  type Client,
  type TestUser,
} from "./helpers/supabase";

type Role = Database["public"]["Enums"]["membership_role"];

let admin: Client;
let db: pg.Client;

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
});

afterAll(async () => {
  await db?.end();
});

async function made(by: TestUser, orgId: string, name: string, packs: Role[]): Promise<string> {
  const { data, error } = await by.client.rpc("create_custom_role", {
    p_organisation_id: orgId,
    p_name: name,
    p_packs: packs,
  });
  expect(error).toBeNull();
  return data!;
}

function update(by: TestUser, orgId: string, id: string, name: string, packs: Role[]) {
  return by.client.rpc("update_custom_role", {
    p_organisation_id: orgId,
    p_custom_role_id: id,
    p_name: name,
    p_packs: packs,
  });
}

function invite(by: TestUser, orgId: string, email: string, role: Role, customRoleId?: string) {
  return by.client.rpc("create_membership_invite", {
    p_organisation_id: orgId,
    p_email: email,
    p_role: role,
    ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
  });
}

async function joinAs(
  by: TestUser,
  user: TestUser,
  orgId: string,
  role: Role,
  customRoleId?: string,
): Promise<void> {
  const { data: token, error } = await invite(by, orgId, user.email, role, customRoleId);
  expect(error).toBeNull();
  const accepted = await user.client.rpc("accept_membership_invite", { p_token: token! });
  expect(accepted.error).toBeNull();
}

async function membershipId(orgId: string, userId: string): Promise<string> {
  const { data, error } = await admin
    .from("memberships")
    .select("id")
    .eq("organisation_id", orgId)
    .eq("user_id", userId)
    .single();
  if (error) throw new Error(error.message);
  return data.id;
}

async function confirmed(orgId: string, userId: string): Promise<boolean> {
  const { rows } = await db.query<{ confirmed: boolean }>(
    `select payroll_approver_confirmed_at is not null as confirmed
     from public.memberships where organisation_id = $1 and user_id = $2`,
    [orgId, userId],
  );
  return rows[0]!.confirmed;
}

async function changeRole(
  by: TestUser,
  orgId: string,
  userId: string,
  role: Role,
  customRoleId?: string,
) {
  return by.client.rpc("change_member_role", {
    p_organisation_id: orgId,
    p_membership_id: await membershipId(orgId, userId),
    p_role: role,
    ...(customRoleId ? { p_custom_role_id: customRoleId } : {}),
  });
}

async function remove(by: TestUser, orgId: string, userId: string) {
  return by.client.rpc("remove_member", {
    p_organisation_id: orgId,
    p_membership_id: await membershipId(orgId, userId),
  });
}

async function runStatus(runId: string): Promise<string> {
  const { data } = await admin.from("payroll_runs").select("status").eq("id", runId).single();
  return data!.status;
}

/** The server's input check naming `who`, then their approval; returns the first refusal. */
async function tryApprove(orgId: string, runId: string, who: TestUser) {
  const clock = await admin.rpc("payroll_clock");
  const check = await admin.rpc("record_payroll_approval_check", {
    p_organisation_id: orgId,
    p_run_id: runId,
    p_actor: who.id,
    p_inputs_sha256: "a".repeat(64),
    p_read_started_at: clock.data!,
  });
  if (check.error) return check.error;
  const approved = await who.client.rpc("approve_payroll_run", {
    p_organisation_id: orgId,
    p_run_id: runId,
  });
  return approved.error;
}

describe("a change that leaves a run in review with nobody to approve it (MLCU5)", () => {
  it("is refused for a role change and a removal, and goes through with another approver", async () => {
    const o = await createTenantUser("cr3a-change", "Approver Change Ltd");
    const fin = await createTestUser("cr3a-change-fin");
    await joinAs(o, fin, o.orgId, "finance");
    // The owner prepared and submitted it: the Finance member is its only approver.
    const run = await seedSubmittedRun(admin, o);
    expect((await changeRole(o, o.orgId, fin.id, "hr")).error?.code).toBe("MLCU5");
    expect((await remove(o, o.orgId, fin.id)).error?.code).toBe("MLCU5");
    const { rows } = await db.query(
      `select role::text from public.memberships where organisation_id = $1 and user_id = $2`,
      [o.orgId, fin.id],
    );
    expect(rows).toEqual([{ role: "finance" }]);

    // Moving them into a custom role that keeps Finance is fine.
    const keep = await made(o, o.orgId, "Pay sign-off", ["finance", "line_manager"]);
    expect((await changeRole(o, o.orgId, fin.id, "custom", keep)).error).toBeNull();

    const other = await createTestUser("cr3a-change-other");
    await joinAs(o, other, o.orgId, "finance");
    expect((await changeRole(o, o.orgId, fin.id, "hr")).error).toBeNull();
    expect((await remove(o, o.orgId, fin.id)).error).toBeNull();
    await approveRun(admin, o.orgId, run.runId, other);
  });

  it("counts a reversal waiting for approval", async () => {
    // A company where the owner asked for the reversal: the custom role is its only approver.
    const o2 = await createTenantUser("cr3a-rev2", "Approver Reversal Ltd");
    const role2 = await made(o2, o2.orgId, "Pay approver", ["finance"]);
    const c = await createTestUser("cr3a-rev2-c");
    const d = await createTestUser("cr3a-rev2-d");
    await joinAs(o2, c, o2.orgId, "custom", role2);
    await joinAs(o2, d, o2.orgId, "finance");
    const run2 = await seedSubmittedRun(admin, o2);
    await approveRun(admin, o2.orgId, run2.runId, d);
    const asked = await o2.client.rpc("reverse_payroll_run", {
      p_organisation_id: o2.orgId,
      p_run_id: run2.runId,
      p_reason: "Wrong overtime",
    });
    expect(asked.error).toBeNull();
    const { data: reversal } = await admin
      .from("payroll_runs")
      .select("id, status")
      .eq("organisation_id", o2.orgId)
      .eq("reverses_run_id", run2.runId)
      .single();
    expect(reversal!.status).toBe("review");
    // The owner asked for the reversal, so it needs C or D. D goes first (C still approves),
    // then taking Finance from C's role is refused.
    expect((await changeRole(o2, o2.orgId, d.id, "hr")).error).toBeNull();
    expect((await update(o2, o2.orgId, role2, "Pay approver", ["hr"])).error?.code).toBe("MLCU5");
  });
});

async function ownerChange(
  by: TestUser,
  orgId: string,
  kind: "add" | "remove" | "demote",
  userId: string,
) {
  const { data, error } = await by.client.rpc("request_owner_change", {
    p_organisation_id: orgId,
    p_kind: kind,
    p_membership_id: await membershipId(orgId, userId),
    ...(kind === "demote" ? { p_new_role: "hr" as const } : {}),
  });
  return { row: data?.[0], error };
}

async function decideOwnerChange(by: TestUser, orgId: string, changeId: string) {
  return by.client.rpc("decide_owner_change", {
    p_organisation_id: orgId,
    p_change_id: changeId,
    p_decision: "approve",
  });
}

describe("an owner change that leaves a run with nobody to approve it (re-review M1)", () => {
  for (const kind of ["remove", "demote"] as const) {
    it(`is refused when it would ${kind} the run's only remaining approver`, async () => {
      const o = await createTenantUser(`cr3a-own-${kind}`, `Owner ${kind} Ltd`);
      const second = await createTestUser(`cr3a-own-${kind}-b`);
      await joinAs(o, second, o.orgId, "hr");
      // With one owner, adding an owner happens at once.
      const added = await ownerChange(o, o.orgId, "add", second.id);
      expect(added.error).toBeNull();
      expect(added.row?.change_status).toBe("approved");

      // The founder prepared and submitted it: the second owner is its only approver.
      const run = await seedSubmittedRun(admin, o);
      const asked = await ownerChange(o, o.orgId, kind, second.id);
      expect(asked.error).toBeNull();
      expect(asked.row?.change_status).toBe("pending");
      const refused = await decideOwnerChange(second, o.orgId, asked.row!.change_id);
      expect(refused.error?.code).toBe("MLCU5");
      const { rows } = await db.query(
        `select role::text from public.memberships where organisation_id = $1 and user_id = $2`,
        [o.orgId, second.id],
      );
      expect(rows).toEqual([{ role: "owner" }]);

      // With another approver it goes through, and the run still has someone to approve it.
      const fin = await createTestUser(`cr3a-own-${kind}-fin`);
      await joinAs(o, fin, o.orgId, "finance");
      expect((await decideOwnerChange(second, o.orgId, asked.row!.change_id)).error).toBeNull();
      await approveRun(admin, o.orgId, run.runId, fin);
    });
  }
});

describe("role names after NFKC and whitespace (re-review L4)", () => {
  it("are kept plain and refuse built-in names written in other forms", async () => {
    const clean = async (name: string) => {
      try {
        const { rows } = await db.query<{ n: string }>(
          "select private.custom_role_clean_name($1) as n",
          [name],
        );
        return { name: rows[0]!.n, code: null };
      } catch (error) {
        return { name: null, code: (error as { code?: string }).code ?? null };
      }
    };
    expect(await clean("  Night\u00A0\u2003 lead\u3000")).toEqual({
      name: "Night lead",
      code: null,
    });
    expect(await clean("\uFF26\uFF49\uFF4E\uFF41\uFF4E\uFF43\uFF45")).toEqual({
      name: null,
      code: "MLCU7",
    });
    expect((await clean("Line\u2003manager")).code).toBe("MLCU7");
    expect((await clean("Super\u00A0admin")).code).toBe("MLCU7");
    // A cross-script look-alike (Cyrillic O) is accepted, as decided.
    expect((await clean("\u041Ewner")).code).toBeNull();
  });
});

describe("an approved run with nobody left to release it (MLCU5)", () => {
  it("refuses a custom role edit, a role change and a removal that take its last releaser", async () => {
    const o = await createTenantUser("cr3a-rel", "Approver Release Ltd");
    const role = await made(o, o.orgId, "Pay releaser", ["finance"]);
    const approver = await createTestUser("cr3a-rel-approver");
    const releaser = await createTestUser("cr3a-rel-releaser");
    await joinAs(o, approver, o.orgId, "finance");
    await joinAs(o, releaser, o.orgId, "custom", role);
    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, approver);
    expect(await runStatus(run.runId)).toBe("approved");

    // The owner prepared it. The approver may release it too; once they move to HR (the custom
    // role still releases), only the custom role can.
    expect((await changeRole(o, o.orgId, approver.id, "hr")).error).toBeNull();
    expect((await update(o, o.orgId, role, "Pay releaser", ["hr"])).error?.code).toBe("MLCU5");
    expect((await changeRole(o, o.orgId, releaser.id, "hr")).error?.code).toBe("MLCU5");
    expect((await remove(o, o.orgId, releaser.id)).error?.code).toBe("MLCU5");

    // It releases, and then the change is fine.
    const made1 = await makeBatch(admin, o.client, o.orgId, run.runId);
    expect(made1.error).toBeNull();
    expect((await download(o.client, o.orgId, made1.batchId)).error).toBeNull();
    expect((await release(releaser.client, o.orgId, run.runId, made1.batchId)).error).toBeNull();
    expect((await update(o, o.orgId, role, "Pay releaser", ["hr"])).error).toBeNull();
  });

  it("doesn't count the maker of the bank file as a releaser", async () => {
    const o = await createTenantUser("cr3a-maker", "Approver Maker Ltd");
    const approver = await createTestUser("cr3a-maker-approver");
    const maker = await createTestUser("cr3a-maker-maker");
    const spare = await createTestUser("cr3a-maker-spare");
    await joinAs(o, approver, o.orgId, "finance");
    await joinAs(o, maker, o.orgId, "finance");
    await joinAs(o, spare, o.orgId, "finance");
    const run = await seedSubmittedRun(admin, o);
    await approveRun(admin, o.orgId, run.runId, approver);
    const file = await makeBatch(admin, maker.client, o.orgId, run.runId);
    expect(file.error).toBeNull();
    // The approver moves to HR (the spare still releases). The maker can't release, so the
    // spare is the only releaser left.
    expect((await changeRole(o, o.orgId, approver.id, "hr")).error).toBeNull();
    expect((await changeRole(o, o.orgId, spare.id, "hr")).error?.code).toBe("MLCU5");
  });
});

describe("custom roles with Finance (money L4)", () => {
  it("approve, make the bank file, release and mark paid when confirmed", async () => {
    const o = await createTenantUser("cr3a-pay", "Custom Pay Ltd");
    const role = await made(o, o.orgId, "Pay team", ["finance", "line_manager"]);
    const a = await createTestUser("cr3a-pay-a");
    const b = await createTestUser("cr3a-pay-b");
    await joinAs(o, a, o.orgId, "custom", role);
    await joinAs(o, b, o.orgId, "custom", role);
    expect(await confirmed(o.orgId, a.id)).toBe(true);
    const run = await seedSubmittedRun(admin, o, {
      count: 2,
      names: ["Musa Ibrahim", "Ada Obi"],
      anomalies: (ids) => [
        { worker_id: ids[1], code: "bank_missing", severity: "warning", detail: {} },
      ],
    });
    const [, ada] = run.workers as [(typeof run.workers)[number], (typeof run.workers)[number]];
    await giveBankDetails(admin, o.orgId, ada.workerId, {
      bank_name: null,
      account_name: null,
      bank_account_enc: null,
      bank_account_last4: null,
      bank_code: null,
    });
    await approveRun(admin, o.orgId, run.runId, a);
    const file = await makeBatch(admin, a.client, o.orgId, run.runId, {
      items: (plan: PlanRow[]) => {
        const paid = plan.filter((r) => r.payslip_id !== ada.payslipId);
        return [
          ...payAll(paid),
          {
            payslip_id: ada.payslipId,
            position: paid.length + 1,
            status: "left_out",
            left_out_reason: "no_bank_details",
            amount_kobo: "0",
          },
        ];
      },
    });
    expect(file.error).toBeNull();
    expect((await download(a.client, o.orgId, file.batchId)).error).toBeNull();
    // A made the file, so B confirms it went to the bank.
    expect((await release(b.client, o.orgId, run.runId, file.batchId)).error).toBeNull();
    expect(await runStatus(run.runId)).toBe("released");
    const { data: items } = await admin
      .from("payout_items")
      .select("id, payslip_id")
      .eq("batch_id", file.batchId);
    const adaItem = items!.find((i) => i.payslip_id === ada.payslipId)!;
    const marked = await b.client.rpc("mark_paid_outside_file", {
      p_organisation_id: o.orgId,
      p_item_id: adaItem.id,
      p_reason: "Paid by cheque",
      p_paid_on: lagosToday(),
    });
    expect(marked.error).toBeNull();
  });

  it("refuse an HR and Finance holder who prepared the run, on approve and on release", async () => {
    const o = await createTenantUser("cr3a-prep", "Custom Preparer Ltd");
    const role = await made(o, o.orgId, "People and pay", ["hr", "finance"]);
    const p = await createTestUser("cr3a-prep-p");
    await joinAs(o, p, o.orgId, "custom", role);
    // P prepares and submits it.
    const run = await seedSubmittedRun(admin, { ...p, orgId: o.orgId });
    const refused = await tryApprove(o.orgId, run.runId, p);
    expect(refused?.code).toBe("MLPRE");
    expect(await runStatus(run.runId)).toBe("review");

    await approveRun(admin, o.orgId, run.runId, o);
    const file = await makeBatch(admin, o.client, o.orgId, run.runId);
    expect(file.error).toBeNull();
    expect((await download(o.client, o.orgId, file.batchId)).error).toBeNull();
    expect((await release(p.client, o.orgId, run.runId, file.batchId)).error?.code).toBe("MLBF8");
    expect(await runStatus(run.runId)).toBe("approved");
  });

  it("leave someone a super admin moved into a Finance role unconfirmed (MLCR6), even after an owner's edit", async () => {
    const o = await createTenantUser("cr3a-sa", "Custom Super Admin Ltd");
    const sa = await createTestUser("cr3a-sa-sa");
    const m = await createTestUser("cr3a-sa-m");
    const kept = await createTestUser("cr3a-sa-kept");
    await joinAs(o, sa, o.orgId, "super_admin");
    await joinAs(o, m, o.orgId, "line_manager");
    const role = await made(o, o.orgId, "Pay approver", ["finance"]);
    await joinAs(o, kept, o.orgId, "custom", role);
    expect((await changeRole(sa, o.orgId, m.id, "custom", role)).error).toBeNull();
    expect(await confirmed(o.orgId, m.id)).toBe(false);
    expect(await confirmed(o.orgId, kept.id)).toBe(true);

    const run = await seedSubmittedRun(admin, o);
    expect((await tryApprove(o.orgId, run.runId, m))?.code).toBe("MLCR6");

    // Review L3: the owner adds HR to the role. The waiting holder still waits; the confirmed one
    // keeps their confirmation.
    expect((await update(o, o.orgId, role, "Pay approver", ["hr", "finance"])).error).toBeNull();
    expect(await confirmed(o.orgId, m.id)).toBe(false);
    expect(await confirmed(o.orgId, kept.id)).toBe(true);
  });
});

describe("the join page's lookup (review L4)", () => {
  it("names the custom role", async () => {
    const o = await createTenantUser("cr3a-look", "Custom Lookup Ltd");
    const role = await made(o, o.orgId, "Night lead", ["line_manager"]);
    const who = await createTestUser("cr3a-look-who");
    const { data: token, error } = await invite(o, o.orgId, who.email, "custom", role);
    expect(error).toBeNull();
    const { data } = await admin.rpc("membership_invite_lookup", { p_token: token! }).single();
    expect(data).toMatchObject({ role: "custom", custom_role_name: "Night lead" });
    // Signed-in users can't call it.
    expect(
      (await who.client.rpc("membership_invite_lookup", { p_token: token! })).error,
    ).not.toBeNull();
  });
});

describe("who hears that a run waits for approval (money L2)", () => {
  it("lists confirmed approvers who didn't touch the run, super admins before Finance", async () => {
    const o = await createTenantUser("cr3a-notice", "Custom Notice Ltd");
    const sa = await createTestUser("cr3a-notice-sa");
    const fin = await createTestUser("cr3a-notice-fin");
    const unconfirmed = await createTestUser("cr3a-notice-unconfirmed");
    // Finance joins first; super admins still come before Finance.
    await joinAs(o, fin, o.orgId, "finance");
    await joinAs(o, sa, o.orgId, "super_admin");
    await joinAs(sa, unconfirmed, o.orgId, "finance");
    expect(await confirmed(o.orgId, unconfirmed.id)).toBe(false);
    const run = await seedSubmittedRun(admin, o);
    const { data, error } = await admin.rpc("payroll_run_notice_approvers", {
      p_organisation_id: o.orgId,
      p_run_id: run.runId,
    });
    expect(error).toBeNull();
    // The owner prepared it; the unconfirmed Finance user can't approve.
    expect((data ?? []).map((r) => r.user_id)).toEqual([sa.id, fin.id]);
    expect(
      (
        await fin.client.rpc("payroll_run_notice_approvers", {
          p_organisation_id: o.orgId,
          p_run_id: run.runId,
        })
      ).error,
    ).not.toBeNull();
  });
});
