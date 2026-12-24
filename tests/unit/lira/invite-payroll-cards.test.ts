/**
 * Lira's cards for worker invites and payroll (slice L2.6, docs/LIRA.md stage 2 decisions 5, 6
 * and 18): invites are for the phone app only (a job title or supervisor), checked when the card is
 * made and again at Confirm; the chase card resends to every active worker who isn't a manager;
 * the model never gets an invitee's address or a list of names; Lira prepares a regular run and
 * submits a calculated draft for approval with the payroll engine's own figures, pinned;
 * approval, the bank file, release and mark-paid are never reachable from Lira.
 *
 * The engine's plan, the specs' database calls and the emails are replaced here (their own suites
 * test them); the card path's checks run as they are.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  planCreateRun: vi.fn(),
  previewSubmit: vi.fn(),
  createRun: vi.fn(),
  submitRun: vi.fn(),
  loadRun: vi.fn(),
  dryRun: vi.fn(),
  inviteBulk: vi.fn(),
  finishResends: vi.fn(),
  invite: vi.fn(),
  resend: vi.fn(),
  email: vi.fn(),
  after: vi.fn(),
  notify: vi.fn(),
}));

vi.mock("next/server", async (original) => ({
  ...(await original<typeof import("next/server")>()),
  after: m.after,
}));
vi.mock("@/server/identity/session", () => ({ getSession: async () => null }));
vi.mock("@/server/identity/origin", () => ({ appOrigin: async () => "https://app.example" }));
vi.mock("@/server/payroll/run-notices", () => ({ notifyRunSubmitted: m.notify }));
vi.mock("@/server/payroll/runs", async (original) => {
  const real = await original<typeof import("@/server/payroll/runs")>();
  return {
    ...real,
    planCreateRun: m.planCreateRun,
    previewSubmit: m.previewSubmit,
    // The same schema object, so the registry and the card name the same spec.
    createRunSpec: { ...real.createRunSpec, run: m.createRun },
    submitRunSpec: { ...real.submitRunSpec, run: m.submitRun },
  };
});
vi.mock("@/server/payroll/run-data", async (original) => ({
  ...(await original<typeof import("@/server/payroll/run-data")>()),
  loadRun: m.loadRun,
}));
vi.mock("@/server/identity/worker-invite-bulk", async (original) => {
  const real = await original<typeof import("@/server/identity/worker-invite-bulk")>();
  return {
    ...real,
    previewInviteBulkSpec: { ...real.previewInviteBulkSpec, run: m.dryRun },
    inviteBulkSpec: { ...real.inviteBulkSpec, run: m.inviteBulk },
  };
});
vi.mock("@/server/identity/worker-invite-bulk-send", () => ({ finishResends: m.finishResends }));
vi.mock("@/server/people/self-onboarding", async (original) => {
  const real = await original<typeof import("@/server/people/self-onboarding")>();
  return {
    ...real,
    emailOnboardingInvite: m.email,
    inviteOnboardingSpec: { ...real.inviteOnboardingSpec, run: m.invite },
    resendOnboardingSpec: { ...real.resendOnboardingSpec, run: m.resend },
  };
});

import { ALL_MODULES_ON } from "@/lib/modules";
import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";
import { CAPABILITIES, findCapability } from "@/server/capabilities/registry";
import {
  LIRA_CARDS,
  LIRA_MONEY_CARDS,
  PIN_KEY,
  canonicalJson,
  cardCapabilities,
  confirmCard,
  createProposeTools,
  proposeCard,
  proposeToolName,
  sha256Hex,
  type ConfirmDeps,
} from "@/server/lira/cards";
import { WORKERS_ONLY } from "@/server/lira/invite-payroll-cards";
import type { LiraToolContext } from "@/server/lira/tools";
import { inviteOnboardingSpec, resendOnboardingSpec } from "@/server/people/self-onboarding";
import type { CardStore } from "@/server/supabase/lira-cards";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const INVITE_ID = "00000000-0000-4000-8000-0000000000b1";
const RUN_ID = "00000000-0000-4000-8000-0000000000f1";
const W1 = "00000000-0000-4000-8000-0000000000a1";
const W2 = "00000000-0000-4000-8000-0000000000a2";
const W3 = "00000000-0000-4000-8000-0000000000a3";
const W4 = "00000000-0000-4000-8000-0000000000a4";
const TOKEN = `${CARD}.${"A".repeat(43)}`;

type Row = Record<string, unknown>;

/** The engine's totals for the golden October run (net ₦745,250 to 6 workers). */
const TOTALS = {
  grossKobo: 90_000_000n,
  payeKobo: 5_000_000n,
  pensionEmployeeKobo: 7_200_000n,
  pensionEmployerKobo: 9_000_000n,
  nhfKobo: 1_275_000n,
  otherDeductionsKobo: 2_000_000n,
  netKobo: 74_525_000n,
  nsitfKobo: 900_000n,
  itfKobo: 900_000n,
  employerCostKobo: 100_800_000n,
  carriedForwardKobo: 0n,
  workerCount: 6,
};

