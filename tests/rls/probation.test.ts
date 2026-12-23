/**
 * Slice L2.18: probation dates against the real database.
 * - The preset: owner and HR set it from today as a new dated version (set_probation_policy);
 *   admins read it; Finance and line managers can't read or set it; a past date is refused
 *   (MLPB8); a version is never edited (MLPB1).
 * - A new permanent or contract employee gets a probation from the preset in force that day,
 *   with the end date src/lib/probation.ts works out; casual workers get none; a corrected start
 *   date moves an undecided probation.
 * - Decisions: owner and HR only; once (MLPB3); never one's own (MLPB7); an extension is always
 *   refused (MLPB5); "ended" only with the employment ended (MLPB4), through
 *   end_probation_employment; insert-only (MLPB1); each one writes an audit row.
 * - Finance and line managers read no probations; another company reads none.
 * - Reminders: probation_reminders_due is the secret key's only and lists undecided probations
 *   ending within 14 days.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { addDays, lagosToday } from "@/lib/dates";
import { probationEndDate } from "@/lib/probation";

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
let owner: TenantUser;
let other: TenantUser;
const staff = {} as Record<"hr" | "admin" | "finance" | "lineManager", TestUser>;
const today = lagosToday();
let counter = 0;

async function addWorker(orgId: string, fields: Record<string, unknown> = {}): Promise<string> {
  counter += 1;
  const { data, error } = await admin
    .from("workers")
    .insert({
      organisation_id: orgId,
      staff_id: `PB-${String(counter).padStart(4, "0")}`,
      first_name: "Bisi",
      last_name: `Ade ${counter}`,
      employment_type: "permanent",
      start_date: today,
      ...fields,
    } as never)
    .select("id")
    .single();
  expect(error).toBeNull();
  return data!.id;
}

async function probationOf(workerId: string) {
  const { data, error } = await admin
    .from("worker_probations")
    .select("id, starts_on, ends_on, months")
    .eq("worker_id", workerId)
    .maybeSingle();
  expect(error).toBeNull();
  return data;
}

beforeAll(async () => {
  admin = adminClient();
  owner = await createTenantUser("pb-owner", "Coastline Security");
  other = await createTenantUser("pb-other", "Harbour Guards");
  const roles = { hr: "hr", admin: "admin", finance: "finance", lineManager: "line_manager" };
  for (const [key, role] of Object.entries(roles) as [keyof typeof roles, string][]) {
    staff[key] = await createTestUser(`pb-${key}`);
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: staff[key].id,
      role,
    });
    expect(error).toBeNull();
  }
});

afterAll(async () => {
  // Nothing to undo: each run makes its own companies.
});

describe("the probation preset", () => {
  it("is off until set; owner and HR set it from today, admins read it", async () => {
    expect(await addWorker(owner.orgId).then(probationOf)).toBeNull();

    const set = await owner.client.rpc("set_probation_policy", {
      p_organisation_id: owner.orgId,
      p_preset: "three_months",
      p_effective_from: today,
    });
    expect(set.error).toBeNull();

    const read = await staff.admin.client.from("probation_policies").select("preset, months");
    expect(read.error).toBeNull();
    expect(read.data).toEqual([{ preset: "three_months", months: 3 }]);
    for (const who of [staff.finance, staff.lineManager]) {
      const none = await who.client.from("probation_policies").select("id");
      expect(none.data ?? []).toEqual([]);
    }
    expect((await other.client.from("probation_policies").select("id")).data).toEqual([]);
  });

  it("refuses admins, Finance and line managers, a past date and an edited version", async () => {
    for (const who of [staff.admin, staff.finance, staff.lineManager]) {
      const out = await who.client.rpc("set_probation_policy", {
        p_organisation_id: owner.orgId,
        p_preset: "none",
        p_effective_from: addDays(today, 30),
      });
      expect(out.error?.code).toBe("42501");
    }
    const past = await staff.hr.client.rpc("set_probation_policy", {
      p_organisation_id: owner.orgId,
      p_preset: "none",
      p_effective_from: addDays(today, -1),
    });
    expect(past.error?.code).toBe("MLPB8");

    const db = await pgClient();
    try {
      await expect(
        db.query(
          "update public.probation_policies set preset = 'none', months = null where organisation_id = $1",
          [owner.orgId],
        ),
      ).rejects.toMatchObject({ code: "MLPB1" });
      // No extension is ever stored (presets B and C were dropped): the guard clears it.
      const { rows } = await db.query<{ extension_allowed: boolean }>(
        `insert into public.probation_policies
           (organisation_id, preset, months, extension_allowed, effective_from)
         values ($1, 'three_months', 3, true, '2099-01-01')
         returning extension_allowed`,
        [other.orgId],
      );
      expect(rows[0]!.extension_allowed).toBe(false);
    } finally {
      await db.end();
    }
  });

  it("schedules a later version and closes the one before", async () => {
    const later = addDays(today, 60);
    const out = await staff.hr.client.rpc("set_probation_policy", {
      p_organisation_id: owner.orgId,
      p_preset: "none",
      p_effective_from: later,
    });
    expect(out.error).toBeNull();
    const { data } = await admin
      .from("probation_policies")
      .select("preset, effective_from, effective_to")
      .eq("organisation_id", owner.orgId)
      .order("effective_from");
    expect(data).toEqual([
      { preset: "three_months", effective_from: today, effective_to: addDays(later, -1) },
      { preset: "none", effective_from: later, effective_to: null },
    ]);
  });
});

describe("each new employee's probation", () => {
  it("starts on their start date and ends where src/lib/probation.ts says", async () => {
    for (const start of [today, addDays(today, -10), addDays(today, 20)]) {
      const id = await addWorker(owner.orgId, { start_date: start });
      expect(await probationOf(id)).toMatchObject({
        starts_on: start,
        ends_on: probationEndDate(start, 3),
        months: 3,
      });
    }
    // Past its end already: none.
    expect(await addWorker(owner.orgId, { start_date: "2020-01-06" }).then(probationOf)).toBeNull();
    // Casual workers have no probation.
    expect(
      await addWorker(owner.orgId, { employment_type: "casual" }).then(probationOf),
    ).toBeNull();
  });

  it("works out the same end dates as the app, month ends and leap years too", async () => {
    const db = await pgClient();
    try {
      for (const start of ["2026-11-30", "2026-01-31", "2027-11-30", "2028-02-29", "2026-10-01"]) {
        const { rows } = await db.query<{ d: string }>(
          "select private.probation_end_date($1::date, 3)::text as d",
          [start],
        );
        expect(rows[0]!.d, start).toBe(probationEndDate(start, 3));
      }
    } finally {
      await db.end();
    }
  });

  it("moves with a corrected start date until decided; members can't write it", async () => {
    const id = await addWorker(owner.orgId);
    const corrected = addDays(today, 7);
    const { error } = await admin.from("workers").update({ start_date: corrected }).eq("id", id);
    expect(error).toBeNull();
    expect(await probationOf(id)).toMatchObject({
      starts_on: corrected,
      ends_on: probationEndDate(corrected, 3),
    });
    const write = await owner.client
      .from("worker_probations")
      .update({ ends_on: "2099-01-01" })
      .eq("worker_id", id)
      .select("id");
    expect(write.error?.code).toBe("42501");
  });

  it("is read by owner, admin and HR only", async () => {
    const id = await addWorker(owner.orgId);
    for (const who of [owner, staff.admin, staff.hr]) {
      const { data } = await who.client.from("worker_probations").select("id").eq("worker_id", id);
      expect(data).toHaveLength(1);
    }
    for (const who of [staff.finance, staff.lineManager, other]) {
      const { data } = await who.client.from("worker_probations").select("id").eq("worker_id", id);
      expect(data ?? []).toEqual([]);
    }
  });
});

describe("probation decisions", () => {
  it("HR confirms once, with an audit row; never edited or removed", async () => {
    const id = await addWorker(owner.orgId);
    const first = await staff.hr.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "Settled in well",
    });
    expect(first.error).toBeNull();
    const again = await owner.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "",
    });
    expect(again.error?.code).toBe("MLPB3");

    const db = await pgClient();
    try {
      const audit = await db.query("select 1 from public.audit_log where entity_id = $1", [
        first.data,
      ]);
      expect(audit.rowCount).toBeGreaterThan(0);
      await expect(
        db.query("update public.probation_decisions set note = 'x' where id = $1", [first.data]),
      ).rejects.toMatchObject({ code: "MLPB1" });
      await expect(
        db.query("delete from public.probation_decisions where id = $1", [first.data]),
      ).rejects.toMatchObject({ code: "MLPB1" });
    } finally {
      await db.end();
    }
    // A decided probation keeps its dates.
    const before = await probationOf(id);
    await admin
      .from("workers")
      .update({ start_date: addDays(today, 3) })
      .eq("id", id);
    expect(await probationOf(id)).toEqual(before);
  });

  it("refuses admins, Finance, line managers and another company", async () => {
    const id = await addWorker(owner.orgId);
    for (const who of [staff.admin, staff.finance, staff.lineManager, other]) {
      const out = await who.client.rpc("confirm_probation", {
        p_organisation_id: owner.orgId,
        p_worker_id: id,
        p_note: "",
      });
      expect(out.error?.code).toBe("42501");
    }
  });

  it("never lets anyone decide their own probation", async () => {
    const id = await addWorker(owner.orgId);
    const hrSelf = await createTestUser("pb-hr-self");
    const { error } = await insertMembership(admin, {
      organisation_id: owner.orgId,
      user_id: hrSelf.id,
      role: "hr",
      worker_id: id,
    });
    expect(error).toBeNull();
    const confirm = await hrSelf.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "",
    });
    expect(confirm.error?.code).toBe("MLPB7");
    const end = await hrSelf.client.rpc("end_probation_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_end_date: today,
      p_reason: "Leaving",
    });
    expect(end.error?.code).toBe("MLPB7");
  });

  it("always refuses an extension, before and after the end date", async () => {
    const current = await addWorker(owner.orgId);
    // A probation past its end date with no decision (added before it ended).
    const lapsedStart = addDays(today, -95);
    const lapsed = await addWorker(owner.orgId, { start_date: lapsedStart });
    const policy = await admin
      .from("probation_policies")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("preset", "three_months")
      .single();
    const seeded = await admin.from("worker_probations").insert({
      organisation_id: owner.orgId,
      worker_id: lapsed,
      policy_id: policy.data!.id,
      months: 3,
      starts_on: lapsedStart,
      ends_on: probationEndDate(lapsedStart, 3),
    });
    expect(seeded.error).toBeNull();
    for (const workerId of [current, lapsed]) {
      const probation = await probationOf(workerId);
      expect(probation).not.toBeNull();
      const out = await staff.hr.client.from("probation_decisions").insert({
        organisation_id: owner.orgId,
        probation_id: probation!.id,
        worker_id: workerId,
        decision: "extended",
        note: "More time",
        extended_to: addDays(today, 30),
      } as never);
      expect(out.error?.code).toBe("MLPB5");
    }
  });

  it("records 'ended' only with the employment ended, and needs a reason", async () => {
    const id = await addWorker(owner.orgId);
    const probation = await probationOf(id);
    const direct = await owner.client.from("probation_decisions").insert({
      organisation_id: owner.orgId,
      probation_id: probation!.id,
      worker_id: id,
      decision: "ended",
      note: "Not a fit",
    } as never);
    expect(direct.error?.code).toBe("MLPB4");

    const noReason = await owner.client.rpc("end_probation_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_end_date: today,
      p_reason: " ",
    });
    expect(noReason.error?.code).toBe("MLPB6");

    const ended = await owner.client.rpc("end_probation_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_end_date: today,
      p_reason: "Not a fit for night shifts",
    });
    expect(ended.error).toBeNull();
    const { data: worker } = await admin.from("workers").select("status").eq("id", id).single();
    expect(worker?.status).toBe("ended");
    const confirm = await owner.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "",
    });
    expect(confirm.error?.code).toBe("MLPB3");
  });

  it("refuses a note with phone or ID numbers", async () => {
    const id = await addWorker(owner.orgId);
    const out = await owner.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "Call 08031234567",
    });
    expect(out.error?.code).toBe("MLPB6");
  });
});

describe("probation reminders", () => {
  it("are the secret key's only and list undecided probations ending within 14 days", async () => {
    const due = await addWorker(owner.orgId, { start_date: addDays(today, -85) });
    const later = await addWorker(owner.orgId);
    const out = await owner.client.rpc("probation_reminders_due", { p_limit: 100 });
    expect(out.error?.code).toBe("42501");

    const { data, error } = await admin.rpc("probation_reminders_due", { p_limit: 200 });
    expect(error).toBeNull();
    const workers = (data ?? []).map((r) => r.worker_id);
    expect(workers).toContain(due);
    expect(workers).not.toContain(later);
  });
});

describe("security review fixes", () => {
  it("L3: admins see the decision but not the note; owner and HR read notes", async () => {
    const id = await addWorker(owner.orgId);
    const probation = await probationOf(id);
    const confirm = await staff.hr.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "Settled in well",
    });
    expect(confirm.error).toBeNull();

    // No member selects the note column, whatever their role.
    for (const who of [owner, staff.hr, staff.admin]) {
      const direct = await who.client
        .from("probation_decisions")
        .select("note")
        .eq("id", confirm.data!);
      expect(direct.error?.code).toBe("42501");
    }
    const seen = await staff.admin.client
      .from("probation_decisions")
      .select("id, decision, decided_on")
      .eq("id", confirm.data!);
    expect(seen.data).toEqual([{ id: confirm.data, decision: "confirmed", decided_on: today }]);

    const ask = (who: { client: Client }) =>
      who.client.rpc("probation_decision_notes", {
        p_organisation_id: owner.orgId,
        p_probation_ids: [probation!.id],
      });
    for (const who of [owner, staff.hr]) {
      const { data, error } = await ask(who);
      expect(error).toBeNull();
      expect(data).toEqual([
        { id: confirm.data, probation_id: probation!.id, note: "Settled in well" },
      ]);
    }
    for (const who of [staff.admin, staff.finance, staff.lineManager, other]) {
      const { data, error } = await ask(who);
      expect(error).toBeNull();
      expect(data).toEqual([]);
    }
  });

  it("L1: open_probations and open_probation_counts filter undecided ones in the database", async () => {
    const overdueStart = addDays(today, -95);
    const overdue = await addWorker(owner.orgId, { start_date: overdueStart });
    const policy = await admin
      .from("probation_policies")
      .select("id")
      .eq("organisation_id", owner.orgId)
      .eq("preset", "three_months")
      .single();
    expect(
      (
        await admin.from("worker_probations").insert({
          organisation_id: owner.orgId,
          worker_id: overdue,
          policy_id: policy.data!.id,
          months: 3,
          starts_on: overdueStart,
          ends_on: probationEndDate(overdueStart, 3),
        })
      ).error,
    ).toBeNull();
    const soon = await addWorker(owner.orgId, { start_date: addDays(today, -85) });
    const decided = await addWorker(owner.orgId, { start_date: addDays(today, -85) });
    expect(
      (
        await owner.client.rpc("confirm_probation", {
          p_organisation_id: owner.orgId,
          p_worker_id: decided,
          p_note: "",
        })
      ).error,
    ).toBeNull();
    const until = addDays(today, 14);

    const { data: rows, error } = await staff.hr.client.rpc("open_probations", {
      p_organisation_id: owner.orgId,
      p_until: until,
      p_limit: 1000,
    });
    expect(error).toBeNull();
    const listed = (rows ?? []).map((r) => r.worker_id);
    expect(listed).toEqual(expect.arrayContaining([overdue, soon]));
    expect(listed).not.toContain(decided);
    for (const r of rows ?? []) expect(r.ends_on <= until).toBe(true);
    const ends = (rows ?? []).map((r) => r.ends_on);
    expect(ends).toEqual([...ends].sort());

    const counts = await staff.hr.client.rpc("open_probation_counts", {
      p_organisation_id: owner.orgId,
      p_today: today,
      p_from: today,
      p_until: until,
    });
    expect(counts.error).toBeNull();
    const c = counts.data![0]!;
    expect(Number(c.overdue) + Number(c.in_window)).toBe(rows!.length);
    expect(Number(c.overdue)).toBeGreaterThanOrEqual(1);

    // Another company and roles without the read get nothing.
    for (const who of [other, staff.finance, staff.lineManager]) {
      const out = await who.client.rpc("open_probations", {
        p_organisation_id: owner.orgId,
        p_until: until,
        p_limit: 1000,
      });
      expect(out.data ?? []).toEqual([]);
    }
  });
});

describe("probation words in the audit log (owner, 4 Dec 2026, FU.1)", () => {
  interface AuditRow {
    id: string;
    action: string;
    before: Record<string, unknown> | null;
    after: Record<string, unknown> | null;
    reason: string | null;
  }

  async function auditRows(who: { client: Client }, entityId: string): Promise<AuditRow[]> {
    const { data, error } = await who.client
      .from("audit_log")
      .select("id, action, before, after, reason")
      .eq("organisation_id", owner.orgId)
      .eq("entity_id", entityId);
    expect(error).toBeNull();
    return (data ?? []) as AuditRow[];
  }

  /** Writes audit rows as they were before FU.1: triggers off for this transaction only. */
  async function legacyAudit(
    rows: { action: string; entity: string; entityId: string; after: object; reason?: string }[],
  ) {
    const db = await pgClient();
    try {
      await db.query("begin");
      // The trigger fires even as a replica (security review L4)...
      await db.query("set local session_replication_role = replica");
      await db.query(
        `insert into public.audit_log (organisation_id, action, entity, entity_id, after, reason)
         values ($1, 'probation.note_test', 'workers', $2, $3, 'Replica words')`,
        [owner.orgId, rows[0]!.entityId, JSON.stringify({ note: "Replica words" })],
      );
      const replica = await db.query<{ after: unknown; reason: string | null }>(
        "select after, reason from public.audit_log where action = 'probation.note_test' and entity_id = $1",
        [rows[0]!.entityId],
      );
      expect(JSON.stringify(replica.rows)).not.toContain("Replica words");
      await db.query("rollback");
      // ...so the rows written before FU.1 are made with the trigger off, in this transaction only.
      await db.query("begin");
      await db.query("alter table public.audit_log disable trigger audit_log_hide_probation_notes");
      for (const r of rows) {
        await db.query(
          `insert into public.audit_log (organisation_id, action, entity, entity_id, after, reason)
           values ($1, $2, $3, $4, $5, $6)`,
          [owner.orgId, r.action, r.entity, r.entityId, JSON.stringify(r.after), r.reason ?? null],
        );
      }
      await db.query(
        "alter table public.audit_log enable always trigger audit_log_hide_probation_notes",
      );
      await db.query("commit");
    } finally {
      await db.end();
    }
  }

  it("keeps a decision's note out of the audit row; admins still see that it happened", async () => {
    const id = await addWorker(owner.orgId);
    const confirm = await staff.hr.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_note: "Settled in well on nights",
    });
    expect(confirm.error).toBeNull();
    for (const who of [owner, staff.admin]) {
      const rows = await auditRows(who, confirm.data!);
      expect(rows.length).toBeGreaterThan(0);
      for (const row of rows) {
        expect(JSON.stringify(row)).not.toContain("Settled in well");
        expect(row.after).toMatchObject({ decision: "confirmed", note_hidden: true });
        expect(row.after).not.toHaveProperty("note");
      }
    }
    // A confirmation with no note says nothing was hidden.
    const quiet = await addWorker(owner.orgId);
    const bare = await owner.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: quiet,
      p_note: "",
    });
    expect(bare.error).toBeNull();
    const [row] = await auditRows(owner, bare.data!);
    expect(row?.after).toMatchObject({ note_hidden: false });
    // The words stay in the decision, for owner and HR.
    const probation = await probationOf(id);
    const notes = await staff.hr.client.rpc("probation_decision_notes", {
      p_organisation_id: owner.orgId,
      p_probation_ids: [probation!.id],
    });
    expect(notes.data?.[0]?.note).toBe("Settled in well on nights");
  });

  it("hides the reason of ending employment during probation, from any path", async () => {
    const id = await addWorker(owner.orgId);
    const ended = await owner.client.rpc("end_probation_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: id,
      p_end_date: today,
      p_reason: "Missed three night shifts",
    });
    expect(ended.error).toBeNull();
    // The event as an older app wrote it, reason and all: the database hides it.
    const event = await owner.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "people.employment_ended",
      p_entity: "workers",
      p_entity_id: id,
      p_before: null as never,
      p_after: { end_date: today, reason: "Missed three night shifts" },
      p_reason: "Missed three night shifts",
    });
    expect(event.error).toBeNull();
    for (const who of [owner, staff.admin]) {
      const rows = [...(await auditRows(who, id)), ...(await auditRows(who, ended.data!))];
      expect(JSON.stringify(rows)).not.toContain("Missed three night shifts");
      const logged = rows.find((r) => r.action === "people.employment_ended");
      expect(logged).toMatchObject({ reason: null });
      expect(logged?.after).toMatchObject({
        end_date: today,
        reason_hidden: true,
        probation: true,
      });
      expect(rows.some((r) => r.action === "probation_decisions.insert")).toBe(true);
    }

    // A later ending (employed again, then ended on the employee page) keeps its reason; one
    // that names the decision is still hidden (security review L4). The decision is moved back
    // 30 days with its guard off, in this transaction only.
    const db = await pgClient();
    try {
      await db.query("begin");
      await db.query(
        "alter table public.probation_decisions disable trigger probation_decisions_immutable",
      );
      await db.query(
        "update public.probation_decisions set decided_on = decided_on - 30 where id = $1",
        [ended.data],
      );
      await db.query(
        "alter table public.probation_decisions enable trigger probation_decisions_immutable",
      );
      await db.query("commit");
    } finally {
      await db.end();
    }
    const later = (after: Record<string, unknown>, reason: string) =>
      owner.client.rpc("log_audit", {
        p_organisation_id: owner.orgId,
        p_action: "people.employment_ended",
        p_entity: "workers",
        p_entity_id: id,
        p_before: null as never,
        p_after: after as never,
        p_reason: reason,
      });
    expect((await later({ end_date: today }, "Second contract ended")).error).toBeNull();
    expect(
      (await later({ end_date: today, probation_decision_id: ended.data }, "Linked words")).error,
    ).toBeNull();
    const again = JSON.stringify(await auditRows(owner, id));
    expect(again).toContain("Second contract ended");
    expect(again).not.toContain("Linked words");
    // Slice 2.6b: why someone left is for owners, super admins and HR (L2.14), so an admin doesn't read
    // it in the log either.
    expect(JSON.stringify(await auditRows(staff.admin, id))).not.toContain("Second contract ended");
    // Any probation.* event loses its note and reason too.
    const custom = await owner.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "probation.reminder_checked",
      p_entity: "workers",
      p_entity_id: id,
      p_before: null as never,
      p_after: { note: "Private words" } as never,
      p_reason: "Private words",
    });
    expect(custom.error).toBeNull();
    expect(JSON.stringify(await auditRows(owner, id))).not.toContain("Private words");

    // Ending employment on the employee page (no probation decision) keeps its reason.
    const plain = await addWorker(owner.orgId);
    const plainEvent = await owner.client.rpc("log_audit", {
      p_organisation_id: owner.orgId,
      p_action: "people.employment_ended",
      p_entity: "workers",
      p_entity_id: plain,
      p_before: null as never,
      p_after: { end_date: today },
      p_reason: "Resigned",
    });
    expect(plainEvent.error).toBeNull();
    const [kept] = (await auditRows(staff.admin, plain)).filter(
      (r) => r.action === "people.employment_ended",
    );
    expect(kept?.reason).toBe("Resigned");
  });

  it("shows admins none of the older rows that still hold the words; owners still read them", async () => {
    const confirmed = await addWorker(owner.orgId);
    const confirm = await owner.client.rpc("confirm_probation", {
      p_organisation_id: owner.orgId,
      p_worker_id: confirmed,
      p_note: "",
    });
    expect(confirm.error).toBeNull();
    const endedId = await addWorker(owner.orgId);
    const end = await owner.client.rpc("end_probation_employment", {
      p_organisation_id: owner.orgId,
      p_worker_id: endedId,
      p_end_date: today,
      p_reason: "Not a fit",
    });
    expect(end.error).toBeNull();
    await legacyAudit([
      {
        action: "probation_decisions.insert",
        entity: "probation_decisions",
        entityId: confirm.data!,
        after: { decision: "confirmed", note: "Old words" },
      },
      {
        action: "people.employment_ended",
        entity: "workers",
        entityId: endedId,
        after: { end_date: today },
        reason: "Old reason",
      },
      // Someone whose probation didn't end with the employment: their row stays for the owner, and
      // since slice 2.6b an admin reads nobody's reason for leaving (as on screen, L2.14).
      {
        action: "people.employment_ended",
        entity: "workers",
        entityId: confirmed,
        after: { end_date: today },
        reason: "Moved away",
      },
    ]);
    const adminSees = JSON.stringify([
      ...(await auditRows(staff.admin, confirm.data!)),
      ...(await auditRows(staff.admin, endedId)),
    ]);
    expect(adminSees).not.toContain("Old words");
    expect(adminSees).not.toContain("Old reason");
    const ownerSees = JSON.stringify([
      ...(await auditRows(owner, confirm.data!)),
      ...(await auditRows(owner, endedId)),
    ]);
    expect(ownerSees).toContain("Old words");
    expect(ownerSees).toContain("Old reason");
    expect(JSON.stringify(await auditRows(owner, confirmed))).toContain("Moved away");
    expect(JSON.stringify(await auditRows(staff.admin, confirmed))).not.toContain("Moved away");
  });
});
