/**
 * Slice 11.9: Lira as the "what do I do next" guide (docs/PHASE_11.md "What 11.9 built"). Two
 * reads, no cards: `setup.progress` (the checklists, from the loaders behind Home's cards) and
 * `help.search` (the help pages). Both are manager reads only, run as the person, offered to every
 * manager role, never to a supervisor or a worker, and free of personal numbers.
 */
import type { SupabaseClient } from "@supabase/supabase-js";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole, type Access } from "@/lib/access";
import { findHelpPages, HELP_INDUSTRIES } from "@/lib/help/pages";
import { ALL_MODULES_ON } from "@/lib/modules";
import { SETUP_INDUSTRIES } from "@/lib/setup/answers";
import { EMPTY_GAP, peopleGap } from "@/lib/setup/readiness";
import { MANAGER_ROLES, type ManagerRole } from "@/lib/roles";
import { findCapability } from "@/server/capabilities/registry";
import { AREA_FREE_LIRA_READS, hiddenReadArea } from "@/server/lira/areas";
import { LIRA_LINKS } from "@/server/lira/links";
import { liraInstructions, supervisorInstructions, workerInstructions } from "@/server/lira/prompt";
import { helpIndustryFor } from "@/server/lira/reads/guide";
import { COMPOSITE_READS } from "@/server/lira/reads/names";
import { createLiraToolbox, liraCapabilities, runLiraRead, toolNameFor } from "@/server/lira/tools";
import { supervisorCapabilities } from "@/server/lira/supervisor/tools";
import { workerCapabilities } from "@/server/lira/worker/tools";
import type { MutationContext } from "@/server/identity/mutate";
import type { Database } from "@/types/db";

// The first test loads the whole capability registry.
vi.setConfig({ testTimeout: 60_000 });

const readiness = vi.hoisted(() => ({
  loadInvoiceState: vi.fn(),
  loadVatAndNumbering: vi.fn(),
  loadBankFacts: vi.fn(),
  loadInvoiceBlockers: vi.fn(),
  loadPayrollState: vi.fn(),
  loadPayrollPeople: vi.fn(),
  loadPayrollPeopleCheap: vi.fn(),
  loadPayrollMembers: vi.fn(),
}));
vi.mock("@/server/setup/readiness", () => readiness);
vi.mock("@/server/business/contracts-data", () => ({
  organisationToday: vi.fn(async () => "2026-12-21"),
}));

const ORG = "00000000-0000-4000-8000-0000000000aa";
const USER = "00000000-0000-4000-8000-000000000001";
const CLIENT = "00000000-0000-4000-8000-0000000000c1";

/** A Supabase double: every query resolves to its table's rows (one row for `maybeSingle`). */
function fakeSupabase(tables: Record<string, unknown[]>) {
  const from = (table: string) => {
    const rows = tables[table] ?? [];
    const builder: Record<string, unknown> = {};
    for (const op of ["select", "eq", "neq", "in", "is", "order", "limit"])
      builder[op] = () => builder;
    builder.maybeSingle = () => Promise.resolve({ data: rows[0] ?? null, error: null });
    builder.then = (resolve: (value: unknown) => void) => resolve({ data: rows, error: null });
    return builder;
  };
  return { from } as unknown as SupabaseClient<Database> & MutationContext["supabase"];
}

const TABLES = {
  company_setup_answers: [
    { industry: "security", staff_band: "11_50", sends_invoices: true, runs_payroll: true },
  ],
  organisations: [{ pay_cycle_start_day: 20, pay_day: 25, app_mode: "full" }],
  sites: [{ kind: "client", name: "Lekki Gate", address: null, geofence_set_at: null }],
  workers: [{ id: "w1" }],
  roster_publications: [{ id: "r1" }],
  punches: [{ id: "p1" }],
  clients: [{ id: CLIENT }],
};

function ctx(role: ManagerRole, over: { access?: Access; appMode?: "simple" | "full" } = {}) {
  return {
    supabase: fakeSupabase(TABLES),
    userId: USER,
    organisationId: ORG,
    role,
    ...(over.access ? { access: over.access } : {}),
    modules: ALL_MODULES_ON,
    businessType: "workforce" as const,
    ...(over.appMode ? { appMode: over.appMode } : {}),
  };
}

