import { describe, expect, it } from "vitest";

import { accessFromRole, APP_AREAS, type AppArea } from "@/lib/access";
import {
  APP_MODES,
  APP_MODE_SETTERS,
  appModeOf,
  hiddenInSimple,
  isAppMode,
  shownIn,
} from "@/lib/app-mode";
import { ALL_MODULES_ON, type Modules } from "@/lib/modules";
import {
  activeMenuHref,
  billingTabs,
  canAccessHref,
  menuEntries,
  navForRole,
  sectionTabs,
} from "@/lib/nav";
import { SETTINGS_MORE, SETTINGS_SECTIONS, visibleSettings } from "@/lib/settings-sections";
import type { Role } from "@/lib/roles";
import { readAppMode } from "@/server/identity/app-mode-read";
import { todayPlan } from "@/server/home/today";

/**
 * Slice 11.8 (docs/PHASE_11.md "11.8"): company Simple mode. It only hides: nothing it leaves out
 * of the menu, Settings or Home changes who may open a page.
 */

const ID = "f0000000-0000-4000-8000-000000000118";
const ROLES: Role[] = [
  "owner",
  "super_admin",
  "admin",
  "hr",
  "finance",
  "ops_manager",
  "line_manager",
  "projects",
];

const simple = (who: Parameters<typeof navForRole>[0], modules: Modules = ALL_MODULES_ON) =>
  navForRole(who, modules, "simple");
const hrefs = (groups: ReturnType<typeof navForRole>) =>
  groups.flatMap((g) => g.items.map((i) => i.href));
const top = (groups: ReturnType<typeof navForRole>) => menuEntries(groups).map((e) => e.label);
const tabsOf = (groups: ReturnType<typeof navForRole>, label: string) =>
  menuEntries(groups)
    .find((e) => e.label === label)
    ?.items.map((i) => i.label);

function custom(packs: Role[], areas: readonly AppArea[]) {
  return accessFromRole("custom", { role: { id: ID, name: "Desk" }, packs, areas });
}

describe("the mode value", () => {
  it("is simple or full, and anything unreadable reads as Full (nothing is hidden)", () => {
    expect([...APP_MODES]).toEqual(["simple", "full"]);
    expect(appModeOf("simple")).toBe("simple");
    expect(appModeOf("full")).toBe("full");
    for (const bad of [undefined, null, "", "advanced", "SIMPLE", 1]) {
      expect(appModeOf(bad), String(bad)).toBe("full");
    }
    expect(isAppMode("simple")).toBe(true);
    expect(isAppMode("advanced")).toBe(false);
  });

  it("is changed only by owners and super admins", () => {
    expect([...APP_MODE_SETTERS]).toEqual(["owner", "super_admin"]);
  });

  it("hides exactly Costs, Stores and the Overhead pages, not Money overview itself", () => {
    for (const href of [
      "/app/revenue/overhead",
      "/app/costs",
      "/app/stores",
      "/app/stores/abc",
      "/app/settings/overhead",
      "/app/costs?month=2026-11",
    ]) {
      expect(hiddenInSimple(href), href).toBe(true);
      expect(shownIn("simple", href), href).toBe(false);
      expect(shownIn("full", href), href).toBe(true);
    }
    for (const href of [
      "/app",
      // Slice 13.4 (owner decision 4): the short sum shows in Simple, and each row's P&L.
      "/app/revenue",
      "/app/revenue/site/abc",
      "/app/reports",
      "/app/unbilled",
      "/app/invoices",
      "/app/costsheet",
      "/app/settings/billing",
      "/app/settings",
    ]) {
      expect(hiddenInSimple(href), href).toBe(false);
    }
  });
});

