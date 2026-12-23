/**
 * Slice 12.0: what each screen, word and step does while a company has Clients and billing, or
 * Projects, switched off (docs/PHASE_12.md "What 12.0 built"). The database's own refusals are in
 * tests/rls/company-sections.test.ts.
 */
import { describe, expect, it } from "vitest";

import {
  BILLING_AREAS,
  accessFromRole,
  areaHiddenMessage,
  canSeeArea,
  type Access,
  type AppArea,
} from "@/lib/access";
import { ALL_MODULES_ON, type Modules } from "@/lib/modules";
import {
  canAccessHref,
  homeCopy,
  menuEntries,
  navForRole,
  navWhileSetupPending,
  sectionSwitchedOff,
} from "@/lib/nav";
import { MANAGER_ROLES, type Role } from "@/lib/roles";
import { visibleSettings } from "@/lib/settings-sections";
import { buildChecklist, checklistKeys, EMPTY_FACTS } from "@/lib/setup/checklist";
import { billChecklistApplies } from "@/lib/setup/later-checklists";
import { NOTHING_UNPRICED, waitingLines, WAITING_ITEMS } from "@/lib/billing-waiting";
import { liraInstructions } from "@/server/lira/prompt";
import { validateImportTable } from "@/server/people/import";

type By = "company" | "support";

function withOff(
  who: Access | Role,
  { billing, projects, payrollOn = true }: { billing?: By; projects?: By; payrollOn?: boolean },
): Access {
  const by = new Map<AppArea, By>();
  if (billing) for (const a of BILLING_AREAS) by.set(a, billing);
  if (projects) by.set("projects", projects);
  const kind = typeof who === "string" ? who : who.kind;
  return accessFromRole(kind, undefined, { by, payrollOn });
}

const labels = (a: Access | Role, modules: Modules = ALL_MODULES_ON, mode?: "simple" | "full") =>
  navForRole(a, modules, mode).flatMap((g) => [g.label ?? "", ...g.items.map((i) => i.label)]);
const BILLING_WORDS =
  /\b(clients?|invoices?|unbilled|ready to bill|billing|money in|revenue|contracts?)\b/i;

const BILLING_PAGES = [
  "/app/clients",
  "/app/clients/new",
  "/app/unbilled",
  "/app/invoices",
  "/app/collections",
  "/app/revenue",
];

describe("the menu", () => {
  it("is the same as before for every role while both parts are on", () => {
    for (const role of MANAGER_ROLES) {
      expect(navForRole(withOff(role, {}))).toEqual(navForRole(role));
    }
  });

  it("has no billing word for any role with Clients and billing off, Simple or Full", () => {
    for (const role of MANAGER_ROLES) {
      for (const mode of ["simple", "full"] as const) {
        const seen = labels(withOff(role, { billing: "company" }), ALL_MODULES_ON, mode);
        expect(
          seen.filter((l) => BILLING_WORDS.test(l)),
          `${role} ${mode}`,
        ).toEqual([]);
      }
    }
  });

  it("keeps Projects as its own item, and drops it when Projects is off", () => {
    expect(labels(withOff("owner", { billing: "company" }))).toContain("Projects");
    const both = labels(withOff("owner", { billing: "company", projects: "company" }));
    expect(both).not.toContain("Projects");
    const projects = labels(withOff("owner", { projects: "company" }));
    expect(projects).not.toContain("Projects");
    expect(projects).toContain("Invoices");
  });

  it("puts bank statements and salary payments under Pay staff, only with Payroll on", () => {
    const pay = (a: Access, modules = ALL_MODULES_ON) =>
      navForRole(a, modules)
        .find((g) => g.label === "Pay staff")
        ?.items.map((i) => i.label) ?? [];
    expect(pay(withOff("finance", { billing: "company" }))).toEqual(
      expect.arrayContaining(["Bank statements", "Salary payments"]),
    );
    expect(pay(accessFromRole("finance"))).not.toContain("Bank statements");
    const off = withOff("finance", { billing: "company", payrollOn: false });
    expect(labels(off, { shifts: true, people: true, payroll: false })).not.toContain(
      "Bank statements",
    );
  });
});

