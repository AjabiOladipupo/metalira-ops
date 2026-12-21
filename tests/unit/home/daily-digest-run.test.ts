/**
 * Slice 11.14: the 06:00 morning-email run and the rule that spares a manager the emails it
 * replaces, against an in-memory stand-in for the secret-key client. The counts themselves come
 * from the database function (tests/rls/manager-email-preferences.test.ts checks them there).
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

import { fakeAdmin, type FakeAdminOptions, type Row } from "./fake-admin";

const state = vi.hoisted(() => ({
  admin: null as unknown,
  sent: [] as unknown[],
  sendStatus: "sent" as "sent" | "skipped" | "throws",
}));

vi.mock("@/server/supabase/admin", () => ({ createAdminSupabase: () => state.admin }));
vi.mock("@/server/email/send", () => ({
  sendEmail: vi.fn(async (input: unknown) => {
    if (state.sendStatus === "throws") throw new Error("Resend is down");
    if (state.sendStatus === "skipped") return { status: "skipped", reason: "no_api_key" };
    state.sent.push(input);
    return { status: "sent", id: "x" };
  }),
}));

import { addDays, todayIn } from "@/lib/dates";
import {
  createDigestCoverage,
  digestPlatformCap,
  digestRef,
  runDailyDigest,
  usersCoveredByDigest,
} from "@/server/home/daily-digest";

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
  /** References recorded (the claim rows of kind daily_digest). */
  claimed: Set<string>;
  /** Every call to the digest's own claim. */
  claimArgs: Record<string, unknown>[];
  admin: ReturnType<typeof fakeAdmin>;
}

