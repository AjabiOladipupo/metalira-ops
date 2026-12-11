/**
 * Lira's L2.8 cards (docs/LIRA.md stage 2 decisions 21, 34 and 38):
 * - discard a draft invoice: found by its client (a draft has no number), pinned to the draft as
 *   it is now, with the person's reason; never a posted invoice, never a hash from the model;
 * - the no-show nudge: one of the person's own reportees, on their live board, a no-show on a
 *   published shift that hasn't ended; fixed words the card shows; the model gets no name and
 *   writes nothing of the message; one a shift is the database's (tests/rls/lira-no-show-nudge);
 * - the payment reminder text: the model writes only a short opening with no numbers or late-fee
 *   wording; the card shows the message with the account masked; Copy (the card's Confirm) adds
 *   the account in full for owner and Finance only, through the audited reveal; the text goes to
 *   the person's panel only, never to the model; nothing is sent.
 *
 * The board, the team, invoice balances, the reveal and the email are replaced here (their own
 * suites test them); the card path's checks run as they are.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({
  board: vi.fn(),
  team: vi.fn(),
  balances: vi.fn(),
  reveal: vi.fn(),
  email: vi.fn(),
  pauses: vi.fn(),
}));

vi.mock("@/server/workforce/attendance-board", async (original) => ({
  ...(await original<typeof import("@/server/workforce/attendance-board")>()),
  loadAttendanceBoard: m.board,
}));
vi.mock("@/server/people/team", async (original) => ({
  ...(await original<typeof import("@/server/people/team")>()),
  loadTeamMembers: m.team,
}));
vi.mock("@/server/business/collections/payments-data", async (original) => ({
  ...(await original<typeof import("@/server/business/collections/payments-data")>()),
  loadInvoiceBalances: m.balances,
}));
vi.mock("@/server/business/collections/ageing-data", async (original) => ({
  ...(await original<typeof import("@/server/business/collections/ageing-data")>()),
  loadReminderPauses: m.pauses,
}));
vi.mock("@/server/business/contracts-data", async (original) => ({
  ...(await original<typeof import("@/server/business/contracts-data")>()),
  organisationToday: async () => "2026-12-04",
}));
vi.mock("@/server/people/pii-access", async (original) => ({
  ...(await original<typeof import("@/server/people/pii-access")>()),
  revealPii: m.reveal,
}));
vi.mock("@/server/workforce/notify", async (original) => ({
  ...(await original<typeof import("@/server/workforce/notify")>()),
  emailWorkerNotice: m.email,
}));

import {
  composeReminder,
  maskedPayLine,
  reminderShareText,
  reminderWordingProblem,
  SHARE_BANK_LINE,
  whatsappLink,
} from "@/lib/billing/reminder-text";
import { ALL_MODULES_ON } from "@/lib/modules";
import { noShowNudgeBody, nudgeTime } from "@/lib/no-show-nudge";
import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";
import {
  BANK_CHANGED,
  NOT_NAIRA,
  NOT_OWED,
  PAUSED,
} from "@/server/business/collections/reminder-text";
import { findCapability } from "@/server/capabilities/registry";
import {
  LIRA_CARDS,
  LIRA_MONEY_CARDS,
  PIN_KEY,
  canonicalJson,
  confirmCard,
  createProposeTools,
  proposeCard,
  proposeToolName,
  sha256Hex,
  type ConfirmDeps,
} from "@/server/lira/cards";
import { invoiceNumberOf } from "@/server/lira/message-cards";
import type { LiraToolContext } from "@/server/lira/tools";
import type { CardStore } from "@/server/supabase/lira-cards";
import { PiiAccessError } from "@/server/people/pii-access";

vi.setConfig({ testTimeout: 60_000 });

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CARD = "00000000-0000-4000-8000-0000000000cc";
const TOKEN = `${CARD}.${"A".repeat(43)}`;
const CLIENT = "00000000-0000-4000-8000-0000000000c1";
const DRAFT = "00000000-0000-4000-8000-0000000000ee";
const DRAFT_2 = "00000000-0000-4000-8000-0000000000ef";
const POSTED = "00000000-0000-4000-8000-0000000000e4";
const BANK = "00000000-0000-4000-8000-0000000000ba";
const OLD_BANK = "00000000-0000-4000-8000-0000000000bb";
const W1 = "00000000-0000-4000-8000-0000000000b1";
const W2 = "00000000-0000-4000-8000-0000000000b2";
const A1 = "00000000-0000-4000-8000-0000000000a1";
const A2 = "00000000-0000-4000-8000-0000000000a2";
const A3 = "00000000-0000-4000-8000-0000000000a3";
const SHA = "a".repeat(64);
const ITEM = "00000000-0000-4000-8000-0000000000d1";
const ACCOUNT = "0123454410";

type Row = Record<string, unknown>;

/** A Supabase stand-in: `eq` filters on columns a row has; `rpc` answers from `rpcs` and records. */
function fakeDb(tables: Record<string, Row[]>, rpcs: Record<string, unknown> = {}) {
  const calls: { fn: string; args: Row }[] = [];
  return {
    calls,
    rpc: async (fn: string, args: Row) => {
      calls.push({ fn, args });
      if (fn === "client_billing") {
        const rows = (tables.clients ?? []).filter((r) => r.id === args.p_client_id);
        return { data: rows.map((r) => ({ ...r, client_id: r.id })), error: null };
      }
      if (Object.hasOwn(rpcs, fn)) {
        const answer = rpcs[fn];
        return typeof answer === "object" && answer !== null && "error" in answer
          ? (answer as { data: unknown; error: unknown })
          : { data: answer, error: null };
      }
      return { data: null, error: { code: "42883" } };
    },
    from(table: string) {
      let rows = tables[table] ?? [];
      const builder: Record<string, unknown> = {};
      for (const name of ["select", "limit", "order", "in"]) builder[name] = () => builder;
      builder.eq = (column: string, value: unknown) => {
        rows = rows.filter((r) => !(column in r) || r[column] === value);
        return builder;
      };
      builder.maybeSingle = async () => ({ data: rows[0] ?? null, error: null });
      builder.then = (resolve: (v: unknown) => unknown, reject: (e: unknown) => unknown) =>
        Promise.resolve({ data: rows, error: null }).then(resolve, reject);
      return builder;
    },
  };
}