/** The saved run as `loadRun` reads it: a calculated regular draft. */
const savedRun = (over: Row = {}) => ({
  id: RUN_ID,
  kind: "regular",
  status: "draft",
  inputsSha256: "f".repeat(64),
  payDate: "2026-10-25",
  needsRecalculation: false,
  calculatedAt: "2026-10-20T09:00:00Z",
  totals: TOTALS,
  ...over,
});

/** A Supabase stand-in over a few tables (`eq` and `in` filter); `rpc` is recorded, never run. */
function fakeDb(tables: Record<string, Row[]>) {
  const rpcs: string[] = [];
  return {
    rpcs,
    rpc: async (fn: string) => {
      rpcs.push(fn);
      return { data: null, error: { code: "42501" } };
    },
    from(table: string) {
      let rows = tables[table] ?? [];
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "limit", "order"]) builder[name] = () => builder;
      builder.eq = (column: string, value: unknown) => {
        rows = rows.filter((r) => !(column in r) || r[column] === value);
        return builder;
      };
      // Slice PR.1: `is` filters as `eq` (the draft lookup leaves out discarded runs).
      builder.is = (column: string, value: unknown) => {
        rows = rows.filter((r) => !(column in r) || r[column] === value);
        return builder;
      };
      builder.in = (column: string, values: unknown[]) => {
        rows = rows.filter((r) => !(column in r) || values.includes(r[column]));
        return builder;
      };
      // The next page of a read: these few rows are all on the first.
      builder.gt = () => {
        rows = [];
        return builder;
      };
      builder.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      return builder;
    },
  };
}

function ctx(role: ManagerRole, supabase: unknown = fakeDb({})): LiraToolContext {
  return {
    supabase: supabase as LiraToolContext["supabase"],
    userId: USER,
    organisationId: ORG,
    role,
    modules: ALL_MODULES_ON,
    businessType: "workforce",
  };
}

function fakeStore(overrides: Partial<CardStore> = {}) {
  const issued: Row[] = [];
  const finished: string[] = [];
  const store: CardStore = {
    issue: async (card) => {
      issued.push(card as unknown as Row);
      return { ok: true, id: CARD };
    },
    take: async () => ({ ok: false, reason: "not_found" }),
    finish: async (_id, outcome) => {
      finished.push(outcome);
    },
    ...overrides,
  };
  return { store, issued, finished };
}

/** A store whose card holds `input` for `capability`, as lira_card_take would return it. */
function takes(capability: string, input: Row) {
  return fakeStore({
    take: async () => ({
      ok: true,
      capability,
      input,
      inputSha256: sha256Hex(canonicalJson(input)),
    }),
  });
}

/** Runs the spec Confirm hands over, as mutate() would after its own checks. */
function runAs(role: ManagerRole, supabase: unknown): ConfirmDeps["run"] {
  return async (spec, input) =>
    spec.run({
      supabase,
      userId: USER,
      organisationId: ORG,
      role,
      data: spec.schema.parse(input),
    } as never);
}

const session = (role: ManagerRole) => ({ userId: USER, organisationId: ORG, role });

