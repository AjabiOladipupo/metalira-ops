import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";

import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  APP_AREAS,
  AREA_LABELS,
  accessFromRole,
  areaHiddenMessage,
  canSeeArea,
  canSeeAreas,
  type AppArea,
} from "@/lib/access";
import {
  EXTRA_PAGES,
  NAV_ITEMS,
  areaOpenedBy,
  areasForHref,
  canAccessHref,
  navForRole,
} from "@/lib/nav";
import type { Role } from "@/lib/roles";
import { runMutation, type MutationContext } from "@/server/identity/mutate";
import { LIST_EXPORTS, LIST_EXPORT_AREAS } from "@/server/exports/specs";

vi.mock("server-only", () => ({}));

/**
 * Slice CR.4 (docs/ROLES.md): a custom role's areas, the parts of the app it shows. Areas only
 * narrow what the packs give; built-in roles see every area. The database enforces the payroll
 * area (tests/rls/custom-role-areas.test.ts); these are the app's mirror: the sidebar, the page
 * gate and mutate().
 */

const ID = "f0000000-0000-4000-8000-000000000044";

function custom(packs: Role[], areas: readonly AppArea[]) {
  return accessFromRole("custom", { role: { id: ID, name: "Pay desk" }, packs, areas });
}

const allBut = (...hidden: AppArea[]) => APP_AREAS.filter((a) => !hidden.includes(a));

const hrefs = (who: ReturnType<typeof custom>) =>
  navForRole(who).flatMap((g) => g.items.map((i) => i.href));

describe("areas on access", () => {
  it("reads a custom role's areas and ignores unknown ones", () => {
    const access = accessFromRole("custom", {
      role: { id: ID, name: "Pay desk" },
      packs: ["finance"],
      areas: ["payroll", "invoices", "nonsense"],
    });
    expect(canSeeArea(access, "payroll")).toBe(true);
    expect(canSeeArea(access, "invoices")).toBe(true);
    expect(canSeeArea(access, "collections")).toBe(false);
    expect(canSeeAreas(access, ["payroll", "invoices"])).toBe(true);
    expect(canSeeAreas(access, ["payroll", "settings"])).toBe(false);
    expect(canSeeAreas(access, [])).toBe(true);
  });

  it("shows nothing for a custom role whose areas weren't read (fail closed)", () => {
    const access = accessFromRole("custom", { role: { id: ID, name: "X" }, packs: ["finance"] });
    for (const area of APP_AREAS) expect(canSeeArea(access, area)).toBe(false);
  });

  it("labels every area and names it in the refusal", () => {
    expect(Object.keys(AREA_LABELS)).toEqual([...APP_AREAS]);
    expect(areaHiddenMessage("payroll")).toBe(
      "Payroll is hidden for your role. Ask an owner to show it in Settings, Team.",
    );
  });
});

describe("areas in the sidebar and the page gate", () => {
  it("gives every sidebar item but Home exactly one area, each area once", () => {
    const areas = NAV_ITEMS.filter((i) => i.href !== "/app").map((i) => i.area);
    expect([...areas].sort()).toEqual([...APP_AREAS].sort());
    expect(NAV_ITEMS.find((i) => i.href === "/app")?.area).toBeUndefined();
  });

  it("names only known areas on the extra pages", () => {
    for (const page of EXTRA_PAGES) {
      // Slice 12.0: three gates stand over the areas (src/lib/access.ts, GateArea).
      for (const area of page.areas ?? [])
        expect([...APP_AREAS, "billing", "statements", "accountant_pack"]).toContain(area);
    }
  });

  it("drops a hidden area from the sidebar and keeps the rest the packs give", () => {
    const all = custom(["finance"], APP_AREAS);
    const noPayroll = custom(["finance"], allBut("payroll"));
    expect(hrefs(all)).toContain("/app/payroll");
    expect(hrefs(noPayroll)).not.toContain("/app/payroll");
    expect(hrefs(noPayroll)).toEqual(hrefs(all).filter((h) => h !== "/app/payroll"));
    // Showing an area never adds a page the packs don't open.
    expect(hrefs(custom(["line_manager"], APP_AREAS))).not.toContain("/app/payroll");
  });

  it("refuses every page of a hidden area, by direct URL too", () => {
    const noPayroll = custom(["finance", "hr"], allBut("payroll"));
    for (const href of [
      "/app/payroll",
      "/app/payroll/remittances",
      "/app/payroll/7d0c3a54-7c49-4d43-9d0a-3a3a3a3a3a3a",
      "/app/payroll/7d0c3a54-7c49-4d43-9d0a-3a3a3a3a3a3a/payslips",
      "/app/settings/payroll",
      "/app/settings/payroll/new",
    ]) {
      expect(canAccessHref(noPayroll, href), href).toBe(false);
    }
    expect(canAccessHref(noPayroll, "/app/settings")).toBe(true);
    expect(canAccessHref(noPayroll, "/app/settings/billing")).toBe(true);
    expect(canAccessHref(noPayroll, "/app")).toBe(true);
    expect(canAccessHref(noPayroll, "/app/export")).toBe(true);
  });

  it("closes every Settings page when Settings is hidden, Home stays", () => {
    const noSettings = custom(["admin", "hr", "finance"], allBut("settings"));
    for (const href of [
      "/app/settings",
      "/app/settings/team",
      "/app/settings/company",
      "/app/settings/bank-account",
      "/app/settings/leave",
      "/app/settings/payroll",
      "/app/setup",
    ]) {
      expect(canAccessHref(noSettings, href), href).toBe(false);
    }
    expect(canAccessHref(noSettings, "/app/payroll")).toBe(true);
    expect(canAccessHref(noSettings, "/app")).toBe(true);
  });

  it("follows a page's own area: bank-detail approvals are People", () => {
    expect(areasForHref("/app/people/approvals")).toEqual(["people"]);
    expect(areasForHref("/app/settings/payroll")).toEqual(["settings", "payroll"]);
    expect(areasForHref("/app")).toEqual([]);
    expect(canAccessHref(custom(["finance"], allBut("people")), "/app/people/approvals")).toBe(
      false,
    );
    expect(canAccessHref(custom(["finance"], APP_AREAS), "/app/people/approvals")).toBe(true);
  });

  it("names the packs that open each area, for the form", () => {
    expect(areaOpenedBy("payroll")).toContain("finance");
    expect(areaOpenedBy("payroll")).not.toContain("line_manager");
    expect(areaOpenedBy("team")).toContain("line_manager");
  });
});

