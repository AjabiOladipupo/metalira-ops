// Slice 11.9: Lira's `setup.progress` facts. The loaders are the ones behind Home's three cards, so
// a role, hidden area or switched-off part that leaves a card off Home leaves it out here too;
// a checklist the person hid still counts; a part that can't be read is "unavailable" and never
// fails the others. Doubles for the Supabase client and the readiness reads, as later-loader.test.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole, type Access } from "@/lib/access";
import type { AppMode } from "@/lib/app-mode";
import { EMPTY_GAP, peopleGap } from "@/lib/setup/readiness";
import {
  NOTE_HIDDEN_ASK_OWNER,
  NOTE_HIDDEN_CAN_SWITCH,
  NOTE_NONE,
  NOTE_WAITING,
  NOTE_NO_CLIENT,
  NOTE_NO_PEOPLE,
  NOTE_UNAVAILABLE,
  assembleProgress,
  idleSection,
  progressLink,
  sectionFromItems,
  type ProgressItem,
} from "@/lib/setup/progress";
import type { Modules } from "@/lib/modules";
import type { ManagerRole } from "@/lib/roles";
import type { Database } from "@/types/db";

const readiness = vi.hoisted(() => ({
  loadInvoiceState: vi.fn(),
  loadVatAndNumbering: vi.fn(),
  loadBankFacts: vi.fn(),
  loadInvoiceBlockers: vi.fn(),
  loadPayrollState: vi.fn(),
  loadPayrollPeople: vi.fn(),
  loadPayrollPeopleCheap: vi.fn(),
  loadPayrollMembers: vi.fn(),
  loadBankChangesOnTheWay: vi.fn(),
}));
vi.mock("@/server/setup/readiness", () => readiness);
const clock = vi.hoisted(() => ({ today: "2026-12-21" }));
vi.mock("@/server/business/contracts-data", () => ({
  organisationToday: vi.fn(async () => clock.today),
}));

import { loadSetupProgress } from "@/server/setup/progress";

const ORG = "a0000000-0000-4000-8000-000000000001";
const CLIENT = "c0000000-0000-4000-8000-000000000001";

interface TableResult {
  rows?: unknown[];
  error?: { code: string } | null;
}

function fakeClient(tables: Record<string, TableResult>) {
  const reads: string[] = [];
  const from = (table: string) => {
    reads.push(table);
    const result = tables[table] ?? { rows: [] };
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "in", "is", "order", "limit"])
      builder[op] = () => builder;
    builder.maybeSingle = () =>
      Promise.resolve({ data: result.rows?.[0] ?? null, error: result.error ?? null });
    builder.then = (resolve: (value: unknown) => void) =>
      resolve({ data: result.rows ?? [], error: result.error ?? null });
    return builder;
  };
  return { client: { from } as unknown as SupabaseClient<Database>, reads };
}

const ANSWERS = {
  industry: "security",
  staff_band: "11_50",
  sends_invoices: true,
  runs_payroll: true,
};
const PAY_CYCLE = { pay_cycle_start_day: 20, pay_day: 25 };
const ALL_ON: Modules = { shifts: true, people: true, payroll: true };

/** A company with a client, a site, people, a roster and a clock-in: setup is finished. */
const SETUP_DONE = {
  sites: { rows: [{ kind: "client", name: "Lekki Gate", address: null, geofence_set_at: null }] },
  workers: { rows: [{ id: "w1" }] },
  roster_publications: { rows: [{ id: "r1" }] },
  punches: { rows: [{ id: "p1" }] },
  clients: { rows: [{ id: CLIENT }] },
};

function run(
  role: ManagerRole,
  over: {
    tables?: Record<string, TableResult>;
    modules?: Modules;
    mode?: AppMode;
    access?: Access;
    answers?: unknown[];
  } = {},
) {
  const fake = fakeClient({
    company_setup_answers: { rows: over.answers ?? [ANSWERS] },
    organisations: { rows: [PAY_CYCLE] },
    ...over.tables,
  });
  const progress = loadSetupProgress({
    supabase: fake.client,
    organisationId: ORG,
    userId: "user-1",
    access: over.access ?? accessFromRole(role),
    modules: over.modules ?? ALL_ON,
    appMode: over.mode ?? "full",
  });
  return { progress, fake };
}