/** Proposes a card, then hands its stored input to Confirm. */
async function proposeAndTake(
  name: string,
  role: ManagerRole,
  input: Row,
  db: ReturnType<typeof fakeDb>,
) {
  const { store, issued } = fakeStore();
  const out = await proposeCard(ctx(role, db), findCapability(name)!, input, store);
  expect(out, name).toMatchObject({ ok: true });
  const stored = issued[0]!.input as Row;
  return { out, stored, taken: takes(name, stored) };
}

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  m.email.mockResolvedValue("sent");
  m.invite.mockImplementation(
    async ({ data }: { data: { email: string; role: string; jobTitle: string | null } }) => ({
      inviteId: INVITE_ID,
      token: "t".repeat(64),
      email: data.email,
      role: data.role,
      jobTitle: data.jobTitle,
      expiresAt: new Date("2026-12-10T00:00:00Z"),
    }),
  );
  m.resend.mockResolvedValue({
    inviteId: INVITE_ID,
    token: "t".repeat(64),
    email: "ada@example.ng",
    role: "guard",
    expiresAt: new Date("2026-12-10T00:00:00Z"),
  });
  m.dryRun.mockImplementation(async ({ data }: { data: { workerIds: string[] } }) => ({
    action: "resend",
    done: data.workerIds.map((id, i) => ({
      workerId: id,
      name: `Bisi Ade ${i}`,
      staffId: `CS-0${i}`,
    })),
    skipped: [],
    selection: {
      ids: data.workerIds,
      count: data.workerIds.length,
      act: data.workerIds,
      digest: `1764000000000.${"9".repeat(64)}`,
    },
    notInPreview: [],
  }));
  m.inviteBulk.mockImplementation(async ({ data }: { data: { actIds: string[] } }) => ({
    action: "resend",
    done: data.actIds.map((id) => ({ workerId: id, name: "Bisi Ade", staffId: "CS-01" })),
    skipped: [],
    selection: { ids: [], count: 0, act: [], digest: "" },
    notInPreview: [],
  }));
  m.finishResends.mockImplementation(async (_s: unknown, _o: unknown, claimed: unknown) => claimed);
  m.planCreateRun.mockResolvedValue({
    inputsSha256: "e".repeat(64),
    totals: TOTALS,
    preview: {
      summary:
        "Prepares 20 Sep to 19 Oct 2026 for 6 workers, paid 25 Oct 2026, with NTA 2025: net pay ₦745,250, 0 anomalies (0 blocking).",
      changes: [{ label: "Net pay", after: "₦745,250" }],
    },
  });
  m.createRun.mockResolvedValue({ runId: RUN_ID, calculated: true });
  m.loadRun.mockResolvedValue(savedRun());
  m.previewSubmit.mockResolvedValue({
    summary:
      "Submits 20 Sep to 19 Oct 2026 to Finance: net pay ₦745,250 to 6 workers; 3 of 3 anomalies acknowledged.",
    changes: [{ label: "Net pay", after: "₦745,250" }],
  });
  m.submitRun.mockResolvedValue({
    runId: RUN_ID,
    decisionId: "00000000-0000-4000-8000-0000000000d1",
  });
});

