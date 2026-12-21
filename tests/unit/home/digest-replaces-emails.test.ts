/**
 * Slice 11.14: the five separate manager emails the morning email replaces (certificate digest,
 * low stock, probation reminder, overdue task reminder, leave request to the line manager) skip
 * a manager who has the morning email on and gets its row, and still go to everyone else. HR's
 * leave step 2 and the leave-cover email are not replaced.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdmin, type Row } from "./fake-admin";

const state = vi.hoisted(() => ({ admin: null as unknown, sent: [] as { to: string }[] }));

vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => state.admin }));
vi.mock("@/server/email/send", () => ({
  sendEmail: vi.fn(async (input: { to: string }) => {
    state.sent.push(input);
    return { status: "sent", id: "x" };
  }),
}));
vi.mock("@/server/workforce/notify", () => ({ notifyWorker: vi.fn(async () => undefined) }));

import { addDays, todayIn } from "@/lib/dates";
import type { DigestCoverage } from "@/server/home/daily-digest";
import { digestRef } from "@/server/home/daily-digest";
import { runCertificateDigest } from "@/server/people/certificate-digest";
import { runLowStockDigest } from "@/server/materials/low-stock-digest";
import { notifyLeaveDeciders } from "@/server/people/leave-notices";
import { runProbationReminders } from "@/server/people/probation-reminders";
import { runTaskReminders } from "@/server/projects/task-reminders";

const ORG_ID = "00000000-0000-4000-8000-000000000001";
const REQ_ID = "00000000-0000-4000-8000-0000000000aa";

const ORG: Row = {
  id: ORG_ID,
  name: "Acme Ltd",
  timezone: "Africa/Lagos",
  pay_cycle_start_day: 20,
  shifts_enabled: true,
  people_enabled: true,
  payroll_enabled: true,
  projects_enabled: true,
  revenue_enabled: true,
  costs_enabled: true,
  stores_enabled: true,
  app_mode: "full",
};

const mem = (user_id: string, role: string, extra: Row = {}): Row => ({
  id: `mem-${user_id}`,
  user_id,
  organisation_id: ORG_ID,
  role,
  packs: [role],
  custom_role_id: null,
  worker_id: null,
  payroll_approver_confirmed_at: null,
  ...extra,
});

const OFF = (user_id: string): Row => ({
  id: `p-${user_id}`,
  user_id,
  organisation_id: ORG_ID,
  daily_email: false,
  set_at: "2026-12-01",
});

const USERS = {
  u1: { email: "owner@example.test" },
  u2: { email: "lm@example.test" },
  u3: { email: "hr@example.test" },
  u4: { email: "ops@example.test" },
};

function setup(
  members: Row[],
  prefs: Row[],
  rpc: Parameters<typeof fakeAdmin>[0]["rpc"],
  extraTables: Record<string, Row[]> = {},
) {
  const claims: Record<string, unknown>[] = [];
  const admin = fakeAdmin({
    tables: {
      organisations: [ORG],
      memberships: members,
      custom_roles: [],
      manager_email_preferences: prefs,
      ...extraTables,
    },
    rpc: {
      ...rpc,
      claim_manager_email: (args) => {
        claims.push(args);
        return { data: true };
      },
    },
    users: USERS,
  });
  state.admin = admin.client;
  return { claims, admin };
}

beforeEach(() => {
  state.sent = [];
});

/** What the morning run noted it carried: `{ u1: ["cert_expiring"] }`. */
const covering = (notes: Record<string, string[]>): DigestCoverage =>
  new Map([
    [ORG_ID, new Map(Object.entries(notes).map(([u, keys]) => [u, new Set(keys)]))],
  ]) as DigestCoverage;

