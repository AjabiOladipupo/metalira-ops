import { readFileSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

import {
  APP_AREAS,
  SUPER_ADMIN_PACKS,
  accessFromRole,
  actsAsOwner,
  canSeeArea,
  hasAnyPack,
  hasOnlyPacks,
  isOwner,
  roleLabel,
} from "@/lib/access";
import { canAccessHref, navForRole } from "@/lib/nav";
import { MANAGER_ROLES, ROLES, type Role } from "@/lib/roles";

const MIGRATION = readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261204180100_membership_packs.sql"),
  "utf8",
);
// Slice 7.2 restated private.app_areas() with the `stores` area (7.1 added `costs`).
const COSTS_MIGRATION = readFileSync(
  path.join(process.cwd(), "supabase/migrations/20261210120000_materials_store.sql"),
  "utf8",
);

/** The quoted words of the array a SQL function in the migration returns. */
function sqlList(fn: string, migration = MIGRATION, verb = "create"): string[] {
  const start = migration.indexOf(`${verb} function private.${fn}()`);
  expect(start).toBeGreaterThan(-1);
  const body = migration.slice(start, migration.indexOf("$$;", start));
  const array = body.slice(body.indexOf("array["), body.indexOf("]", body.indexOf("array[")));
  return [...array.matchAll(/'([a-z_]+)'/g)].map((m) => m[1]!);
}

describe("access (CR.1)", () => {
  it("gives every built-in kind its own pack, and nothing else", () => {
    for (const role of ROLES.filter((r) => r !== "super_admin" && r !== "custom")) {
      const access = accessFromRole(role);
      expect([...access.packs]).toEqual([role]);
      for (const other of ROLES) {
        expect(hasAnyPack(access, [other])).toBe(other === role);
      }
    }
  });

  it("gives a super admin the super admin packs, never the owner's", () => {
    const access = accessFromRole("super_admin");
    expect([...access.packs].sort()).toEqual([...SUPER_ADMIN_PACKS].sort());
    expect(hasAnyPack(access, ["owner"])).toBe(false);
    expect(isOwner(access)).toBe(false);
    expect(actsAsOwner(access)).toBe(true);
    expect(roleLabel(access)).toBe("Super admin");
  });

  it("keeps the strict owner to the owner kind", () => {
    expect(ROLES.filter((r) => isOwner(r))).toEqual(["owner"]);
    expect(ROLES.filter((r) => actsAsOwner(r)).sort()).toEqual(["owner", "super_admin"]);
  });

  it("reads a custom role's packs and name, and gives a bare custom kind nothing", () => {
    expect(accessFromRole("custom").packs.size).toBe(0);
    expect(hasAnyPack("custom", MANAGER_ROLES)).toBe(false);
    const access = accessFromRole("custom", {
      role: { id: "r1", name: "Payroll clerk" },
      packs: ["hr", "line_manager"],
    });
    expect(roleLabel(access)).toBe("Payroll clerk");
    expect(hasAnyPack(access, ["hr"])).toBe(true);
    expect(hasAnyPack(access, ["finance", "owner"])).toBe(false);
    expect(hasOnlyPacks(access, ["line_manager"])).toBe(false);
    expect(hasOnlyPacks(access, ["hr", "line_manager"])).toBe(true);
  });

  it("narrows only a member who holds nothing but the narrowed packs", () => {
    expect(hasOnlyPacks(accessFromRole("line_manager"), ["line_manager"])).toBe(true);
    expect(hasOnlyPacks(accessFromRole("super_admin"), ["line_manager"])).toBe(false);
    expect(hasOnlyPacks(accessFromRole("owner"), ["line_manager"])).toBe(false);
    expect(hasOnlyPacks(accessFromRole("custom"), ["line_manager"])).toBe(false);
  });

  it("shows every area to built-in roles (CR.4 narrows custom roles only)", () => {
    for (const area of APP_AREAS) {
      expect(canSeeArea(accessFromRole("hr"), area)).toBe(true);
      expect(canSeeArea(accessFromRole("owner"), area)).toBe(true);
      expect(canSeeArea(accessFromRole("super_admin"), area)).toBe(true);
    }
  });

  it("matches the database's lists", () => {
    expect(sqlList("app_areas", COSTS_MIGRATION, "create or replace")).toEqual([...APP_AREAS]);
    expect(sqlList("super_admin_packs")).toEqual([...SUPER_ADMIN_PACKS]);
    // "custom" is a kind, not a pack: its holders get their packs from the role (CR.3).
    expect(sqlList("manager_packs").sort()).toEqual(
      MANAGER_ROLES.filter((r) => r !== "custom").sort(),
    );
  });

  it("leaves the built-in roles' navigation as it was", () => {
    const kinds: Role[] = ["owner", "admin", "hr", "finance", "ops_manager", "line_manager"];
    for (const kind of kinds) {
      expect(navForRole(accessFromRole(kind))).toEqual(navForRole(kind));
    }
    expect(canAccessHref("admin", "/app/payroll")).toBe(false);
    expect(canAccessHref("hr", "/app/payroll")).toBe(true);
  });

  it("opens to a super admin every page an owner opens", () => {
    const owner = navForRole("owner").flatMap((g) => g.items.map((i) => i.href));
    const superAdmin = navForRole("super_admin").flatMap((g) => g.items.map((i) => i.href));
    expect(superAdmin).toEqual(owner);
  });
});
