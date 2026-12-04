import { describe, expect, it } from "vitest";

import { proxyDecision, safeNextPath } from "@/lib/auth/routes";
import { canAccessHref } from "@/lib/nav";
import {
  financeInviteNote,
  canManageInvite,
  grantableRoles,
  inviteRefusal,
  inviteState,
  isInviteToken,
  memberRefusal,
  roleChangeRefusal,
  TEAM_ROLES,
  teamInvitePath,
} from "@/lib/team";

// Slice 1.12 rules. The database enforces the same ones (tests/rls/team.test.ts).

const owner = { userId: "u-owner", role: "owner" as const, access: "owner" as const };
const admin = { userId: "u-admin", role: "admin" as const, access: "admin" as const };
const hr = { userId: "u-hr", role: "hr" as const, access: "hr" as const };

describe("who may grant which role", () => {
  it("offers the five manager roles and super admin, never owner, worker or client approver", () => {
    expect(TEAM_ROLES).toEqual([
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
      "super_admin",
    ]);
    expect(grantableRoles("owner")).toEqual([...TEAM_ROLES]);
  });

  it("lets only an owner grant admin, finance or HR (owner decision, 19 Nov 2026)", () => {
    expect(grantableRoles("admin")).toEqual(["ops_manager", "line_manager"]);
    for (const role of ["admin", "finance", "hr"] as const) {
      expect(inviteRefusal("owner", role)).toBeNull();
      expect(inviteRefusal("admin", role)).toBe("owner_only");
    }
    expect(inviteRefusal("admin", "ops_manager")).toBeNull();
    expect(inviteRefusal("admin", "line_manager")).toBeNull();
  });

  it("refuses everyone below admin and roles outside the five", () => {
    for (const role of ["hr", "finance", "ops_manager", "line_manager", "worker"] as const) {
      expect(grantableRoles(role)).toEqual([]);
      expect(inviteRefusal(role, "hr")).toBe("not_allowed");
    }
    expect(inviteRefusal("owner", "owner")).toBe("bad_role");
    expect(inviteRefusal("owner", "worker")).toBe("bad_role");
    expect(inviteRefusal("owner", "client_approver")).toBe("bad_role");
  });
});

describe("the super admin (CR.2)", () => {
  const superAdmin = {
    userId: "u-sa",
    role: "super_admin" as const,
    access: "super_admin" as const,
  };

  it("is given, changed and taken away by an owner only", () => {
    expect(inviteRefusal("owner", "super_admin")).toBeNull();
    for (const actor of ["super_admin", "admin"] as const) {
      expect(inviteRefusal(actor, "super_admin")).toBe("owner_only_super_admin");
      expect(grantableRoles(actor)).not.toContain("super_admin");
    }
    const other = { userId: "u-sa2", role: "super_admin" as const, access: "super_admin" as const };
    expect(memberRefusal(owner, other)).toBeNull();
    expect(memberRefusal(superAdmin, other)).toBe("super_admin_protected");
    expect(memberRefusal(admin, other)).toBe("owner_only_super_admin");
    expect(memberRefusal(superAdmin, superAdmin)).toBe("own_membership");
    expect(
      roleChangeRefusal(superAdmin, { userId: "u-o", role: "ops_manager" }, "super_admin"),
    ).toBe("owner_only_super_admin");
  });

  it("gives, changes and takes away admin, finance and HR as an owner does", () => {
    expect(grantableRoles("super_admin")).toEqual([
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ]);
    for (const role of ["admin", "finance", "hr"] as const) {
      expect(inviteRefusal("super_admin", role)).toBeNull();
      expect(memberRefusal(superAdmin, { userId: "u-x", role })).toBeNull();
      expect(
        roleChangeRefusal(superAdmin, { userId: "u-o", role: "ops_manager" }, role),
      ).toBeNull();
    }
  });

  it("manages invites at the database's levels", () => {
    expect(canManageInvite("owner", "super_admin")).toBe(true);
    expect(canManageInvite("super_admin", "super_admin")).toBe(false);
    expect(canManageInvite("super_admin", "owner")).toBe(false);
    expect(canManageInvite("super_admin", "finance")).toBe(true);
    expect(canManageInvite("admin", "finance")).toBe(false);
    expect(canManageInvite("admin", "line_manager")).toBe(true);
    expect(canManageInvite("hr", "line_manager")).toBe(false);
  });
});