describe("the menu in Simple mode", () => {
  it("is the same as before for Full, whether the mode is left out or named", () => {
    for (const role of ROLES) {
      expect(navForRole(role, ALL_MODULES_ON, "full"), role).toEqual(navForRole(role));
    }
  });

  it("keeps Money overview as one plain page for an owner and puts Reports under Clients and billing", () => {
    expect(top(simple("owner"))).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Pay staff",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    expect(tabsOf(simple("owner"), "Money overview")).toEqual(["Money overview"]);
    // Ready to bill is no tab of its own: Invoices covers it. Reports follows Money in.
    expect(tabsOf(simple("owner"), "Clients and billing")).toEqual([
      "Clients",
      "Projects",
      "Invoices",
      "Money in",
      "Reports",
    ]);
  });

  it("follows each role", () => {
    expect(top(simple("super_admin"))).toEqual(top(simple("owner")));
    // Admin: no Reports (its page isn't theirs).
    expect(top(simple("admin"))).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    expect(tabsOf(simple("admin"), "Clients and billing")).toEqual([
      "Clients",
      "Projects",
      "Invoices",
      "Money in",
    ]);
    expect(tabsOf(simple("finance"), "Clients and billing")).toEqual([
      "Clients",
      "Projects",
      "Invoices",
      "Money in",
      "Reports",
    ]);
    expect(top(simple("finance"))).toContain("Money overview");
    expect(tabsOf(simple("ops_manager"), "Clients and billing")).toEqual([
      "Clients",
      "Projects",
      "Invoices",
      "Reports",
    ]);
    expect(top(simple("ops_manager"))).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Clients and billing",
      "Money overview",
    ]);
    // HR and the Projects pack never saw Money overview or Ready to bill: no change.
    expect(simple("hr")).toEqual(navForRole("hr"));
    expect(simple("projects")).toEqual(navForRole("projects"));
    // A line manager's only Money overview page was Stores, which Simple hides.
    expect(top(simple("line_manager"))).toEqual(["Home", "Rota and attendance", "People"]);
  });

  it("never adds a page, and every item it keeps is a page the viewer may open", () => {
    const moduleSets: Modules[] = [
      ALL_MODULES_ON,
      { shifts: false, people: false, payroll: false },
      { shifts: false, people: true, payroll: false },
      { shifts: true, people: true, payroll: false },
    ];
    const hiddenOrMerged = new Set(["/app/unbilled"]);
    for (const modules of moduleSets) {
      for (const role of ROLES) {
        const full = hrefs(navForRole(role, modules));
        const lean = hrefs(simple(role, modules));
        for (const href of lean) {
          expect(full, `${role} ${href}`).toContain(href);
          expect(canAccessHref(role, href, modules), `${role} ${href}`).toBe(true);
        }
        const lost = full.filter((h) => !lean.includes(h));
        for (const href of lost) {
          expect(hiddenInSimple(href) || hiddenOrMerged.has(href), `${role} lost ${href}`).toBe(
            true,
          );
        }
      }
    }
  });

  it("changes no access: hidden pages still open for people who are allowed", () => {
    for (const href of [
      "/app/revenue",
      "/app/costs",
      "/app/stores",
      "/app/settings/overhead",
      "/app/unbilled",
    ]) {
      expect(canAccessHref("owner", href), href).toBe(true);
    }
    expect(canAccessHref("finance", "/app/revenue")).toBe(true);
    expect(canAccessHref("hr", "/app/revenue")).toBe(false);
  });

  it("keeps Ready to bill as its own item when the viewer can't open Invoices", () => {
    const who = custom(["finance"], ["clients", "unbilled"]);
    expect(hrefs(simple(who))).toContain("/app/unbilled");
    expect(hrefs(simple(who))).not.toContain("/app/invoices");
    expect(billingTabs(who, ALL_MODULES_ON, "simple")).toBeNull();
    expect(tabsOf(simple(who), "Clients and billing")).toEqual([
      "Clients",
      "Ready to bill",
      "Reports",
    ]);
  });

  it("drops Money overview for a custom role showing only Costs or Stores", () => {
    const who = custom(["finance"], ["costs", "stores", "clients"]);
    expect(top(navForRole(who))).toContain("Money overview");
    expect(top(simple(who))).not.toContain("Money overview");
    expect(top(simple(custom(["finance"], ["revenue", "clients"])))).toContain("Money overview");
  });

  it("makes anything switched off disappear in Simple mode too", () => {
    const off: Modules = { shifts: false, people: false, payroll: false };
    expect(top(simple("owner", off))).toEqual([
      "Home",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
  });
});

describe("tabs and the lit menu entry in Simple mode", () => {
  const owner = simple("owner");

  it("shows Invoices as the tab for Ready to bill's page too", () => {
    const onUnbilled = sectionTabs(owner, "/app/unbilled");
    expect(onUnbilled?.label).toBe("Clients and billing");
    expect(onUnbilled?.items.map((i) => i.href)).toEqual([
      "/app/clients",
      "/app/projects",
      "/app/invoices",
      "/app/collections",
      "/app/reports",
    ]);
    expect(sectionTabs(owner, "/app/invoices")?.items).toEqual(onUnbilled?.items);
    expect(sectionTabs(owner, "/app/reports")?.label).toBe("Clients and billing");
    // Money overview is one page here: no tabs there.
    expect(sectionTabs(owner, "/app/revenue")).toBeNull();
  });

  it("lights Clients and billing on Ready to bill's page, not Home", () => {
    expect(activeMenuHref(owner, "/app/unbilled")).toBe("/app/invoices");
    expect(activeMenuHref(owner, "/app/invoices/abc")).toBe("/app/invoices");
    expect(activeMenuHref(owner, "/app/collections/ageing")).toBe("/app/collections");
    // In Full mode the page has its own tab, as before.
    expect(activeMenuHref(navForRole("owner"), "/app/unbilled")).toBe("/app/unbilled");
  });
});

