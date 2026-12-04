/**
 * Slice LW.1 against the real database: set-off on a leaver's final pay and its review fixes
 * (4 Dec 2026), the deduction basis (owner answer 2) and the annual working days.
 * - Agreements: owner or HR with Payroll shown (Finance reads, admin and other companies see
 *   nothing, a custom role hiding Payroll is refused MLAR1); never on one's own worker record
 *   (MLSX8); a loan or advance names the worker's series, signed after its first instalment only
 *   with a reason (MLSX3); property carries its agreed value.
 * - Scans: one secret-key call records the scan and the agreement after every check, so a refusal
 *   leaves no scan row; nobody signed in signs a scan's link (no storage policy).
 * - add_final_set_off: final-pay drafts only (MLSX1), the agreement covering that series (MLSX2),
 *   exactly what is left (MLSX4), once (MLSX5, two at the same moment too), never on one's own
 *   final pay (MLSX8), a property's agreed value never passed (MLSX4).
 * - A new regular run skips a series set off on a leaver's final pay (money review M1); a carried
 *   instalment of it is refused (MLSX5).
 * - The run's touchers name the agreement's attester and whoever set the annual working days a
 *   leave-in-lieu item used (security M1, L3).
 * - Admins never read the payroll.set_off_* audit rows.
 */
import { randomUUID } from "node:crypto";

import type pg from "pg";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import type { Database } from "@/types/db";

import { addPayrollWorker, resultsFor, saveResults, SHA } from "./helpers/payroll";
import { approveRun } from "./helpers/payout";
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

type Role = Database["public"]["Enums"]["membership_role"];

const DENIED = "42501";
const BUCKET = "set-off-agreements";
const SEP_START = "2026-08-20";
const NOV_START = "2026-10-20";

let admin: Client;
let db: pg.Client;
let owner: TenantUser;
let hr: TestUser;
let hr2: TestUser;
let selfHr: TestUser;
let finance: TestUser;
let adminUser: TestUser;
let other: TenantUser;
let leaver: { workerId: string; payRateId: string };
let sepRun: string;
let seriesId: string;
let finalRun: string;

async function addMember(user: TestUser, role: Role, orgId: string, workerId?: string) {
  const { error } = await insertMembership(admin, {
    organisation_id: orgId,
    user_id: user.id,
    role,
    ...(workerId ? { worker_id: workerId } : {}),
  });
  expect(error).toBeNull();
}

/** A deduction line paying `adjustmentId` added to a results document (as payroll-runs.test). */
function withDeduction(doc: Record<string, unknown>, adjustmentId: string, amount: number) {
  const slip = (doc.payslips as Record<string, unknown>[])[0]!;
  (slip.lines as Record<string, unknown>[]).push({
    code: "deduction",
    kind: "deduction",
    label: "Staff loan",
    amount_kobo: String(amount),
    pensionable: false,
    taxable: false,
    sources: [{ kind: "adjustment", id: adjustmentId, from: SEP_START, to: "2026-09-19" }],
  });
  slip.other_deductions_kobo = String(amount);
  slip.net_kobo = String(BigInt(slip.net_kobo as string) - BigInt(amount));
  const t = doc.totals as Record<string, unknown>;
  t.other_deductions_kobo = String(amount);
  t.net_kobo = String(BigInt(t.net_kobo as string) - BigInt(amount));
  return doc;
}

const agreement = (
  client: Client,
  over: Partial<Database["public"]["Functions"]["add_set_off_agreement"]["Args"]> = {},
) =>
  client.rpc("add_set_off_agreement", {
    p_organisation_id: owner.orgId,
    p_worker_id: leaver.workerId,
    p_kind: "loan",
    p_signed_on: "2026-08-01",
    p_description: "Staff loan of August 2026; balance off final pay",
    p_series_id: seriesId,
    ...over,
  });

