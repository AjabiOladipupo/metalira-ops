// Slice 11.4: every help file is well formed, explains screens that exist, links only to the
// app's own paths, and the generated files match the Markdown.
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { accessFromRole } from "@/lib/access";
import { canAccessHref } from "@/lib/nav";
import { MANAGER_ROLES } from "@/lib/roles";
import {
  findHelpPages,
  groupHelpPages,
  HELP_GROUPS,
  HELP_INDUSTRY_LABELS,
  HELP_PAGES,
  HELP_ROLE_LABELS,
  helpLinkTargets,
  isSafeHelpHref,
  WORKER_HELP_GROUP,
} from "@/lib/help/pages";
import { helpForPath } from "@/lib/help/screens";
import { parseLiraMarkdown } from "@/lib/lira-markdown";
import {
  generatedPagesSource,
  generatedScreensSource,
  readHelpPages,
} from "../../../scripts/help/sync-help.mjs";

const ROOT = join(__dirname, "..", "..", "..");
const read = (p: string) => readFileSync(join(ROOT, p), "utf8");

type Parsed = ReturnType<typeof readHelpPages>[number];
const files: Parsed[] = readHelpPages(
  (d: string) => readdirSync(join(ROOT, d)),
  read,
);

const ALLOWED_KEYS = [
  "title",
  "summary",
  "audience",
  "group",
  "order",
  "roles",
  "industries",
  "screens",
  "updated",
];

/** Does the route pattern (`/app/people/[id]`) exist as a page under src/app? */
function routeExists(pattern: string): boolean {
  const parts = pattern.split("/").filter(Boolean);
  const walk = (dir: string, i: number): boolean => {
    if (i === parts.length) return existsSync(join(dir, "page.tsx"));
    const want = parts[i]!;
    let entries: { name: string; isDirectory: () => boolean }[];
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch {
      return false;
    }
    for (const e of entries) {
      if (!e.isDirectory()) continue;
      // Route groups `(name)` add no segment.
      if (/^\(.+\)$/.test(e.name)) {
        if (walk(join(dir, e.name), i)) return true;
        continue;
      }
      const dynamic = /^\[[a-zA-Z]+\]$/.test(e.name);
      if (dynamic ? /^\[[a-zA-Z]+\]$/.test(want) : e.name === want) {
        if (walk(join(dir, e.name), i + 1)) return true;
      }
    }
    return false;
  };
  return walk(join(ROOT, "src", "app"), 0);
}