describe("invites: the phone app only (decision 5, slice 12.2)", () => {
  it("refuses every manager role before any preview or card", async () => {
    for (const role of ["hr", "finance", "ops_manager", "line_manager"]) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("owner"),
        findCapability("onboarding.invite")!,
        { email: "kemi@example.ng", role },
        store,
      );
      expect(out, role).toEqual({ ok: false, refusal: WORKERS_ONLY });
      expect(issued).toEqual([]);
    }
  });

  it("offers a Cashier invite; the card shows the address, the model gets the title only", async () => {
    const { store } = fakeStore();
    const out = await proposeCard(
      ctx("hr"),
      findCapability("onboarding.invite")!,
      { email: "ada@example.ng", role: "staff", jobTitle: "Cashier" },
      store,
    );
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.card.summary).toContain("ada@example.ng");
    expect(out.card.changes).toEqual([
      { label: "Role (fixed)", after: "Cashier" },
      { label: "App", after: "Phone app" },
    ]);
    expect(out.summary).not.toContain("ada@example.ng");
    expect(out.summary).toContain("as Cashier (phone app)");
  });

  it("needs the job title, and refuses a link in one, before any card", async () => {
    for (const jobTitle of [undefined, "paypal.co", "Call 08031234567", "C\u0430shier"]) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("hr"),
        findCapability("onboarding.invite")!,
        { email: "ada@example.ng", role: "staff", jobTitle },
        store,
      );
      expect(out.ok, String(jobTitle)).toBe(false);
      expect(issued).toEqual([]);
    }
  });

  it("never sets payroll, the department or the line manager", async () => {
    for (const extra of [
      { onPayroll: true },
      { departmentId: "00000000-0000-4000-8000-000000000d01" },
      { lineManager: "w:00000000-0000-4000-8000-0000000000a1" },
    ]) {
      const { store } = fakeStore();
      const out = await proposeCard(
        ctx("owner"),
        findCapability("onboarding.invite")!,
        { email: "ada@example.ng", role: "staff", jobTitle: "Cleaner", ...extra },
        store,
      );
      expect(out.ok, JSON.stringify(extra)).toBe(false);
    }
  });

  it("Confirm refuses a stored manager role inside the change: nothing is invited", async () => {
    const db = fakeDb({});
    const { store, finished } = takes("onboarding.invite", {
      email: "kemi@example.ng",
      role: "hr",
    });
    const out = await confirmCard(session("owner"), TOKEN, { store, run: runAs("owner", db) });
    expect(out).toEqual({ ok: false, message: WORKERS_ONLY });
    expect(m.invite).not.toHaveBeenCalled();
    expect(m.email).not.toHaveBeenCalled();
    expect(finished).toEqual(["refused"]);
  });

  it("Confirm invites and emails the worker; the result never carries the link", async () => {
    const db = fakeDb({});
    const { store } = takes("onboarding.invite", { email: "ada@example.ng", role: "supervisor" });
    const out = await confirmCard(session("hr"), TOKEN, { store, run: runAs("hr", db) });
    expect(out).toMatchObject({
      ok: true,
      message: "Invite sent as Supervisor. The link works for 7 days.",
      link: { href: "/app/people/onboarding" },
    });
    expect(m.invite).toHaveBeenCalledOnce();
    expect(m.email.mock.calls[0]![3]).toBe(`https://app.example/onboard/${"t".repeat(64)}`);
    expect(JSON.stringify(out)).not.toContain("t".repeat(64));
  });

  it("says HR (phone app) for a staff invite titled HR, on the card and once sent", async () => {
    const input = { email: "ada@example.ng", role: "staff", jobTitle: "HR" };
    const proposed = await proposeCard(
      ctx("hr"),
      findCapability("onboarding.invite")!,
      input,
      fakeStore().store,
    );
    expect(proposed.ok && proposed.summary).toContain("as HR (phone app).");
    expect(proposed.ok && proposed.card.summary).toContain("as HR (phone app).");
    const { store } = takes("onboarding.invite", input);
    const out = await confirmCard(session("hr"), TOKEN, { store, run: runAs("hr", fakeDb({})) });
    expect(out).toMatchObject({
      ok: true,
      message: "Invite sent as HR (phone app). The link works for 7 days.",
    });
  });
});

describe("resending an onboarding invite (decision 18)", () => {
  const invites = (role: string, status = "sent", jobTitle: string | null = null) => ({
    onboarding_invites: [
      { id: INVITE_ID, email: "ada@example.ng", role, status, job_title: jobTitle },
    ],
  });

  it("says which app, so a title of HR is never read as the HR role (security review L2)", async () => {
    const { out } = await proposeAndTake(
      "onboarding.resend",
      "hr",
      { email: "ada@example.ng" },
      fakeDb(invites("staff", "sent", "HR")),
    );
    if (!out.ok) return;
    expect(out.card.changes.slice(0, 2)).toEqual([
      { label: "Role (fixed)", after: "HR" },
      { label: "App", after: "Phone app" },
    ]);
  });

  it("finds the open invite by the address given, and names its role on the card", async () => {
    const { out, stored } = await proposeAndTake(
      "onboarding.resend",
      "hr",
      { email: "ADA@example.ng" },
      fakeDb(invites("cleaner")),
    );
    if (!out.ok) return;
    expect(stored).toEqual({ inviteId: INVITE_ID });
    expect(out.card.changes[0]).toEqual({ label: "Role (fixed)", after: "Cleaner" });
    expect(out.card.summary).toContain("ada@example.ng");
    expect(out.summary).not.toContain("ada@example.ng");
  });

  it("refuses a manager's invite, and one already sent in or cancelled", async () => {
    for (const [role, status] of [
      ["hr", "sent"],
      ["finance", "opened"],
      ["guard", "submitted"],
      ["guard", "cancelled"],
    ] as const) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("owner", fakeDb(invites(role, status))),
        findCapability("onboarding.resend")!,
        { inviteId: INVITE_ID },
        store,
      );
      expect(out.ok, `${role} ${status}`).toBe(false);
      expect(issued).toEqual([]);
    }
  });

  it("Confirm re-reads the invite as the person: a manager's is refused before any email", async () => {
    const { store } = takes("onboarding.resend", { inviteId: INVITE_ID });
    const out = await confirmCard(session("owner"), TOKEN, {
      store,
      run: runAs("owner", fakeDb(invites("ops_manager"))),
    });
    expect(out.ok).toBe(false);
    expect(m.resend).not.toHaveBeenCalled();
    expect(m.email).not.toHaveBeenCalled();
  });
});