const setOff = (
  client: Client,
  over: Partial<Database["public"]["Functions"]["add_final_set_off"]["Args"]> = {},
) =>
  client.rpc("add_final_set_off", {
    p_organisation_id: owner.orgId,
    p_run_id: finalRun,
    p_worker_id: leaver.workerId,
    p_agreement_id: randomUUID(),
    p_series_id: seriesId,
    p_amount_kobo: "2000000",
    p_label: null as unknown as string,
    p_reason: "Leaving; the agreement allows the balance off final pay",
    ...over,
  });

async function touchers(runId: string): Promise<string[]> {
  const { rows } = await db.query<{ t: string[] }>(
    "select private.payroll_run_touchers($1, $2) as t",
    [owner.orgId, runId],
  );
  return rows[0]!.t;
}

beforeAll(async () => {
  admin = adminClient();
  db = await pgClient();
  owner = await createTenantUser("setoff", "Set-off Org");
  other = await createTenantUser("setoff-other", "Set-off Other Org");
  hr = await createTestUser("setoff-hr");
  hr2 = await createTestUser("setoff-hr2");
  selfHr = await createTestUser("setoff-self");
  finance = await createTestUser("setoff-fin");
  adminUser = await createTestUser("setoff-admin");
  await addMember(hr, "hr", owner.orgId);
  await addMember(hr2, "hr", owner.orgId);
  await addMember(finance, "finance", owner.orgId);
  await addMember(adminUser, "admin", owner.orgId);
  // The leaver's last day is in November's period (20 Oct to 19 Nov).
  leaver = await addPayrollWorker(admin, owner.orgId, { end_date: "2026-11-05" });
  await addMember(selfHr, "hr", owner.orgId, leaver.workerId);

  // September: a ₦30,000 loan as 3 × ₦10,000, instalment 1 approved by Finance.
  const sep = await owner.client.rpc("create_payroll_run", {
    p_organisation_id: owner.orgId,
    p_period_start: SEP_START,
  });
  expect(sep.error).toBeNull();
  sepRun = sep.data!;
  const loan = await owner.client.rpc("add_payroll_adjustment", {
    p_organisation_id: owner.orgId,
    p_run_id: sepRun,
    p_worker_id: leaver.workerId,
    p_kind: "deduction",
    p_label: "Staff loan",
    p_amount_kobo: "1000000",
    p_pensionable: false,
    p_taxable: false,
    p_instalments: 3,
    p_reason: "₦30,000 loan of 1 Aug",
    p_deduction_basis: "loan_or_advance",
  });
  expect(loan.error).toBeNull();
  const saved = await saveResults(
    admin,
    owner,
    sepRun,
    withDeduction(
      resultsFor(
        { ...leaver, adjustmentId: null },
        { period: { start: SEP_START, end: "2026-09-19" }, anomalies: [] },
      ),
      loan.data!,
      1_000_000,
    ),
  );
  expect(saved.error).toBeNull();
  const submitted = await owner.client.rpc("submit_payroll_run", {
    p_organisation_id: owner.orgId,
    p_run_id: sepRun,
  });
  expect(submitted.error).toBeNull();
  await approveRun(admin, owner.orgId, sepRun, finance);
  const { data: row } = await admin
    .from("payroll_adjustments")
    .select("series_id")
    .eq("id", loan.data!)
    .single();
  seriesId = row!.series_id;

  // The leaver's final pay, before November's regular run exists.
  const run = await owner.client.rpc("create_off_cycle_run", {
    p_organisation_id: owner.orgId,
    p_period_start: NOV_START,
    p_pay_date: "2026-11-05",
    p_reason: "final_pay",
    p_note: "Resigned, last day 5 November",
    p_worker_ids: [leaver.workerId],
  });
  expect(run.error).toBeNull();
  finalRun = run.data!;
});

afterAll(async () => {
  await db?.end();
});

