/**
 * Slice 12.7 "Rotas at your own premises drive pay" (docs/PHASE_12.md 12.7) against the real
 * database and the real payroll engine.
 * - Off by default: the payroll read says nothing about it, and a run pays as before.
 * - The owner, a super admin or HR with Payroll shown sets it, from a pay cycle's first day; never
 *   through Lira, never where they are based; written once, one audit row.
 * - On, the figures are docs/examples/rota-pay-examples.md's: a rostered Saturday is a normal day.
 * - A run in review, approved or released refuses it; a draft must be recalculated; an approval
 *   refuses a run whose figures are older than the rule, or older than someone's move.
 * - Whoever set it can't approve the first run it decides.
 * - The rotation deduction's own day list doesn't move.
 */
import { randomUUID } from "node:crypto";

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays } from "@/lib/dates";
import { formatNaira } from "@/lib/money";
import { runMutation } from "@/server/identity/mutate";
import {
  loadOfficePayCycles,
  loadRotaOffices,
  officePaySpec,
  previewOfficePay,
  previewOfficePayEffectSpec,
} from "@/server/payroll/office-pay";
import { submitRunSpec } from "@/server/payroll/runs";

import { releaseThroughBankFile } from "./helpers/payout";
import { addPayrollWorker } from "./helpers/payroll";
import {
  openRotaPay,
  closeRotaPay,
  type Co,
  admin,
  approve,
  assistant,
  based,
  code,
  company,
  create,
  ctxOf,
  current,
  db,
  gross,
  last,
  months,
  next,
  office,
  raw,
  read,
  recalculate,
  saturdays,
  set,
  submit,
  tueSat,
  withCard,
  work,
} from "./helpers/rota-pay";
import {
  createTenantUser,
  createTestUser,
  insertMembership,
  type Client,
  type TestUser,
} from "./helpers/supabase";

beforeAll(openRotaPay);
afterAll(closeRotaPay);