describe("areas in mutate()", () => {
  const spec = {
    schema: z.object({ name: z.string() }),
    roles: ["finance"] as const,
    area: "payroll" as const,
  };

  function ctx(access: ReturnType<typeof custom>): MutationContext {
    return {
      supabase: {} as MutationContext["supabase"],
      userId: "u1",
      organisationId: "o1",
      role: "custom",
      access,
    };
  }

  it("refuses a change in a hidden area before validating or running it", async () => {
    const run = vi.fn();
    await expect(
      runMutation(ctx(custom(["finance"], allBut("payroll"))), { ...spec, run }, { name: 1 }),
    ).rejects.toMatchObject({
      code: "forbidden",
      message: "Payroll is hidden for your role. Ask an owner to show it in Settings, Team.",
    });
    expect(run).not.toHaveBeenCalled();
  });

  it("runs it when the area is shown, and ignores a change with no area", async () => {
    const run = vi.fn().mockResolvedValue("ok");
    await expect(
      runMutation(ctx(custom(["finance"], APP_AREAS)), { ...spec, run }, { name: "a" }),
    ).resolves.toBe("ok");
    await expect(
      runMutation(
        ctx(custom(["finance"], ["invoices"])),
        { ...spec, area: null, run },
        { name: "a" },
      ),
    ).resolves.toBe("ok");
  });

  it("gives every list export its list's area", () => {
    for (const list of LIST_EXPORTS) expect(APP_AREAS).toContain(LIST_EXPORT_AREAS[list]);
    expect(LIST_EXPORT_AREAS.payslips).toBe("payroll");
  });

  it("names an area on every mutate() spec in the payroll server module", () => {
    // The type makes `area` required; this guards the payroll specs' value in particular.
    const dir = path.join(process.cwd(), "src/server/payroll");
    for (const file of readdirSync(dir).filter((f) => f.endsWith(".ts"))) {
      const src = readFileSync(path.join(dir, file), "utf8");
      for (const m of src.matchAll(/\barea: ("[a-z]+"|null)/g)) {
        expect(m[1], file).toBe('"payroll"');
      }
    }
  });
});

describe("the database's areas migration", () => {
  const sql = readFileSync(
    path.join(process.cwd(), "supabase/migrations/20261205100000_custom_role_areas.sql"),
    "utf8",
  );

  it("guards payroll in the approver, preparer and payout checks", () => {
    for (const fn of [
      "private.payroll_approver_confirmed",
      "private.require_payroll_approver",
      "private.require_payroll_preparer",
      "private.require_payout_maker",
      "private.payroll_decision_confirmed_actor",
    ]) {
      const start = sql.indexOf(`create or replace function ${fn}(`);
      expect(start, fn).toBeGreaterThan(-1);
      const body = sql.slice(start, sql.indexOf("$$;", sql.indexOf("as $$", start)));
      expect(body, fn).toMatch(/area_hidden|assert_area_visible/);
    }
  });
});