describe("a deduction added by hand states its basis (owner answer 2)", () => {
  const add = (over: Partial<Database["public"]["Functions"]["add_payroll_adjustment"]["Args"]>) =>
    owner.client.rpc("add_payroll_adjustment", {
      p_organisation_id: owner.orgId,
      p_run_id: finalRun,
      p_worker_id: leaver.workerId,
      p_kind: "deduction",
      p_label: "Uniform",
      p_amount_kobo: "500000",
      p_pensionable: false,
      p_taxable: false,
      p_instalments: 1,
      p_reason: "Uniform not returned",
      ...over,
    });

  it("refuses a deduction without a basis, a loss, damage or a fine, and a basis on an earning", async () => {
    expect((await add({})).error?.code).toBe("22023");
    const fine = await add({ p_deduction_basis: "loss_damage_discipline" });
    expect(fine.error?.code).toBe("MLSX9");
    expect(fine.error?.message).toContain("can't come off wages");
    expect(
      (await add({ p_kind: "earning", p_deduction_basis: "worker_requested" })).error?.code,
    ).toBe("22023");
  });
});

describe("set-off agreements", () => {
  it("names the worker's own series for a loan, and the agreed value for property", async () => {
    expect((await agreement(owner.client, { p_series_id: undefined })).error?.code).toBe("MLSX3");
    expect((await agreement(owner.client, { p_series_id: randomUUID() })).error?.code).toBe(
      "MLSX3",
    );
    expect((await agreement(owner.client, { p_amount_kobo: "100000" })).error?.code).toBe(
      "22023",
    );
    expect(
      (await agreement(owner.client, { p_kind: "property", p_series_id: undefined })).error?.code,
    ).toBe("22023");
  });

  it("needs a reason when signed after the first instalment was deducted", async () => {
    const late = await agreement(owner.client, { p_signed_on: "2026-10-01" });
    expect(late.error?.code).toBe("MLSX3");
    const withReason = await agreement(owner.client, {
      p_signed_on: "2026-10-01",
      p_late_reason: "The paper copy was signed late; the loan was agreed by email in August",
    });
    expect(withReason.error).toBeNull();
    const { data } = await admin
      .from("worker_set_off_agreements")
      .select("late_reason, series_id")
      .eq("id", withReason.data!)
      .single();
    expect(data).toMatchObject({ series_id: seriesId });
    expect(data!.late_reason).toContain("signed late");
  });

  it("lets owner and HR record; Finance reads only; admin and other companies see nothing", async () => {
    const byHr = await agreement(hr.client);
    expect(byHr.error).toBeNull();
    expect((await agreement(finance.client)).error?.code).toBe(DENIED);
    expect((await agreement(adminUser.client)).error?.code).toBe(DENIED);
    expect((await agreement(other.client)).error?.code).toBe(DENIED);
    const read = await finance.client.from("worker_set_off_agreements").select("id");
    expect((read.data ?? []).map((r) => r.id)).toContain(byHr.data!);
    expect((await adminUser.client.from("worker_set_off_agreements").select("id")).data).toEqual(
      [],
    );
    expect((await other.client.from("worker_set_off_agreements").select("id")).data).toEqual([]);
    const voided = await finance.client.rpc("void_set_off_agreement", {
      p_organisation_id: owner.orgId,
      p_agreement_id: byHr.data!,
      p_reason: "Recorded in error",
    });
    expect(voided.error?.code).toBe(DENIED);
  });

  it("refuses anyone acting on their own worker record (MLSX8)", async () => {
    expect((await agreement(selfHr.client)).error?.code).toBe("MLSX8");
    const { data } = await admin
      .from("worker_set_off_agreements")
      .select("id")
      .eq("worker_id", leaver.workerId)
      .limit(1)
      .single();
    const voided = await selfHr.client.rpc("void_set_off_agreement", {
      p_organisation_id: owner.orgId,
      p_agreement_id: data!.id,
      p_reason: "Not mine to keep",
    });
    expect(voided.error?.code).toBe("MLSX8");
  });

  it("refuses a custom role that hides Payroll (MLAR1)", async () => {
    const role = await owner.client.rpc("create_custom_role", {
      p_organisation_id: owner.orgId,
      p_name: "People desk",
      p_packs: ["hr"],
      p_areas: ["people"],
    });
    expect(role.error).toBeNull();
    const user = await createTestUser("setoff-custom");
    const { data: token, error } = await owner.client.rpc("create_membership_invite", {
      p_organisation_id: owner.orgId,
      p_email: user.email,
      p_role: "custom",
      p_custom_role_id: role.data!,
    });
    expect(error).toBeNull();
    expect(
      (await user.client.rpc("accept_membership_invite", { p_token: token! })).error,
    ).toBeNull();
    expect((await agreement(user.client)).error?.code).toBe("MLAR1");
  });
});

