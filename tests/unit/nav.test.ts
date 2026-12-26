import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import {
  activeNavHref,
  canAccessHref,
  homeCopy,
  moduleForHref,
  NAV,
  NAV_ITEMS,
  navForRole,
  pageAccess,
} from "@/lib/nav";
import { ALL_MODULES_ON, type Modules } from "@/lib/modules";
import { MANAGER_ROLES, ROLES, type Role } from "@/lib/roles";

const labels = (role: Role) => navForRole(role).flatMap((g) => g.items.map((i) => i.label));

describe("nav config", () => {
  it("lists the sidebar groups in the agreed order", () => {
    // Slice 11.2: seven top items, the rest of each section as tabs.
    expect(NAV.map((g) => g.label)).toEqual([
      null,
      "Rota and attendance",
      "People",
      "Pay staff",
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    expect(NAV.find((g) => g.label === "Rota and attendance")?.items.map((i) => i.label)).toEqual([
      "Rota",
      "Live attendance",
      "Timesheets",
    ]);
    expect(NAV.find((g) => g.label === "People")?.items.map((i) => i.label)).toEqual([
      "People",
      "My team",
      "Leave",
    ]);
    expect(NAV.find((g) => g.label === "Clients and billing")?.items.map((i) => i.label)).toEqual([
      "Clients",
      "Projects",
      "Ready to bill",
      "Invoices",
      "Money in",
    ]);
  });

  it("has unique hrefs under /app", () => {
    const hrefs = NAV_ITEMS.map((i) => i.href);
    expect(new Set(hrefs).size).toBe(hrefs.length);
    for (const href of hrefs) expect(href === "/app" || href.startsWith("/app/")).toBe(true);
  });

  it("points every item at a page that exists", () => {
    for (const item of NAV_ITEMS) {
      const file = join(
        process.cwd(),
        "src",
        "app",
        ...item.href.split("/").filter(Boolean),
        "page.tsx",
      );
      expect(existsSync(file), `${item.href} → ${file}`).toBe(true);
    }
  });

  it("writes copy in sentence case with no exclamation marks", () => {
    for (const item of NAV_ITEMS) {
      for (const text of [item.description, item.empty]) {
        expect(text).not.toMatch(/!/);
        expect(text[0]).toBe(text[0]?.toUpperCase());
      }
    }
  });

  it("marks the deepest matching item as active", () => {
    expect(activeNavHref("/app")).toBe("/app");
    expect(activeNavHref("/app/roster")).toBe("/app/roster");
    expect(activeNavHref("/app/roster/2026-11")).toBe("/app/roster");
    expect(activeNavHref("/design-system")).toBeUndefined();
  });
});

// The owner's role-to-nav decision, docs/PHASE_0.md "Roles and access".
describe("nav by role", () => {
  it("shows owner every item, and admin every item but Pay staff", () => {
    const all = NAV_ITEMS.map((i) => i.label);
    // Slice 11.2: Reports joins Money overview, before Settings, for those who may open it.
    const withReports = [...all.slice(0, -1), "Reports", "Settings"];
    expect(labels("owner")).toEqual(withReports);
    // Admins see no payroll (docs/PHASE_5.md decision 8 and "Roles and access", owner decision
    // 23 Nov 2026; slice 5.2), and no Reports (owner, super admin, ops manager, Finance).
    expect(labels("admin")).toEqual(all.filter((l) => l !== "Pay staff"));
    expect(all).toHaveLength(17);
  });

  it("matches the decision for hr, finance, ops_manager and line_manager", () => {
    expect(labels("hr")).toEqual([
      "Home",
      // Slice HO.2: HR rosters the company's offices.
      "Rota",
      "Live attendance",
      "Timesheets",
      "People",
      // Slice U.5: any manager role may be named a line manager, so every one has My team.
      "My team",
      "Leave",
      "Pay staff",
      "Settings",
    ]);
    expect(labels("finance")).toEqual([
      "Home",
      // Slice HO.2 (owner, 3 Dec 2026): a finance user who line-manages rosters their team at
      // offices; finance with no team sees an empty Roster.
      "Rota",
      "Timesheets",
      "My team",
      "Pay staff",
      "Clients",
      // Slice 8.0: Finance reads projects.
      "Projects",
      "Ready to bill",
      "Invoices",
      "Money in",
      "Money overview",
      // Slice 7.1: Finance logs costs.
      "Costs",
      // Slice 7.2: Finance reads the stores (and moves stock in one it keeps).
      "Stores",
      // Slice 11.2: Reports for the accountant pack (Finance).
      "Reports",
      "Settings",
    ]);
    expect(labels("ops_manager")).toEqual([
      "Home",
      "Rota",
      "Live attendance",
      "Timesheets",
      "People",
      "My team",
      "Leave",
      "Clients",
      "Projects",
      "Ready to bill",
      "Invoices",
      // Slice 7.5: margins, labour only as a site's total of 3 or more workers.
      "Money overview",
      // Slice 7.1: the operations manager logs costs (owner question 1, default).
      "Costs",
      // Slice 7.2: the operations manager runs the stores (owner question 5, default).
      "Stores",
      // Slice 11.2: Reports for the client service report (ops manager).
      "Reports",
    ]);
    expect(labels("line_manager")).toEqual([
      "Home",
      // Slice HO.2: a line manager rosters their team at their team's offices.
      "Rota",
      "Live attendance",
      "Timesheets",
      "People",
      "My team",
      "Leave",
      // Slice 7.2: a line manager may keep a store; they see only the stores they keep.
      "Stores",
    ]);
  });

  it("opens Projects and a project's page to its readers (slice 8.0)", () => {
    const id = "c0000000-0000-4000-8000-000000000001";
    for (const role of [
      "owner",
      "super_admin",
      "admin",
      "ops_manager",
      "finance",
      "projects",
    ] as const) {
      expect(canAccessHref(role, "/app/projects"), role).toBe(true);
      expect(canAccessHref(role, `/app/projects/${id}`), role).toBe(true);
    }
    for (const role of ["hr", "line_manager", "worker", "client_approver"] as const) {
      expect(canAccessHref(role, "/app/projects"), role).toBe(false);
      expect(canAccessHref(role, `/app/projects/${id}`), role).toBe(false);
    }
  });

  it("gives workers and client approvers no manager nav", () => {
    expect(navForRole("worker")).toEqual([]);
    expect(navForRole("client_approver")).toEqual([]);
  });

  it("drops groups with no items for the role", () => {
    expect(navForRole("line_manager").map((g) => g.label)).toEqual([
      null,
      "Rota and attendance",
      "People",
      "Money overview",
    ]);
    expect(navForRole("hr").map((g) => g.label)).toEqual([
      null,
      "Rota and attendance",
      "People",
      "Pay staff",
      "Settings",
    ]);
  });

  it("lists every item for owner and admin, and only real roles", () => {
    for (const item of NAV_ITEMS) {
      expect(item.roles).toContain("owner");
      if (item.href === "/app/payroll") expect(item.roles).not.toContain("admin");
      else expect(item.roles).toContain("admin");
      for (const role of item.roles) expect(ROLES).toContain(role);
      expect(item.roles).not.toContain("worker");
      expect(item.roles).not.toContain("client_approver");
    }
  });

  it("enforces the same rules for direct URLs", () => {
    expect(canAccessHref("line_manager", "/app/payroll")).toBe(false);
    expect(canAccessHref("admin", "/app/payroll")).toBe(false);
    expect(canAccessHref("admin", "/app/payroll/b0000000-0000-4000-8000-000000000002")).toBe(false);
    expect(canAccessHref("finance", "/app/payroll/b0000000-0000-4000-8000-000000000002")).toBe(
      true,
    );
    expect(canAccessHref("line_manager", "/app/timesheets")).toBe(true);
    expect(canAccessHref("finance", "/app/roster")).toBe(true);
    expect(canAccessHref("finance", "/app/roster/publish")).toBe(true);
    expect(canAccessHref("finance", "/app/collections/inv-0001")).toBe(true);
    expect(canAccessHref("hr", "/app/revenue")).toBe(false);
    // A custom role opens pages through its packs (CR.3); the bare kind opens nothing.
    for (const role of MANAGER_ROLES.filter((r) => r !== "custom")) {
      expect(canAccessHref(role, "/app")).toBe(true);
    }
    expect(canAccessHref("custom", "/app")).toBe(false);
    expect(canAccessHref("worker", "/app")).toBe(false);
    expect(canAccessHref("client_approver", "/app")).toBe(false);
  });

  it("opens the setup wizard and company settings to owner and admin only", () => {
    for (const path of ["/app/setup", "/app/setup/business", "/app/settings/company"]) {
      expect(canAccessHref("owner", path)).toBe(true);
      expect(canAccessHref("admin", path)).toBe(true);
      for (const role of ["hr", "finance", "ops_manager", "line_manager", "worker"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(false);
      }
    }
    // Settings itself stays open to hr and finance.
    expect(canAccessHref("hr", "/app/settings")).toBe(true);
    expect(canAccessHref("finance", "/app/settings")).toBe(true);
    // A prefix that only looks like an extra page is not one.
    expect(canAccessHref("owner", "/app/setup-elsewhere")).toBe(false);
  });

  it("opens Clients to readers and its edit pages to owner, admin and ops_manager", () => {
    const id = "c0000000-0000-4000-8000-000000000001";
    for (const role of ["owner", "admin", "finance", "ops_manager"] as const) {
      expect(canAccessHref(role, "/app/clients"), role).toBe(true);
      expect(canAccessHref(role, `/app/clients/${id}`), role).toBe(true);
    }
    for (const role of ["hr", "line_manager", "worker"] as const) {
      expect(canAccessHref(role, "/app/clients"), role).toBe(false);
    }
    // Slice 2.2: finance reads a site page; only the writers add sites or print QR codes.
    expect(canAccessHref("finance", `/app/clients/${id}/sites/${id}`)).toBe(true);
    expect(canAccessHref("hr", `/app/clients/${id}/sites/${id}`)).toBe(false);
    for (const path of [
      "/app/clients/new",
      `/app/clients/${id}/edit`,
      `/app/clients/${id}/sites/new`,
      `/app/clients/${id}/sites/${id}/checkpoints/print`,
    ]) {
      for (const role of ["owner", "admin", "ops_manager"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(true);
      }
      for (const role of ["finance", "hr", "line_manager"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(false);
      }
    }
  });

  it("opens the people import to owner and hr only (the file carries pay)", () => {
    for (const path of ["/app/people/import", "/app/people/import/template"]) {
      for (const role of ["owner", "hr"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(true);
      }
      for (const role of ["admin", "finance", "ops_manager", "line_manager", "worker"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(false);
      }
    }
    // The People list itself stays open to ops managers.
    expect(canAccessHref("ops_manager", "/app/people")).toBe(true);
  });

  it("lets only owner, admin and hr open the People pages that change data", () => {
    const id = "b0000000-0000-4000-8000-000000000002";
    for (const path of ["/app/people/new", `/app/people/${id}/edit`, "/app/settings/departments"]) {
      for (const role of ["owner", "admin", "hr"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(true);
      }
      for (const role of ["finance", "ops_manager", "line_manager", "worker"] as const) {
        expect(canAccessHref(role, path), `${role} ${path}`).toBe(false);
      }
    }
    // Viewing a profile: ops_manager reads; line managers open their own reportees (slice 1.11,
    // RLS shows them no one else); finance doesn't.
    expect(canAccessHref("ops_manager", `/app/people/${id}`)).toBe(true);
    expect(canAccessHref("line_manager", `/app/people/${id}`)).toBe(true);
    expect(canAccessHref("line_manager", "/app/people/approvals")).toBe(false);
    expect(canAccessHref("line_manager", "/app/people/invites")).toBe(false);
    expect(canAccessHref("finance", `/app/people/${id}`)).toBe(false);
    // Anything below the edit page is gated like the edit page.
    expect(canAccessHref("ops_manager", `/app/people/${id}/edit/more`)).toBe(false);
    // A segment that only starts like an extra page is not one.
    expect(canAccessHref("ops_manager", "/app/settings/departments-old")).toBe(false);
    expect(canAccessHref("ops_manager", "/app/people/new-hires")).toBe(true);
  });

  it("opens the People list and a person's page to line managers, and nothing that changes data (slice 4.0b)", () => {
    const id = "b0000000-0000-4000-8000-000000000002";
    expect(canAccessHref("line_manager", "/app/people")).toBe(true);
    expect(pageAccess("line_manager", "/app/people")).toBe("allow");
    expect(canAccessHref("line_manager", `/app/people/${id}`)).toBe(true);
    for (const path of [
      "/app/people/new",
      "/app/people/import",
      "/app/people/import/template",
      "/app/people/import/c0000000-0000-4000-8000-000000000003/problems",
      `/app/people/${id}/edit`,
      "/app/people/invites",
      "/app/people/approvals",
      "/app/settings/departments",
      "/app/settings/bank-account",
      "/app/payroll",
    ]) {
      expect(canAccessHref("line_manager", path), path).toBe(false);
    }
    // The People module switch still applies.
    expect(
      pageAccess("line_manager", "/app/people", { shifts: true, people: false, payroll: true }),
    ).toBe("switched_off");
    // Finance still has no People list.
    expect(canAccessHref("finance", "/app/people")).toBe(false);
  });

  it("opens no People sub-page to line managers but the list, a person's page, the export, the org chart and the equipment register (slices 4.0b, U.1, 2.5, 2.4)", () => {
    // Every page.tsx and route.ts under src/app/app/people, as an href with a sample uuid for
    // each dynamic segment. A new sub-page that forgets its EXTRA_PAGES entry would inherit the
    // People item's roles (line managers included) and fails here.
    const root = join(process.cwd(), "src", "app", "app", "people");
    const sample = "b0000000-0000-4000-8000-000000000002";
    const files = readdirSync(root, { recursive: true, encoding: "utf8" })
      .map((file) => file.split(/[\\/]/))
      .filter((parts) => ["page.tsx", "route.ts"].includes(parts.at(-1) ?? ""));
    const hrefs = files.map((parts) => {
      const segs = parts
        .slice(0, -1)
        .filter((part) => !/^\(.*\)$/.test(part))
        .map((part) => (/^\[.+\]$/.test(part) ? sample : part));
      return ["/app/people", ...segs].join("/");
    });
    expect(hrefs).toContain("/app/people");
    expect(hrefs).toContain(`/app/people/${sample}`);
    expect(hrefs.length).toBeGreaterThan(2);
    // Slice U.1: "Export CSV" is open to line managers too, for their own reportees only.
    // Slice 2.5: the org chart shows them their own people, and the people above them by name.
    const open = new Set([
      "/app/people",
      `/app/people/${sample}`,
      "/app/people/export",
      "/app/people/org-chart",
      // Slice 2.4: their own team's; adding and importing stay with those who keep the register.
      "/app/people/equipment",
      `/app/people/equipment/${sample}`,
      // Slice 2.3: their team's joiner and leaver lists.
      "/app/people/checklists",
      // Slice 5.2: courses, for their own team.
      "/app/people/training",
      `/app/people/training/${sample}`,
      // Slice 5.1a: goals, for their own team.
      "/app/people/goals",
      `/app/people/goals/${sample}`,
      // Slice 5.1b: review rounds, for their own team.
      "/app/people/reviews",
      `/app/people/reviews/${sample}`,
      `/app/people/reviews/review/${sample}`,
    ]);
    for (const href of hrefs) {
      expect(canAccessHref("line_manager", href), href).toBe(open.has(href));
    }
  });

  it("lets owner, admin, hr and finance open bank-detail approvals", () => {
    for (const role of ["owner", "admin", "hr", "finance"] as const) {
      expect(canAccessHref(role, "/app/people/approvals"), role).toBe(true);
    }
    for (const role of ["ops_manager", "line_manager", "worker", "client_approver"] as const) {
      expect(canAccessHref(role, "/app/people/approvals"), role).toBe(false);
    }
  });

  it("opens worker invites to owner, admin and hr only (slice 1.9)", () => {
    for (const role of ["owner", "admin", "hr"] as const) {
      expect(canAccessHref(role, "/app/people/invites"), role).toBe(true);
    }
    for (const role of ["finance", "ops_manager", "line_manager", "worker"] as const) {
      expect(canAccessHref(role, "/app/people/invites"), role).toBe(false);
    }
    // People itself stays open to ops_manager.
    expect(canAccessHref("ops_manager", "/app/people")).toBe(true);
  });

  it("opens leave balances to owner, admin, hr and line managers only; requests follow Leave (slice 4.4)", () => {
    const request = "/app/leave/b0000000-0000-4000-8000-000000000002";
    for (const role of ["owner", "admin", "hr", "line_manager"] as const) {
      expect(canAccessHref(role, "/app/leave/balances"), role).toBe(true);
      expect(canAccessHref(role, request), role).toBe(true);
    }
    // Ops managers see requests' dates and type for the roster, never balances.
    expect(canAccessHref("ops_manager", "/app/leave")).toBe(true);
    expect(canAccessHref("ops_manager", request)).toBe(true);
    expect(canAccessHref("ops_manager", "/app/leave/balances")).toBe(false);
    for (const role of ["finance", "worker", "client_approver"] as const) {
      expect(canAccessHref(role, "/app/leave/balances"), role).toBe(false);
      expect(canAccessHref(role, request), role).toBe(false);
    }
  });

  it("refuses paths that sit under no nav item", () => {
    expect(canAccessHref("owner", "/app/secret-admin")).toBe(false);
    expect(canAccessHref("owner", "/design-system")).toBe(false);
  });
});

describe("module switches (slice 3.0)", () => {
  const OFF: Modules = { shifts: false, people: false, payroll: false };
  const PEOPLE_ONLY: Modules = { shifts: false, people: true, payroll: false };
  const ownerLabels = (modules: Modules) =>
    navForRole("owner", modules).flatMap((g) => g.items.map((i) => i.label));

  it("maps each Rota, People and Pay staff page to its module", () => {
    const modules = Object.fromEntries(NAV_ITEMS.map((i) => [i.label, i.module ?? null]));
    expect(modules).toMatchObject({
      Rota: "shifts",
      "Live attendance": "shifts",
      People: "people",
      "My team": "people",
      Leave: "people",
      Timesheets: "people",
      "Pay staff": "payroll",
      Home: null,
      Clients: null,
      Settings: null,
    });
  });

  it("shows everything with every module on, as before", () => {
    expect(navForRole("owner", ALL_MODULES_ON)).toEqual(navForRole("owner"));
  });

  it("hides Roster and Live attendance when Shifts is off", () => {
    const labels = ownerLabels({ ...ALL_MODULES_ON, shifts: false });
    expect(labels).not.toContain("Rota");
    expect(labels).not.toContain("Live attendance");
    expect(labels).toContain("People");
    expect(labels).toContain("Pay staff");
  });

  it("drops the Rota, People and Pay staff sections for a services business", () => {
    expect(navForRole("owner", OFF).map((g) => g.label)).toEqual([
      null,
      "Clients and billing",
      "Money overview",
      "Settings",
    ]);
    // A line manager sees Home, and Stores (slice 7.2: a keeper's stores have no module).
    expect(navForRole("line_manager", OFF).map((g) => g.label)).toEqual([null, "Money overview"]);
  });

  it("keeps People pages and drops Payroll when only People is on", () => {
    expect(ownerLabels(PEOPLE_ONLY)).toEqual(
      expect.arrayContaining(["Timesheets", "People", "My team", "Leave"]),
    );
    expect(ownerLabels(PEOPLE_ONLY)).not.toContain("Pay staff");
  });

  it("finds the module of a page and every page below it", () => {
    expect(moduleForHref("/app/roster")).toBe("shifts");
    expect(moduleForHref("/app/attendance")).toBe("shifts");
    expect(moduleForHref("/app/people/[id]/edit")).toBe("people");
    expect(moduleForHref("/app/people/import")).toBe("people");
    expect(moduleForHref("/app/payroll/runs/1")).toBe("payroll");
    expect(moduleForHref("/app/clients")).toBeNull();
    expect(moduleForHref("/app/settings/company")).toBeNull();
    expect(moduleForHref("/app/setup/employees")).toBeNull();
  });

  it("says switched_off for a page the role may open, and forbidden for one it never may", () => {
    expect(pageAccess("owner", "/app/roster", OFF)).toBe("switched_off");
    expect(pageAccess("ops_manager", "/app/roster", OFF)).toBe("switched_off");
    // Finance never opens Live attendance (the Roster is theirs since HO.2, for their team).
    expect(pageAccess("finance", "/app/attendance", OFF)).toBe("forbidden");
    expect(pageAccess("owner", "/app/people/import", OFF)).toBe("switched_off");
    expect(pageAccess("owner", "/app/clients", OFF)).toBe("allow");
    expect(pageAccess("owner", "/app/roster", ALL_MODULES_ON)).toBe("allow");
    expect(canAccessHref("owner", "/app/roster", OFF)).toBe(false);
    expect(canAccessHref("owner", "/app/roster")).toBe(true);
  });

  it("never points Home at a part that is switched off", () => {
    expect(homeCopy(ALL_MODULES_ON).description).toMatch(/Shifts/);
    for (const modules of [OFF, PEOPLE_ONLY]) {
      const copy = homeCopy(modules);
      expect(`${copy.description} ${copy.empty}`).not.toMatch(/shift|roster|payroll|site/i);
    }
    expect(homeCopy(OFF).empty).not.toMatch(/people/i);
  });
});