beforeEach(() => {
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
  readiness.loadInvoiceBlockers.mockResolvedValue(null);
  readiness.loadPayrollState.mockResolvedValue({
    workers: true,
    anyPayRate: true,
    runReleased: false,
    runPrepared: false,
  });
  const gaps = {
    workers: 4,
    missingPayRate: peopleGap(2, { people: [{ name: "Ada Obi" }, { name: "Bola Musa" }] }, true),
    missingBankDetails: EMPTY_GAP,
    missingRsaPin: peopleGap(1, { people: [{ name: "Ada Obi" }] }, true),
  };
  readiness.loadPayrollPeople.mockResolvedValue(gaps);
  readiness.loadPayrollPeopleCheap.mockResolvedValue(gaps);
  readiness.loadPayrollMembers.mockResolvedValue([
    { userId: "o", packs: ["owner"], confirmed: false, payrollShown: true },
  ]);
});

const progress = () => findCapability("setup.progress")!;
const helpSearch = () => findCapability("help.search")!;

describe("the two reads in the registry", () => {
  it("are manager reads Lira may use, with no change and no card", () => {
    for (const cap of [progress(), helpSearch()]) {
      expect(cap.kind).toBe("read");
      expect(cap.audience).toBe("manager");
      expect(cap.agent).toBe(true);
      expect(cap.changes).toBe("none");
      expect(cap.action).toBeNull();
      expect([...cap.roles]).toEqual([...MANAGER_ROLES]);
      expect(cap.description).toMatch(/^Use|Use for/);
    }
    expect(progress().input).toBeNull();
    expect(helpSearch().input!.safeParse({ question: "how do I invite a worker" }).success).toBe(
      true,
    );
    expect(helpSearch().input!.safeParse({ question: "" }).success).toBe(false);
    expect(helpSearch().input!.safeParse({ question: "x".repeat(300) }).success).toBe(false);
    expect(helpSearch().input!.safeParse({}).success).toBe(false);
  });

  it("tell the model when to use them", () => {
    expect(progress().description).toMatch(/what should I do next/i);
    expect(helpSearch().description).toMatch(/how do I/i);
  });

  it("are area-free, told who is asking, and link to Home and Help", () => {
    for (const name of ["setup.progress", "help.search"]) {
      expect(AREA_FREE_LIRA_READS.has(name)).toBe(true);
      expect(COMPOSITE_READS.has(name)).toBe(true);
    }
    expect(LIRA_LINKS["setup.progress"]).toEqual({ href: "/app", label: "Home" });
    expect(LIRA_LINKS["help.search"]).toEqual({ href: "/app/help", label: "Help" });
  });

  it("are offered to every manager role, and to a custom role whatever areas it hides", () => {
    const custom: Access = {
      ...accessFromRole("hr"),
      packs: new Set(["hr"]) as never,
      areas: new Set(["people"]) as never,
    };
    expect(hiddenReadArea("setup.progress", custom)).toBeNull();
    expect(hiddenReadArea("help.search", custom)).toBeNull();
    for (const role of MANAGER_ROLES) {
      const tools = Object.keys(createLiraToolbox(ctx(role)).tools);
      expect(tools, role).toContain(toolNameFor("setup.progress"));
      expect(tools, role).toContain(toolNameFor("help.search"));
    }
    expect(Object.keys(createLiraToolbox(ctx("hr", { access: custom })).tools)).toContain(
      toolNameFor("help.search"),
    );
  });

  it("are never a supervisor's or a worker's tool", () => {
    const names = new Set(["setup.progress", "help.search"]);
    expect(supervisorCapabilities().filter((c) => names.has(c.name))).toEqual([]);
    expect(workerCapabilities().filter((c) => names.has(c.name))).toEqual([]);
    expect(liraCapabilities().filter((c) => names.has(c.name))).toHaveLength(2);
  });
});