describe("agreement scans (security L1, L2)", () => {
  const PDF = new TextEncoder().encode("%PDF-1.4\n% set-off agreement\n%%EOF\n");

  async function upload(): Promise<{ id: string; path: string }> {
    const id = randomUUID();
    const path = `${owner.orgId}/${leaver.workerId}/${id}.pdf`;
    const { error } = await admin.storage
      .from(BUCKET)
      .upload(path, PDF, { contentType: "application/pdf" });
    expect(error).toBeNull();
    return { id, path };
  }

  const record = (actor: string, fileId: string) =>
    admin.rpc("record_set_off_agreement", {
      p_organisation_id: owner.orgId,
      p_worker_id: leaver.workerId,
      p_actor: actor,
      p_kind: "property",
      p_signed_on: "2026-08-01",
      p_description: "Company phone; its value off final pay if not returned",
      p_amount_kobo: "4000000",
      p_series_id: null as unknown as string,
      p_late_reason: null as unknown as string,
      p_file_id: fileId,
      p_file_ext: "pdf",
      p_file_name: "phone-agreement.pdf",
      p_size_bytes: PDF.length,
      p_sha256: "c".repeat(64),
    });

  it("records the scan and the agreement in one call, or neither", async () => {
    const refused = await upload();
    expect((await record(selfHr.id, refused.id)).error?.code).toBe("MLSX8");
    const none = await admin.from("set_off_agreement_files").select("id").eq("id", refused.id);
    expect(none.data).toEqual([]);

    const ok = await upload();
    const recorded = await record(owner.id, ok.id);
    expect(recorded.error).toBeNull();
    const { data } = await admin
      .from("worker_set_off_agreements")
      .select("file_id, attested_by, amount_kobo")
      .eq("id", recorded.data!)
      .single();
    expect(data).toMatchObject({ file_id: ok.id, attested_by: owner.id });
    // Signed in, nobody signs a scan's link: not the owner, not another company.
    expect((await owner.client.storage.from(BUCKET).createSignedUrl(ok.path, 60)).data).toBeNull();
    expect((await other.client.storage.from(BUCKET).createSignedUrl(ok.path, 60)).data).toBeNull();
    // Only the server's secret key can record one.
    expect((await owner.client.rpc("record_set_off_agreement", {} as never)).error).not.toBeNull();
  });
});