function ctx(role: ManagerRole, supabase: unknown): LiraToolContext {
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

async function propose(name: string, role: ManagerRole, input: Row, db: unknown) {
  const { store, issued } = fakeStore();
  const out = await proposeCard(ctx(role, db), findCapability(name)!, input, store);
  return { out, stored: issued[0]?.input as Row | undefined };
}

const cardText = (out: Awaited<ReturnType<typeof proposeCard>>) =>
  out.ok
    ? [
        out.card.summary,
        ...out.card.changes.flatMap((c) => [c.label, c.before ?? "", c.after]),
      ].join("\n")
    : "";

// ---------------------------------------------------------------------------------------------
// Fixtures
// ---------------------------------------------------------------------------------------------

const CLIENT_ROW = {
  id: CLIENT,
  name: "Greenfield Foods",
  legal_name: null,
  rc_number: null,
  tin: null,
  billing_address: null,
  state: null,
  billing_terms_days: null,
  notes: null,
  status: "active",
};

const draftRow = (over: Row = {}): Row => ({
  id: DRAFT,
  contract_id: "00000000-0000-4000-8000-0000000000c9",
  client_id: CLIENT,
  lifecycle: "draft",
  period_from: "2026-10-01",
  period_to: "2026-10-31",
  inputs_sha256: SHA,
  billed_early_reason: null,
  subtotal_kobo: "59750000",
  vat_kobo: "4481250",
  total_kobo: "64231250",
  invoice_lines: [{ count: 2 }],
  ...over,
});

const boardRow = (over: Row = {}) => ({
  assignmentId: A1,
  shiftDate: "2026-12-04",
  startsAt: "2026-12-04T06:00:00.000Z",
  endsAt: "2026-12-04T18:00:00.000Z",
  siteId: "00000000-0000-4000-8000-0000000000f1",
  siteName: "Apapa Warehouse 1",
  postId: "00000000-0000-4000-8000-0000000000f3",
  postName: "Gate · Day",
  workerId: W1,
  workerName: "Bisi Ade",
  staffId: "CS-0001",
  phone: null,
  phoneLast4: null,
  published: true,
  firstInAt: null,
  lastPunchKind: null,
  lastPunchAt: null,
  flags: [],
  bySupervisor: false,
  status: "no_show",
  lateMinutes: 90,
  siteLastSyncAt: null,
  siteLateSyncs: 0,
  ...over,
});

function setBoard(rows: ReturnType<typeof boardRow>[], at = "2026-12-04T08:30:00.000Z") {
  m.board.mockResolvedValue({
    at,
    timeZone: "Africa/Lagos",
    lateGraceMinutes: 10,
    noShowAfterMinutes: 60,
    rows,
  });
}

const postedRow = (over: Row = {}): Row => ({
  id: POSTED,
  lifecycle: "posted",
  number: "INV-0412",
  client_id: CLIENT,
  currency: "NGN",
  organisation_bank_account_id: BANK,
  clients: { name: "Greenfield Foods" },
  ...over,
});

const masked = (over: Row = {}): Row => ({
  id: BANK,
  bank_name: "GTBank",
  account_name: "Coastline Security Ltd",
  bank_account_last4: "4410",
  in_force_from: "2026-01-05T00:00:00Z",
  ...over,
});

const OPENING = "Good morning, a gentle reminder about the invoice below.";

function balance(over: Row = {}) {
  return {
    invoiceId: POSTED,
    number: "INV-0412",
    dueDate: "2026-11-30",
    totalKobo: 64231250n,
    outstandingKobo: 64231250n,
    ...over,
  };
}

beforeEach(() => {
  for (const fn of Object.values(m)) fn.mockReset();
  setBoard([boardRow()]);
  m.team.mockResolvedValue([{ id: W1 }, { id: W2 }]);
  m.balances.mockImplementation(async () => [balance()]);
  m.reveal.mockResolvedValue(ACCOUNT);
  m.email.mockResolvedValue("sent");
  m.pauses.mockResolvedValue(pausesOf());
});

const OFF = { paused: false, reason: null, since: null, actorId: null };
const ON = { paused: true, reason: "Disputed", since: "2026-12-01T09:00:00Z", actorId: USER };
function pausesOf(over: { client?: boolean; invoice?: boolean } = {}) {
  return {
    client: () => (over.client ? ON : OFF),
    invoice: () => (over.invoice ? ON : OFF),
    readable: true,
  };
}

// ---------------------------------------------------------------------------------------------
// Which cards, for whom
// ---------------------------------------------------------------------------------------------

describe("the L2.8 cards", () => {
  it("are write cards, never money: the money cards are still exactly those named", () => {
    for (const name of ["invoices.discard_draft", "team.nudge_no_show", "invoices.reminder_text"]) {
      const c = findCapability(name)!;
      expect(c.agent, name).toBe(true);
      expect(c.kind, name).toBe("write");
      expect(LIRA_CARDS[name], name).toBeDefined();
    }
    // Decisions 1 and 6, and role parity Finance (owner, 3 Dec 2026).
    expect([...LIRA_MONEY_CARDS].sort()).toEqual([
      // Slice 7.6: one cost, one stock issue.
      "costs.log",
      "imports.commit",
      "invoices.post",
      // Slice L2.13 (owner decisions 39 and 47).
      "jobs.record",
      "payments.allocate",
      "payments.confirm",
      "payroll.add_adjustment",
      "payroll.create_off_cycle_run",
      "payroll.create_run",
      "payroll.recalculate_run",
      "payroll.remove_adjustment",
      "payroll.submit_run",
      "rate_cards.add_version",
      "stock.issue",
    ]);
  });

  it("offers the reminder to owner and Finance only, and discard to those who draft invoices", () => {
    const { store } = fakeStore();
    const tools = (role: ManagerRole) =>
      Object.keys(createProposeTools(ctx(role, fakeDb({})), store).tools);
    for (const role of MANAGER_ROLES) {
      // Slice CR.1: a super admin holds the finance and ops_manager packs.
      expect(tools(role).includes(proposeToolName("invoices.reminder_text")), role).toBe(
        role === "owner" || role === "super_admin" || role === "finance",
      );
      expect(tools(role).includes(proposeToolName("invoices.discard_draft")), role).toBe(
        ["owner", "super_admin", "finance", "ops_manager"].includes(role),
      );
    }
  });

  it("offers the nudge to any manager (the database checks the reportee), with Shifts on", () => {
    const { store } = fakeStore();
    // Custom roles get Lira's cards with CR.5; until then none (CR.3).
    for (const role of MANAGER_ROLES.filter((r) => r !== "custom")) {
      const tools = Object.keys(createProposeTools(ctx(role, fakeDb({})), store).tools);
      expect(tools, role).toContain(proposeToolName("team.nudge_no_show"));
    }
    expect(Object.keys(createProposeTools(ctx("custom", fakeDb({})), store).tools)).toEqual([]);
    const off = Object.keys(
      createProposeTools(
        { ...ctx("line_manager", fakeDb({})), modules: { ...ALL_MODULES_ON, shifts: false } },
        store,
      ).tools,
    );
    expect(off).not.toContain(proposeToolName("team.nudge_no_show"));
  });

  it("gives the reminder card a Copy button and the others Confirm", async () => {
    const db = fakeDb({ invoices: [postedRow()] }, { org_bank_account_masked: [masked()] });
    const { out } = await propose(
      "invoices.reminder_text",
      "finance",
      { invoiceNumber: "INV-0412", wording: OPENING },
      db,
    );
    expect(out).toMatchObject({ ok: true, card: { confirmLabel: "Copy" } });
    const nudge = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade" },
      fakeDb({}),
    );
    expect(nudge.out.ok && nudge.out.card.confirmLabel).toBeFalsy();
  });
});

