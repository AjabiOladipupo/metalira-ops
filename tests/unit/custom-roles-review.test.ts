import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { beforeEach, describe, expect, it, vi } from "vitest";

import { accessFromRole, hasOnlyPacks, isConfirmedBankApprover } from "@/lib/access";
import { canEditPay, canReadPay } from "@/lib/pay-access";
import { isReservedRoleName, normaliseRoleName, RESERVED_ROLE_NAMES } from "@/lib/team";
import { canSeePii, PII_FIELDS } from "@/server/people/pii-access";

/**
 * CR.3 review fixes (security M2 and L2, money L3): a custom role's holder is judged by the packs
 * the role gives, never by its kind ("custom"), and built-in names stay reserved.
 */

const loadTeamMembers = vi.fn();
const loadPeopleDirectory = vi.fn();

vi.mock("@/server/people/team", () => ({
  loadTeamMembers: (...args: unknown[]) => loadTeamMembers(...args),
}));
vi.mock("@/server/people/people-data", () => ({
  loadPeopleDirectory: (...args: unknown[]) => loadPeopleDirectory(...args),
  filterOptionsFor: () => ({}),
}));

const { loadScopedPeople } = await import("@/server/people/people-scope");

const customHr = accessFromRole("custom", {
  role: { id: "11111111-1111-4111-8111-111111111111", name: "People lead" },
  packs: ["hr"],
});
const customLineManager = accessFromRole("custom", {
  role: { id: "22222222-2222-4222-8222-222222222222", name: "Shift lead" },
  packs: ["line_manager"],
});

describe("a custom HR holder (review M2)", () => {
  it("sees pay columns and may edit pay, as HR does", () => {
    expect(canReadPay(customHr)).toBe(true);
    expect(canEditPay(customHr)).toBe(canEditPay("hr"));
    // The kind alone gives nothing: that is why callers pass access.
    expect(canReadPay("custom")).toBe(false);
  });

  it("is offered the personal-data reveal, as HR is", () => {
    for (const field of PII_FIELDS) {
      expect(canSeePii(customHr, field)).toBe(canSeePii("hr", field));
      expect(canSeePii(customHr, field)).toBe(true);
      expect(canSeePii("custom", field)).toBe(false);
    }
  });

  it("reads the whole people directory with their access", async () => {
    loadPeopleDirectory.mockResolvedValue({ everyone: [{ id: "p1" }] });
    const people = await loadScopedPeople({} as never, "org", customHr, "2026-12-04");
    expect(people).toEqual([{ id: "p1" }]);
    expect(loadTeamMembers).not.toHaveBeenCalled();
    const passed = loadPeopleDirectory.mock.calls[0]?.[4];
    expect(passed).toBe(customHr);
    expect(canReadPay(passed)).toBe(true);
  });
});

describe("a custom line manager (review M2)", () => {
  beforeEach(() => {
    loadTeamMembers.mockReset();
    loadPeopleDirectory.mockReset();
  });

  it("holds only the line manager pack", () => {
    expect(hasOnlyPacks(customLineManager, ["line_manager"])).toBe(true);
    expect(canReadPay(customLineManager)).toBe(false);
    expect(canSeePii(customLineManager, "nin")).toBe(false);
  });

  it("sees their reportees, not the whole directory", async () => {
    loadTeamMembers.mockResolvedValue([]);
    const people = await loadScopedPeople({} as never, "org", customLineManager, "2026-12-04");
    expect(people).toEqual([]);
    expect(loadTeamMembers).toHaveBeenCalledTimes(1);
    expect(loadPeopleDirectory).not.toHaveBeenCalled();
  });
});

describe("reserved role names (review L2)", () => {
  it("match the database's list", () => {
    const sql = readFileSync(
      fileURLToPath(
        new URL("../../supabase/migrations/20261205090000_custom_roles.sql", import.meta.url),
      ),
      "utf8",
    );
    const body = /create function private\.reserved_role_names\(\)[\s\S]*?array\[([\s\S]*?)\]/.exec(
      sql,
    )?.[1];
    expect(body).toBeDefined();
    const names = [...(body ?? "").matchAll(/'([^']+)'/g)].map((m) => m[1]);
    expect([...names].sort()).toEqual([...RESERVED_ROLE_NAMES].sort());
  });

  it("refuse built-in labels in any case, after trimming", () => {
    for (const name of [
      "Owner",
      " super ADMIN ",
      "HR",
      "Finance",
      "Operations  manager",
      "Worker",
    ]) {
      expect(isReservedRoleName(name)).toBe(true);
    }
    for (const name of ["Shift lead", "Pay team", "Night lead", "HR lead"]) {
      expect(isReservedRoleName(name)).toBe(false);
    }
  });

  it("compare after NFKC and every whitespace run (re-review L4)", () => {
    // Full-width letters, a no-break space, an em space and an ideographic space.
    for (const name of [
      "\uFF26\uFF49\uFF4E\uFF41\uFF4E\uFF43\uFF45",
      "Super\u00A0admin",
      "Line\u2003manager",
      "Ops\u3000manager",
    ]) {
      expect(isReservedRoleName(name)).toBe(true);
    }
    expect(normaliseRoleName("  Night\u00A0\u2003 lead ")).toBe("Night lead");
    // A cross-script look-alike (Cyrillic o) is accepted, as decided.
    expect(isReservedRoleName("\u041Ewner")).toBe(false);
  });
});

describe("who is asked to approve a bank change (money review L3)", () => {
  it("is an owner, a super admin, or HR and Finance an owner confirmed", () => {
    expect(isConfirmedBankApprover({ packs: ["owner"], payroll_approver_confirmed_at: null })).toBe(
      true,
    );
    expect(
      isConfirmedBankApprover({ packs: ["super_admin"], payroll_approver_confirmed_at: null }),
    ).toBe(true);
    expect(
      isConfirmedBankApprover({
        packs: ["finance"],
        payroll_approver_confirmed_at: "2026-12-01T09:00:00Z",
      }),
    ).toBe(true);
    expect(
      isConfirmedBankApprover({ packs: ["hr", "finance"], payroll_approver_confirmed_at: null }),
    ).toBe(false);
    expect(
      isConfirmedBankApprover({
        packs: ["ops_manager"],
        payroll_approver_confirmed_at: "2026-12-01T09:00:00Z",
      }),
    ).toBe(false);
    expect(isConfirmedBankApprover({ packs: null, payroll_approver_confirmed_at: null })).toBe(
      false,
    );
  });
});