describe("changing and removing members", () => {
  it("never lets anyone change their own role or remove themselves", () => {
    expect(memberRefusal(admin, { userId: admin.userId, role: "admin" })).toBe("own_membership");
    expect(roleChangeRefusal(owner, { userId: owner.userId, role: "owner" }, "hr")).toBe(
      "own_membership",
    );
  });

  it("protects the owner from removal and demotion", () => {
    expect(memberRefusal(admin, { userId: "u-o2", role: "owner" })).toBe("owner_protected");
    expect(roleChangeRefusal(owner, { userId: "u-o2", role: "owner" }, "admin")).toBe(
      "owner_protected",
    );
  });

  it("lets only an owner change or remove admin, finance or HR, or give those roles", () => {
    for (const role of ["admin", "finance", "hr"] as const) {
      const member = { userId: "u-x", role };
      expect(memberRefusal(admin, member)).toBe("owner_only");
      expect(memberRefusal(owner, member)).toBeNull();
      expect(roleChangeRefusal(admin, { userId: "u-o", role: "ops_manager" }, role)).toBe(
        "owner_only",
      );
      expect(roleChangeRefusal(owner, { userId: "u-o", role: "ops_manager" }, role)).toBeNull();
    }
    expect(
      roleChangeRefusal(admin, { userId: "u-o", role: "ops_manager" }, "line_manager"),
    ).toBeNull();
  });

  it("leaves workers and client approvers to People", () => {
    expect(memberRefusal(owner, { userId: "u-w", role: "worker" })).toBe("not_a_manager");
    expect(memberRefusal(owner, { userId: "u-c", role: "client_approver" })).toBe("not_a_manager");
  });

  it("refuses non-managers, unknown roles and no-op changes", () => {
    expect(memberRefusal(hr, { userId: "u-f", role: "finance" })).toBe("not_allowed");
    expect(roleChangeRefusal(owner, { userId: "u-f", role: "finance" }, "owner")).toBe("bad_role");
    expect(roleChangeRefusal(owner, { userId: "u-f", role: "finance" }, "finance")).toBe(
      "same_role",
    );
  });
});

describe("invite states", () => {
  const now = new Date("2026-11-17T12:00:00Z");
  const base = { acceptedAt: null, revokedAt: null, expiresAt: "2026-11-24T12:00:00Z" };

  it("is pending until it expires", () => {
    expect(inviteState(base, now)).toBe("pending");
    expect(inviteState({ ...base, expiresAt: "2026-11-17T12:00:00Z" }, now)).toBe("expired");
    expect(inviteState({ ...base, expiresAt: "2026-11-10T12:00:00Z" }, now)).toBe("expired");
  });

  it("reports used and cancelled before expired", () => {
    const old = { ...base, expiresAt: "2026-11-10T12:00:00Z" };
    expect(inviteState({ ...old, acceptedAt: "2026-11-09T12:00:00Z" }, now)).toBe("accepted");
    expect(inviteState({ ...old, revokedAt: "2026-11-09T12:00:00Z" }, now)).toBe("revoked");
  });

  it("accepts only 64-character lower-case hex tokens", () => {
    expect(isInviteToken("ab".repeat(32))).toBe(true);
    expect(isInviteToken("AB".repeat(32))).toBe(false);
    expect(isInviteToken("ab".repeat(31))).toBe(false);
    expect(isInviteToken(`${"ab".repeat(31)}zz`)).toBe(false);
    expect(isInviteToken(undefined)).toBe(false);
  });
});

describe("routes", () => {
  const token = "cd".repeat(32);

  it("brings an invited manager back to the invite after signing in", () => {
    expect(safeNextPath(teamInvitePath(token))).toBe(`/join/${token}`);
    expect(safeNextPath(`/join/${token}/../../evil`)).toBe("/app");
    expect(safeNextPath("/join/not-a-token")).toBe("/app");
    expect(safeNextPath("//evil.example/join/" + token)).toBe("/app");
  });

  it("keeps worker sessions off the invite page, and lets everyone else open it", () => {
    const path = teamInvitePath(token);
    expect(proxyDecision(path, "", true, true)).toEqual({ type: "redirect", location: "/m" });
    expect(proxyDecision(path, "", true, false)).toEqual({ type: "next" });
    expect(proxyDecision(path, "", false, false)).toEqual({ type: "next" });
  });

  it("opens Settings → Team to owners and admins only", () => {
    expect(canAccessHref("owner", "/app/settings/team")).toBe(true);
    expect(canAccessHref("admin", "/app/settings/team")).toBe(true);
    for (const role of ["hr", "finance", "ops_manager", "line_manager", "worker"] as const) {
      expect(canAccessHref(role, "/app/settings/team")).toBe(false);
    }
  });
});

describe("financeInviteNote (owner decision, 3 Dec 2026)", () => {
  it("says an owner's Finance invite confirms on acceptance, and anyone else's waits", () => {
    expect(financeInviteNote("owner", "finance")).toBe(
      "You're an owner, so their Finance access counts as confirmed when they accept.",
    );
    expect(financeInviteNote("super_admin", "finance")).toBe(
      "An owner confirms their Finance access in Settings, Team before they can approve payroll or bank changes.",
    );
    // HR approves bank-detail changes, so the same confirmation applies (3 Dec 2026, second).
    expect(financeInviteNote("owner", "hr")).toContain("HR access counts as confirmed");
    expect(financeInviteNote("super_admin", "hr")).toBe(
      "An owner confirms their HR access in Settings, Team before they can approve bank changes.",
    );
    expect(financeInviteNote("super_admin", "admin")).toBeNull();
    expect(financeInviteNote("owner", "ops_manager")).toBeNull();
  });
});