// ---------------------------------------------------------------------------------------------
// Decision 21: discard a draft
// ---------------------------------------------------------------------------------------------

describe("discard a draft invoice (decision 21)", () => {
  const db = (invoices: Row[] = [draftRow()]) =>
    fakeDb({ clients: [CLIENT_ROW], invoices }, { discard_invoice_draft: null });

  it("finds the client's only draft, pins the stored hash and shows client, period and reason", async () => {
    const { out, stored } = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "greenfield  foods", reason: "Raised twice by mistake" },
      db(),
    );
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({
      invoiceId: DRAFT,
      expectedSha: SHA,
      reason: "Raised twice by mistake",
    });
    const shown = cardText(out);
    expect(shown).toContain("Greenfield Foods");
    expect(shown).toContain("1 Oct 2026 to 31 Oct 2026");
    expect(shown).toContain("Draft, no number yet");
    expect(shown).toContain("Raised twice by mistake");
    expect(shown).toContain("Discarded");
  });

  it("refuses a hash or an id from the model, a client with two drafts, or none", async () => {
    const hash = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "Greenfield Foods", reason: "Duplicate", expectedSha: "b".repeat(64) },
      db(),
    );
    expect(hash.out).toMatchObject({ ok: false, refusal: expect.stringContaining("as it is now") });

    const two = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "Greenfield Foods", reason: "Duplicate" },
      db([draftRow(), draftRow({ id: DRAFT_2 })]),
    );
    expect(two.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("2 draft invoices"),
    });

    const none = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "Greenfield Foods", reason: "Duplicate" },
      db([]),
    );
    expect(none.out).toMatchObject({
      ok: false,
      refusal: "Greenfield Foods has no draft invoice.",
    });

    // Never an id from the model: the draft is always the named client's (L2.8 review).
    const byId = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "Greenfield Foods", invoiceId: DRAFT, reason: "Duplicate" },
      db(),
    );
    expect(byId.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("by its client"),
    });
  });

  it("needs the person's reason", async () => {
    const { out } = await propose(
      "invoices.discard_draft",
      "finance",
      { client: "Greenfield Foods" },
      db(),
    );
    expect(out).toMatchObject({ ok: false, refusal: expect.stringContaining("Say why") });
  });

  it("Confirm discards that draft with the reason, and refuses one changed since the card", async () => {
    const database = db();
    const { stored } = await propose(
      "invoices.discard_draft",
      "owner",
      { client: "Greenfield Foods", reason: "Raised twice by mistake" },
      database,
    );
    const { store } = takes("invoices.discard_draft", stored!);
    const done = await confirmCard(session("owner"), TOKEN, {
      store,
      run: runAs("owner", database),
    });
    expect(done).toMatchObject({ ok: true, link: { href: "/app/invoices" } });
    expect(database.calls.find((c) => c.fn === "discard_invoice_draft")?.args).toEqual({
      p_organisation_id: ORG,
      p_invoice_id: DRAFT,
      p_reason: "Raised twice by mistake",
      p_expected_sha: SHA,
    });

    const moved = db([draftRow({ inputs_sha256: "c".repeat(64) })]);
    const again = takes("invoices.discard_draft", stored!);
    const refused = await confirmCard(session("owner"), TOKEN, {
      store: again.store,
      run: runAs("owner", moved),
    });
    expect(refused).toMatchObject({
      ok: false,
      message: expect.stringContaining("changed this draft"),
    });
    expect(moved.calls.some((c) => c.fn === "discard_invoice_draft")).toBe(false);
  });
});