describe("Ready to bill inside Invoices", () => {
  it("is a two-link row, Ready to bill first, only in Simple for anyone who can open both", () => {
    expect(billingTabs("owner", ALL_MODULES_ON, "simple")).toEqual([
      { label: "Ready to bill", href: "/app/unbilled" },
      { label: "Invoices", href: "/app/invoices" },
    ]);
    expect(billingTabs("owner", ALL_MODULES_ON, "full")).toBeNull();
    expect(billingTabs("owner")).toBeNull();
    for (const role of ["owner", "super_admin", "admin", "finance", "ops_manager"] as const) {
      expect(billingTabs(role, ALL_MODULES_ON, "simple"), role).not.toBeNull();
    }
    for (const role of ["hr", "line_manager", "projects"] as const) {
      expect(billingTabs(role, ALL_MODULES_ON, "simple"), role).toBeNull();
    }
    const noInvoices = custom(
      ["finance"],
      APP_AREAS.filter((a) => a !== "invoices"),
    );
    expect(billingTabs(noInvoices, ALL_MODULES_ON, "simple")).toBeNull();
  });
});

describe("Settings in Simple mode", () => {
  const opens = (href: string) => canAccessHref("owner", href);

  it("leaves Overhead out of the index and keeps the other rarely used pages under More settings", () => {
    const lean = visibleSettings(opens, "simple");
    const full = visibleSettings(opens, "full");
    expect(full.more.map((s) => s.title)).toEqual([
      "Departments",
      "Your own fields",
      "Who clocks in",
      "Certificates",
      "Document types",
      "Checklists",
      "Letter templates",
      "Equipment kinds",
      "Named allowances",
      "Pay grades",
      "Contractor payments",
      "Expense claims",
      "Buying",
      "Approval steps",
      "Health plans",
      "ID cards",
      "Rotation patterns",
      "Probation",
      "Leavers",
      "Overhead",
    ]);
    expect(lean.more.map((s) => s.title)).toEqual([
      "Departments",
      "Your own fields",
      "Who clocks in",
      "Certificates",
      "Document types",
      "Checklists",
      "Letter templates",
      "Equipment kinds",
      "Named allowances",
      "Pay grades",
      "Contractor payments",
      "Expense claims",
      "Buying",
      "Approval steps",
      "Health plans",
      "ID cards",
      "Rotation patterns",
      "Probation",
      "Leavers",
    ]);
    expect(lean.groups).toEqual(full.groups);
    expect(visibleSettings(opens)).toEqual(full);
  });

  it("only ever drops cards, and only the hidden ones", () => {
    const all = SETTINGS_SECTIONS.map((s) => s.href);
    const shown = visibleSettings(() => true, "simple");
    const hrefsShown = [...shown.groups.flatMap((g) => g.sections), ...shown.more].map(
      (s) => s.href,
    );
    expect(all.filter((h) => !hrefsShown.includes(h))).toEqual(["/app/settings/overhead"]);
    expect(SETTINGS_MORE.map((s) => s.href)).toContain("/app/settings/overhead");
  });
});

describe("Home in Simple mode", () => {
  const standing = { payrollConfirmationPending: false, bankApprovalPending: false };

  it("changes nothing: Simple only changes menus", () => {
    // todayPlan takes no mode. The certificates row is the only Home prompt for a worker's
    // upload waiting for a check (owner decision, 4 Dec 2026), so Simple keeps it.
    const owner = [...todayPlan(accessFromRole("owner"), ALL_MODULES_ON, standing)];
    expect(owner).toContain("certificates");
    expect(owner).toContain("unbilled");
  });
});

describe("reading the mode when the column isn't there yet", () => {
  const client = (result: () => Promise<{ data: unknown; error: unknown }>) =>
    ({
      from: () => ({ select: () => ({ eq: () => ({ maybeSingle: result }) }) }),
    }) as never;

  it("reads simple and full", async () => {
    expect(
      await readAppMode(
        client(async () => ({ data: { app_mode: "simple" }, error: null })),
        ID,
      ),
    ).toBe("simple");
    expect(
      await readAppMode(
        client(async () => ({ data: { app_mode: "full" }, error: null })),
        ID,
      ),
    ).toBe("full");
  });

  it("reads Full when the select fails (the migration hasn't arrived), without throwing", async () => {
    const missing = {
      data: null,
      error: { code: "42703", message: "column organisations.app_mode does not exist" },
    };
    expect(
      await readAppMode(
        client(async () => missing),
        ID,
      ),
    ).toBe("full");
  });

  it("reads Full when the read throws, finds no row, or holds an unknown value", async () => {
    expect(
      await readAppMode(
        client(async () => {
          throw new Error("network");
        }),
        ID,
      ),
    ).toBe("full");
    expect(
      await readAppMode(
        client(async () => ({ data: null, error: null })),
        ID,
      ),
    ).toBe("full");
    for (const value of ["SIMPLE", "", null, 1, "lite"]) {
      expect(
        await readAppMode(
          client(async () => ({ data: { app_mode: value }, error: null })),
          ID,
        ),
      ).toBe("full");
    }
  });
});