describe("certificate digest", () => {
  const row = {
    organisation_id: ORG_ID,
    today: "2026-12-22",
    entering: 1,
    expired_today: 0,
    expiring: 3,
    expired: 0,
    waiting: 0,
    waiting_new: 0,
  };
  const rpc = { certificate_digest_counts: () => ({ data: [row] }) };

  it("skips a manager the morning email really reached with this news, and emails the rest", async () => {
    // u1 (owner) got the morning email with the certificates row; u3 (HR) switched it off.
    setup([mem("u1", "owner"), mem("u3", "hr")], [OFF("u3")], rpc);
    const result = await runCertificateDigest({ coverage: covering({ u1: ["cert_expiring"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["hr@example.test"]);
    expect(result.emailed).toBe(1);
  });

  it("emails everyone, as before, when every manager has switched the morning email off", async () => {
    setup([mem("u1", "owner"), mem("u3", "hr")], [OFF("u1"), OFF("u3")], rpc);
    await runCertificateDigest({ coverage: covering({}) });
    expect(state.sent.map((m) => m.to).sort()).toEqual(["hr@example.test", "owner@example.test"]);
  });

  it("emails everyone, as before, when the morning run noted nothing (it failed or ran out of time)", async () => {
    setup([mem("u1", "owner"), mem("u3", "hr")], [], rpc);
    await runCertificateDigest({ coverage: covering({}) });
    expect(state.sent.map((m) => m.to).sort()).toEqual(["hr@example.test", "owner@example.test"]);
    state.sent = [];
    // And with no note passed at all.
    await runCertificateDigest();
    expect(state.sent).toHaveLength(2);
  });

  it("emails a manager whose morning email went without a certificates row", async () => {
    setup([mem("u1", "owner")], [], rpc);
    await runCertificateDigest({ coverage: covering({ u1: ["leave"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["owner@example.test"]);
  });

  it("sends nothing, and claims nothing, when the morning email reached everyone with it", async () => {
    const s = setup([mem("u1", "owner"), mem("u3", "hr")], [], rpc);
    const result = await runCertificateDigest({
      coverage: covering({ u1: ["cert_expiring"], u3: ["cert_expiring", "leave"] }),
    });
    expect(state.sent).toHaveLength(0);
    expect(s.claims).toHaveLength(0);
    expect(result.skipped).toBe(1);
  });
});

describe("low-stock digest", () => {
  const rpc = {
    low_stock_digest_rows: () => ({
      data: [
        {
          organisation_id: ORG_ID,
          today: "2026-12-22",
          store_id: "s1",
          store_name: "Main",
          keeper_user_id: null,
          item_name: "Gloves",
        },
      ],
    }),
  };

  it("skips an operations manager the morning email covers", async () => {
    setup([mem("u4", "ops_manager"), mem("u1", "owner")], [], rpc);
    // The owner isn't an operations manager, so only u4 was ever a recipient.
    await runLowStockDigest({ coverage: covering({ u4: ["low_stock"] }) });
    expect(state.sent).toHaveLength(0);
  });

  it("emails an operations manager who switched it off", async () => {
    setup([mem("u4", "ops_manager")], [OFF("u4")], rpc);
    await runLowStockDigest({ coverage: covering({}) });
    expect(state.sent.map((m) => m.to)).toEqual(["ops@example.test"]);
  });
});

describe("probation reminder", () => {
  const rpc = {
    probation_reminders_due: () => ({
      data: [
        {
          organisation_id: ORG_ID,
          probation_id: "pb1",
          worker_id: "w1",
          first_name: "Ada",
          last_name: "Obi",
          staff_id: "S-1",
          starts_on: "2026-09-22",
          ends_on: "2026-12-30",
        },
      ],
    }),
  };

  it("records the reminder but sends nothing when HR's morning email carried a probations row", async () => {
    const s = setup([mem("u3", "hr"), mem("u1", "owner")], [], rpc);
    const result = await runProbationReminders({ coverage: covering({ u3: ["probations"] }) });
    expect(state.sent).toHaveLength(0);
    // One place claimed so the list of due reminders moves on.
    expect(s.claims).toHaveLength(1);
    expect(s.claims[0]).toMatchObject({ p_kind: "probation_due", p_recipients: 1 });
    expect(result.emailed).toBe(0);
  });

  it("emails HR as before when they switched it off", async () => {
    setup([mem("u3", "hr")], [OFF("u3")], rpc);
    await runProbationReminders({ coverage: covering({}) });
    expect(state.sent.map((m) => m.to)).toEqual(["hr@example.test"]);
  });

  it("still emails HR when their morning email went without a probations row (review M3)", async () => {
    setup([mem("u3", "hr")], [], rpc);
    await runProbationReminders({ coverage: covering({ u3: ["leave", "tasks"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["hr@example.test"]);
  });

  it("emails the owner when HR gets the morning email but the employee is that HR's own record", async () => {
    // The only HR is the employee: the old pick goes to the owner, and the owner's morning email
    // (counted per probation by the database) carries it only if the owner has the row.
    const members = [mem("u3", "hr", { worker_id: "w1" }), mem("u1", "owner")];
    setup(members, [], rpc);
    await runProbationReminders({ coverage: covering({ u3: ["probations"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["owner@example.test"]);
  });

  it("emails the owner when the only HR has a custom role that hides People", async () => {
    const members = [
      mem("u3", "custom", { packs: ["hr"], custom_role_id: "cr1" }),
      mem("u1", "owner"),
    ];
    setup(members, [], rpc, {
      custom_roles: [{ id: "cr1", organisation_id: ORG_ID, areas: ["payroll"] }],
    });
    await runProbationReminders({ coverage: covering({ u3: ["probations"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["owner@example.test"]);
  });
});

describe("overdue task reminder", () => {
  const task = (assignee: string) => ({
    reminder_id: `r-${assignee}`,
    organisation_id: ORG_ID,
    task_id: `t-${assignee}`,
    title: "Order stock",
    project_name: "Fit-out",
    due_date: "2026-12-10",
    assignee_membership_id: `mem-${assignee}`,
    assignee_user_id: assignee,
    assignee_worker_id: null,
  });

  it("skips a manager the morning email covers and emails one who switched it off", async () => {
    setup([mem("u1", "owner"), mem("u3", "hr")], [OFF("u3")], {
      claim_project_task_reminders: () => ({ data: [task("u1"), task("u3")] }),
    });
    const result = await runTaskReminders({ coverage: covering({ u1: ["tasks"] }) });
    expect(state.sent.map((m) => m.to)).toEqual(["hr@example.test"]);
    expect(result.managersEmailed).toBe(1);
  });
});

describe("leave request emails", () => {
  const today = todayIn("Africa/Lagos");
  // Leave starting well ahead (a week), so the morning email may stand in for the separate one.
  const request = (status: string, start = addDays(today, 7)): Row => ({
    id: REQ_ID,
    organisation_id: ORG_ID,
    worker_id: "w1",
    start_date: start,
    end_date: addDays(start, 2),
    days: 3,
    status,
    leave_types: { name: "Annual", counting: "working_days" },
    workers: {
      first_name: "Ada",
      last_name: "Obi",
      line_manager_membership_id: "mem-u2",
      line_manager_worker_id: null,
    },
    organisations: { name: "Acme Ltd" },
  });

  const digestRow = (user: string, day: string): Row => ({
    organisation_id: ORG_ID,
    kind: "daily_digest",
    ref_id: digestRef(ORG_ID, day, user),
  });

  it("skips the line manager whose morning email for today is already recorded (step 1)", async () => {
    const s = setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      {
        leave_requests: [request("pending_line_manager")],
        manager_emails: [digestRow("u2", today)],
      },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(0);
    expect(state.sent).toHaveLength(0);
    expect(s.claims).toHaveLength(0);
  });

  it("emails the line manager when today's morning email hasn't gone yet (when in doubt, send)", async () => {
    setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      { leave_requests: [request("pending_line_manager")], manager_emails: [] },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(1);
    expect(state.sent.map((m) => m.to)).toEqual(["lm@example.test"]);
  });

  it("emails the line manager when only an earlier day's morning email is recorded", async () => {
    setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      {
        leave_requests: [request("pending_line_manager")],
        manager_emails: [digestRow("u2", "2020-01-01")],
      },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(1);
  });

  it("emails the line manager when the record can't be read (fails open)", async () => {
    // No manager_emails table in the stand-in: the read throws.
    setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      { leave_requests: [request("pending_line_manager")] },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(1);
  });

  it("never spares the email for urgent leave: starting within 2 days, today or already started", async () => {
    for (const offset of [2, 1, 0, -3]) {
      state.sent = [];
      setup(
        [mem("u2", "line_manager"), mem("u3", "hr")],
        [],
        {},
        {
          leave_requests: [request("pending_line_manager", addDays(today, offset))],
          manager_emails: [digestRow("u2", today)],
        },
      );
      expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(1);
      expect(state.sent.map((m) => m.to)).toEqual(["lm@example.test"]);
    }
  });

  it("still spares it for leave starting 3 days ahead, the first day that can wait", async () => {
    setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      {
        leave_requests: [request("pending_line_manager", addDays(today, 3))],
        manager_emails: [digestRow("u2", today)],
      },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "line_manager")).toBe(0);
    expect(state.sent).toHaveLength(0);
  });

  it("keeps HR's step 2 email immediate even with the morning email on", async () => {
    setup(
      [mem("u2", "line_manager"), mem("u3", "hr")],
      [],
      {},
      { leave_requests: [request("pending_hr")], manager_emails: [digestRow("u2", today)] },
    );
    expect(await notifyLeaveDeciders(ORG_ID, REQ_ID, "hr")).toBe(1);
    expect(state.sent.map((m) => m.to)).toEqual(["hr@example.test"]);
  });
});