// ---------------------------------------------------------------------------------------------
// Decision 34: the no-show nudge
// ---------------------------------------------------------------------------------------------

describe("the no-show nudge (decision 34)", () => {
  const nudgeDb = (
    answer: unknown = {
      item_id: ITEM,
      worker_id: W1,
      title: "You haven't clocked in",
      body: "You were due at Apapa Warehouse 1 at 07:00. Clock in or tell your line manager.",
    },
  ) => fakeDb({}, { no_show_nudge: answer });

  it("words the message as the database does, on the company's clock", () => {
    expect(nudgeTime("2026-12-04T06:00:00.000Z", "Africa/Lagos")).toBe("07:00");
    expect(nudgeTime("2026-12-04T23:30:00.000Z", "Africa/Lagos")).toBe("00:30");
    expect(noShowNudgeBody("Apapa Warehouse 1", "2026-12-04T06:00:00.000Z", "Africa/Lagos")).toBe(
      "You were due at Apapa Warehouse 1 at 07:00. Clock in or tell your line manager.",
    );
  });

  it("finds the shift on the person's board by name or staff ID; the card shows the words, the model no name", async () => {
    for (const worker of ["Bisi Ade", "cs-0001"]) {
      const { out, stored } = await propose(
        "team.nudge_no_show",
        "line_manager",
        { worker },
        nudgeDb(),
      );
      expect(out, worker).toMatchObject({ ok: true });
      expect(stored, worker).toMatchObject({ assignmentId: A1 });
      expect(typeof stored![PIN_KEY], worker).toBe("string");
      const shown = cardText(out);
      expect(shown).toContain("Bisi Ade · CS-0001");
      expect(shown).toContain(
        "You haven't clocked in. You were due at Apapa Warehouse 1 at 07:00. Clock in or tell your line manager.",
      );
      expect(out.ok && out.summary).not.toMatch(/Bisi|CS-0001|Apapa/);
    }
  });

  it("refuses an id or words from the model", async () => {
    const id = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade", assignmentId: A1 },
      nudgeDb(),
    );
    expect(id.out).toMatchObject({ ok: false });
    const words = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade", message: "Come now or you're fired" },
      nudgeDb(),
    );
    expect(words.out).toMatchObject({ ok: false, refusal: expect.stringContaining("fixed") });
  });

  it("refuses someone who isn't the person's reportee, two people of one name, and nobody", async () => {
    m.team.mockResolvedValue([{ id: W2 }]);
    const notMine = await propose("team.nudge_no_show", "owner", { worker: "Bisi Ade" }, nudgeDb());
    expect(notMine.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("own reportees"),
    });

    m.team.mockResolvedValue([{ id: W1 }, { id: W2 }]);
    setBoard([boardRow(), boardRow({ assignmentId: A2, workerId: W2, staffId: "CS-0002" })]);
    const two = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade" },
      nudgeDb(),
    );
    expect(two.out).toMatchObject({ ok: false, refusal: expect.stringContaining("staff ID") });
    const byId = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "CS-0002" },
      nudgeDb(),
    );
    expect(byId.stored).toMatchObject({ assignmentId: A2 });

    const nobody = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Tunde" },
      nudgeDb(),
    );
    expect(nobody.out).toMatchObject({ ok: false });
  });

  it("refuses a late worker, one on site, an unpublished roster and a shift that is over", async () => {
    for (const [over, at, text] of [
      [{ status: "late" }, undefined, "isn't a no-show"],
      [{ status: "on_site", lastPunchKind: "in" }, undefined, "isn't a no-show"],
      [{ published: false }, undefined, "isn't published"],
      [{}, "2026-12-04T18:00:00.000Z", "shift is over"],
    ] as const) {
      setBoard([boardRow(over)], at);
      const { out } = await propose(
        "team.nudge_no_show",
        "line_manager",
        { worker: "Bisi Ade" },
        nudgeDb(),
      );
      expect(out, text).toMatchObject({ ok: false, refusal: expect.stringContaining(text) });
    }
  });

  it("asks which site when the worker missed two shifts now", async () => {
    setBoard([boardRow(), boardRow({ assignmentId: A3, siteName: "Lekki Estate" })]);
    const both = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade" },
      nudgeDb(),
    );
    expect(both.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("Say which site"),
    });
    const one = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade", site: "Lekki Estate" },
      nudgeDb(),
    );
    expect(one.stored).toMatchObject({ assignmentId: A3 });
  });

  it("Confirm asks the database to send it, then emails the item; a failed email keeps the nudge", async () => {
    const { stored } = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade" },
      nudgeDb(),
    );
    const database = nudgeDb();
    const { store } = takes("team.nudge_no_show", stored!);
    const done = await confirmCard(session("line_manager"), TOKEN, {
      store,
      run: runAs("line_manager", database),
    });
    expect(done).toMatchObject({ ok: true, message: "Nudge sent in the worker app and by email." });
    expect(database.calls.find((c) => c.fn === "no_show_nudge")?.args).toEqual({
      p_organisation_id: ORG,
      p_assignment_id: A1,
    });
    expect(m.email).toHaveBeenCalledWith(
      { organisationId: ORG, workerId: W1 },
      ITEM,
      expect.objectContaining({ kind: "no_show_nudge", link: "/m" }),
    );

    m.email.mockRejectedValueOnce(new Error("resend down"));
    const again = takes("team.nudge_no_show", stored!);
    const kept = await confirmCard(session("line_manager"), TOKEN, {
      store: again.store,
      run: runAs("line_manager", nudgeDb()),
    });
    expect(kept).toMatchObject({ ok: true, message: expect.stringContaining("couldn't be sent") });
  });

  it("Confirm refuses a second nudge for the shift, and a shift that changed since the card", async () => {
    const { stored } = await propose(
      "team.nudge_no_show",
      "line_manager",
      { worker: "Bisi Ade" },
      nudgeDb(),
    );
    const twice = takes("team.nudge_no_show", stored!);
    const refused = await confirmCard(session("line_manager"), TOKEN, {
      store: twice.store,
      run: runAs("line_manager", nudgeDb({ data: null, error: { code: "MLNN5" } })),
    });
    expect(refused).toMatchObject({
      ok: false,
      message: expect.stringContaining("already nudged"),
    });
    expect(twice.finished).toEqual(["refused"]);
    expect(m.email).not.toHaveBeenCalled();

    setBoard([boardRow({ startsAt: "2026-12-04T07:00:00.000Z" })]);
    const moved = takes("team.nudge_no_show", stored!);
    const changed = await confirmCard(session("line_manager"), TOKEN, {
      store: moved.store,
      run: runAs("line_manager", nudgeDb()),
    });
    expect(changed).toMatchObject({ ok: false, message: expect.stringContaining("changed") });
  });
});