describe("who may set it, and how", () => {
  let co: Co;
  beforeAll(async () => {
    co = await company("who");
  });

  it("only the owner, a super admin or HR; everyone who reads it, reads it", async () => {
    const users: Record<string, TestUser> = {};
    for (const role of ["admin", "ops_manager", "line_manager"] as const) {
      const user = await createTestUser(`orp-who-${role}`);
      expect(
        (
          await insertMembership(admin, {
            organisation_id: co.owner.orgId,
            user_id: user.id,
            role,
          })
        ).error,
      ).toBeNull();
      users[role] = user;
    }
    for (const user of [...Object.values(users), co.finance]) {
      expect(code(await set(co, user.client, "rota", next.start))).toBe("42501");
    }
    expect((await set(co, co.hr.client, "rota", next.start)).error).toBeNull();
    const seen = async (c: Client) =>
      (await c.from("office_pay_rules").select("id").eq("organisation_id", co.owner.orgId)).data
        ?.length;
    for (const user of [co.owner, co.hr, co.finance, users.admin!, users.ops_manager!]) {
      expect(await seen(user.client)).toBe(1);
    }
    expect(await seen(users.line_manager!.client)).toBe(0);
    const elsewhere = await createTenantUser("orp-elsewhere", "Rota Pay Elsewhere");
    expect(await seen(elsewhere.client)).toBe(0);
    expect(code(await set(co, elsewhere.client, "usual", next.start))).toBe("42501");
    expect(
      code(await set(co, elsewhere.client, "rota", next.start, { orgId: elsewhere.orgId })),
    ).toBe("MLOR2");
  });

  it("a custom role that hides Payroll neither sets it nor asks what it would cost", async () => {
    const role = await co.owner.client.rpc("create_custom_role", {
      p_organisation_id: co.owner.orgId,
      p_name: "People only",
      p_packs: ["hr"],
      p_areas: ["people"],
    });
    expect(role.error).toBeNull();
    const roleId = role.data as unknown as { id?: string } | string;
    const plain = await createTestUser("orp-who-custom");
    const { data: token, error } = await co.owner.client.rpc("create_membership_invite", {
      p_organisation_id: co.owner.orgId,
      p_email: plain.email,
      p_role: "custom",
      p_custom_role_id: typeof roleId === "string" ? roleId : roleId.id!,
    });
    expect(error).toBeNull();
    expect((await plain.client.rpc("accept_membership_invite", { p_token: token! })).error).toBe(
      null,
    );
    expect(code(await set(co, plain.client, "usual", next.start))).toBe("MLAR1");
    const cost = await plain.client.rpc("office_rota_what_if", {
      p_organisation_id: co.owner.orgId,
      p_site_id: co.shop,
      p_period_start: current.start,
    });
    expect(["MLAR1", "42501"]).toContain(code(cost));
    const rows = await plain.client
      .from("office_pay_rules")
      .select("id")
      .eq("organisation_id", co.owner.orgId);
    expect(rows.data).toEqual([]);
  });

  it("never through Lira", async () => {
    expect(code(await set(co, await withCard(co.owner), "usual", next.start))).toBe("MLOR0");
  });

  it("from a pay cycle's first day, this one or up to a year ahead, at one's own premises", async () => {
    const own = await office(co.owner.orgId, "Yaba office");
    const at = (from: string, site = own) => set(co, co.hr.client, "rota", from, { site });
    expect(code(await at(addDays(current.start, 1)))).toBe("MLOR2");
    expect(code(await at(last.start))).toBe("MLOR2");
    expect(code(await at(months(current.start, 13)))).toBe("MLOR2");
    expect(code(await at(next.start, randomUUID()))).toBe("MLOR2");
    expect(code(await set(co, co.hr.client, "usual", next.start, { site: own }))).toBe("MLOR4");
    expect((await at(current.start)).error).toBeNull();
    expect(code(await at(current.start))).toBe("MLOR4");
  });

  it("not where one is based oneself", async () => {
    const own = await office(co.owner.orgId, "Surulere office");
    const { workerId } = await addPayrollWorker(admin, co.owner.orgId, {
      first_name: "Own",
      email: co.hr.email,
    });
    await based(co, workerId, own);
    // A record added in the last week can't be linked: age its insert row.
    await raw(async () => {
      await db.query(
        `update public.audit_log set at = now() - interval '8 days'
         where entity = 'workers' and entity_id = $1 and action = 'workers.insert'`,
        [workerId],
      );
    });
    const link = await co.owner.client.rpc("start_manager_clock_link", {
      p_organisation_id: co.owner.orgId,
      p_worker_id: workerId,
    });
    expect(link.error).toBeNull();
    const accepted = await co.hr.client.rpc("accept_manager_clock_link", {
      p_link_id: (link.data as unknown as { link_id: string }).link_id,
    });
    expect(accepted.error).toBeNull();
    expect(code(await set(co, co.hr.client, "rota", next.start, { site: own }))).toBe("MLOR5");
    expect((await set(co, co.owner.client, "rota", next.start, { site: own })).error).toBeNull();
  });

  it("is written once, with one audit row; a dry run writes nothing", async () => {
    const own = await office(co.owner.orgId, "Lekki office");
    const count = async () =>
      (await admin.from("office_pay_rules").select("id").eq("site_id", own)).data!.length;
    const dry = await set(co, co.owner.client, "rota", next.start, { site: own, dryRun: true });
    expect(dry.error).toBeNull();
    expect(dry.data).toMatchObject({ before: "usual", people: 0, unrostered: 0, cancels: [] });
    expect(await count()).toBe(0);
    const done = await set(co, co.owner.client, "rota", next.start, { site: own });
    expect(done.error).toBeNull();
    expect(await count()).toBe(1);
    const { data: rule } = await admin.from("office_pay_rules").select("*").eq("site_id", own);
    expect(rule![0]).toMatchObject({ version: 1, follows: "rota", created_by: co.owner.id });
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, action")
      .eq("organisation_id", co.owner.orgId)
      .eq("action", "office_pay_rule.set")
      .eq("actor_id", co.owner.id)
      .contains("after", { site_id: own });
    expect(audit).toHaveLength(1);
    for (const sql of [
      "update public.office_pay_rules set follows = 'usual' where site_id = $1",
      "delete from public.office_pay_rules where site_id = $1",
    ]) {
      await expect(db.query(sql, [own])).rejects.toMatchObject({ code: "MLOR1" });
    }
    const direct = await co.owner.client.from("office_pay_rules").insert({
      organisation_id: co.owner.orgId,
      site_id: own,
      version: 2,
      follows: "usual",
      effective_from: next.start,
      created_by: co.owner.id,
    });
    expect(direct.error).not.toBeNull();
    expect(await count()).toBe(1);
    // A second thought before it starts says what it cancels.
    const back = await set(co, co.owner.client, "usual", current.start, { site: own });
    expect(back.data).toMatchObject({ cancels: [{ follows: "rota", from: next.start }] });
  });
});