describe("chasing workers who haven't joined (decision 18)", () => {
  // W1 has no login yet, W2 signs in to the worker app, W3 is also the HR manager. Job titles
  // never decide it (owner decision, 3 Dec 2026): W3's title says "Guard".
  const workers = (memberships: Row[] = [{ worker_id: W3, role: "hr" }]) =>
    fakeDb({
      workers: [
        { id: W1, job_title: "Gardener", status: "active" },
        { id: W2, job_title: null, status: "active" },
        { id: W3, job_title: "Guard", status: "active" },
        { id: W4, job_title: "Cleaner", status: "left" },
      ],
      memberships: [
        ...memberships,
        { worker_id: W2, role: "worker" },
        { worker_id: null, role: "owner" },
      ],
    });

  it("resends to every active worker who isn't a manager; the model gets counts, never names", async () => {
    const { out, stored } = await proposeAndTake(
      "people.bulk_invites",
      "hr",
      { action: "resend" },
      workers(),
    );
    if (!out.ok) return;
    expect(m.dryRun.mock.calls[0]![0].data.workerIds).toEqual([W1, W2]);
    expect(stored).toMatchObject({ action: "resend", workerIds: [W1, W2], actIds: [W1, W2] });
    expect(out.card.changes.map((c) => c.after)).toEqual([
      "A fresh invite emailed",
      "A fresh invite emailed",
    ]);
    expect(out.card.changes[0]!.label).toContain("Bisi Ade");
    expect(out.summary).toBe(
      "2 workers will be emailed a fresh worker app link. Managers are left out.",
    );
    expect(out.summary).not.toMatch(/Bisi|CS-0/);
  });

  it("tells the model the card resends only, to everyone eligible", () => {
    const tool = createProposeTools(ctx("hr"), fakeStore().store).tools[
      proposeToolName("people.bulk_invites")
    ] as { description?: string };
    expect(tool.description).toMatch(/: Resends worker app invites to every active worker/);
    expect(tool.description).toMatch(/never cancels/);
    expect(tool.description).not.toMatch(/choose|Cancels/);
  });

  it("refuses cancelling and choosing workers: those stay on People > Invites", async () => {
    for (const input of [{ action: "cancel" }, { action: "resend", workerIds: [W3] }]) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("hr", workers()),
        findCapability("people.bulk_invites")!,
        input,
        store,
      );
      expect(out.ok, JSON.stringify(input)).toBe(false);
      expect(issued).toEqual([]);
    }
  });

  it("Confirm refuses when a chosen worker became a manager meanwhile", async () => {
    const { stored, taken } = await proposeAndTake(
      "people.bulk_invites",
      "hr",
      { action: "resend" },
      workers(),
    );
    expect(stored).toMatchObject({ workerIds: [W1, W2] });
    const promoted = workers([
      { worker_id: W3, role: "hr" },
      { worker_id: W1, role: "line_manager" },
    ]);
    const out = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", promoted),
    });
    expect(out).toEqual({
      ok: false,
      message:
        "One of those workers is now a manager. Lira never resends a manager's invite: ask Lira again.",
    });
    expect(m.inviteBulk).not.toHaveBeenCalled();
  });

  it("Confirm refuses when the list moved, and otherwise emails exactly the workers shown", async () => {
    const { taken } = await proposeAndTake(
      "people.bulk_invites",
      "hr",
      { action: "resend" },
      workers(),
    );
    // Someone was resent meanwhile: the dry run now skips W2.
    m.dryRun.mockImplementationOnce(async ({ data }: { data: { workerIds: string[] } }) => ({
      action: "resend",
      done: [{ workerId: W1, name: "Bisi Ade", staffId: "CS-01" }],
      skipped: [
        {
          workerId: W2,
          name: "Ola",
          staffId: "CS-02",
          code: "resent_today",
          reason: "Already resent today",
        },
      ],
      selection: { ids: data.workerIds, count: 2, act: [W1], digest: `1.${"8".repeat(64)}` },
      notInPreview: [],
    }));
    const moved = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", workers()),
    });
    expect(moved).toEqual({
      ok: false,
      message: "The list changed since the card was made. Ask Lira again.",
    });
    expect(m.inviteBulk).not.toHaveBeenCalled();

    const again = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", workers()),
    });
    expect(again).toMatchObject({ ok: true, message: "2 emailed." });
    expect(m.inviteBulk.mock.calls[0]![0].data).toMatchObject({
      action: "resend",
      actIds: [W1, W2],
    });
    expect(m.finishResends).toHaveBeenCalledOnce();
  });
});