describe("a set-off on the leaver's final pay", () => {
  let loanAgreement: string;
  let propertyAgreement: string;

  beforeAll(async () => {
    const loan = await agreement(hr.client, { p_signed_on: "2026-08-02" });
    expect(loan.error).toBeNull();
    loanAgreement = loan.data!;
    const property = await agreement(hr.client, {
      p_kind: "property",
      p_series_id: undefined,
      p_amount_kobo: "5000000",
      p_description: "Company laptop; ₦50,000 off final pay if not returned",
    });
    expect(property.error).toBeNull();
    propertyAgreement = property.data!;
  });

  it("goes only on a final-pay draft, under the agreement covering that series, for what is left", async () => {
    expect((await setOff(owner.client, { p_run_id: sepRun })).error?.code).toBe("MLSX1");
    expect(
      (await setOff(owner.client, { p_agreement_id: propertyAgreement })).error?.code,
    ).toBe("MLSX3");
    expect(
      (await setOff(owner.client, { p_agreement_id: loanAgreement, p_amount_kobo: "1999999" }))
        .error?.code,
    ).toBe("MLSX4");
    expect(
      (await setOff(selfHr.client, { p_agreement_id: loanAgreement })).error?.code,
    ).toBe("MLSX8");
    expect((await setOff(finance.client, { p_agreement_id: loanAgreement })).error?.code).toBe(
      DENIED,
    );
  });

  it("sets the loan off once when two people add it at the same moment", async () => {
    const [a, b] = await Promise.all([
      setOff(owner.client, { p_agreement_id: loanAgreement }),
      setOff(hr2.client, { p_agreement_id: loanAgreement }),
    ]);
    const codes = [a.error?.code ?? "ok", b.error?.code ?? "ok"].sort();
    expect(codes).toEqual(["MLSX5", "ok"]);
    const { data } = await admin
      .from("payroll_adjustments")
      .select("amount_kobo, set_off_instalments")
      .eq("run_id", finalRun)
      .eq("set_off_series_id", seriesId);
    expect(data).toEqual([{ amount_kobo: 2_000_000, set_off_instalments: 2 }]);
  });

  it("never passes a property's agreed value, and sets it off once a run", async () => {
    const property = (amount: string) =>
      setOff(owner.client, {
        p_agreement_id: propertyAgreement,
        p_series_id: null as unknown as string,
        p_amount_kobo: amount,
        p_label: "Laptop not returned",
      });
    expect((await property("5000001")).error?.code).toBe("MLSX4");
    expect((await property("3000000")).error).toBeNull();
    expect((await property("1000000")).error?.code).toBe("MLSX5");
  });

  it("names the attester among the run's touchers, so they can't approve it (security M1)", async () => {
    expect(await touchers(finalRun)).toContain(hr.id);
  });

  it("skips the series in November's regular run and refuses carrying it (money review M1)", async () => {
    const nov = await owner.client.rpc("create_payroll_run", {
      p_organisation_id: owner.orgId,
      p_period_start: NOV_START,
    });
    expect(nov.error).toBeNull();
    const { data } = await admin
      .from("payroll_adjustments")
      .select("id")
      .eq("run_id", nov.data!)
      .eq("series_id", seriesId);
    expect(data).toEqual([]);
    const carried = await owner.client.rpc("carry_payroll_instalment", {
      p_organisation_id: owner.orgId,
      p_run_id: nov.data!,
      p_series_id: seriesId,
    });
    expect(carried.error?.code).toBe("MLSX5");
  });
});

describe("a set-off made out of date by a reversal (LW.1 re-review M1)", () => {
  it("refuses approval once the earlier month is reversed while the final pay is a draft", async () => {
    const finance2 = await createTestUser("setoff-fin2");
    await addMember(finance2, "finance", owner.orgId);
    // September's instalment 1 is reversed: the loan now has 3 instalments left, not the 2 set off.
    const reversal = await finance.client.rpc("reverse_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: sepRun,
      p_reason: "Wrong loan instalment",
    });
    expect(reversal.error).toBeNull();
    const reversed = await finance2.client.rpc("approve_payroll_reversal", {
      p_organisation_id: owner.orgId,
      p_run_id: reversal.data!,
    });
    expect(reversed.error).toBeNull();

    const { data: adjustments } = await admin
      .from("payroll_adjustments")
      .select("id, amount_kobo, label, set_off_instalments")
      .eq("run_id", finalRun);
    expect(adjustments!.find((a) => a.set_off_instalments !== null)?.set_off_instalments).toBe(2);
    const doc = resultsFor(
      { ...leaver, adjustmentId: null },
      { period: { start: NOV_START, end: "2026-11-19" }, anomalies: [] },
    );
    const slip = (doc.payslips as Record<string, unknown>[])[0]!;
    let total = 0;
    for (const a of adjustments!) {
      (slip.lines as Record<string, unknown>[]).push({
        code: "deduction",
        kind: "deduction",
        label: a.label,
        amount_kobo: String(a.amount_kobo),
        pensionable: false,
        taxable: false,
        sources: [{ kind: "adjustment", id: a.id, from: NOV_START, to: "2026-11-19" }],
      });
      total += Number(a.amount_kobo);
    }
    slip.other_deductions_kobo = String(total);
    slip.net_kobo = String(BigInt(slip.net_kobo as string) - BigInt(total));
    const t = doc.totals as Record<string, unknown>;
    t.other_deductions_kobo = String(total);
    t.net_kobo = String(BigInt(t.net_kobo as string) - BigInt(total));
    expect((await saveResults(admin, owner, finalRun, doc)).error).toBeNull();
    const submitted = await owner.client.rpc("submit_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: finalRun,
    });
    expect(submitted.error).toBeNull();
    const { data: clock } = await admin.rpc("payroll_clock");
    const checked = await admin.rpc("record_payroll_approval_check", {
      p_organisation_id: owner.orgId,
      p_run_id: finalRun,
      p_actor: finance2.id,
      p_inputs_sha256: SHA,
      p_read_started_at: clock!,
    });
    expect(checked.error).toBeNull();
    const approved = await finance2.client.rpc("approve_payroll_run", {
      p_organisation_id: owner.orgId,
      p_run_id: finalRun,
    });
    expect(approved.error?.code).toBe("MLSX7");
    expect(approved.error?.message).toContain("out of date");
  });
});

