/** Slice 13.6: Settings > Company as four pages. Who opens them, and where old links go. */
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { COMPANY_SETTINGS, movedCompanyPart } from "@/lib/company-settings";
import { liraOfferShows } from "@/lib/home/lira-offer";
import { ALL_MODULES_ON } from "@/lib/modules";
import { canAccessHref, pageAccess } from "@/lib/nav";
import { SETTINGS_SECTIONS, visibleSettings } from "@/lib/settings-sections";

const NO_SHIFTS = { shifts: false, people: true, payroll: true };

describe("the four pages", () => {
  it("open for exactly the people the Company page opens for", () => {
    for (const role of [
      "owner",
      "super_admin",
      "admin",
      "hr",
      "finance",
      "ops_manager",
      "line_manager",
    ] as const) {
      const before = canAccessHref(role, "/app/settings/company");
      expect(before, role).toBe(["owner", "super_admin", "admin"].includes(role));
      for (const page of COMPANY_SETTINGS) {
        expect(canAccessHref(role, page.href), `${role} ${page.href}`).toBe(before);
      }
    }
    // A custom role with the Admin pack opens them only while it shows Settings; hiding People
    // takes away who clocks in (12.9), not the late minutes, as on the Company page.
    const custom = (areas: ("settings" | "clients")[]) =>
      accessFromRole("custom", {
        role: { id: "r", name: "Office" },
        packs: ["admin"],
        areas,
        liraEnabled: true,
      });
    for (const page of COMPANY_SETTINGS) {
      expect(canAccessHref(custom(["settings"]), page.href), page.href).toBe(true);
      expect(canAccessHref(custom(["clients"]), page.href), page.href).toBe(false);
    }
    expect(canAccessHref(custom(["settings"]), "/app/settings/attendance")).toBe(false);
  });

  it("drop Attendance while Shifts is off, and keep the rest", () => {
    expect(pageAccess("owner", "/app/settings/attendance-rules", NO_SHIFTS)).toBe("switched_off");
    for (const href of ["/app/settings/company", "/app/settings/app", "/app/settings/lira"]) {
      expect(canAccessHref("owner", href, NO_SHIFTS), href).toBe(true);
    }
  });

  it("are cards under Your company, with the new names for invoices and the plan", () => {
    const { groups } = visibleSettings((href) => canAccessHref("owner", href));
    expect(groups[0]!.sections.map((s) => s.title)).toEqual([
      "Company details",
      "App and features",
      "Attendance",
      "Clock-in tablets",
      "Lira",
      "Team",
      "Documents and PDFs",
      "Your Metalira plan",
    ]);
    const title = (href: string) => SETTINGS_SECTIONS.find((s) => s.href === href)!.title;
    expect(title("/app/settings/billing")).toBe("Invoice settings");
    expect(title("/app/settings/subscription")).toBe("Your Metalira plan");
    const off = visibleSettings((href) => canAccessHref("owner", href), "full", false);
    const cards = [...off.groups.flatMap((g) => g.sections), ...off.more];
    for (const card of cards.filter((c) => COMPANY_SETTINGS.some((p) => p.href === c.href))) {
      expect(card.body, card.title).not.toMatch(/invoice|client/i);
    }
  });
});

describe("what the app says about Settings", () => {
  /** The lawyer's drafts and what is made from them change with the lawyer's own text. */
  const LEGAL = /[\\/]legal[\\/]/;
  const files = (dir: string): string[] =>
    readdirSync(join(__dirname, "../..", dir), { withFileTypes: true, recursive: true })
      .filter((f) => f.isFile() && /\.(tsx?|md)$/.test(f.name))
      .map((f) => join(f.parentPath, f.name))
      .filter((f) => !LEGAL.test(f));

  it("sends nobody to a name that is gone", () => {
    const gone =
      /Settings(?:,| >| &gt;) (?:Company(?! details| bank account)|Subscription|Billing\b)/;
    const found = [...files("src"), ...files("content/help")].flatMap((file) =>
      readFileSync(file, "utf8")
        .split("\n")
        .flatMap((line, i) => (gone.test(line) ? [`${file}:${i + 1}`] : [])),
    );
    expect(found).toEqual([]);
  });
});

describe("an old link to a part of the Company page", () => {
  it("goes on to the page that has it now, to the same place on it", () => {
    expect(movedCompanyPart("#modules")).toBe("/app/settings/app#modules");
    for (const part of ["words", "app-mode", "project-tools", "team-chat", "morning-brief"]) {
      expect(movedCompanyPart(`#${part}`)).toBe(`/app/settings/app#${part}`);
    }
    expect(movedCompanyPart("#attendance")).toBe("/app/settings/attendance-rules#attendance");
    expect(movedCompanyPart("#lira")).toBe("/app/settings/lira#lira");
  });

  it("stays when the part is still there, or the address has none", () => {
    for (const hash of [
      "",
      "#",
      "#business-details",
      "#head-office",
      "#data-protection",
      "#plan",
    ]) {
      expect(movedCompanyPart(hash), hash).toBeNull();
    }
  });
});

describe("Home's offer to turn Lira on", () => {
  const offer = (over: Partial<Parameters<typeof liraOfferShows>[0]> = {}) =>
    liraOfferShows({
      access: accessFromRole("owner"),
      modules: ALL_MODULES_ON,
      liraEnabled: false,
      locked: false,
      connected: true,
      ...over,
    });

  it("shows only to an owner, while Lira is off and could be turned on", () => {
    expect(offer()).toBe(true);
    for (const role of ["super_admin", "admin", "finance", "hr", "ops_manager"] as const) {
      expect(offer({ access: accessFromRole(role) }), role).toBe(false);
    }
    expect(offer({ liraEnabled: true })).toBe(false);
    expect(offer({ locked: true })).toBe(false);
    expect(offer({ connected: false })).toBe(false);
  });
});
