/**
 * Slice 11.14: the 06:00 morning-email run and the rule that spares a manager the emails it
 * replaces, against an in-memory stand-in for the secret-key client. The counts themselves come
 * from the database function (tests/rls/manager-email-preferences.test.ts checks them there).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdmin, type FakeAdminOptions, type Row } from "./fake-admin";

const state = vi.hoisted(() => ({ admin: null as unknown, sent: [] as unknown[] }));

vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => state.admin }));
vi.mock("@/server/email/send", () => ({
  sendEmail: vi.fn(async (input: unknown) => {
    state.sent.push(input);
    return { status: "sent", id: "x" };
  }),
}));

import { runDailyDigest, usersCoveredByDigest } from "@/server/home/daily-digest";

const ORG: Row = {
  id: "org1",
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

const member = (user_id: string, role: string, packs = [role]): Row => ({
  user_id,
  organisation_id: "org1",
  role,
  packs,
  custom_role_id: null,
  payroll_approver_confirmed_at: null,
});

interface Scenario {
  claimed: Set<string>;
  claimArgs: Record<string, unknown>[];
  admin: ReturnType<typeof fakeAdmin>;
}

function scenario(
  over: {
    counts?: (userId: string, keys: string[]) => Record<string, number> | "error";
    claim?: (args: Record<string, unknown>) => boolean;
    prefs?: Row[];
    members?: Row[];
    users?: FakeAdminOptions["users"];
    orgs?: Row[];
  } = {},
): Scenario {
  const claimed = new Set<string>();
  const claimArgs: Record<string, unknown>[] = [];
  const admin = fakeAdmin({
    tables: {
      organisations: over.orgs ?? [ORG],
      memberships: over.members ?? [
        member("u1", "owner"),
        member("u2", "line_manager"),
        member("u3", "hr"),
        member("u9", "worker"),
      ],
      custom_roles: [],
      manager_email_preferences: over.prefs ?? [
        {
          id: "p1",
          user_id: "u3",
          organisation_id: "org1",
          daily_email: false,
          set_at: "2026-12-01",
        },
      ],
    },
    rpc: {
      daily_digest_facts: (args) => {
        const keys = args.p_keys as string[];
        const result = (over.counts ?? defaultCounts)(args.p_user_id as string, keys);
        if (result === "error") return { data: null, error: { code: "XX000" } };
        return { data: result };
      },
      claim_manager_email: (args) => {
        claimArgs.push(args);
        const ref = String(args.p_ref_id);
        if (claimed.has(ref)) return { data: false };
        if (over.claim && !over.claim(args)) return { data: false };
        claimed.add(ref);
        return { data: true };
      },
    },
    users: over.users ?? {
      u1: { email: "owner@example.test" },
      u2: { email: "lm@example.test" },
      u3: { email: "hr@example.test" },
    },
  });
  state.admin = admin.client;
  return { claimed, claimArgs, admin };
}

/** Every requested count zero, except what the scenario says. */
const defaultCounts = (userId: string, keys: string[]) => {
  const out: Record<string, number> = {};
  for (const k of keys) {
    if (k === "timesheets") {
      out.timesheets_last = 0;
      out.timesheets_this = userId === "u2" ? 2 : 0;
    } else if (k === "cert_expiring") {
      out.cert_expiring = 0;
      out.cert_expired = 0;
    } else out[k] = 0;
  }
  if (userId === "u1" && "leave" in out) out.leave = 3;
  if (userId === "u1" && "low_stock" in out) out.low_stock = 1;
  return out;
};

beforeEach(() => {
  state.sent = [];
});

