import { describe, expect, it } from "vitest";

import { liraButtonStatus } from "@/lib/lira";
import { MANAGER_ROLES, ROLES } from "@/lib/roles";

/**
 * Who sees Lira's floating button (slice L1.3), the same rule as the stage 1 top-bar button:
 * managers of the active company while Lira is on; while it is off, only the owner (whose panel
 * says how to turn it on).
 */
describe("liraButtonStatus", () => {
  const on = { hasCompany: true, liraEnabled: true, connected: true };
  // A bare custom kind has no role read with it, so no Lira (CR.5: the role's own switch decides;
  // tests/unit/lira/role-access.test.ts covers custom roles' access).
  const BUILT_IN = MANAGER_ROLES.filter((r) => r !== "custom");

  it("shows the ready panel to every manager role while Lira is on and connected", () => {
    for (const role of BUILT_IN) expect(liraButtonStatus({ role, ...on })).toBe("ready");
  });

  it("shows a bare custom kind no button: its role's Lira switch wasn't read (fail closed)", () => {
    expect(liraButtonStatus({ role: "custom", ...on })).toBeNull();
    expect(liraButtonStatus({ role: "custom", ...on, liraEnabled: false })).toBeNull();
  });

  it("says not connected while Lira is on without a model", () => {
    for (const role of BUILT_IN) {
      expect(liraButtonStatus({ role, ...on, connected: false })).toBe("not_connected");
    }
  });

  it("shows only the owner a button while Lira is off", () => {
    for (const role of MANAGER_ROLES) {
      for (const connected of [true, false]) {
        expect(liraButtonStatus({ role, ...on, liraEnabled: false, connected })).toBe(
          role === "owner" ? "off" : null,
        );
      }
    }
  });

  it("never shows a button to a worker or a client approver", () => {
    const others = ROLES.filter((r) => !(MANAGER_ROLES as readonly string[]).includes(r));
    expect(others).toEqual(expect.arrayContaining(["worker", "client_approver"]));
    for (const role of others) {
      for (const liraEnabled of [true, false]) {
        expect(liraButtonStatus({ role, ...on, liraEnabled })).toBeNull();
      }
    }
  });

  it("shows nothing without a signed-in manager or an active company", () => {
    expect(liraButtonStatus({ role: null, ...on })).toBeNull();
    expect(liraButtonStatus({ role: undefined, ...on })).toBeNull();
    expect(liraButtonStatus({ role: "owner", ...on, hasCompany: false })).toBeNull();
    expect(
      liraButtonStatus({ role: "owner", ...on, hasCompany: false, liraEnabled: false }),
    ).toBeNull();
  });
});
