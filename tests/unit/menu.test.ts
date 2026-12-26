import { describe, expect, it } from "vitest";

import { accessFromRole, APP_AREAS, type AppArea } from "@/lib/access";
import { ALL_MODULES_ON, type Modules } from "@/lib/modules";
import {
  activeMenuHref,
  canAccessHref,
  menuEntries,
  navForRole,
  sectionTabs,
  withMyTime,
} from "@/lib/nav";
import { SETTINGS_SECTIONS, visibleSettings } from "@/lib/settings-sections";
import type { Role } from "@/lib/roles";

/**
 * Slice 11.2 (docs/PHASE_11.md): the shorter menu. Hiding never changes access: every menu entry
 * and tab is a page the viewer may open (canAccessHref), and nothing is added that they may not.
 */

const ID = "f0000000-0000-4000-8000-000000000112";
const top = (who: Parameters<typeof navForRole>[0], modules: Modules = ALL_MODULES_ON) =>
  menuEntries(navForRole(who, modules)).map((e) => e.label);

function custom(packs: Role[], areas: readonly AppArea[]) {
  return accessFromRole("custom", { role: { id: ID, name: "Desk" }, packs, areas });
}

describe("the menu's top items", () => {
  it("gives an owner seven plain items, each section's pages as tabs", () => {
    expect(top("owner")).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Pay staff",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    const entries = menuEntries(navForRole("owner"));
    const tabs = (label: string) =>
      entries.find((e) => e.label === label)?.items.map((i) => i.label);
    expect(tabs("Rota and attendance")).toEqual(["Rota", "Live attendance", "Timesheets"]);
    expect(tabs("People")).toEqual(["People", "My team", "Leave"]);
    expect(tabs("Clients and billing")).toEqual([
      "Clients",
      "Projects",
      "Ready to bill",
      "Invoices",
      "Money in",
    ]);
    expect(tabs("Money overview")).toEqual(["Money overview", "Costs", "Stores", "Reports"]);
  });

  it("keeps every role at 8 top items or fewer, with no empty section", () => {
    const roles: Role[] = [
      "owner",
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
      "projects",
    ];
    for (const role of roles) {
      const entries = menuEntries(navForRole(role));
      expect(entries.length, role).toBeLessThanOrEqual(8);
      for (const e of entries) expect(e.items.length, `${role} ${e.label}`).toBeGreaterThan(0);
    }
  });

  it("drops Pay staff for an admin and opens a single page by its own name", () => {
    expect(top("admin")).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    // A line manager's only Money overview page is Stores: the menu names it directly.
    expect(top("line_manager")).toEqual(["Home", "Rota and attendance", "People", "Stores"]);
  });

  it("shows HR, Finance and the operations manager what their packs open", () => {
    expect(top("hr")).toEqual(["Home", "Rota and attendance", "People", "Pay staff", "Settings"]);
    // Finance has only My team of the People pages, so the menu names it directly.
    expect(top("finance")).toEqual([
      "Home",
      "Rota and attendance",
      "My team",
      "Pay staff",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    expect(top("ops_manager")).toEqual([
      "Home",
      "Rota and attendance",
      "People",
      "Clients and billing",
      "Money overview",
    ]);
  });

  it("opens each section on its first page the viewer may open", () => {
    const finance = menuEntries(navForRole("finance"));
    const rota = finance.find((e) => e.label === "Rota and attendance");
    expect(rota?.href).toBe("/app/roster");
    // Finance has no Live attendance, so Rota and attendance has two tabs.
    expect(rota?.items.map((i) => i.label)).toEqual(["Rota", "Timesheets"]);
    expect(finance.find((e) => e.label === "My team")?.href).toBe("/app/team");
  });

  it("only lists pages the viewer may open", () => {
    const roles: Role[] = [
      "owner",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
      "projects",
    ];
    for (const role of roles) {
      for (const entry of menuEntries(navForRole(role))) {
        for (const item of entry.items) {
          expect(canAccessHref(role, item.href), `${role} ${item.href}`).toBe(true);
        }
      }
    }
  });

  it("never lists a page the viewer cannot open, for a custom role with areas hidden", () => {
    const who = custom(
      ["finance", "hr"],
      APP_AREAS.filter((a) => a !== "payroll" && a !== "collections" && a !== "costs"),
    );
    const entries = menuEntries(navForRole(who));
    const hrefs = entries.flatMap((e) => e.items.map((i) => i.href));
    expect(hrefs).not.toContain("/app/payroll");
    expect(hrefs).not.toContain("/app/collections");
    expect(hrefs).not.toContain("/app/costs");
    for (const href of hrefs) expect(canAccessHref(who, href), href).toBe(true);
    // Pay staff has no page left, so the item is gone.
    expect(top(who)).not.toContain("Pay staff");
    expect(
      entries.find((e) => e.label === "Clients and billing")?.items.map((i) => i.label),
    ).toEqual(["Clients", "Projects", "Ready to bill", "Invoices"]);
  });

  it("drops a section whose areas are all hidden", () => {
    const who = custom(["finance"], ["clients", "invoices"]);
    // Reports belongs to no area, so Money overview stays with that one page, named directly.
    expect(top(who)).toEqual(["Home", "Clients and billing", "Reports"]);
    const entry = menuEntries(navForRole(who)).find((e) => e.label === "Clients and billing");
    expect(entry?.items).toHaveLength(2);
  });

  it("makes anything switched off disappear completely", () => {
    const off: Modules = { shifts: false, people: false, payroll: false };
    expect(top("owner", off)).toEqual([
      "Home",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    const peopleOnly: Modules = { shifts: false, people: true, payroll: false };
    const entries = menuEntries(navForRole("owner", peopleOnly));
    // Shifts off leaves one page in Rota and attendance, so it shows that page's own name.
    expect(entries.map((e) => e.label)).toEqual([
      "Home",
      "Timesheets",
      "People",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    expect(entries.find((e) => e.label === "Timesheets")?.href).toBe("/app/timesheets");
    // The Pay staff item and its page are gone with Payroll off.
    expect(canAccessHref("owner", "/app/payroll", peopleOnly)).toBe(false);
  });

  it("adds Me for a linked manager and none otherwise", () => {
    const groups = navForRole("hr");
    expect(menuEntries(withMyTime(groups, false)).map((e) => e.label)).not.toContain("Me");
    const linked = menuEntries(withMyTime(groups, true));
    expect(linked.map((e) => e.label).slice(0, 2)).toEqual(["Home", "Me"]);
    expect(linked[1]?.items.map((i) => i.label)).toEqual([
      "My time",
      "My hours",
      "My leave",
      "My pay",
    ]);
  });

  it("shows Reports only to those who may open it", () => {
    for (const role of ["owner", "super_admin", "ops_manager", "finance"] as const) {
      const hrefs = navForRole(role).flatMap((g) => g.items.map((i) => i.href));
      expect(hrefs, role).toContain("/app/reports");
    }
    for (const role of ["admin", "hr", "line_manager"] as const) {
      const hrefs = navForRole(role).flatMap((g) => g.items.map((i) => i.href));
      expect(hrefs, role).not.toContain("/app/reports");
      expect(canAccessHref(role, "/app/reports"), role).toBe(false);
    }
    expect(canAccessHref(custom(["finance"], ["clients"]), "/app/reports")).toBe(true);
  });

  it("leaves Reports out of the menu for a role hiding both Clients and Invoices (11.2 review L1)", () => {
    const hrefsOf = (who: ReturnType<typeof custom>) =>
      navForRole(who).flatMap((g) => g.items.map((i) => i.href));
    expect(hrefsOf(custom(["finance"], ["clients"]))).toContain("/app/reports");
    expect(hrefsOf(custom(["finance"], ["invoices"]))).toContain("/app/reports");
    expect(hrefsOf(custom(["finance"], ["collections"]))).not.toContain("/app/reports");
  });
});

describe("section tabs", () => {
  const owner = navForRole("owner");

  it("shows a section's tabs on its own pages only", () => {
    expect(sectionTabs(owner, "/app/roster")?.items.map((i) => i.href)).toEqual([
      "/app/roster",
      "/app/attendance",
      "/app/timesheets",
    ]);
    expect(sectionTabs(owner, "/app/unbilled")?.label).toBe("Clients and billing");
    expect(sectionTabs(owner, "/app/reports")?.label).toBe("Money overview");
    // Pages below a tab, Home, Pay staff and Settings have none.
    expect(sectionTabs(owner, "/app/roster/2026-12")).toBeNull();
    expect(sectionTabs(owner, "/app")).toBeNull();
    expect(sectionTabs(owner, "/app/payroll")).toBeNull();
    expect(sectionTabs(owner, "/app/settings")).toBeNull();
  });

  it("shows no tabs when only one page is left", () => {
    expect(sectionTabs(navForRole("line_manager"), "/app/stores")).toBeNull();
    const peopleOnly: Modules = { shifts: false, people: true, payroll: false };
    expect(sectionTabs(navForRole("owner", peopleOnly), "/app/timesheets")).toBeNull();
  });

  it("filters tabs by role", () => {
    expect(sectionTabs(navForRole("finance"), "/app/roster")?.items.map((i) => i.label)).toEqual([
      "Rota",
      "Timesheets",
    ]);
  });

  it("lights the section's menu entry for a page and the pages below it", () => {
    expect(activeMenuHref(owner, "/app/unbilled")).toBe("/app/unbilled");
    expect(activeMenuHref(owner, "/app/collections/statements")).toBe("/app/collections");
    expect(activeMenuHref(owner, "/app")).toBe("/app");
    const entry = menuEntries(owner).find((e) => e.label === "Clients and billing");
    const active = activeMenuHref(owner, "/app/collections/ageing");
    expect(entry?.items.some((i) => i.href === active)).toBe(true);
  });
});

describe("Settings sections", () => {
  const opens = (who: Parameters<typeof canAccessHref>[0], modules: Modules = ALL_MODULES_ON) =>
    visibleSettings((href) => canAccessHref(who, href, modules));
  const hrefsOf = (v: ReturnType<typeof opens>) => [
    ...v.groups.flatMap((g) => g.sections.map((s) => s.href)),
    ...v.more.map((s) => s.href),
  ];

  it("groups the 38 cards under four headings with the rare ones under More settings", () => {
    expect(SETTINGS_SECTIONS).toHaveLength(38);
    expect(new Set(SETTINGS_SECTIONS.map((s) => s.href)).size).toBe(38);
    const v = opens("owner");
    expect(v.groups.map((g) => g.title)).toEqual([
      "Your company",
      "Money and billing",
      "People rules",
      "Your account and data",
    ]);
    expect(v.more.map((s) => s.title)).toEqual([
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
    expect(hrefsOf(v).sort()).toEqual(SETTINGS_SECTIONS.map((s) => s.href).sort());
  });

  it("shows exactly the cards the page would open, as before", () => {
    for (const role of [
      "owner",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      const shown = hrefsOf(opens(role)).sort();
      const expected = SETTINGS_SECTIONS.filter((s) => canAccessHref(role, s.href))
        .map((s) => s.href)
        .sort();
      expect(shown, role).toEqual(expected);
    }
  });

  it("drops a heading with no card left and hides switched-off parts", () => {
    const hr = hrefsOf(opens("hr"));
    expect(hr).not.toContain("/app/settings/company");
    expect(hr).not.toContain("/app/settings/team");
    expect(opens("line_manager").groups.map((g) => g.title)).toEqual(["Your account and data"]);
    const off: Modules = { shifts: false, people: false, payroll: false };
    const hrefs = hrefsOf(opens("owner", off));
    for (const gone of [
      "/app/settings/payroll",
      "/app/settings/certificates",
      "/app/settings/probation",
      "/app/settings/leavers",
      "/app/settings/rotations",
    ]) {
      expect(hrefs, gone).not.toContain(gone);
    }
    expect(hrefs).toContain("/app/settings/company");
  });
});