describe("runDailyDigest", () => {
  it("emails each manager with something waiting, once, and nobody else", async () => {
    const s = scenario();
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    // u1: leave and low stock; u2: timesheet days; u3 switched it off; u9 is a worker.
    expect(state.sent).toHaveLength(2);
    const sent = state.sent as {
      to: string;
      subject: string;
      idempotencyKey: string;
      tags: unknown;
    }[];
    expect(sent.map((m) => m.to).sort()).toEqual(["lm@example.test", "owner@example.test"]);
    expect(sent.find((m) => m.to === "owner@example.test")!.subject).toBe(
      "Today at Acme Ltd: 2 things need you",
    );
    expect(sent.find((m) => m.to === "lm@example.test")!.subject).toBe(
      "Today at Acme Ltd: 1 thing needs you",
    );
    for (const m of sent) {
      expect(m.idempotencyKey).toMatch(/^daily-digest\//);
      expect(m.tags).toEqual([{ name: "type", value: "daily_digest" }]);
    }
    expect(result).toMatchObject({ emailed: 2, failed: 0, outOfTime: false });
    expect(s.claimArgs).toHaveLength(2);
  });

  it("asks only for the counts a person's role allows", async () => {
    const s = scenario();
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    const asked = (id: string) =>
      new Set(
        s.admin.calls.rpc.find((c) => c.name === "daily_digest_facts" && c.args.p_user_id === id)!
          .args.p_keys as string[],
      );
    expect(asked("u1").has("pay_runs")).toBe(true);
    expect(asked("u2").has("pay_runs")).toBe(false);
    expect(asked("u2").has("timesheets")).toBe(true);
    expect(asked("u2").has("probations")).toBe(false);
    // The switched-off manager and the worker are never even counted.
    expect(
      s.admin.calls.rpc.some(
        (c) => c.name === "daily_digest_facts" && ["u3", "u9"].includes(String(c.args.p_user_id)),
      ),
    ).toBe(false);
  });

  it("claims one place a person under the digest's own ceilings, inside the shared caps", async () => {
    const s = scenario();
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    for (const args of s.claimArgs) {
      expect(args).toMatchObject({
        p_organisation_id: "org1",
        p_kind: "daily_digest",
        p_recipients: 1,
        p_org_cap: 20,
        p_global_cap: 60,
      });
    }
  });

  it("sends nothing when the caps refuse the claim", async () => {
    scenario({ claim: () => false });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.emailed).toBe(0);
    expect(result.skipped).toBe(2);
  });

  it("sends nothing the second time the same day", async () => {
    const s = scenario();
    const now = () => Date.UTC(2026, 11, 22, 6, 0);
    await runDailyDigest({ now });
    state.sent = [];
    state.admin = s.admin.client;
    const again = await runDailyDigest({ now });
    expect(state.sent).toHaveLength(0);
    expect(again.emailed).toBe(0);
  });

  it("sends nothing when nothing is waiting", async () => {
    scenario({ counts: (_u, keys) => Object.fromEntries(keys.map((k) => [k, 0])) });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.emailed).toBe(0);
  });

  it("skips a manager with no confirmed address and one the database no longer counts", async () => {
    scenario({
      users: {
        u1: { email: "owner@example.test", confirmed: false },
        u2: { email: "lm@example.test" },
      },
      counts: (userId, keys) => (userId === "u2" ? {} : defaultCounts(userId, keys)),
    });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.emailed).toBe(0);
  });

  it("keeps going when one person's counts fail, and says so", async () => {
    scenario({
      counts: (userId, keys) => (userId === "u1" ? "error" : defaultCounts(userId, keys)),
    });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect((state.sent as { to: string }[]).map((m) => m.to)).toEqual(["lm@example.test"]);
    expect(result.failed).toBe(1);
  });

  it("stops starting companies when out of time", async () => {
    scenario();
    let t = 0;
    const result = await runDailyDigest({ startedAt: 0, budgetMs: 10, now: () => (t += 20) });
    expect(result.outOfTime).toBe(true);
    expect(state.sent).toHaveLength(0);
  });

  it("emails a manager with nothing else to show the people-side rows only if their role has them", async () => {
    scenario({
      counts: (userId, keys) => {
        const out = defaultCounts(userId, keys);
        if (userId === "u3") out.probations = 2;
        return out;
      },
      prefs: [],
    });
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    const hr = (
      state.sent as { to: string; react: { props: { rows: { title: string }[] } } }[]
    ).find((m) => m.to === "hr@example.test")!;
    expect(hr.react.props.rows.map((r) => r.title)).toEqual(["Probations"]);
  });
});

describe("usersCoveredByDigest", () => {
  it("spares the managers who get the email with that row, and nobody else", async () => {
    scenario();
    const covered = await usersCoveredByDigest("org1", ["u1", "u2", "u3"], "leave_step1");
    // u3 switched it off, u2 and u1 have the leave row.
    expect([...covered].sort()).toEqual(["u1", "u2"]);
  });

  it("doesn't spare a manager whose digest has no row for that email", async () => {
    scenario();
    // A line manager has no certificate row; the owner does.
    const covered = await usersCoveredByDigest("org1", ["u1", "u2"], "certificate_digest");
    expect([...covered]).toEqual(["u1"]);
  });

  it("doesn't spare the low-stock email in Simple mode, where the row isn't carried", async () => {
    scenario({ orgs: [{ ...ORG, app_mode: "simple" }] });
    expect((await usersCoveredByDigest("org1", ["u1"], "low_stock_digest")).size).toBe(0);
  });

  it("spares nobody when the company has more managers than the digest can email", async () => {
    const members = Array.from({ length: 25 }, (_, i) =>
      member(`m${String(i).padStart(2, "0")}`, "owner"),
    );
    scenario({ members, prefs: [] });
    const all = members.map((m) => String(m.user_id));
    const covered = await usersCoveredByDigest("org1", all, "leave_step1");
    expect(covered.size).toBe(20);
    expect(covered.has("m00")).toBe(true);
    expect(covered.has("m24")).toBe(false);
  });

  it("fails open: a read that fails spares nobody", async () => {
    state.admin = {
      from: () => {
        throw new Error("down");
      },
    };
    const covered = await usersCoveredByDigest("org1", ["u1"], "leave_step1");
    expect(covered.size).toBe(0);
  });

  it("answers an empty list without reading anything", async () => {
    state.admin = null;
    expect((await usersCoveredByDigest("org1", [], "leave_step1")).size).toBe(0);
  });
});