describe("the annual working days", () => {
  it("lets owner and HR set them from today; Finance is refused", async () => {
    const today = lagosToday();
    const set = (client: Client, days: number, from = today) =>
      client.rpc("set_annual_working_days", {
        p_organisation_id: owner.orgId,
        p_days: days,
        p_effective_from: from,
      });
    expect((await set(finance.client, 250)).error?.code).toBe(DENIED);
    expect((await set(hr2.client, 250, addDays(today, -1))).error?.code).toBe("22023");
    expect((await set(hr2.client, 199)).error?.code).toBe("22023");
    expect((await set(hr2.client, 250)).error).toBeNull();
  });

  it("names whoever set the days a leave-in-lieu item used among the run's touchers (security L3)", async () => {
    // A leaver whose last day is ahead, so today's 250 days are in force on it.
    const last = addDays(lagosToday(), 5);
    const day = Number(last.slice(8, 10));
    const [y, m] = last.slice(0, 7).split("-").map(Number) as [number, number];
    const start =
      day >= 20
        ? `${last.slice(0, 7)}-20`
        : new Date(Date.UTC(y, m - 2, 20)).toISOString().slice(0, 10);
    const later = await addPayrollWorker(admin, owner.orgId, { end_date: last });
    const run = await owner.client.rpc("create_off_cycle_run", {
      p_organisation_id: owner.orgId,
      p_period_start: start,
      p_pay_date: last,
      p_reason: "final_pay",
      p_note: "Resigned",
      p_worker_ids: [later.workerId],
    });
    expect(run.error).toBeNull();
    // 5 ÷ 250 × ₦720,000 = ₦14,400.
    const item = await owner.client.rpc("add_final_pay_item", {
      p_organisation_id: owner.orgId,
      p_run_id: run.data!,
      p_worker_id: later.workerId,
      p_item_type: "leave_in_lieu",
      p_days: 5,
      p_amount_kobo: "1440000",
      p_computed_kobo: "1440000",
      p_reason: "Untaken leave on leaving",
      p_change_reason: "Leave record kept on paper",
    });
    expect(item.error).toBeNull();
    expect(await touchers(run.data!)).toContain(hr2.id);
  });
});

describe("audit rows", () => {
  it("shows the payroll.set_off_* rows to the owner and never to an admin", async () => {
    const mine = await owner.client
      .from("audit_log")
      .select("action")
      .eq("organisation_id", owner.orgId)
      .like("action", "payroll.set_off_%");
    expect((mine.data ?? []).length).toBeGreaterThan(0);
    const theirs = await adminUser.client
      .from("audit_log")
      .select("action")
      .eq("organisation_id", owner.orgId)
      .like("action", "payroll.set_off_%");
    expect(theirs.data ?? []).toEqual([]);
  });
});