describe("a pay run", () => {
  let co: Co;
  let amina: string;
  let clerk: string;
  let runId: string;

  beforeAll(async () => {
    co = await company("run");
    amina = await assistant(co, "Amina");
    clerk = await assistant(co, "Ngozi"); // never on the rota
    await work(co, amina, tueSat(current));
    await work(co, amina, [tueSat(next)[0]!]); // next week's rota is out
  }, 60_000);

  it("pays as before with the setting off, and reads nothing new", async () => {
    for (const w of await read(co, current.start)) expect(w).not.toHaveProperty("rota_days");
    runId = await create(co, current.start);
    // Every Saturday on top of the salary: today's rule.
    expect(await gross(runId, amina)).toBe(
      12_000_000n + BigInt(saturdays(current).length) * 600_000n,
    );
    expect(await gross(runId, clerk)).toBe(12_000_000n);
    expect(await loadRotaOffices(co.hr.client, co.owner.orgId, current)).toEqual([]);
  });

  it("previews who it reaches", async () => {
    const p = await previewOfficePay(ctxOf(co.hr, "hr", co.owner.orgId), {
      siteId: co.shop,
      follows: "rota",
      effectiveFrom: current.start,
      noApproverKnown: false,
    });
    expect(p.summary).toContain("1 person of 2 based there has no shift from that date");
    expect(p.mustTick).toBeUndefined();
    const cycles = await loadOfficePayCycles(co.hr.client, co.owner.orgId, current.start);
    expect(cycles.map((c) => c.start).slice(0, 2)).toEqual([current.start, next.start]);
  });

  it("sends a draft back to be recalculated, then pays the rota's days", async () => {
    await runMutation(ctxOf(co.owner, "owner", co.owner.orgId), officePaySpec, {
      siteId: co.shop,
      follows: "rota",
      effectiveFrom: current.start,
    });
    const { data } = await admin
      .from("payroll_runs")
      .select("needs_recalculation")
      .eq("id", runId)
      .single();
    expect(data!.needs_recalculation).toBe(true);
    const workers = await read(co, current.start);
    const of = (id: string) => workers.find((w) => w.worker_id === id)!;
    // Both lists travel: every office day still, for the rotation deduction, and the rota's days.
    expect(of(amina).office_days).toHaveLength(1);
    expect(of(amina).rota_days).toEqual([
      { site_id: co.shop, from: current.start, to: current.end, last_rostered: current.end },
    ]);
    expect(of(clerk).rota_days).toMatchObject([{ last_rostered: null }]);
    await recalculate(co, runId);
    expect(await gross(runId, amina)).toBe(12_000_000n);
    expect(await gross(runId, clerk)).toBe(12_000_000n);
    expect(await loadRotaOffices(co.hr.client, co.owner.orgId, current)).toMatchObject([
      { siteId: co.shop, name: "Ikeja shop", since: current.start },
    ]);
  });

  it("is refused once that run is with an approver, and whoever set it can't approve", async () => {
    await submit(co, runId);
    expect(code(await set(co, co.hr.client, "usual", current.start))).toBe("MLOR3");
    await expect(approve(co, runId, co.owner, "owner")).rejects.toThrow(
      "a different person must approve it",
    );
    // A change is stamped before it commits, so one made seconds before the approval's own read
    // refuses it, to be tried again. Ten seconds on, it goes through.
    await expect(approve(co, runId)).rejects.toThrow("Something changed while you were approving");
    await new Promise((done) => setTimeout(done, 10_500));
    await approve(co, runId);
    expect(code(await set(co, co.hr.client, "usual", current.start))).toBe("MLOR3");
    // The next cycle is still open to change, and what was approved stays as it was.
    expect((await set(co, co.hr.client, "usual", next.start)).error).toBeNull();
    expect(await gross(runId, amina)).toBe(12_000_000n);
  }, 60_000);
});

