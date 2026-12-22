// Slice 11.9: the help search behind Lira's `help.search`. Deterministic and pure: the same question
// gives the same pages in the same order; no model and no network.
import { describe, expect, it } from "vitest";

import { HELP_PAGES } from "@/lib/help/pages";
import { helpRolesText, questionTerms, searchHelpPages, stemWord } from "@/lib/help/search";
import type { HelpPage } from "@/lib/help/types";

const slugs = (question: string, packs: string[] = ["owner"], industry = null as never) =>
  searchHelpPages(HELP_PAGES, question, { packs, industry }).hits.map((h) => h.page.slug);

function page(over: Partial<HelpPage> & { slug: string }): HelpPage {
  return {
    title: "A page",
    summary: "About something.",
    audience: "manager",
    group: "First steps",
    order: 1,
    roles: ["owner"],
    industries: ["all"],
    screens: [],
    updated: "2026-12-21",
    body: "Some text.",
    ...over,
  };
}

describe("the question's words", () => {
  it("drops question words, trims endings and maps everyday words onto the pages' own", () => {
    expect(questionTerms("How do I invite my first worker?")).toEqual(["invit", "worker"]);
    expect(questionTerms("Where do I set up payroll?")).toEqual(["payroll"]);
    expect(questionTerms("my staff rota")).toEqual(["peopl", "roster"]);
    expect(questionTerms("Inviting workers")).toEqual(["invit", "worker"]);
    expect(stemWord("invites")).toBe(stemWord("invite"));
    expect(stemWord("pass")).toBe("pass");
  });

  it("is case and accent blind, and bounded", () => {
    expect(questionTerms("PAYROLL payroll Payrôll")).toEqual(["payroll"]);
    expect(questionTerms("x".repeat(5000))).toHaveLength(1);
    expect(questionTerms("")).toEqual([]);
    expect(questionTerms("how do i")).toEqual([]);
  });
});

describe("searching the real help pages", () => {
  it("finds the page for a task by its words", () => {
    expect(slugs("How do I invite my first worker?")[0]).toBe("invite-workers");
    expect(slugs("Where do I set up payroll?")[0]).toBe("first-payroll-run");
    expect(slugs("I have no sites yet")[0]).toBe("add-a-site");
    expect(slugs("approve timesheets")[0]).toBe("approve-timesheets");
    expect(slugs("how do I send an invoice")[0]).toBe("bill-approved-work");
    expect(slugs("publish the rota")[0]).toBe("publish-a-roster");
    expect(slugs("upload my bank statement")[0]).toBe("money-in");
    expect(slugs("cancel my subscription")).toEqual(["cancel-your-plan", "subscription"]);
    expect(slugs("export my data")[0]).toBe("data-export-and-closing");
  });

  it("returns at most five pages, in a stable order, the same every time", () => {
    const a = slugs("worker");
    expect(a.length).toBeLessThanOrEqual(5);
    expect(slugs("worker")).toEqual(a);
    const wide = searchHelpPages(HELP_PAGES, "people", {
      packs: ["owner"],
      industry: null,
      limit: 2,
    });
    expect(wide.hits).toHaveLength(2);
  });

  it("returns nothing for words no page has, and for an empty question", () => {
    expect(searchHelpPages(HELP_PAGES, "zzzz qqqq", { packs: ["owner"], industry: null })).toEqual({
      hits: [],
      kind: "none",
    });
    expect(slugs("")).toEqual([]);
    expect(slugs("how do I")).toEqual([]);
  });

  it("never returns a worker app page to a manager", () => {
    for (const q of ["clock in", "leave", "payslips", "offline", "worker"]) {
      const hits = searchHelpPages(HELP_PAGES, q, { packs: ["owner"], industry: null }).hits;
      for (const h of hits) expect(h.page.audience, `${q}: ${h.page.slug}`).toBe("manager");
    }
  });

  it("is only manager pages' titles, summaries and roles: no body text is returned", () => {
    const hit = searchHelpPages(HELP_PAGES, "payroll", { packs: ["owner"], industry: null })
      .hits[0]!;
    expect(Object.keys(hit).sort()).toEqual(["forYou", "page", "score"]);
  });
});