describe("setup.progress through Lira's dispatcher", () => {
  it("answers an owner with the next step, run as the person with the company's mode", async () => {
    const out = await runLiraRead(ctx("owner"), progress(), {});
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const data = out.data as {
      next: { checklist: string; title: string; link: { href: string } };
      checklists: { checklist: string; status: string }[];
      links: { href: string; label: string }[];
    };
    // Setup is finished, so billing is next.
    expect(data.checklists.map((c) => [c.checklist, c.status])).toEqual([
      ["setup", "complete"],
      ["bill", "in_progress"],
      ["payroll", "in_progress"],
    ]);
    expect(data.next).toMatchObject({
      checklist: "bill",
      title: "Add the bank account clients pay into",
      link: { href: "/app/settings/bank-account" },
    });
    expect(data.links.map((l) => l.href)).toEqual(["/app/settings/bank-account", "/app/people"]);
    // Nothing the cleaner hides: no sensitive key tripped it.
    expect(JSON.stringify(out.data)).not.toContain("[hidden]");
    expect(JSON.stringify(out.data)).toContain("Ada Obi");
  });

  it("gives a line manager an empty answer that says what to do instead, and reads nothing", async () => {
    const out = await runLiraRead(ctx("line_manager"), progress(), {});
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.data).toMatchObject({ checklists: [], next: null, allDone: false });
    expect(JSON.stringify(out.data)).toContain("help pages");
    expect(Object.values(readiness).flatMap((fn) => fn.mock.calls)).toEqual([]);
  });

  it("shows the toolbox's buttons: Home, then the steps, only screens the role may open", async () => {
    const toolbox = createLiraToolbox(ctx("owner"));
    const t = toolbox.tools[toolNameFor("setup.progress")] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await t.execute({}, { toolCallId: "x", messages: [] });
    expect(toolbox.links().map((l) => l.href)).toEqual([
      "/app",
      "/app/settings/bank-account",
      "/app/people",
    ]);
    // HR can't open the bank account screen: only what it may open is shown.
    const hr = createLiraToolbox(ctx("hr"));
    const ht = hr.tools[toolNameFor("setup.progress")] as unknown as {
      execute: (input: unknown, opts: unknown) => Promise<unknown>;
    };
    await ht.execute({}, { toolCallId: "x", messages: [] });
    expect(hr.links().map((l) => l.href)).toEqual(["/app", "/app/people"]);
  });

  it("offers no screen Simple hides, and reads the draft step's screen from the mode", async () => {
    const simple = await runLiraRead(ctx("finance", { appMode: "simple" }), progress(), {});
    const full = await runLiraRead(ctx("finance", { appMode: "full" }), progress(), {});
    const draft = (out: Awaited<typeof simple>) =>
      JSON.stringify(out.ok ? out.data : null).includes(
        '"/app/invoices","label":"Draft your first invoice"',
      );
    expect(draft(simple)).toBe(true);
    expect(draft(full)).toBe(false);
  });

  it("never carries a pay figure, bank account, RSA PIN or staff ID, and the company's own mode is Full when unread", async () => {
    const out = await runLiraRead(ctx("owner"), progress(), {});
    const json = JSON.stringify(out.ok ? out.data : out).replace(
      /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g,
      "<id>",
    );
    expect(json).not.toMatch(/\d{8,}/);
    expect(json).not.toMatch(/₦|kobo|staff_?id|"bank|\bnin\b|\bbvn\b/i);
    expect(json).toContain('"mode":"full"');
  });
});