/** The people behind the gaps: the card links them, Lira never sees them. */
const PERSON_IDS = [1, 2, 3, 4].map((n) => `d0000000-0000-4000-8000-00000000000${n}`);

const NO_GAPS = {
  workers: 4,
  missingPayRate: EMPTY_GAP,
  missingBankDetails: EMPTY_GAP,
  missingRsaPin: EMPTY_GAP,
};

beforeEach(() => {
  clock.today = "2026-12-21";
  for (const fn of Object.values(readiness)) fn.mockReset();
  readiness.loadInvoiceState.mockResolvedValue({
    clients: true,
    invoiceDrafted: false,
    invoicePosted: false,
  });
  readiness.loadVatAndNumbering.mockResolvedValue({
    vat: {
      registered: false,
      registeredFrom: null,
      rateInForce: true,
      smallBusinessConfirmed: null,
    },
    nextInvoiceNumber: "INV-0001",
  });
  readiness.loadBankFacts.mockResolvedValue({ inForce: false, verification: "none" });
  readiness.loadInvoiceBlockers.mockResolvedValue({
    invoicesReady: 0,
    clientsBlocked: 0,
    noBillingContact: 0,
    noRate: 0,
    outsideContractDates: 0,
    toCorrect: 0,
    daysNotApproved: 0,
  });
  readiness.loadPayrollState.mockResolvedValue({
    workers: true,
    anyPayRate: true,
    runReleased: false,
    runPrepared: false,
  });
  const gaps = {
    ...NO_GAPS,
    missingPayRate: peopleGap(
      4,
      {
        people: [
          { id: PERSON_IDS[0]!, name: "Ada Obi" },
          { id: PERSON_IDS[1]!, name: "Bola Musa" },
          { id: PERSON_IDS[2]!, name: "Chi Eze" },
          { id: PERSON_IDS[3]!, name: "Dayo" },
        ],
      },
      true,
    ),
    missingRsaPin: peopleGap(2, { people: [{ id: PERSON_IDS[0]!, name: "Ada Obi" }] }, true),
  };
  readiness.loadPayrollPeople.mockResolvedValue(gaps);
  readiness.loadPayrollPeopleCheap.mockResolvedValue(gaps);
  readiness.loadPayrollMembers.mockResolvedValue([
    { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
  ]);
});

const allReads = () => Object.values(readiness).flatMap((fn) => fn.mock.calls);
type Progress = Awaited<ReturnType<typeof loadSetupProgress>>;
const section = (p: Progress, key: string) => p.checklists.find((s) => s.checklist === key);
const kinds = (p: Progress) => p.checklists.map((s) => s.checklist);

describe("setup.progress for an owner", () => {
  it("shows the setup checklist's steps, the first not done as the next step, and the company's answers", async () => {
    const p = await run("owner").progress;
    const setup = section(p, "setup")!;
    expect(setup.status).toBe("in_progress");
    expect(setup.steps.map((s) => [s.title, s.done])).toEqual([
      ["Company details", true],
      ["Add your first site", false],
      ["Add your people", false],
      ["Say who you need and what you charge", false],
      ["Publish a roster", false],
      ["Get workers onto the app", false],
      ["See your first clock-in", false],
    ]);
    expect([setup.done, setup.total]).toEqual([1, 7]);
    expect(setup.next).toMatchObject({
      title: "Add your first site",
      link: { href: "/app/clients/new", label: "Add your first site" },
    });
    expect(setup.steps[2]!.another_way).toEqual({
      href: "/app/people/new",
      label: "Add one person",
    });
    expect(p.company).toEqual({
      industry: "Security",
      staff: "11 to 50",
      sendsInvoices: true,
      runsPayroll: true,
      partsOn: ["Shifts", "People", "Payroll"],
    });
    expect(p.next).toMatchObject({ checklist: "setup", title: "Add your first site" });
    expect(p.allDone).toBe(false);
    expect(p.mode).toBe("full");
  });

  it("opens the first client's site form once there is a client", async () => {
    const p = await run("owner", { tables: { clients: { rows: [{ id: CLIENT }] } } }).progress;
    expect(section(p, "setup")!.next!.link!.href).toBe(`/app/clients/${CLIENT}/sites/new`);
  });

  it("moves to the billing steps once setup is finished, with each step's own screen", async () => {
    const p = await run("owner", { tables: SETUP_DONE }).progress;
    expect(section(p, "setup")!.status).toBe("complete");
    const bill = section(p, "bill")!;
    expect(bill.status).toBe("in_progress");
    expect(bill.steps.map((s) => [s.title, s.done])).toEqual([
      ["Set your VAT status", true],
      ["Check your invoice numbers", true],
      ["Add the bank account clients pay into", false],
      ["Draft your first invoice", false],
      ["Post your first invoice", false],
    ]);
    expect(bill.steps[1]!.note).toBe("Your next invoice is INV-0001.");
    expect(bill.next!.link!.href).toBe("/app/settings/bank-account");
    expect(p.next).toMatchObject({
      checklist: "bill",
      title: "Add the bank account clients pay into",
    });
    // The buttons: the next step of each section still open, never a finished section's.
    expect(p.links.map((l) => l.href)).toEqual(["/app/settings/bank-account", "/app/people"]);
  });

  it("counts a checklist the person hid from Home, and never reads the hide", async () => {
    const { progress, fake } = run("owner", {
      tables: { setup_checklist_dismissals: { rows: [{ id: "d" }] } },
    });
    const p = await progress;
    expect(section(p, "setup")!.status).toBe("in_progress");
    expect(fake.reads).not.toContain("setup_checklist_dismissals");
  });

  it("says each part is done when it is, and everything done when all are", async () => {
    readiness.loadInvoiceState.mockResolvedValue({
      clients: true,
      invoiceDrafted: true,
      invoicePosted: true,
    });
    readiness.loadPayrollState.mockResolvedValue({
      workers: true,
      anyPayRate: true,
      runReleased: true,
      runPrepared: true,
    });
    const p = await run("owner", { tables: SETUP_DONE }).progress;
    expect(p.checklists.map((s) => [s.checklist, s.status])).toEqual([
      ["setup", "complete"],
      ["bill", "complete"],
      ["payroll", "complete"],
    ]);
    expect(p.allDone).toBe(true);
    expect(p.next).toBeNull();
    expect(p.note).toMatch(/Every checklist that applies is done/);
    expect(p.links).toEqual([]);
    expect(readiness.loadVatAndNumbering).not.toHaveBeenCalled();
    expect(readiness.loadPayrollPeople).not.toHaveBeenCalled();
  });

  it("starts billing with the first client when there is none, and payroll with people", async () => {
    readiness.loadInvoiceState.mockResolvedValue({
      clients: false,
      invoiceDrafted: false,
      invoicePosted: false,
    });
    readiness.loadPayrollState.mockResolvedValue({
      workers: false,
      anyPayRate: false,
      runReleased: false,
      runPrepared: false,
    });
    const p = await run("owner").progress;
    const bill = section(p, "bill")!;
    expect(bill).toMatchObject({ status: "not_started", note: NOTE_NO_CLIENT });
    expect(bill.next).toMatchObject({
      title: "Add your first client",
      link: { href: "/app/clients/new" },
    });
    expect(section(p, "payroll")).toMatchObject({ status: "not_started", note: NOTE_NO_PEOPLE });
    expect(readiness.loadVatAndNumbering).not.toHaveBeenCalled();
  });

  it("lists the payroll steps with the first three names, the RSA PIN as optional and never counted", async () => {
    const p = await run("owner").progress;
    const payroll = section(p, "payroll")!;
    expect(payroll.status).toBe("in_progress");
    const rates = payroll.steps.find((s) => s.title === "Set a pay rate for everyone")!;
    expect(rates).toMatchObject({ done: false, note: "Ada Obi, Bola Musa, Chi Eze and 1 more" });
    expect(JSON.stringify(rates)).not.toContain("Dayo");
    const rsa = payroll.steps.find((s) => s.title === "Add an RSA PIN for everyone")!;
    expect(rsa.optional).toBe(true);
    expect(rsa.detail).toContain("2 people have no RSA PIN yet");
    expect(payroll.total).toBe(5);
    expect(payroll.next!.title).toBe("Set a pay rate for everyone");
    // The full readiness read, because the pay day is within a week.
    expect(readiness.loadPayrollPeople).toHaveBeenCalledTimes(1);
  });

  it("carries no number, pay figure, bank account or staff ID anywhere in the result", async () => {
    const json = JSON.stringify(await run("owner", { tables: SETUP_DONE }).progress)
      // A client's id inside a link is the one long run of digits there may be.
      .replace(/[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g, "<id>");
    expect(json).not.toMatch(/\d{8,}/);
    expect(json).not.toMatch(/staff_?id|rsa_?pin|"bank|₦|kobo|salary|\bnin\b|bvn/i);
  });
});

describe("setup.progress and the people behind a gap (slice 13.1 review)", () => {
  it("gives Lira names only: no id, and no people or ids key", async () => {
    const json = JSON.stringify(await run("owner", { tables: SETUP_DONE }).progress);
    expect(json).toContain("Ada Obi");
    for (const id of PERSON_IDS) expect(json).not.toContain(id);
    expect(json).not.toMatch(/"(people|ids)":/);
  });
});

describe("setup.progress for the other roles", () => {
  it("gives an admin setup and billing, and reads nothing for payroll", async () => {
    const { progress, fake } = run("admin", { tables: SETUP_DONE });
    expect(kinds(await progress)).toEqual(["setup", "bill"]);
    expect(readiness.loadPayrollState).not.toHaveBeenCalled();
    expect(fake.reads).not.toContain("organisations");
  });

  it("gives HR only payroll, with names (HR opens People) and an ask-an-owner step with no link", async () => {
    const p = await run("hr").progress;
    expect(p.company).toBeNull();
    expect(kinds(p)).toEqual(["payroll"]);
    const payroll = p.checklists[0]!;
    expect(payroll.steps.find((s) => s.title === "Set a pay rate for everyone")!.note).toContain(
      "Ada Obi",
    );
    expect(payroll.steps.find((s) => s.title.startsWith("Ask an owner"))!.link).toBeNull();
    expect(readiness.loadInvoiceState).not.toHaveBeenCalled();
  });

  it("gives Finance only the billing steps", async () => {
    const p = await run("finance").progress;
    expect(kinds(p)).toEqual(["bill"]);
    expect(p.company).toBeNull();
    expect(readiness.loadPayrollState).not.toHaveBeenCalled();
  });

  it.each(["ops_manager", "line_manager"] as ManagerRole[])(
    "gives %s nothing, reads nothing and says so",
    async (role) => {
      const { progress, fake } = run(role);
      const p = await progress;
      expect(p.checklists).toEqual([]);
      expect(p.next).toBeNull();
      expect(p.allDone).toBe(false);
      expect(p.note).toBe(NOTE_NONE);
      expect(fake.reads).toEqual([]);
      expect(allReads()).toEqual([]);
    },
  );

  it("leaves out a part a custom role hides: nothing about it is read", async () => {
    const custom = (areas: string[]): Access => ({
      ...accessFromRole("finance"),
      packs: new Set(["finance", "hr"]) as never,
      areas: new Set(areas) as never,
    });
    // No Clients: no billing steps, payroll stays.
    let p = await run("finance", {
      access: custom(["settings", "invoices", "unbilled", "collections", "payroll", "people"]),
    }).progress;
    expect(kinds(p)).toEqual(["payroll"]);
    expect(readiness.loadInvoiceState).not.toHaveBeenCalled();
    // No Payroll: no payroll steps, billing stays.
    readiness.loadPayrollState.mockClear();
    p = await run("finance", {
      access: custom(["settings", "invoices", "unbilled", "collections", "clients", "people"]),
    }).progress;
    expect(kinds(p)).toEqual(["bill"]);
    expect(readiness.loadPayrollState).not.toHaveBeenCalled();
  });

  it("has no payroll part while Payroll is off, and reads nothing for it", async () => {
    const { progress, fake } = run("owner", {
      modules: { shifts: true, people: true, payroll: false },
    });
    const p = await progress;
    expect(kinds(p)).toEqual(["setup", "bill"]);
    expect(fake.reads).not.toContain("organisations");
    expect(readiness.loadPayrollState).not.toHaveBeenCalled();
    expect(p.company!.partsOn).toEqual(["Shifts", "People"]);
  });

  it("starts a company with no staff from its clients", async () => {
    const p = await run("owner", {
      modules: { shifts: false, people: false, payroll: false },
      answers: [{ ...ANSWERS, staff_band: "none", runs_payroll: false }],
    }).progress;
    expect(section(p, "setup")!.steps.map((s) => s.title)).toEqual([
      "Company details",
      "Add your first client",
      "Add a contract",
      "Create your first invoice",
    ]);
    expect(kinds(p)).toEqual(["setup", "bill"]);
  });

  it("has no checklist for an older company that never answered the first-day questions", async () => {
    const p = await run("owner", { answers: [] }).progress;
    expect(p.company).toBeNull();
    expect(p.checklists).toEqual([]);
    expect(p.note).toBe(NOTE_NONE);
  });
});

describe("setup.progress in Simple mode", () => {
  it("opens Invoices for the draft step, and Full opens Ready to bill", async () => {
    const link = async (mode: AppMode) => {
      const p = await run("owner", { tables: SETUP_DONE, mode }).progress;
      return section(p, "bill")!.steps.find((s) => s.title === "Draft your first invoice")!.link!
        .href;
    };
    expect(await link("simple")).toBe("/app/invoices");
    expect(await link("full")).toBe("/app/unbilled");
  });

  it("never links a screen Simple hides", () => {
    expect(progressLink("Revenue", "/app/revenue", "simple")).toBeNull();
    expect(progressLink("Stores", "/app/stores/new", "simple")).toBeNull();
    expect(progressLink("Revenue", "/app/revenue", "full")).toEqual({
      href: "/app/revenue",
      label: "Revenue",
    });
    expect(progressLink("Home", "/app", "simple")).toEqual({ href: "/app", label: "Home" });
  });
});

describe("setup.progress, first-day answers and hidden screens (11.9 review)", () => {
  const custom = (areas: string[]): Access => ({
    ...accessFromRole("admin"),
    packs: new Set(["admin"]) as never,
    areas: new Set(areas) as never,
  });

  it("gives the company's first-day answers only to a role that shows Settings", async () => {
    const shown = await run("admin", { access: custom(["settings", "clients", "people"]) })
      .progress;
    expect(shown.company).toMatchObject({ industry: "Security" });
    const hidden = await run("admin", { access: custom(["clients", "people"]) }).progress;
    expect(hidden.company).toBeNull();
    // The steps themselves are unchanged by the hidden area.
    expect(kinds(hidden)).toEqual(kinds(shown));
  });

  it("says a step's screen is hidden in Simple mode, never a next step with no word, and who can switch", () => {
    const items: ProgressItem[] = [
      { title: "See margins", detail: "Look.", href: "/app/revenue", done: false },
    ];
    const asOwner = sectionFromItems("bill", items, "simple", true);
    expect(asOwner.next?.link).toBeNull();
    expect(asOwner.next?.note).toBe(NOTE_HIDDEN_CAN_SWITCH);
    expect(asOwner.next?.note).toContain("Show everything in Settings > Company");
    const asAdmin = sectionFromItems("bill", items, "simple", false);
    expect(asAdmin.next?.note).toBe(NOTE_HIDDEN_ASK_OWNER);
    // A count the card shows stays, with the sentence after it.
    const withNote = sectionFromItems("bill", [{ ...items[0]!, note: "2 to do" }], "simple", false);
    expect(withNote.next?.note).toBe(`2 to do ${NOTE_HIDDEN_ASK_OWNER}`);
    // Full mode and a done or link-less (ask an owner) step get no such sentence.
    expect(sectionFromItems("bill", items, "full", true).next?.note).toBeUndefined();
    const noHref = sectionFromItems("bill", [{ ...items[0]!, href: undefined }], "simple", true);
    expect(noHref.next?.note).toBeUndefined();
    const done = sectionFromItems("bill", [{ ...items[0]!, done: true }], "simple", true);
    expect(done.steps[0]).not.toHaveProperty("note");
  });
});

describe("setup.progress when a read fails", () => {
  it("marks that part unavailable, keeps the others, and logs the part and error name only", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    readiness.loadPayrollState.mockRejectedValue(new TypeError("Ada Obi 0123456789 secret"));
    const p = await run("owner", { tables: SETUP_DONE }).progress;
    expect(section(p, "payroll")).toMatchObject({ status: "unavailable", note: NOTE_UNAVAILABLE });
    expect(section(p, "bill")!.status).toBe("in_progress");
    expect(section(p, "setup")!.status).toBe("complete");
    expect(log).toHaveBeenCalledWith("setup.progress_read_failed: payroll TypeError");
    expect(JSON.stringify(log.mock.calls)).not.toContain("secret");
    expect(p.allDone).toBe(false);
    log.mockRestore();
  });

  it("is unavailable when the pay cycle can't be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = await run("owner", { tables: { organisations: { rows: [] } } }).progress;
    expect(section(p, "payroll")!.status).toBe("unavailable");
    log.mockRestore();
  });

  it("is unavailable when the setup facts can't be read", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const p = await run("owner", { tables: { workers: { error: { code: "XX" } } } }).progress;
    expect(section(p, "setup")!.status).toBe("unavailable");
    expect(section(p, "bill")!.status).toBe("in_progress");
    log.mockRestore();
  });
});