describe("help files", () => {
  it("has about twenty manager pages and a few worker pages", () => {
    expect(files.filter((f) => f.audience === "manager").length).toBeGreaterThanOrEqual(20);
    expect(files.filter((f) => f.audience === "worker").length).toBeGreaterThanOrEqual(4);
  });

  it("keeps the generated files in step with the Markdown", () => {
    expect(read("src/lib/help/pages.generated.ts")).toBe(generatedPagesSource(files));
    expect(read("src/lib/help/screens.generated.ts")).toBe(generatedScreensSource(files));
    expect(HELP_PAGES).toHaveLength(files.length);
  });

  it("has unique slugs made of lower-case words", () => {
    const slugs = files.map((f) => f.slug);
    expect(new Set(slugs).size).toBe(slugs.length);
    for (const s of slugs) expect(s).toMatch(/^[a-z0-9]+(-[a-z0-9]+)*$/);
  });

  describe.each(files.map((f) => [f.slug, f] as const))("%s", (_slug, f) => {
    it("has the front matter it needs and nothing else", () => {
      expect(f.title.length).toBeGreaterThan(3);
      expect(f.title.length).toBeLessThanOrEqual(70);
      expect(f.summary.length).toBeGreaterThan(10);
      expect(["manager", "worker"]).toContain(f.audience);
      expect(Number.isInteger(f.order)).toBe(true);
      expect(f.updated).toMatch(/^\d{4}-\d{2}-\d{2}$/);
      expect(Number.isNaN(Date.parse(f.updated))).toBe(false);
      expect(f.roles.length).toBeGreaterThan(0);
      for (const r of f.roles) expect(Object.keys(HELP_ROLE_LABELS)).toContain(r);
      expect(f.industries.length).toBeGreaterThan(0);
      for (const i of f.industries) {
        expect(["all", ...Object.keys(HELP_INDUSTRY_LABELS)]).toContain(i);
      }
      for (const k of f.keys) expect(ALLOWED_KEYS).toContain(k);
      const groups: readonly string[] =
        f.audience === "worker" ? [WORKER_HELP_GROUP] : [...HELP_GROUPS];
      // The worker pages are listed on the worker app's own screen, so their group is free.
      if (f.audience === "manager") expect(groups).toContain(f.group);
    });

    it("explains only screens that exist in the matching app", () => {
      for (const s of f.screens) {
        expect(s.startsWith(f.audience === "worker" ? "/m/" : "/app/")).toBe(true);
        expect(routeExists(s), `${s} is not a route in src/app`).toBe(true);
      }
    });

    it("links only to the app's own paths, and to pages that exist", () => {
      for (const href of helpLinkTargets(f.body)) {
        expect(isSafeHelpHref(f.audience === "worker" ? "worker" : "manager", href), href).toBe(
          true,
        );
        const help = href.match(/^\/app\/help\/([a-z0-9-]+)$/);
        if (help) {
          expect(files.some((p) => p.audience === "manager" && p.slug === help[1])).toBe(true);
        } else if (href.startsWith("/m/help/guide/")) {
          const slug = href.slice("/m/help/guide/".length);
          expect(files.some((p) => p.audience === "worker" && p.slug === slug)).toBe(true);
        } else if (!/\[/.test(href)) {
          // A link to a screen: its first segments must be a real route or a parent of one.
          const parts = href.split("/").filter(Boolean);
          let ok = false;
          for (let n = parts.length; n >= 2 && !ok; n -= 1) {
            ok = routeExists(`/${parts.slice(0, n).join("/")}`);
          }
          expect(ok, `${href} is not a route`).toBe(true);
        }
      }
    });

    it("has no raw HTML, images, bare URLs, emoji or manager-only paths in a worker page", () => {
      expect(f.body).not.toMatch(/<[a-zA-Z/!]/);
      expect(f.body).not.toMatch(/!\[/);
      expect(f.body).not.toMatch(/https?:\/\//i);
      expect(f.body).not.toMatch(/\p{Extended_Pictographic}/u);
      if (f.audience === "worker") expect(f.body).not.toContain("/app/");
    });

    it("draws only text, lists and links, and every link target survives", () => {
      const links = helpLinkTargets(f.body);
      const blocks = parseLiraMarkdown(f.body, links, (h) =>
        isSafeHelpHref(f.audience === "worker" ? "worker" : "manager", h),
      );
      expect(blocks.length).toBeGreaterThan(0);
      const drawn: string[] = [];
      const visit = (nodes: readonly { type: string; href?: string }[]) => {
        for (const n of nodes) if (n.type === "link") drawn.push(n.href!);
      };
      for (const b of blocks) {
        if (b.type === "paragraph") b.lines.forEach(visit);
        else if (b.type === "heading") visit(b.content);
        else if (b.type === "bullets" || b.type === "numbered") b.items.forEach(visit);
        else b.rows.flat().forEach(visit);
      }
      expect(drawn.sort()).toEqual([...links].sort());
    });
  });
});

describe("safe links", () => {
  it("accepts only the app's own plain paths", () => {
    expect(isSafeHelpHref("manager", "/app/payroll")).toBe(true);
    expect(isSafeHelpHref("manager", "/m/clock")).toBe(true);
    expect(isSafeHelpHref("worker", "/m/clock")).toBe(true);
    expect(isSafeHelpHref("worker", "/app/payroll")).toBe(false);
    for (const bad of [
      "https://example.com",
      "//example.com",
      "/\\example.com",
      "javascript:alert(1)",
      "/app/../admin",
      "/app/payroll?x=1",
      "/app//x",
      "/admin",
      "/app/people#x",
      "/app/People",
    ]) {
      expect(isSafeHelpHref("manager", bad), bad).toBe(false);
    }
  });

  it("never draws a link the page did not write or the app does not own", () => {
    const blocks = parseLiraMarkdown(
      "[a](https://evil.example) [b](/app/people) [c](/admin)",
      ["/app/people"],
      (h) => isSafeHelpHref("manager", h),
    );
    const para = blocks[0];
    expect(para?.type).toBe("paragraph");
    const kinds = para?.type === "paragraph" ? para.lines[0]!.map((n) => n.type) : [];
    expect(kinds.filter((k) => k === "link")).toHaveLength(1);
  });
});

describe("help index", () => {
  it("searches by title and filters by role and industry", () => {
    expect(findHelpPages("manager", { q: "payroll" }).length).toBeGreaterThan(0);
    for (const p of findHelpPages("manager", { q: "PAYROLL" })) {
      expect(`${p.title} ${p.summary}`.toLowerCase()).toContain("payroll");
    }
    expect(findHelpPages("manager", { q: "zzzz-nothing" })).toEqual([]);
    for (const p of findHelpPages("manager", { role: "finance" })) {
      expect(p.roles).toContain("finance");
    }
    for (const p of findHelpPages("manager", { industry: "cleaning" })) {
      expect(p.industries.includes("all") || p.industries.includes("cleaning")).toBe(true);
    }
    expect(findHelpPages("manager").every((p) => p.audience === "manager")).toBe(true);
    expect(findHelpPages("worker").every((p) => p.audience === "worker")).toBe(true);
  });

  it("groups pages under the index headings in order", () => {
    const groups = groupHelpPages(findHelpPages("manager"));
    const order: readonly string[] = HELP_GROUPS;
    const idx = groups.map((g) => order.indexOf(g.group));
    expect(idx.every((i) => i >= 0)).toBe(true);
    expect([...idx].sort((a, b) => a - b)).toEqual(idx);
  });
});

describe("the Help link", () => {
  it("finds the page for a screen, preferring a fixed segment, and none elsewhere", () => {
    expect(helpForPath("/app/payroll")?.slug).toBe("first-payroll-run");
    expect(helpForPath("/app/payroll/3b9c1a2e-1111-4111-8111-111111111111")?.slug).toBe(
      "first-payroll-run",
    );
    expect(helpForPath("/app/settings/data")?.slug).toBe("data-export-and-closing");
    expect(helpForPath("/app")).toBeNull();
    expect(helpForPath("/app/help")).toBeNull();
    expect(helpForPath("/app/help/first-payroll-run")).toBeNull();
    expect(helpForPath("/m/clock")).toBeNull();
  });

  it("only ever points at a manager page that exists", () => {
    for (const p of files.filter((f) => f.audience === "manager")) {
      for (const s of p.screens) {
        const sample = s.replace(/\[[a-zA-Z]+\]/g, "x1");
        expect(helpForPath(sample), s).not.toBeNull();
      }
    }
  });
});

describe("help access", () => {
  it("every manager role and a custom role with only the Projects pack can open the pages", () => {
    for (const role of MANAGER_ROLES.filter((r) => r !== "custom")) {
      expect(canAccessHref(role, "/app/help")).toBe(true);
      expect(canAccessHref(role, "/app/help/lira")).toBe(true);
    }
    const projectsOnly = accessFromRole("custom", {
      role: { id: "r", name: "Projects only" },
      packs: ["projects"],
      areas: ["projects"],
    });
    expect(canAccessHref(projectsOnly, "/app/help/first-payroll-run")).toBe(true);
    // Not a worker, and not a custom role with no pack at all.
    expect(canAccessHref("worker", "/app/help")).toBe(false);
    expect(canAccessHref(accessFromRole("custom"), "/app/help")).toBe(false);
  });
});