describe("links to a part that is off", () => {
  it("are refused for everyone, and a role that could open them is told the part is off", () => {
    const owner = withOff("owner", { billing: "company", projects: "company" });
    for (const page of BILLING_PAGES) {
      expect(canAccessHref(owner, page), page).toBe(false);
      expect(sectionSwitchedOff(owner, page), page).toBe("billing");
    }
    expect(canAccessHref(owner, "/app/projects")).toBe(false);
    expect(sectionSwitchedOff(owner, "/app/projects")).toBe("projects");
    // A role that never opened Invoices learns nothing new.
    expect(
      sectionSwitchedOff(withOff("line_manager", { billing: "company" }), "/app/invoices"),
    ).toBe(null);
    // A part Metalira support locked isn't the company's to turn on.
    expect(sectionSwitchedOff(withOff("owner", { billing: "support" }), "/app/invoices")).toBe(
      null,
    );
  });

  it("leaves offices, rosters, timesheets and payroll open", () => {
    const owner = withOff("owner", { billing: "company", projects: "company" });
    for (const page of [
      "/app",
      "/app/roster",
      "/app/attendance",
      "/app/timesheets",
      "/app/people",
      "/app/payroll",
      "/app/settings/offices/new",
      "/app/collections/statements",
      "/app/reports",
    ]) {
      expect(canAccessHref(owner, page), page).toBe(true);
    }
  });

  it("closes bank statements for a custom role unless it shows Money in and Payroll", () => {
    const custom = (areas: AppArea[]) =>
      accessFromRole(
        "custom",
        { role: { id: "r", name: "Books" }, packs: ["finance"], areas },
        { by: new Map(BILLING_AREAS.map((a) => [a, "company" as const])), payrollOn: true },
      );
    expect(canSeeArea(custom(["collections", "payroll"]), "statements")).toBe(true);
    expect(canSeeArea(custom(["payroll"]), "statements")).toBe(false);
    expect(canSeeArea(custom(["collections"]), "statements")).toBe(false);
  });
});

describe("the words of a refusal", () => {
  it("say who can turn the part back on: the company, Metalira support, or an owner for a role", () => {
    const company = areaHiddenMessage("invoices", withOff("owner", { billing: "company" }));
    const support = areaHiddenMessage("invoices", withOff("owner", { billing: "support" }));
    const role = areaHiddenMessage("invoices", accessFromRole("finance"));
    expect(company).toBe(
      "Clients and billing is switched off for your company. An owner or an admin can switch it on in Settings, App and features.",
    );
    expect(support).toContain("by Metalira support");
    expect(role).toContain("hidden for your role");
    expect(new Set([company, support, role]).size).toBe(3);
  });
});

describe("Home and the first steps", () => {
  it("say nothing about clients or invoices with billing off", () => {
    for (const modules of [
      ALL_MODULES_ON,
      { shifts: false, people: true, payroll: false },
      { shifts: false, people: false, payroll: false },
    ]) {
      const copy = homeCopy(modules, false);
      expect(`${copy.description} ${copy.empty}`).not.toMatch(BILLING_WORDS);
    }
    expect(homeCopy(ALL_MODULES_ON)).toEqual(homeCopy(ALL_MODULES_ON, true));
  });

  it("start with the first branch, which opens the office form", () => {
    const owner = withOff("owner", { billing: "company", projects: "company" });
    const list = buildChecklist({
      answers: {
        industry: "security",
        staffBand: "11_50",
        sendsInvoices: true,
        runsPayroll: true,
      } as never,
      modules: ALL_MODULES_ON,
      facts: EMPTY_FACTS,
      billing: false,
      canOpen: (href) => canAccessHref(owner, href),
    })!;
    const site = list.items.find((i) => i.key === "site")!;
    expect(site.title).toBe("Add your first branch");
    expect(site.href).toBe("/app/settings/offices/new");
    expect(JSON.stringify(list.items)).not.toMatch(BILLING_WORDS);
    for (const modules of [
      ALL_MODULES_ON,
      { shifts: false, people: true, payroll: true },
      { shifts: false, people: false, payroll: false },
    ]) {
      const keys = checklistKeys(modules, { sendsInvoices: true }, false);
      for (const k of ["client", "contract", "invoice"]) expect(keys).not.toContain(k);
    }
  });
});