describe("the pure shaping", () => {
  const item = (over: Partial<ProgressItem> = {}): ProgressItem => ({
    title: "A step",
    detail: "Do it.",
    href: "/app/people",
    done: false,
    ...over,
  });

  it("leaves a done step's sentence out and counts only the steps that count", () => {
    const s = sectionFromItems(
      "payroll",
      [
        item({ title: "One", done: true }),
        item({ title: "Two" }),
        item({ title: "Three", advisory: true }),
      ],
      "full",
    );
    expect(s.steps[0]).not.toHaveProperty("detail");
    expect(s.steps[2]).toMatchObject({ optional: true, detail: "Do it." });
    expect([s.done, s.total, s.status, s.next?.title]).toEqual([1, 2, "in_progress", "Two"]);
  });

  it("is complete while only an optional step is left", () => {
    const s = sectionFromItems(
      "payroll",
      [item({ done: true }), item({ title: "PINs", advisory: true })],
      "full",
    );
    expect(s.status).toBe("complete");
    expect(s.next).toBeNull();
  });

  it("only links the app's own paths", () => {
    expect(progressLink("x", "https://example.com/app", "full")).toBeNull();
    expect(progressLink("x", "/app/people?x=1", "full")).toBeNull();
    expect(progressLink("x", "/m/clock-in", "full")).toBeNull();
    expect(progressLink("x", undefined, "full")).toBeNull();
    expect(progressLink("x".repeat(80), "/app/people", "full")!.label).toHaveLength(60);
  });

  it("offers the first open section's step first, and an idle section's note", () => {
    const open = sectionFromItems(
      "bill",
      [item({ title: "Bill step", href: "/app/invoices" })],
      "full",
    );
    const idle = idleSection("payroll", "not_started", NOTE_NO_PEOPLE);
    const p = assembleProgress({ company: null, mode: "full", sections: [idle, open] });
    expect(p.next).toMatchObject({ checklist: "bill", title: "Bill step" });
    expect(p.links).toEqual([{ href: "/app/invoices", label: "Bill step" }]);
    expect(p).not.toHaveProperty("note");
  });

  it("says nothing is waiting when sections exist but none is under way", () => {
    const idle = idleSection("payroll", "not_started", NOTE_NO_PEOPLE);
    const p = assembleProgress({ company: null, mode: "full", sections: [idle] });
    expect(p.next).toBeNull();
    expect(p.allDone).toBe(false);
    expect(p.note).toBe(NOTE_WAITING);
    // No sections at all is a different sentence.
    expect(assembleProgress({ company: null, mode: "full", sections: [] }).note).toBe(NOTE_NONE);
  });
});
