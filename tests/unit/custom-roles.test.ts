import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import {
  CUSTOM_ROLE_CAP,
  CUSTOM_ROLE_PACKS,
  addablePacks,
  canManageCustomRoles,
  canManageInvite,
  customRoleIdOf,
  customRolePackList,
  customRolePacksRefusal,
  customRoleValue,
  financeInviteNote,
  grantRefusal,
  inviteRefusal,
  memberRefusal,
} from "@/lib/team";

/**
 * Slice CR.3: the screen's mirror of the custom role rules (the database decides; see
 * tests/rls/custom-roles.test.ts). Owner decisions, 3 Dec 2026: owners and super admins manage
 * roles; only an owner adds Admin, HR or Finance to one.
 */

const ID = "f0000000-0000-4000-8000-000000000006";
const siteLead = accessFromRole("custom", {
  role: { id: ID, name: "Site lead" },
  packs: ["ops_manager", "line_manager"],
});
const hrLead = accessFromRole("custom", {
  role: { id: ID, name: "People lead" },
  packs: ["admin", "hr"],
});

describe("custom roles (CR.3)", () => {
  it("round-trips a picker value and refuses anything else", () => {
    expect(customRoleIdOf(customRoleValue(ID))).toBe(ID);
    expect(customRoleIdOf(`custom:${ID.toUpperCase()}`)).toBe(ID);
    expect(customRoleIdOf("hr")).toBeNull();
    expect(customRoleIdOf("custom:")).toBeNull();
    expect(customRoleIdOf(`custom:${ID}x`)).toBeNull();
    expect(customRoleIdOf(` custom:${ID}`)).toBeNull();
  });

  it("is managed by owners and super admins only, never a custom role's holder", () => {
    expect(canManageCustomRoles("owner")).toBe(true);
    expect(canManageCustomRoles("super_admin")).toBe(true);
    for (const who of ["admin", "hr", "finance", "ops_manager", "line_manager"] as const) {
      expect(canManageCustomRoles(who), who).toBe(false);
    }
    expect(canManageCustomRoles(hrLead)).toBe(false);
    expect(CUSTOM_ROLE_CAP).toBe(20);
  });

  it("lets an owner add any pack, a super admin none of Admin, HR or Finance it lacks", () => {
    expect(addablePacks("owner")).toEqual([...CUSTOM_ROLE_PACKS]);
    // Slice 8.0: the Projects pack is not owner-only.
    expect(addablePacks("super_admin")).toEqual(["ops_manager", "line_manager", "projects"]);
    // Packs the role already holds stay tickable, so a super admin can rename or trim it.
    expect(addablePacks("super_admin", ["hr", "line_manager"])).toEqual([
      "hr",
      "ops_manager",
      "line_manager",
      "projects",
    ]);
    expect(addablePacks("admin")).toEqual([]);
  });

  it("explains a refused save", () => {
    expect(customRolePacksRefusal("owner", [], ["finance"])).toBeNull();
    expect(customRolePacksRefusal("super_admin", [], ["ops_manager"])).toBeNull();
    expect(customRolePacksRefusal("super_admin", [], ["finance"])).toMatch(/only an owner/i);
    expect(customRolePacksRefusal("super_admin", ["hr"], ["hr"])).toBeNull();
    expect(customRolePacksRefusal("super_admin", ["hr", "admin"], ["line_manager"])).toBeNull();
    expect(customRolePacksRefusal("owner", [], [])).toMatch(/at least one/i);
    // Slice 8.0: Projects only beside another area of work (private.custom_role_clean_packs).
    expect(customRolePacksRefusal("owner", [], ["projects"])).toMatch(/beside at least one/i);
    expect(customRolePacksRefusal("super_admin", [], ["line_manager", "projects"])).toBeNull();
    expect(customRolePacksRefusal("admin", [], ["line_manager"])).toMatch(
      /owner or a super admin/i,
    );
  });

  it("is given, changed and invited by owners and super admins only", () => {
    expect(grantRefusal("owner", "custom")).toBeNull();
    expect(grantRefusal("super_admin", "custom")).toBeNull();
    expect(grantRefusal("admin", "custom")).toBe("owner_only");
    expect(inviteRefusal("super_admin", "custom")).toBeNull();
    expect(inviteRefusal("admin", "custom")).toBe("owner_only");
    expect(inviteRefusal("hr", "custom")).toBe("not_allowed");
    expect(canManageInvite("super_admin", "custom")).toBe(true);
    expect(canManageInvite("admin", "custom")).toBe(false);
    const holder = { userId: "u-2", role: "custom" as const };
    expect(memberRefusal({ userId: "u-1", access: "owner" }, holder)).toBeNull();
    expect(memberRefusal({ userId: "u-1", access: "admin" }, holder)).toBe("owner_only");
  });

  it("gives a custom role's holder the team rights of its packs, never owner rights", () => {
    // An Admin pack makes holders team managers (owner decision 3), but not custom role managers.
    expect(inviteRefusal(hrLead, "ops_manager")).toBeNull();
    expect(inviteRefusal(hrLead, "custom")).toBe("owner_only");
    expect(inviteRefusal(siteLead, "line_manager")).toBe("not_allowed");
  });

  it("reads a custom role's packs for the payroll note and the label", () => {
    expect(financeInviteNote("super_admin", "custom", ["finance", "line_manager"])).toMatch(
      /Finance/,
    );
    expect(financeInviteNote("super_admin", "custom", ["ops_manager"])).toBeNull();
    expect(financeInviteNote("super_admin", "custom")).toBeNull();
    expect(customRolePackList(["ops_manager", "line_manager"])).toBe(
      "Operations manager, Line manager",
    );
  });
});