function scenario(
  over: {
    counts?: (userId: string, keys: string[]) => Record<string, number> | "error";
    /** Whether the database would grant a claim (the ceiling). */
    claim?: (args: Record<string, unknown>) => boolean;
    hold?: string | null;
    prefs?: Row[];
    members?: Row[];
    users?: FakeAdminOptions["users"];
    orgs?: Row[];
    roles?: Row[];
    /** Morning emails already recorded. */
    emails?: Row[];
  } = {},
): Scenario {
  const claimed = new Set<string>();
  const claimArgs: Record<string, unknown>[] = [];
  const emails: Row[] = [...(over.emails ?? [])];
  const admin = fakeAdmin({
    tables: {
      manager_emails: emails,
      organisations: over.orgs ?? [ORG],
      memberships: over.members ?? [
        member("u1", "owner"),
        member("u2", "line_manager"),
        member("u3", "hr"),
        member("u9", "worker"),
      ],
      custom_roles: over.roles ?? [],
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
      claim_daily_digest_email: (args) => {
        claimArgs.push(args);
        const ref = String(args.p_ref_id);
        if (claimed.has(ref)) return { data: false };
        if (over.claim && !over.claim(args)) return { data: false };
        if (args.p_record === true) {
          claimed.add(ref);
          emails.push({
            organisation_id: args.p_organisation_id,
            kind: "daily_digest",
            ref_id: ref,
          });
        }
        return { data: true };
      },
      company_hold_of: () => ({ data: over.hold ?? null }),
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
  state.sendStatus = "sent";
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
    // Each email asked for its place and recorded it.
    expect(s.claimArgs).toHaveLength(4);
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

  it("asks for a place, then records it after the email went, one a person, outside the shared caps", async () => {
    const s = scenario();
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    // Two people emailed: each asked (nothing written), then recorded.
    expect(s.claimArgs.map((a) => a.p_record)).toEqual([false, true, false, true]);
    for (const args of s.claimArgs) expect(args).toMatchObject({ p_organisation_id: "org1" });
    // Every claim carries the platform ceiling (40 unless the environment sets it).
    for (const args of s.claimArgs) expect(args.p_platform_cap).toBe(40);
    // The digest never uses the shared claim.
    expect(s.admin.calls.rpc.some((c) => c.name === "claim_manager_email")).toBe(false);
    expect(s.claimed.size).toBe(2);
  });

  it("sends nothing when the database refuses the claim (its own ceiling)", async () => {
    const s = scenario({ claim: () => false });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.emailed).toBe(0);
    expect(result.skipped).toBe(2);
    expect(s.claimed.size).toBe(0);
  });

  it("is not starved by earlier claims or the shared caps: 12 managers all get it", async () => {
    // 12 managers, each with a recorded claim from yesterday; the shared caps are not asked.
    const members = Array.from({ length: 12 }, (_, i) =>
      member(`m${String(i).padStart(2, "0")}`, "owner"),
    );
    const users = Object.fromEntries(
      members.map((m) => [String(m.user_id), { email: `${String(m.user_id)}@example.test` }]),
    );
    const s = scenario({
      members,
      prefs: [],
      users,
      counts: (_u, keys) => Object.fromEntries(keys.map((k) => [k, k === "leave" ? 1 : 0])),
    });
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(12);
    expect(s.admin.calls.rpc.some((c) => c.name === "claim_manager_email")).toBe(false);
  });

  it("records nothing, and notes nothing, when the send fails: the claim isn't burned", async () => {
    state.sendStatus = "throws";
    const coverage = createDigestCoverage();
    const s = scenario();
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0), coverage });
    expect(result.emailed).toBe(0);
    expect(result.failed).toBe(2);
    expect(s.claimed.size).toBe(0);
    expect(coverage.size).toBe(0);
    // The same day's second run can still send.
    state.sendStatus = "sent";
    state.admin = s.admin.client;
    const again = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0), coverage });
    expect(again.emailed).toBe(2);
    expect(s.claimed.size).toBe(2);
  });

  it("counts a skipped send (no mail service) as not sent and notes nothing", async () => {
    state.sendStatus = "skipped";
    const coverage = createDigestCoverage();
    const s = scenario();
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0), coverage });
    expect(result.emailed).toBe(0);
    expect(s.claimed.size).toBe(0);
    expect(coverage.size).toBe(0);
  });

  it("notes the rows each email carried, for the old senders that run after it", async () => {
    scenario();
    const coverage = createDigestCoverage();
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0), coverage });
    const company = coverage.get("org1")!;
    expect([...company.keys()].sort()).toEqual(["u1", "u2"]);
    // The owner's email had leave and low stock; the line manager's had timesheet days only.
    expect([...company.get("u1")!].sort()).toEqual(["leave", "low_stock"]);
    expect([...company.get("u2")!]).toEqual(["timesheets"]);
  });

  it("checks the time limit for each manager, not only each company (review L1)", async () => {
    const members = Array.from({ length: 12 }, (_, i) =>
      member(`m${String(i).padStart(2, "0")}`, "owner"),
    );
    const users = Object.fromEntries(
      members.map((m) => [String(m.user_id), { email: `${String(m.user_id)}@example.test` }]),
    );
    scenario({
      members,
      prefs: [],
      users,
      counts: (_u, keys) => Object.fromEntries(keys.map((k) => [k, k === "leave" ? 1 : 0])),
    });
    const start = Date.UTC(2026, 11, 22, 6, 0);
    // Time stands still until the first email has gone, then jumps past the limit.
    const now = () => (state.sent.length === 0 ? start : start + 60_000);
    const result = await runDailyDigest({ startedAt: start, budgetMs: 20_000, now });
    expect(state.sent).toHaveLength(1);
    expect(result.outOfTime).toBe(true);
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

  it("sends nothing to a suspended or banned company, and doesn't count it", async () => {
    const s = scenario({ hold: "suspend" });
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.companies).toBe(0);
    expect(s.admin.calls.rpc.some((c) => c.name === "daily_digest_facts")).toBe(false);
  });

  it("stops a company, sending nothing, when the hold check can't be read", async () => {
    scenario();
    const broken = state.admin as { rpc: (n: string, a: unknown) => Promise<unknown> };
    const original = broken.rpc.bind(broken);
    broken.rpc = async (name, args) =>
      name === "company_hold_of" ? { data: null, error: { code: "XX000" } } : original(name, args);
    const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    expect(state.sent).toHaveLength(0);
    expect(result.failed).toBe(1);
  });

  it("passes the managers who can see People, so the probations count follows the old pick", async () => {
    const s = scenario({
      members: [
        member("u1", "owner"),
        { ...member("u3", "custom", ["hr"]), custom_role_id: "cr1" },
      ],
      prefs: [],
      // u3's custom role hides People (its areas leave it out).
      roles: [
        {
          id: "cr1",
          name: "Payroll only",
          areas: ["payroll"],
          lira_enabled: false,
          organisation_id: "org1",
        },
      ],
    });
    await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
    const call = s.admin.calls.rpc.find(
      (c) => c.name === "daily_digest_facts" && c.args.p_user_id === "u1",
    )!;
    expect(call.args.p_people_viewers).toEqual(["u1"]);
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

const note = (notes: Record<string, string[]>) =>
  new Map([
    ["org1", new Map(Object.entries(notes).map(([u, keys]) => [u, new Set(keys)]))],
  ]) as ReturnType<typeof createDigestCoverage>;

describe("usersCoveredByDigest, with the cron run's note", () => {
  it("spares the managers whose email carried that row, and nobody else", async () => {
    scenario();
    const covered = await usersCoveredByDigest(
      "org1",
      ["u1", "u2", "u3"],
      "certificate_digest",
      undefined,
      note({ u1: ["cert_expiring"], u2: ["timesheets"] }),
    );
    expect([...covered]).toEqual(["u1"]);
  });

  it("spares nobody with an empty note (the morning run failed, or ran out of time)", async () => {
    scenario();
    const empty = createDigestCoverage();
    for (const kind of [
      "leave_step1",
      "task_overdue",
      "certificate_digest",
      "low_stock_digest",
      "probation_due",
    ] as const) {
      expect((await usersCoveredByDigest("org1", ["u1"], kind, undefined, empty)).size).toBe(0);
    }
  });

  it("spares a probation email only when the person's email carried a probations row (review M3)", async () => {
    scenario();
    const covered = await usersCoveredByDigest(
      "org1",
      ["u1", "u3"],
      "probation_due",
      undefined,
      note({ u1: ["leave", "tasks"], u3: ["probations"] }),
    );
    expect([...covered]).toEqual(["u3"]);
  });

  it("reads nothing from the database", async () => {
    state.admin = null;
    const covered = await usersCoveredByDigest(
      "org1",
      ["u1"],
      "task_overdue",
      undefined,
      note({ u1: ["tasks"] }),
    );
    expect([...covered]).toEqual(["u1"]);
  });
});

describe("the platform ceiling on morning emails (re-review M-1)", () => {
  it("is 40 by default, set by DAILY_DIGEST_PLATFORM_CAP, and never above 5,000", () => {
    expect(digestPlatformCap({})).toBe(40);
    expect(digestPlatformCap({ DAILY_DIGEST_PLATFORM_CAP: " 90 " })).toBe(90);
    expect(digestPlatformCap({ DAILY_DIGEST_PLATFORM_CAP: "0" })).toBe(0);
    expect(digestPlatformCap({ DAILY_DIGEST_PLATFORM_CAP: "999999" })).toBe(5000);
    for (const bad of ["", "abc", "-5", "1e3", "4.5", "1234567"]) {
      expect(digestPlatformCap({ DAILY_DIGEST_PLATFORM_CAP: bad })).toBe(40);
    }
  });

  it("sends the environment's value with every claim, and sends nothing past a refused claim", async () => {
    vi.stubEnv("DAILY_DIGEST_PLATFORM_CAP", "7");
    try {
      let granted = 1;
      const s = scenario({ claim: (a) => a.p_record === true || granted-- > 0 });
      const result = await runDailyDigest({ now: () => Date.UTC(2026, 11, 22, 6, 0) });
      for (const args of s.claimArgs) expect(args.p_platform_cap).toBe(7);
      // One company's two managers: the first is granted, the second finds the ceiling reached.
      expect(result.emailed).toBe(1);
      expect(result.skipped).toBeGreaterThanOrEqual(1);
      expect(state.sent).toHaveLength(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });
});

describe("usersCoveredByDigest, for the line manager's leave email as it is made", () => {
  const today = todayIn("Africa/Lagos");
  const recorded = (user: string, day = today) => ({
    organisation_id: "org1",
    kind: "daily_digest",
    ref_id: digestRef("org1", day, user),
  });

  it("spares the manager whose email for today is recorded and whose plan has the leave row", async () => {
    scenario({ emails: [recorded("u1"), recorded("u2")] });
    const covered = await usersCoveredByDigest("org1", ["u1", "u2", "u3"], "leave_step1");
    // u3 (HR) switched it off and has no record.
    expect([...covered].sort()).toEqual(["u1", "u2"]);
  });

  it("never spares a request whose leave starts within 2 days of today (company time zone)", async () => {
    scenario({ emails: [recorded("u1"), recorded("u2")] });
    const ask = (start?: string) =>
      usersCoveredByDigest("org1", ["u1", "u2"], "leave_step1", undefined, undefined, start);
    for (const offset of [-5, 0, 1, 2]) {
      expect((await ask(addDays(today, offset))).size).toBe(0);
    }
    expect([...(await ask(addDays(today, 3)))].sort()).toEqual(["u1", "u2"]);
    expect([...(await ask(addDays(today, 30)))].sort()).toEqual(["u1", "u2"]);
  });

  it("spares nobody before today's email has gone (no record)", async () => {
    scenario();
    expect((await usersCoveredByDigest("org1", ["u1", "u2"], "leave_step1")).size).toBe(0);
  });

  it("spares nobody for a record from another day", async () => {
    scenario({ emails: [recorded("u1", "2020-01-01")] });
    expect((await usersCoveredByDigest("org1", ["u1"], "leave_step1")).size).toBe(0);
  });

  it("never spares the other four emails without the run's note", async () => {
    scenario({ emails: [recorded("u1")] });
    for (const kind of [
      "task_overdue",
      "certificate_digest",
      "low_stock_digest",
      "probation_due",
    ] as const) {
      expect((await usersCoveredByDigest("org1", ["u1"], kind)).size).toBe(0);
    }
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