describe("payroll: prepare a run (decision 6)", () => {
  it("is offered to owner and HR only: Finance approves, it never prepares", () => {
    for (const role of MANAGER_ROLES) {
      const names = Object.keys(createProposeTools(ctx(role), fakeStore().store).tools);
      // Slice CR.1: a super admin holds the hr pack.
      expect(names.includes(proposeToolName("payroll.create_run")), role).toBe(
        role === "owner" || role === "super_admin" || role === "hr",
      );
      expect(names.includes(proposeToolName("payroll.submit_run")), role).toBe(
        role === "owner" || role === "super_admin" || role === "hr",
      );
    }
  });

  it("shows the engine's figures, pins them with the inputs' hash, and Confirm prepares the run", async () => {
    const { out, stored, taken } = await proposeAndTake(
      "payroll.create_run",
      "hr",
      { periodStart: "2026-09-20" },
      fakeDb({}),
    );
    if (!out.ok) return;
    expect(out.card.summary).toContain("net pay ₦745,250");
    expect(out.card.changes).toEqual([{ label: "Net pay", after: "₦745,250" }]);
    expect(typeof stored[PIN_KEY]).toBe("string");
    const done = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", fakeDb({})),
    });
    expect(done).toMatchObject({
      ok: true,
      message: "Pay run prepared as a draft. Nothing is submitted, approved or paid.",
      link: { href: `/app/payroll/${RUN_ID}?step=gross-to-net` },
    });
    expect(m.createRun).toHaveBeenCalledOnce();
    expect(m.createRun.mock.calls[0]![0].data).toEqual({
      periodStart: "2026-09-20",
      payDate: null,
    });
  });

  it("says so when the saved run's totals differ from the card's", async () => {
    const { taken } = await proposeAndTake(
      "payroll.create_run",
      "hr",
      { periodStart: "2026-09-20" },
      fakeDb({}),
    );
    // A punch landed between the card's re-check and the run being saved.
    m.loadRun.mockResolvedValueOnce(
      savedRun({ totals: { ...TOTALS, netKobo: 75_000_000n, workerCount: 7 } }),
    );
    const done = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", fakeDb({})),
    });
    expect(done).toMatchObject({
      ok: true,
      message: "The figures moved while the run was made; open it and check before submitting.",
      link: { href: `/app/payroll/${RUN_ID}?step=gross-to-net` },
    });
    expect(m.loadRun).toHaveBeenCalledWith(expect.anything(), ORG, RUN_ID);
  });

  it("Confirm refuses when the inputs or the figures moved after the card was made", async () => {
    for (const moved of [
      { inputsSha256: "1".repeat(64) },
      {
        preview: {
          summary: "Prepares 20 Sep to 19 Oct 2026 for 7 workers, paid 25 Oct 2026",
          changes: [{ label: "Net pay", after: "₦800,000" }],
        },
      },
    ]) {
      m.createRun.mockClear();
      const { taken } = await proposeAndTake(
        "payroll.create_run",
        "owner",
        { periodStart: "2026-09-20" },
        fakeDb({}),
      );
      const before = (await m.planCreateRun.mock.results.at(-1)!.value) as Row;
      m.planCreateRun.mockResolvedValueOnce({ ...before, ...moved });
      const out = await confirmCard(session("owner"), TOKEN, {
        store: taken.store,
        run: runAs("owner", fakeDb({})),
      });
      expect(out).toEqual({
        ok: false,
        message: "The pay figures changed since the card was made. Ask Lira again.",
      });
      expect(m.createRun).not.toHaveBeenCalled();
    }
  });
});

