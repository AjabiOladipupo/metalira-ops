import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { addPeopleWays } from "@/lib/add-people";
import { canAccessHref } from "@/lib/nav";
import { canEditPay } from "@/lib/pay-access";
import { mappingHref, missingPlaces, notSetText, parseMissingPlace } from "@/lib/people";
import type { ManagerRole } from "@/lib/roles";
import { plainSay, sayWith } from "@/lib/words";

/** Slice 13.5: the "Add or invite" menu, and what a person still needs to be placed. */

/** The ways a role is offered, asked the way the People page asks. */
function ways(role: ManagerRole): string[] {
  const access = accessFromRole(role);
  const canEdit = canAccessHref(access, "/app/people/new");
  return addPeopleWays({
    canEdit,
    canImport: canEditPay(access),
    canInvite: canAccessHref(access, "/app/people/invites"),
    canOnboard: canAccessHref(access, "/app/people/onboarding"),
    canDetails: canAccessHref(access, "/app/people/details"),
    canInviteManagers: canAccessHref(access, "/app/settings/team"),
  }).map((w) => w.way);
}

describe("Add or invite", () => {
  it("offers each role only what it can do", () => {
    const all = ["one", "import", "onboard", "details", "app", "manager"];
    expect(ways("owner")).toEqual(all);
    expect(ways("super_admin")).toEqual(all);
    expect(ways("hr")).toEqual(["one", "import", "onboard", "details", "app"]);
    expect(ways("admin")).toEqual(["one", "app", "manager"]);
    for (const role of ["finance", "ops_manager", "line_manager"] as const) {
      expect(ways(role), role).toEqual([]);
    }
  });

  it("only offers pages the role may open, each with a line on when to use it", () => {
    for (const role of ["owner", "super_admin", "admin", "hr"] as const) {
      const access = accessFromRole(role);
      for (const way of addPeopleWays({
        canEdit: true,
        canImport: canEditPay(access),
        canInvite: canAccessHref(access, "/app/people/invites"),
        canOnboard: canAccessHref(access, "/app/people/onboarding"),
        canDetails: canAccessHref(access, "/app/people/details"),
        canInviteManagers: canAccessHref(access, "/app/settings/team"),
      })) {
        expect(canAccessHref(access, way.href), `${role} ${way.href}`).toBe(true);
        expect(way.when).toMatch(/\.$/);
      }
    }
  });
});

describe("Not set", () => {
  const placed = { departmentId: "d", hasLineManager: true, siteIds: ["s"] };

  it("names what is missing, in the company's words", () => {
    expect(missingPlaces(placed)).toEqual([]);
    const missing = missingPlaces({ ...placed, hasLineManager: false, siteIds: [] });
    expect(notSetText(missing, plainSay)).toBe("Not set: site, line manager");
    const shop = sayWith({ place: "outlet", people: null, clientSites: false });
    expect(notSetText(missing, shop)).toBe("Not set: outlet, line manager");
    expect(notSetText(["department"], shop)).toBe("Not set: department");
  });

  it("links to the mapping panel at the first thing missing", () => {
    expect(mappingHref("w-1", ["site", "manager"])).toBe("/app/people?map=w-1&set=site");
    expect(mappingHref("w-1")).toBe("/app/people?map=w-1");
    expect(parseMissingPlace("manager")).toBe("manager");
    expect(parseMissingPlace("salary")).toBeNull();
  });
});