describe("a company that said it works for no other organisation (slice 12.1)", () => {
  const shop = {
    industry: "retail",
    staffBand: "11_50",
    hasClients: false,
    sendsInvoices: false,
    runsPayroll: true,
  } as const;

  it("gets a first branch, people, a roster and a clock-in, with no billing word", () => {
    const owner = withOff("owner", { billing: "company", projects: "company" });
    const list = buildChecklist({
      answers: shop,
      modules: ALL_MODULES_ON,
      facts: EMPTY_FACTS,
      billing: false,
      canOpen: (href) => canAccessHref(owner, href),
    })!;
    expect(list.items.map((i) => i.key)).toEqual([
      "company",
      "site",
      "people",
      "needs",
      "roster",
      "app",
      "clock_in",
    ]);
    expect(list.next.title).toBe("Add your first branch");
    expect(list.guide?.href).toBe("/app/help/set-up-a-shop");
    expect(JSON.stringify(list)).not.toMatch(BILLING_WORDS);
  });

  it("just me, no payroll, no clients: Home still has a first step, and the way back", () => {
    const owner = withOff("owner", { billing: "company", projects: "company" });
    const input = {
      answers: { ...shop, staffBand: "none", runsPayroll: false } as const,
      modules: { shifts: false, people: false, payroll: false },
      facts: EMPTY_FACTS,
      billing: false,
      offByCompany: { billing: true, projects: true },
      canOpen: (href: string) => canAccessHref(owner, href),
    };
    const list = buildChecklist(input)!;
    expect(list.items.map((i) => i.key)).toEqual(["company", "site"]);
    expect(list.next).toMatchObject({
      title: "Add your first branch",
      href: "/app/settings/offices/new",
    });
    expect(list.next.detail).not.toMatch(/staff/);
    expect(list.wayBack).toEqual({
      text: "Billing and Projects are off. To invoice other organisations, open Modules and turn billing on.",
      label: "Open Modules",
      href: "/app/settings/app#modules",
    });
    expect(JSON.stringify(list)).not.toMatch(/\bclients?\b/i);
    // Only Projects off, nothing off by its own switch, or a company that has clients.
    expect(
      buildChecklist({ ...input, offByCompany: { billing: false, projects: true } })!.wayBack!.text,
    ).toBe("Projects is off. Open Modules and tick Projects to use it.");
    expect(
      buildChecklist({ ...input, offByCompany: { billing: false, projects: false } })!.wayBack,
    ).toBeNull();
    expect(
      buildChecklist({ ...input, answers: { ...input.answers, hasClients: true } })!.wayBack,
    ).toBeNull();
  });

  it("the menu beside the first-day screen leaves out what it asks about, and nothing else", () => {
    for (const role of ["owner", "super_admin", "admin"] as const) {
      for (const mode of ["simple", "full"] as const) {
        const all = navForRole(role, ALL_MODULES_ON, mode);
        const menu = navWhileSetupPending(all);
        const shown = menuEntries(menu).map((e) => e.label);
        expect(shown.join(" "), `${role} ${mode}`).not.toMatch(
          /clients?|billing|invoices?|projects?|revenue|money in/i,
        );
        const hidden = all
          .flatMap((g) => g.items)
          .filter((i) => !menu.some((g) => g.items.some((m) => m.href === i.href)))
          .map((i) => i.area);
        expect(hidden.every((a) => a && [...BILLING_AREAS, "projects"].includes(a))).toBe(true);
      }
    }
  });

  it("gets the invoice steps once it switches Clients and billing on in Settings", () => {
    const noPeople = { shifts: false, people: false, payroll: false };
    expect(checklistKeys(noPeople, shop, false)).toEqual(["company", "site"]);
    expect(checklistKeys(noPeople, shop, true)).toEqual([
      "company",
      "client",
      "contract",
      "invoice",
    ]);
    const facts = { clients: true, invoicePosted: false };
    expect(billChecklistApplies(shop, facts)).toBe(true);
    // One that invoices its clients somewhere else is still not asked.
    expect(billChecklistApplies({ ...shop, hasClients: true }, facts)).toBe(false);
  });
});

describe("Settings", () => {
  it("lists nothing about clients or invoices with billing off, and keeps the PDF styles", () => {
    const owner = withOff("owner", { billing: "company" });
    const { groups, more } = visibleSettings((h) => canAccessHref(owner, h), "full", false);
    const all = [...groups.flatMap((g) => g.sections), ...more];
    expect(groups.map((g) => g.title)).not.toContain("Money and billing");
    expect(
      all.filter((s) => BILLING_WORDS.test(`${s.title} ${s.body}`)).map((s) => s.title),
    ).toEqual([]);
    expect(all.map((s) => s.href)).toContain("/app/settings/documents");
    expect(all.map((s) => s.href)).not.toContain("/app/settings/billing");
  });
});

describe("Lira's instructions", () => {
  const say = (access: Access) =>
    liraInstructions({
      role: "owner",
      access,
      companyName: "Suya Kitchens",
      today: "2026-12-21",
      modules: ALL_MODULES_ON,
    });
  it("name a part the company switched off, and one Metalira support locked, apart", () => {
    const on = say(accessFromRole("owner"));
    const company = say(withOff("owner", { billing: "company" }));
    const support = say(withOff("owner", { billing: "support" }));
    expect(company).not.toBe(on);
    expect(support).not.toBe(company);
    expect(company).not.toMatch(/Metalira support[^.]*Clients and billing/);
    expect(support).toMatch(/Metalira support/);
  });
});