describe("figures older than the change", () => {
  it("refuses the approval of a run when the rule or someone's place moved under it", async () => {
    const co = await company("stale");
    const w = await assistant(co, "Bello");
    await assistant(co, "Other");
    const yaba = await office(co.owner.orgId, "Yaba office");
    await work(co, w, tueSat(current).slice(0, 5));
    const runId = await create(co, current.start);
    await submit(co, runId);
    // The front door refuses a change here (MLOR3); written past it, the approval still refuses.
    await raw(async () => {
      await db.query(
        `insert into public.office_pay_rules (organisation_id, site_id, version, follows,
           effective_from, created_by, created_at) values ($1, $2, 1, 'rota', $3, $4, clock_timestamp())`,
        [co.owner.orgId, co.shop, current.start, co.owner.id],
      );
    });
    await expect(approve(co, runId)).rejects.toThrow("has changed since");
    const back = await co.finance.client.rpc("return_payroll_run", {
      p_organisation_id: co.owner.orgId,
      p_run_id: runId,
      p_reason: "Rota changed",
    } as never);
    expect(back.error).toBeNull();
    await recalculate(co, runId);
    await submit(co, runId);
    await based(co, w, yaba, addDays(current.start, 10));
    await expect(approve(co, runId)).rejects.toThrow("has changed since");
  }, 60_000);
});

describe("what it would have cost", () => {
  it("works out the last released run again, in memory, with the place on the rota", async () => {
    const co = await company("cost");
    const w = await assistant(co, "Chika");
    await work(co, w, tueSat(last));
    await work(co, w, [tueSat(current)[0]!]);
    const runId = await create(co, last.start);
    await submit(co, runId);
    await approve(co, runId);
    await releaseThroughBankFile(admin, co.owner, runId, co.finance);
    const view = await runMutation(ctxOf(co.hr, "hr", co.owner.orgId), previewOfficePayEffectSpec, {
      siteId: co.shop,
      follows: "rota",
      effectiveFrom: current.start,
    });
    const extra = formatNaira(BigInt(saturdays(last).length) * 600_000n);
    expect(view).toMatchObject({ kind: "effect", peopleAffected: 1, peopleInRun: 1 });
    expect(JSON.stringify(view)).toContain(`it would have cost ${extra} less (1 person)`);
    expect(await gross(runId, w)).toBe(12_000_000n + BigInt(saturdays(last).length) * 600_000n);
  }, 60_000);
});