describe("filtering by role and industry", () => {
  it("returns the pages for the person's role while they match about as well as the best", () => {
    const owner = searchHelpPages(HELP_PAGES, "invite", { packs: ["owner"], industry: null });
    expect(owner.kind).toBe("for_you");
    expect(owner.hits.every((h) => h.forYou)).toBe(true);
  });

  it("marks pages that are mainly for other roles when they match much better", () => {
    const r = searchHelpPages(HELP_PAGES, "how do I send an invoice", {
      packs: ["line_manager"],
      industry: null,
    });
    expect(r.kind).toBe("other_roles");
    expect(r.hits[0]!.page.slug).toBe("bill-approved-work");
    expect(r.hits[0]!.forYou).toBe(false);
    expect(helpRolesText(r.hits[0]!.page)).toMatch(/Owners/);
  });

  it("holds a custom role to the packs it holds", () => {
    const r = searchHelpPages(HELP_PAGES, "approve timesheets", {
      packs: new Set(["line_manager"]),
      industry: null,
    });
    expect(r.hits[0]!.page.slug).toBe("approve-timesheets");
    expect(r.hits[0]!.forYou).toBe(true);
  });

  it("keeps an industry's own pages for that industry", () => {
    const search = (industry: "security" | "cleaning" | null) =>
      searchHelpPages(HELP_PAGES, "set up a security company", { packs: ["owner"], industry });
    const guide = (industry: "security" | "cleaning" | null) =>
      search(industry).hits.find((h) => h.page.slug === "set-up-a-security-company");
    expect(guide("security")?.forYou).toBe(true);
    // Another industry has pages of its own that match, and only those come back: the security
    // guide is left out and the cleaning guide is there.
    expect(search("cleaning").kind).toBe("for_you");
    expect(guide("cleaning")).toBeUndefined();
    expect(search("cleaning").hits.map((h) => h.page.slug)).toContain("set-up-a-cleaning-company");
    // Unknown industry: no page is held back for it.
    expect(guide(null)?.forYou).toBe(true);
  });
});

describe("the scorer", () => {
  const pages = [
    page({ slug: "in-title", title: "Order uniforms", summary: "Nothing.", body: "x" }),
    page({ slug: "in-heading", title: "Stock", summary: "Nothing.", body: "## Order uniforms\nx" }),
    page({ slug: "in-summary", title: "Stock", summary: "How to order uniforms.", body: "x" }),
    page({
      slug: "in-text-only",
      title: "Stock",
      summary: "Nothing.",
      body: "order uniforms here",
    }),
  ];

  it("ranks title over heading over summary, and never matches on the text alone", () => {
    const r = searchHelpPages(pages, "uniforms order", { packs: ["owner"], industry: null });
    expect(r.hits.map((h) => h.page.slug)).toEqual(["in-title", "in-heading", "in-summary"]);
  });

  it("breaks ties by the index's order, then the slug", () => {
    const tied = [
      page({ slug: "b", title: "Rota", group: "Payroll", order: 1 }),
      page({ slug: "c", title: "Rota", group: "First steps", order: 2 }),
      page({ slug: "a", title: "Rota", group: "First steps", order: 2 }),
    ];
    const r = searchHelpPages(tied, "rota", { packs: ["owner"], industry: null });
    expect(r.hits.map((h) => h.page.slug)).toEqual(["a", "c", "b"]);
  });

  it("leaves out a page whose every screen Simple mode hides", () => {
    const set = [
      page({ slug: "money", title: "Revenue overview", screens: ["/app/revenue"] }),
      page({
        slug: "mixed",
        title: "Revenue and billing",
        screens: ["/app/revenue", "/app/invoices"],
      }),
      page({ slug: "none", title: "Revenue basics" }),
    ];
    const search = (mode: "simple" | "full") =>
      searchHelpPages(set, "revenue", { packs: ["owner"], industry: null, mode }).hits.map(
        (h) => h.page.slug,
      );
    expect(search("full").sort()).toEqual(["mixed", "money", "none"]);
    expect(search("simple").sort()).toEqual(["mixed", "none"]);
  });

  it("only searches manager pages", () => {
    const set = [
      page({ slug: "w", title: "Clock in", audience: "worker" }),
      page({ slug: "m", title: "Clock in at a site" }),
    ];
    expect(
      searchHelpPages(set, "clock in", { packs: ["owner"], industry: null }).hits.map(
        (h) => h.page.slug,
      ),
    ).toEqual(["m"]);
  });
});
