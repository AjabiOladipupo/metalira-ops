// Slice 11.6: the starter kits are guidance only. Each industry has one example setup, its guide
// prints every named example, no kit carries a rate, pay or tax figure, "Other" has none, and
// Home's checklist shows the guide only to a role that can open Help.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { helpPage } from "@/lib/help/pages";
import { canAccessHref } from "@/lib/nav";
import { planSetup, SETUP_INDUSTRIES, type SetupAnswers } from "@/lib/setup/answers";
import { EMPTY_FACTS, buildChecklist } from "@/lib/setup/checklist";
import {
  STARTER_KITS,
  starterGuideFor,
  starterKitFor,
  type StarterKitIndustry,
} from "@/lib/setup/starter-kits";

const ROOT = join(__dirname, "..", "..", "..");
const guideText = (slug: string) => readFileSync(join(ROOT, "content/help", `${slug}.md`), "utf8");

const KIT_INDUSTRIES = Object.keys(STARTER_KITS) as StarterKitIndustry[];

function answers(over: Partial<SetupAnswers> = {}): SetupAnswers {
  return {
    industry: "security",
    staffBand: "11_50",
    sendsInvoices: true,
    runsPayroll: true,
    ...over,
  };
}

const build = (a: SetupAnswers, canOpen: (href: string) => boolean = () => true) =>
  buildChecklist({
    answers: a,
    modules: planSetup(a).modules,
    facts: { ...EMPTY_FACTS },
    canOpen,
  });

describe("kit definitions", () => {
  it("has a kit for security, cleaning and facility management, and none for the other five kinds", () => {
    expect(KIT_INDUSTRIES.sort()).toEqual(["cleaning", "facility", "security"]);
    expect(SETUP_INDUSTRIES.map((i) => i.id).filter((i) => !starterKitFor(i))).toEqual([
      "charity",
      "retail",
      "factory",
      "office",
      "other",
    ]);
    expect(starterKitFor("other")).toBeNull();
    expect(starterKitFor("anything")).toBeNull();
    expect(starterKitFor(null)).toBeNull();
    expect(starterGuideFor("other")).toBeNull();
  });

  it.each(KIT_INDUSTRIES)("%s: valid hours, at least one post, a unique name each", (industry) => {
    const kit = STARTER_KITS[industry];
    expect(kit.industry).toBe(industry);
    const names = new Set<string>();
    for (const site of kit.sites) {
      expect(site.site.length).toBeGreaterThan(2);
      expect(site.posts.length).toBeGreaterThan(0);
      for (const p of site.posts) {
        expect(p.starts).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
        expect(p.ends).toMatch(/^([01]\d|2[0-3]):[0-5]\d$/);
        expect(p.starts).not.toBe(p.ends);
        expect(p.people).toBeGreaterThan(0);
        expect(names.has(`${site.site}/${p.post}`)).toBe(false);
        names.add(`${site.site}/${p.post}`);
      }
    }
  });

  it("security has a 12-hour day and a night post, cleaning a morning and an evening one", () => {
    const security = STARTER_KITS.security.sites[0]!.posts;
    expect(security.map((p) => `${p.starts}-${p.ends}`)).toEqual(["07:00-19:00", "19:00-07:00"]);
    const cleaning = STARTER_KITS.cleaning.sites[0]!.posts;
    expect(cleaning.map((p) => `${p.starts}-${p.ends}`)).toEqual(["06:00-14:00", "14:00-22:00"]);
    expect(STARTER_KITS.facility.sites[0]!.posts.map((p) => p.role)).toEqual([
      "Security guard",
      "Cleaner",
      "Technician",
    ]);
  });
});

describe("each guide", () => {
  it.each(KIT_INDUSTRIES)(
    "%s: exists as a help page for that industry and prints every example",
    (industry) => {
      const kit = STARTER_KITS[industry];
      const page = helpPage("manager", kit.guideSlug);
      expect(page, kit.guideSlug).not.toBeNull();
      expect(page!.title).toBe(kit.title);
      expect(page!.group).toBe("First steps");
      expect(page!.industries).toEqual([
        industry === "facility" ? "facility_management" : industry,
      ]);
      const text = guideText(kit.guideSlug);
      for (const site of kit.sites) {
        expect(text).toContain(site.site);
        for (const p of site.posts) {
          expect(text).toContain(`**${p.post}**`);
          expect(text).toContain(
            `Starts ${p.starts}, Ends ${p.ends}, ${p.people} ${p.people === 1 ? "person" : "people"}`,
          );
          expect(text).toContain(p.role);
        }
      }
      for (const extra of kit.extras) expect(text).toContain(extra);
    },
  );

  it.each(KIT_INDUSTRIES)(
    "%s: never carries a rate, a pay or tax figure, or a legal claim",
    (industry) => {
      const kit = STARTER_KITS[industry];
      const text = [guideText(kit.guideSlug), JSON.stringify(kit)].join("\n");
      expect(text).not.toMatch(/₦|naira|\bNGN\b|\d\s?%|\bkobo\b/i);
      expect(text).not.toMatch(/\b(PAYE|NSITF|ITF|NHF|pension|minimum wage|overtime rate)\b/i);
      expect(text).not.toMatch(/\bmust\b|\blegally\b|\bthe law\b/i);
    },
  );

  it("the start-here page links all three guides", () => {
    const text = guideText("set-up-your-company");
    for (const industry of KIT_INDUSTRIES) {
      expect(text).toContain(`(/app/help/${STARTER_KITS[industry].guideSlug})`);
    }
  });
});

describe("the card on Home's checklist", () => {
  it.each(KIT_INDUSTRIES)("%s: offers its guide with a Help link", (industry) => {
    const list = build(answers({ industry }))!;
    expect(list.guide).toEqual({
      title: STARTER_KITS[industry].title,
      summary: STARTER_KITS[industry].summary,
      href: `/app/help/${STARTER_KITS[industry].guideSlug}`,
    });
  });

  it("offers nothing for Other", () => {
    expect(build(answers({ industry: "other" }))!.guide).toBeNull();
  });

  it("is not a step: it never changes the count, the items or what is next", () => {
    const withKit = build(answers({ industry: "security" }))!;
    const without = build(answers({ industry: "other" }))!;
    expect(withKit.items.map((i) => i.key)).toEqual(without.items.map((i) => i.key));
    expect(withKit.total).toBe(without.total);
    expect(withKit.done).toBe(without.done);
    expect(withKit.next.key).toBe(without.next.key);
  });

  it("goes with the card: nothing when every step is done", () => {
    const a = answers();
    const done = buildChecklist({
      answers: a,
      modules: planSetup(a).modules,
      facts: { ...EMPTY_FACTS, sites: 1, people: 1, rosters: 1, punches: 1 },
      canOpen: () => true,
    });
    expect(done).toBeNull();
  });

  it("is left out where the role can't open the help page", () => {
    const a = answers();
    expect(build(a, (href) => !href.startsWith("/app/help"))!.guide).toBeNull();
  });

  it("every setup role can open its guide", () => {
    for (const role of ["owner", "super_admin", "admin"] as const) {
      for (const industry of KIT_INDUSTRIES) {
        expect(
          canAccessHref(accessFromRole(role), starterGuideFor(industry)!.href),
          `${role} ${industry}`,
        ).toBe(true);
      }
    }
  });
});