describe("payroll: submit for approval (decision 6)", () => {
  const runs = (anomalies: Row[] = []) =>
    fakeDb({
      payroll_runs: [{ id: RUN_ID, kind: "regular", status: "draft", period_start: "2026-09-20" }],
      payroll_anomalies: anomalies,
    });

  it("finds the regular draft, and Confirm submits it and tells Finance", async () => {
    const { out, stored, taken } = await proposeAndTake(
      "payroll.submit_run",
      "hr",
      { periodStart: "2026-09-20" },
      runs([{ severity: "warning", acknowledged_at: "2026-10-20T10:00:00Z" }]),
    );
    if (!out.ok) return;
    expect(stored).toMatchObject({ runId: RUN_ID });
    expect(out.card.summary).toContain("to Finance");
    const done = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", runs()),
    });
    expect(done).toMatchObject({ ok: true, link: { href: `/app/payroll/${RUN_ID}` } });
    expect(m.submitRun).toHaveBeenCalledOnce();
    expect(m.after).toHaveBeenCalledOnce();
    await m.after.mock.calls[0]![0]();
    expect(m.notify).toHaveBeenCalledWith(ORG, "00000000-0000-4000-8000-0000000000d1");
  });

  it("never finds a discarded draft (slice PR.1)", async () => {
    const { store, issued } = fakeStore();
    const out = await proposeCard(
      ctx(
        "hr",
        fakeDb({
          payroll_runs: [
            {
              id: RUN_ID,
              kind: "regular",
              status: "draft",
              period_start: "2026-09-20",
              discarded_at: "2026-10-21T09:00:00Z",
            },
          ],
          payroll_anomalies: [],
        }),
      ),
      findCapability("payroll.submit_run")!,
      { periodStart: "2026-09-20" },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.refusal).toMatch(/no draft pay run/);
    expect(issued).toEqual([]);
  });

  it("tells Finance only after the submit is saved: a failed submit sends nothing", async () => {
    const { taken } = await proposeAndTake("payroll.submit_run", "hr", {}, runs());
    m.submitRun.mockRejectedValueOnce(new Error("submit_payroll_run failed"));
    const out = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", runs()),
    });
    expect(out.ok).toBe(false);
    expect(m.after).not.toHaveBeenCalled();
    expect(m.notify).not.toHaveBeenCalled();
  });

  it("refuses a run that needs recalculating, when the card is made and at Confirm", async () => {
    for (const stale of [{ needsRecalculation: true }, { calculatedAt: null }]) {
      m.loadRun.mockResolvedValueOnce(savedRun(stale));
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("hr", runs()),
        findCapability("payroll.submit_run")!,
        {},
        store,
      );
      expect(out, JSON.stringify(stale)).toEqual({
        ok: false,
        refusal: "Recalculate the run before submitting it.",
      });
      expect(issued).toEqual([]);
    }
    const { taken } = await proposeAndTake("payroll.submit_run", "hr", {}, runs());
    m.loadRun.mockResolvedValueOnce(savedRun({ needsRecalculation: true }));
    const out = await confirmCard(session("hr"), TOKEN, {
      store: taken.store,
      run: runAs("hr", runs()),
    });
    expect(out.ok).toBe(false);
    expect(m.submitRun).not.toHaveBeenCalled();
  });

  it("refuses a run named by its id: the server finds the regular draft by its period (L2.9)", async () => {
    m.loadRun.mockResolvedValue(savedRun({ kind: "off_cycle" }));
    const { store, issued } = fakeStore();
    const out = await proposeCard(
      ctx("hr", runs()),
      findCapability("payroll.submit_run")!,
      { runId: RUN_ID },
      store,
    );
    expect(out.ok).toBe(false);
    if (!out.ok) expect(out.refusal).toMatch(/by its period/);
    expect(issued).toEqual([]);
    expect(m.previewSubmit).not.toHaveBeenCalled();
    expect(m.submitRun).not.toHaveBeenCalled();
  });

  it("refuses a run with blocking or unacknowledged anomalies: Lira never acknowledges them", async () => {
    for (const anomaly of [
      { severity: "blocking", acknowledged_at: null },
      { severity: "warning", acknowledged_at: null },
    ]) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(
        ctx("hr", runs([anomaly])),
        findCapability("payroll.submit_run")!,
        {},
        store,
      );
      expect(out.ok, anomaly.severity).toBe(false);
      if (!out.ok) expect(out.refusal).toMatch(/Lira can't/);
      expect(issued).toEqual([]);
    }
  });

  it("refuses when there is no draft, or the run is waiting for approval already", async () => {
    const { store } = fakeStore();
    const none = await proposeCard(
      ctx("hr", fakeDb({})),
      findCapability("payroll.submit_run")!,
      {},
      store,
    );
    expect(none.ok).toBe(false);
    m.loadRun.mockResolvedValueOnce({ id: RUN_ID, kind: "regular", status: "review" });
    const review = await proposeCard(
      ctx("hr", runs()),
      findCapability("payroll.submit_run")!,
      { runId: RUN_ID },
      store,
    );
    expect(review.ok).toBe(false);
  });

  it("Confirm refuses when the run changed after the card was made", async () => {
    const { taken } = await proposeAndTake("payroll.submit_run", "owner", {}, runs());
    m.loadRun.mockResolvedValueOnce(savedRun({ inputsSha256: "2".repeat(64) }));
    const out = await confirmCard(session("owner"), TOKEN, {
      store: taken.store,
      run: runAs("owner", runs()),
    });
    expect(out).toEqual({
      ok: false,
      message: "The run changed since the card was made. Ask Lira again.",
    });
    expect(m.submitRun).not.toHaveBeenCalled();
  });
});