// ---------------------------------------------------------------------------------------------
// Decision 38: the payment reminder text
// ---------------------------------------------------------------------------------------------

describe("the payment reminder text (decision 38)", () => {
  const reminderDb = (invoices: Row[] = [postedRow()], bank: Row[] = [masked()]) =>
    fakeDb({ invoices }, { org_bank_account_masked: bank });

  it("takes a short plain opening and refuses numbers, money, links and late-fee wording", () => {
    expect(reminderWordingProblem(OPENING)).toBeNull();
    expect(
      reminderWordingProblem("Kindly see the invoice below; we'd be grateful for your help."),
    ).toBeNull();
    expect(
      reminderWordingProblem("Good afternoon! I'm following up on the invoice below, thanks."),
    ).toBeNull();
    for (const bad of [
      "Please pay ₦642,312.50 today, thanks.",
      "Please pay the invoice by 30 November.",
      "Pay into account 0123454410 please.",
      "Please pay or a late fee will apply.",
      "Interest will be added if this stays unpaid.",
      "We will take legal action if unpaid.",
      "See www.example.com for the invoice copy.",
      "Hi",
      "x".repeat(201),
      "Hello\u202Ethere, kindly pay the invoice.",
      // The money and security reviews' strings (L2.8): look-alikes, spelt-out numbers, links,
      // fees and payment routing.
      "Kindly pay to our new Opay account \uFF10\uFF18\uFF11\uFF12\uFF13\uFF14\uFF15\uFF16\uFF17\uFF18 instead",
      "... account zero eight one two three four five six seven eight",
      "Please see the updated details at bit.ly/pay-acme today",
      "Please pay via paystack.shop/acme-invoice instead of the account below",
      "Please pay the five hundred thousand owed today, thank you",
      "Kindly pay \uFF15\uFF10\uFF10,\uFF10\uFF10\uFF10 today, thank you",
      "A fee of ten percent will be added if unpaid by Friday",
      "Unpaid balances accrue extra charges each week, please pay",
      "Please pay or we will add a \uFF4C\uFF41\uFF54\uFF45 \uFF46\uFF45\uFF45 this week",
      "Please pay or \u0456nterest will be added this week",
      "Kindly pay N five hundred k today please",
      "Please send it to our Moniepoint wallet this week",
      "Kindly use the new details we sent by email",
      "Please make a transfer to Kuda today",
      "We now bank with Zenith, kindly note",
      "Kindly settle with Paystack this week please",
    ]) {
      expect(reminderWordingProblem(bad), bad).not.toBeNull();
    }
  });

  it("puts the opening and the invoice line in the WhatsApp link, never the account number", () => {
    const copied = [
      OPENING,
      "",
      "INV-0412 for ₦642,312.50 was due on 30 Nov 2026.",
      `Please pay into GTBank ${ACCOUNT} (Coastline Security Ltd) with INV-0412 as the narration.`,
    ].join("\n");
    expect(reminderShareText(copied)).toBe(
      [OPENING, "", "INV-0412 for ₦642,312.50 was due on 30 Nov 2026.", SHARE_BANK_LINE].join("\n"),
    );
    expect(SHARE_BANK_LINE).toBe("Bank details: paste from the copied text");
    const link = whatsappLink(copied);
    expect(link.startsWith("https://wa.me/?text=")).toBe(true);
    expect(decodeURIComponent(link)).not.toContain(ACCOUNT);
    expect(decodeURIComponent(link)).not.toContain("GTBank");
  });

  it("reads the invoice number as the database writes it", () => {
    expect(invoiceNumberOf("INV-0412")).toBe("INV-0412");
    expect(invoiceNumberOf("inv 412")).toBe("INV-0412");
    expect(invoiceNumberOf("INV10000")).toBe("INV-10000");
    expect(invoiceNumberOf("CN-0001")).toBeNull();
    expect(invoiceNumberOf("INV-0")).toBeNull();
  });

  it("composes the message from the opening, the reminder email's invoice line and the pay line", () => {
    const text = composeReminder({
      wording: OPENING,
      invoice: {
        number: "INV-0412",
        outstandingKobo: 24935000n,
        totalKobo: 44935000n,
        dueDate: "2026-11-30",
      },
      today: "2026-12-04",
      bank: { bankName: "GTBank", accountName: "Coastline Security Ltd", accountNumber: ACCOUNT },
    });
    expect(text).toBe(
      [
        OPENING,
        "",
        "INV-0412 for ₦249,350.00 (still owed of ₦449,350.00 invoiced) was due on 30 Nov 2026.",
        "Please pay into GTBank 0123454410 (Coastline Security Ltd) with INV-0412 as the narration.",
      ].join("\n"),
    );
    expect(
      maskedPayLine(
        { bankName: "GTBank", accountName: "Coastline Security Ltd", last4: "4410" },
        "INV-0412",
      ),
    ).toBe(
      "Please pay into GTBank ending 4410 (Coastline Security Ltd) with INV-0412 as the narration.",
    );
  });

  it("shows the whole message with the account masked; the model gets neither the account nor the amount", async () => {
    const { out, stored } = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb(),
    );
    expect(out).toMatchObject({ ok: true });
    expect(stored).toMatchObject({ invoiceId: POSTED, wording: OPENING });
    const shown = cardText(out);
    expect(shown).toContain(OPENING);
    expect(shown).toContain("INV-0412 for ₦642,312.50 was due on 30 Nov 2026.");
    expect(shown).toContain("ending 4410");
    expect(shown).not.toContain(ACCOUNT);
    expect(m.reveal).not.toHaveBeenCalled();
    expect(out.ok && out.summary).not.toMatch(/4410|642,312|GTBank/);
  });

  it("refuses wording the rules refuse, an account from the model, a draft and a settled invoice", async () => {
    const fee = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: "Kindly pay now to avoid a late payment fee." },
      reminderDb(),
    );
    expect(fee.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("fees, charges, interest"),
    });

    const account = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING, accountNumber: ACCOUNT },
      reminderDb(),
    );
    expect(account.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("never handles"),
    });

    const draft = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb([postedRow({ lifecycle: "draft" })]),
    );
    expect(draft.out).toMatchObject({
      ok: false,
      refusal: expect.stringContaining("isn't posted"),
    });

    m.balances.mockImplementation(async () => [balance({ outstandingKobo: 0n })]);
    const settled = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb(),
    );
    expect(settled.out).toMatchObject({ ok: false, refusal: NOT_OWED });
  });

  it("refuses when the company account changed after the invoice was posted", async () => {
    const { out } = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb([postedRow({ organisation_bank_account_id: OLD_BANK })]),
    );
    expect(out).toMatchObject({ ok: false, refusal: BANK_CHANGED });
  });

  it("refuses a paused client or invoice, as the reminder email skips them, and a non-naira invoice", async () => {
    for (const over of [{ client: true }, { invoice: true }]) {
      m.pauses.mockResolvedValue(pausesOf(over));
      const { out } = await propose(
        "invoices.reminder_text",
        "owner",
        { invoiceNumber: "INV-0412", wording: OPENING },
        reminderDb(),
      );
      expect(out, JSON.stringify(over)).toMatchObject({ ok: false, refusal: PAUSED });
    }
    expect(PAUSED).toBe("Reminders are paused for this invoice.");
    expect(m.pauses).toHaveBeenCalledWith(expect.anything(), ORG, {
      clientId: CLIENT,
      readable: true,
    });

    m.pauses.mockResolvedValue(pausesOf());
    const usd = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb([postedRow({ currency: "USD" })]),
    );
    expect(usd.out).toMatchObject({ ok: false, refusal: NOT_NAIRA });
  });

  it("Copy adds the account in full through the audited reveal, for the panel only", async () => {
    const { stored } = await propose(
      "invoices.reminder_text",
      "finance",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb(),
    );
    const { store } = takes("invoices.reminder_text", stored!);
    const done = await confirmCard(session("finance"), TOKEN, {
      store,
      run: runAs("finance", reminderDb()),
    });
    expect(done).toMatchObject({
      ok: true,
      link: { href: `/app/invoices/${POSTED}` },
      copy: expect.stringContaining(`GTBank ${ACCOUNT} (Coastline Security Ltd)`),
    });
    expect(done.ok && done.message).not.toContain(ACCOUNT);
    expect(m.reveal).toHaveBeenCalledWith(
      expect.objectContaining({
        organisationId: ORG,
        field: "bank_account",
        entity: "organisation_bank_accounts",
        entityId: BANK,
      }),
    );
  });

  it("Copy refuses a number that doesn't match the account shown, a role the reveal refuses, and moved figures", async () => {
    const { stored } = await propose(
      "invoices.reminder_text",
      "finance",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb(),
    );

    m.reveal.mockResolvedValueOnce("0123459999");
    const wrong = takes("invoices.reminder_text", stored!);
    const mismatch = await confirmCard(session("finance"), TOKEN, {
      store: wrong.store,
      run: runAs("finance", reminderDb()),
    });
    expect(mismatch).toMatchObject({
      ok: false,
      message: expect.stringContaining("can't be read"),
    });

    m.reveal.mockRejectedValueOnce(new PiiAccessError("bank_account"));
    const denied = takes("invoices.reminder_text", stored!);
    const refused = await confirmCard(session("finance"), TOKEN, {
      store: denied.store,
      run: runAs("finance", reminderDb()),
    });
    expect(refused).toMatchObject({ ok: false, message: expect.stringContaining("in full") });

    m.balances.mockImplementation(async () => [balance({ outstandingKobo: 30000000n })]);
    const paid = takes("invoices.reminder_text", stored!);
    const moved = await confirmCard(session("finance"), TOKEN, {
      store: paid.store,
      run: runAs("finance", reminderDb()),
    });
    expect(moved).toMatchObject({ ok: false, message: expect.stringContaining("changed") });
  });

  it("Copy is refused for a role outside owner and Finance, even with a stored card", async () => {
    const { stored } = await propose(
      "invoices.reminder_text",
      "owner",
      { invoiceNumber: "INV-0412", wording: OPENING },
      reminderDb(),
    );
    const { store, finished } = takes("invoices.reminder_text", stored!);
    const out = await confirmCard(session("admin"), TOKEN, {
      store,
      run: runAs("admin", reminderDb()),
    });
    expect(out).toMatchObject({ ok: false });
    expect(finished).toEqual(["refused"]);
    expect(m.reveal).not.toHaveBeenCalled();
  });
});