describe("help.search through Lira's dispatcher", () => {
  it("returns pages with a title and a summary, a button for each, and no page text", async () => {
    const out = await runLiraRead(ctx("owner"), helpSearch(), {
      question: "How do I invite my first worker?",
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const data = out.data as {
      found: number;
      pages: { title: string; summary: string; forYourRole: boolean }[];
      links: { href: string; label: string }[];
    };
    expect(data.pages[0]).toMatchObject({
      title: "Get workers onto the worker app",
      forYourRole: true,
    });
    expect(data.links[0]).toEqual({
      href: "/app/help/invite-workers",
      label: "Get workers onto the worker app",
    });
    expect(data.pages.length).toBeLessThanOrEqual(5);
    expect(Object.keys(data.pages[0]!).sort()).toEqual(["forYourRole", "summary", "title"]);
    expect(JSON.stringify(out.data)).not.toContain("[hidden]");
  });

  it("says who a page is for when it isn't for the person's role", async () => {
    const out = await runLiraRead(ctx("line_manager"), helpSearch(), {
      question: "how do I send an invoice",
    });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const data = out.data as {
      pages: { title: string; forYourRole: boolean; mainlyFor?: string }[];
    };
    expect(data.pages[0]).toMatchObject({ forYourRole: false });
    expect(data.pages[0]!.mainlyFor).toMatch(/Owners/);
  });

  it("points to Help and says so when nothing matches, never inventing steps", async () => {
    const out = await runLiraRead(ctx("owner"), helpSearch(), { question: "zzzz qqqq" });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    expect(out.data).toMatchObject({
      found: 0,
      pages: [],
      links: [{ href: "/app/help", label: "Help" }],
    });
    expect(JSON.stringify(out.data)).toMatch(/don't guess/);
  });

  it("refuses an empty question before reading, and takes no id or other input", async () => {
    const out = await runLiraRead(ctx("owner"), helpSearch(), { question: "" });
    expect(out.ok).toBe(false);
    const missing = await runLiraRead(ctx("owner"), helpSearch(), {});
    expect(missing.ok).toBe(false);
  });

  /** An owner of a company of this kind. */
  const asKind = (industry: string) => ({
    ...ctx("owner"),
    supabase: fakeSupabase({
      ...TABLES,
      company_setup_answers: [{ ...TABLES.company_setup_answers[0], industry }],
    }),
  });
  const pagesOf = (out: Awaited<ReturnType<typeof runLiraRead>>) =>
    out.ok ? (out.data as { pages: { title: string; forYourRole: boolean }[] }).pages : [];

  it("leaves the pages for the company's industry first", async () => {
    const question = "set up a security company";
    const found = async (industry: string) =>
      pagesOf(await runLiraRead(asKind(industry), helpSearch(), { question }));
    const security = (await found("security")).find((p) => /security company/i.test(p.title));
    expect(security?.forYourRole).toBe(true);
    // A cleaning company's own pages match, so only those come back: its guide, not security's.
    const cleaning = await found("cleaning");
    expect(cleaning.some((p) => /cleaning company/i.test(p.title))).toBe(true);
    expect(cleaning.some((p) => /security company/i.test(p.title))).toBe(false);
    expect(cleaning.every((p) => p.forYourRole)).toBe(true);
  });

  it("incidents, patrols and project tasks are for every kind of organisation (12.1 review M2)", async () => {
    for (const { id } of SETUP_INDUSTRIES) {
      for (const [question, title] of [
        ["incident", /^Incidents$/],
        ["patrol", /patrol/i],
        ["project tasks", /^Projects, tasks/],
      ] as const) {
        const out = await runLiraRead(asKind(id), helpSearch(), { question });
        expect(
          pagesOf(out).find((p) => title.test(p.title))?.forYourRole,
          `${id}: ${question}`,
        ).toBe(true);
      }
    }
  });

  it("only a kind with a page of its own narrows the help", () => {
    expect(Object.fromEntries(SETUP_INDUSTRIES.map(({ id }) => [id, helpIndustryFor(id)]))).toEqual(
      {
        charity: "charity",
        retail: "retail",
        factory: "factory",
        office: null,
        security: "security",
        cleaning: "cleaning",
        facility: "facility_management",
        other: null,
      },
    );
    // The Help page's chips: every kind finds the shared pages.
    for (const industry of HELP_INDUSTRIES) {
      const slugs = findHelpPages("manager", { industry }).map((p) => p.slug);
      expect(slugs, industry).toEqual(
        expect.arrayContaining(["incidents", "patrols", "project-tasks"]),
      );
    }
  });
});

describe("Lira's instructions", () => {
  const base = { role: "owner" as const, companyName: "Acme", today: "2026-12-21" };

  it("tell a manager to guide with the next step and the help pages, and never to invent a step", () => {
    for (const appMode of ["simple", "full", undefined] as const) {
      const text = liraInstructions({ ...base, ...(appMode ? { appMode } : {}) });
      expect(text).toContain("- Guiding:");
      expect(text).toContain("first step not done");
      expect(text).toContain("point to the page that fits");
      expect(text).toContain("never invent a step");
      expect(text).toContain("say so and offer to answer anything else");
    }
  });

  it("don't reach a supervisor or a worker", () => {
    const sup = supervisorInstructions({ companyName: "Acme", today: "2026-12-21" });
    const worker = workerInstructions({ companyName: "Acme", today: "2026-12-21" });
    for (const text of [sup, worker]) {
      expect(text).not.toContain("Guiding");
      expect(text).not.toContain("help pages");
    }
  });
});