describe("approve, release, the bank file and mark-paid stay unreachable from Lira", () => {
  const PEOPLE_ONLY = [
    "payroll.approve_run",
    "payroll.approve_reversal",
    "payroll.return_run",
    "payroll.reverse_run",
    "payroll.make_bank_file",
    "payroll.download_bank_file",
    "payroll.release_run",
    "payroll.make_supplementary_file",
    "payroll.download_supplementary_file",
    "payroll.confirm_supplementary_file",
    "payroll.acknowledge_anomalies",
    // Role parity Finance (owner, 3 Dec 2026) made adding and removing an adjustment and
    // recalculating the regular draft money cards; carrying an instalment stays. Slice L2.14 made
    // the final-pay off-cycle run a card (tests/unit/lira/offboarding-cards.test.ts).
    "payroll.carry_instalment",
    "payout_matches.confirm",
    "payout_matches.mark_paid_outside_file",
    "onboarding.approve",
    "onboarding.cancel",
  ];

  it("are agent: false and never cards", () => {
    for (const name of PEOPLE_ONLY) {
      const c = findCapability(name);
      expect(c, name).toBeDefined();
      expect(c!.agent, name).toBe(false);
      expect(
        cardCapabilities().map((x) => x.name),
        name,
      ).not.toContain(name);
      expect(LIRA_CARDS[name], name).toBeUndefined();
    }
  });

  it("have no propose tool for any role, and a direct propose is refused", async () => {
    for (const role of MANAGER_ROLES) {
      const names = Object.keys(createProposeTools(ctx(role), fakeStore().store).tools);
      for (const name of PEOPLE_ONLY)
        expect(names, `${role}: ${name}`).not.toContain(proposeToolName(name));
    }
    for (const name of PEOPLE_ONLY) {
      const { store, issued } = fakeStore();
      const out = await proposeCard(ctx("owner"), findCapability(name)!, {}, store);
      expect(out, name).toEqual({ ok: false, refusal: "Lira can't offer that change." });
      expect(issued).toEqual([]);
    }
  });

  it("Confirm refuses a stored card for them even if one were in the store", async () => {
    for (const name of ["payroll.approve_run", "payroll.release_run", "payroll.make_bank_file"]) {
      const { store, finished } = takes(name, { runId: RUN_ID });
      const run = vi.fn();
      const out = await confirmCard(session("finance"), TOKEN, { store, run });
      expect(out, name).toEqual({
        ok: false,
        message: "That card can't be confirmed. Ask Lira again.",
      });
      expect(run).not.toHaveBeenCalled();
      expect(finished).toEqual(["refused"]);
    }
  });

  it("the invite cards' specs add no audit event of their own: one audit row, as the screen", () => {
    for (const name of ["onboarding.invite", "onboarding.resend"]) {
      expect(LIRA_CARDS[name]!.spec.event, name).toBeUndefined();
    }
    expect(inviteOnboardingSpec.event).toBeUndefined();
    expect(resendOnboardingSpec.event).toBeUndefined();
  });

  it("the payroll money cards are prepare, submit and the regular draft's changes only", () => {
    const money = CAPABILITIES.filter((c) => c.kind === "money" && c.agent).map((c) => c.name);
    expect(money.sort()).toEqual([...LIRA_MONEY_CARDS].sort());
    expect(money.filter((n) => n.startsWith("payroll.")).sort()).toEqual([
      "payroll.add_adjustment",
      "payroll.create_off_cycle_run",
      "payroll.create_run",
      "payroll.recalculate_run",
      "payroll.remove_adjustment",
      "payroll.submit_run",
    ]);
  });
});