describe("the people import", () => {
  const MORE = [
    "email",
    "job_title",
    "department",
    "employment_type",
    "line_manager_employee_id",
    "shift_pattern",
    "pay_type",
  ];
  const COLUMNS = [
    "employee_id",
    "first_name",
    "last_name",
    "phone",
    "start_date",
    "client_company",
    "project",
    "site",
    ...MORE,
  ];
  const check = (cells: string[], context: { billingOn?: boolean; projectsOn?: boolean }) => {
    const result = validateImportTable(
      [COLUMNS, [...cells, ...MORE.map(() => "")]],
      context as never,
    );
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    return result.rows[0]!.problems.filter((p) => p.code === "part_switched_off");
  };
  const person = ["AFS-0001", "Kola", "Adebayo", "08031110001", "2023-05-02"];

  it("holds a row that names a client, project or site while the part is off", () => {
    const off = check([...person, "Coastline Logistics", "", "Apapa"], { billingOn: false });
    expect(off).toHaveLength(1);
    expect(off[0]!.message).toContain("Clients and billing is switched off for your company");
    expect(check([...person, "", "Guarding", ""], { projectsOn: false })[0]!.message).toContain(
      "Projects is switched off for your company",
    );
    expect(check([...person, "", "", ""], { billingOn: false, projectsOn: false })).toEqual([]);
    expect(check([...person, "Coastline Logistics", "Guarding", "Apapa"], {})).toEqual([]);
  });
});

describe("the warning before Clients and billing goes off (money review M1)", () => {
  const digest = "0".repeat(32);

  const none = { workKobo: null, pendingKobo: null, unpriced: NOTHING_UNPRICED };

  it("says each count, and its naira only when there is a figure to show", () => {
    expect(
      waitingLines({
        digest,
        ...none,
        items: [
          { item: "drafts", count: 3, kobo: "125000000" },
          { item: "statement_credits", count: 1, kobo: null },
          { item: "receipt_emails", count: 2, kobo: null },
        ],
      }),
    ).toEqual([
      "3 draft invoices, ₦1,250,000.00",
      "1 bank statement credit not matched to an invoice",
      "2 receipts not emailed yet. They won't be emailed later either",
    ]);
  });

  it("prices approved work once, with the monthly contracts in the same figure", () => {
    const lines = waitingLines({
      digest,
      ...none,
      workKobo: "50000000",
      items: [
        { item: "work", count: 1234, kobo: null },
        { item: "periods", count: 1, kobo: null },
      ],
    });
    expect(lines).toEqual([
      "1,234 approved pieces of work not billed, ₦500,000.00 before VAT, with the monthly contracts below",
      "1 fixed monthly contract with days not billed",
    ]);
  });

  it("says what has no rate, that costs are at cost, and that waiting days are an estimate", () => {
    const lines = waitingLines({
      digest,
      workKobo: "0",
      pendingKobo: "1500000",
      unpriced: { workNoRate: 2, workHeld: 1, periodsNoRate: 1, pendingNoRate: 1 },
      items: [
        { item: "work", count: 3, kobo: null },
        { item: "periods", count: 1, kobo: null },
        { item: "pending_days", count: 4, kobo: null },
        { item: "deposits", count: 1, kobo: "9302325" },
        { item: "costs", count: 2, kobo: "3000000" },
      ],
    });
    expect(lines).toEqual([
      "3 approved pieces of work not billed, ₦0.00 before VAT, with the monthly contracts below, 2 have no rate yet, 1 can't be billed as recorded",
      "1 fixed monthly contract with days not billed, 1 has no rate yet",
      "4 timesheet days waiting for approval on clients' posts, about ₦15,000.00 before VAT (an estimate), 1 has no rate yet",
      "1 paid deposit not yet taken off a final invoice, ₦93,023.25",
      "2 costs to charge to clients, ₦30,000.00 at cost, before markup",
    ]);
  });

  it("has words for every item the database counts", () => {
    for (const item of WAITING_ITEMS) {
      for (const count of [1, 2]) {
        const [line] = waitingLines({
          digest,
          ...none,
          items: [{ item, count, kobo: null }],
        });
        expect(line, item).toMatch(new RegExp(`^${count} [a-z]`));
      }
    }
  });
});