describe("with the other settings of Phase 12", () => {
  it("someone who doesn't clock in is paid their usual days, and someone left out isn't paid", async () => {
    const co = await company("mix");
    const sadiq = await assistant(co, "Sadiq"); // on the rota, but doesn't clock in
    const bola = await assistant(co, "Bola"); // on the rota, not paid through payroll here
    const chika = await assistant(co, "Chika"); // clocks in, on the rota
    await work(co, sadiq, saturdays(current));
    await work(co, bola, tueSat(current));
    await work(co, chika, tueSat(current));
    await raw(async () => {
      await db.query(
        `insert into public.attendance_settings
           (organisation_id, scope, worker_id, version, attendance, effective_from, created_by)
         values ($1, 'worker', $2, 1, 'off', $3, $4)`,
        [co.owner.orgId, sadiq, last.start, co.owner.id],
      );
      await db.query(
        `insert into public.worker_pay_exclusions
           (organisation_id, worker_id, version, excluded, effective_from, reason, created_by)
         values ($1, $2, 1, true, $3, 'Paid by the parent company', $4)`,
        [co.owner.orgId, bola, last.start, co.owner.id],
      );
    });
    expect((await set(co, co.owner.client, "rota", current.start)).error).toBeNull();
    const workers = await read(co, current.start);
    expect(workers.map((w) => w.worker_id)).not.toContain(bola);
    const runId = await create(co, current.start);
    expect(await gross(runId, sadiq)).toBe(12_000_000n);
    expect(await gross(runId, chika)).toBe(12_000_000n);
    const { data: slips } = await admin.from("payslips").select("worker_id").eq("run_id", runId);
    expect(slips!.map((x) => x.worker_id)).not.toContain(bola);
    const { data: flags } = await admin
      .from("payroll_anomalies")
      .select("worker_id, code")
      .eq("run_id", runId)
      .like("code", "rota_%");
    expect(flags!.filter((f) => f.worker_id === sadiq)).toEqual([]);
  }, 60_000);

  it("a day worked with no shift stops the run until someone confirms they've seen it", async () => {
    const co = await company("ack");
    const peace = await assistant(co, "Peace");
    const days = tueSat(current);
    await work(co, peace, days);
    // One of her days loses its shift; she worked it all the same.
    await raw(async () => {
      const punch = randomUUID();
      await db.query(
        `insert into public.punches (id, organisation_id, worker_id, kind, source, recorded_by_user,
           client_event_id, site_id, device_time, received_at, recorded_at, time_source,
           clock_drift_seconds, geofence_result, flags, payload_hash, created_at)
         select $1, $2, $3, 'in', 'self', $4, $5, $6, d, d, d, 'elapsed', 0, 'inside', '{}',
           md5(gen_random_uuid()::text), d
         from (select $7::date + time '08:00' as d) t`,
        [punch, co.owner.orgId, peace, randomUUID(), randomUUID(), co.shop, days[1]],
      );
      await db.query(
        `update public.timesheet_lines
         set shift_assignment_id = null, shift_id = null, post_id = null, scheduled_minutes = 0,
             no_shift_punch_id = $4
         where organisation_id = $1 and worker_id = $2 and work_date = $3`,
        [co.owner.orgId, peace, days[1], punch],
      );
      await db.query(
        `delete from public.shift_assignments
         where organisation_id = $1 and worker_id = $2 and shift_date = $3`,
        [co.owner.orgId, peace, days[1]],
      );
    });
    expect((await set(co, co.owner.client, "rota", current.start)).error).toBeNull();
    const runId = await create(co, current.start);
    expect(await gross(runId, peace)).toBe(12_600_000n);
    const { data: flags } = await admin
      .from("payroll_anomalies")
      .select("code, severity")
      .eq("run_id", runId)
      .eq("code", "rota_days_unrostered");
    expect(flags).toEqual([{ code: "rota_days_unrostered", severity: "warning" }]);
    await expect(
      runMutation(ctxOf(co.hr, "hr", co.owner.orgId), submitRunSpec, { runId }),
    ).rejects.toThrow();
    await submit(co, runId);
  }, 60_000);
});

describe("when everyone who could approve has set it", () => {
  it("warns, and saves only when told it's known", async () => {
    const co = await company("alone");
    await admin
      .from("memberships")
      .delete()
      .eq("organisation_id", co.owner.orgId)
      .in("user_id", [co.finance.id]);
    await assistant(co, "Dauda");
    expect(
      (await set(co, co.owner.client, "rota", next.start, { dryRun: true })).data,
    ).toMatchObject({ no_approver: true });
    expect(code(await set(co, co.owner.client, "rota", next.start))).toBe("MLOR6");
    expect((await set(co, co.owner.client, "rota", next.start, { known: true })).error).toBeNull();
  });
});

describe("deleting a company", () => {
  it("lets the company's own deletion remove the rows, and nothing else", async () => {
    const co = await company("gone");
    expect((await set(co, co.hr.client, "rota", next.start)).error).toBeNull();
    const { rows } = await db.query<{ qual: string }>(
      `select pg_get_triggerdef(t.oid) as qual from pg_trigger t
       where t.tgrelid = 'public.office_pay_rules'::regclass and (t.tgtype & 8) = 8 and not t.tgisinternal`,
    );
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) expect(r.qual).toContain("private.deleting_company");
    await expect(db.query("truncate public.office_pay_rules")).rejects.toThrow();
  });
});
