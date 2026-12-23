import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";

import { describe, expect, it } from "vitest";

import { LIRA, LIRA_FOR_ROLE } from "@/components/marketing/lira";
import { LIRA_DEMOS } from "@/components/marketing/lira-demo";
import { SECTION_LINKS } from "@/components/marketing/primitives";
import { ROLES } from "@/components/marketing/roles";
import { FOOTER_COLUMNS, LEGAL_LINKS } from "@/components/marketing/site-footer";
import { MARKETING_PATHS, siteUrl, SITE_URL_FALLBACK } from "@/lib/site";

const ROOT = process.cwd();

/** Every source file behind the public pages: routes, shared pieces, SEO files. */
function marketingFiles(): string[] {
  const walk = (dir: string): string[] =>
    readdirSync(dir).flatMap((name) => {
      const path = join(dir, name);
      return statSync(path).isDirectory() ? walk(path) : /\.(tsx?|mdx?)$/.test(name) ? [path] : [];
    });
  return [
    ...walk(join(ROOT, "src", "app", "(marketing)")),
    ...walk(join(ROOT, "src", "components", "marketing")),
    join(ROOT, "src", "app", "opengraph-image.tsx"),
    join(ROOT, "src", "app", "sitemap.ts"),
    join(ROOT, "src", "app", "robots.ts"),
    join(ROOT, "src", "lib", "site.ts"),
  ];
}

/**
 * Copy in a source file that breaks the voice: an exclamation mark ending a word or standing
 * alone, or an emoji. Reads double-, single- and back-quoted strings (with any `${…}` taken out)
 * and JSX text, so `!` in code (`!ok`, `!==`) is not flagged.
 */
function copyProblems(text: string): string[] {
  const STRING = /"((?:[^"\\\n]|\\.)*)"|'((?:[^'\\\n]|\\.)*)'|`((?:[^`\\]|\\.)*)`|>([^<>{}\n]+)</g;
  return [...text.matchAll(STRING)]
    .map((m) => (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").replace(/\$\{[^}]*\}/g, ""))
    .filter(
      (s) =>
        /[\p{L}\p{N}][\p{Pe}\p{Pf}"']?!(?!=)|(?:^|\s)!(?:\s|$)|,\s*!/u.test(s) ||
        /\p{Extended_Pictographic}/u.test(s),
    );
}

const FILES = marketingFiles().map((path) => ({
  name: relative(ROOT, path).replaceAll("\\", "/"),
  text: readFileSync(path, "utf8"),
}));

describe("marketing copy", () => {
  it("the footer has three link columns: who it's for, product and legal (slice LP.1)", () => {
    expect(FOOTER_COLUMNS.map((c) => c.title)).toEqual(["Who it's for", "Product", "Legal"]);
    expect(FOOTER_COLUMNS[0].links.map((l) => l.href)).toEqual(ROLES.map((r) => r.href));
    expect(FOOTER_COLUMNS[1].links.map((l) => l.href)).toEqual(["/#lira", "/sign-in", "/sign-up"]);
    expect(FOOTER_COLUMNS[2].links).toEqual(LEGAL_LINKS);
    const footer = FILES.find((f) => f.name === "src/components/marketing/site-footer.tsx")!.text;
    expect(footer).toContain("Metalira Ops is a product of Meta Lira Technology LTD, Lagos.");
    expect(footer).toContain("<ThemeToggle />");
  });

  it("the footer links exactly the two legal pages", () => {
    const footer = FILES.find((f) => f.name === "src/components/marketing/site-footer.tsx");
    expect(footer?.text).toContain('href: "/legal/worker-privacy"');
    expect(footer?.text).toContain('href: "/legal/dpa"');
    for (const href of ["/legal/worker-privacy", "/legal/dpa"]) {
      expect(
        existsSync(join(ROOT, "src", "app", ...href.split("/").filter(Boolean), "page.tsx")),
      ).toBe(true);
    }
  });

  it("scans the landing page, the role pages and the shared pieces", () => {
    const names = FILES.map((f) => f.name);
    expect(names).toContain("src/app/(marketing)/page.tsx");
    for (const role of ROLES) expect(names).toContain(`src/app/(marketing)${role.href}/page.tsx`);
    expect(names).toContain("src/components/marketing/site-footer.tsx");
  });

  describe.each(FILES)("$name", ({ text }) => {
    it("never names a payment provider", () => {
      expect(text).not.toMatch(/paystack|flutterwave|monnify/i);
    });

    it("shows no prices", () => {
      expect(text).not.toMatch(/₦\s?\d/);
      expect(text).not.toMatch(/\bNGN\s?\d/);
    });

    it("links no Terms page and no privacy page other than the legal pages", () => {
      // Owner, 12 Dec 2026: the footer links the worker privacy notice and the DPA (/legal/*).
      expect(text).not.toMatch(/href=["'{`][^"'}`]*\/(privacy|terms)\b/i);
      expect(text).not.toMatch(/\bTerms\b/);
    });

    it("has no exclamation marks or emoji in copy", () => {
      expect(copyProblems(text)).toEqual([]);
    });
  });

  it("the copy scan reads every kind of string literal and JSX text", () => {
    expect(copyProblems('const a = "Done!";')).toEqual(["Done!"]);
    expect(copyProblems("const a = 'Saved!';")).toEqual(["Saved!"]);
    expect(copyProblems("const a = `Welcome, ${name}!`;")).toEqual(["Welcome, !"]);
    expect(copyProblems("const a = `All set\nfor today!`;")).toEqual(["All set\nfor today!"]);
    expect(copyProblems("<p>Great!</p>")).toEqual(["Great!"]);
    expect(copyProblems('const b = "Paid \u{1F389}";')).toEqual(["Paid \u{1F389}"]);
    // `!` in code is fine.
    expect(copyProblems('if (!ok && a !== "x") return <p>{!done ? "Saved" : "Not"}</p>;')).toEqual(
      [],
    );
  });

  it("gives every role three problem-to-outcome blocks and a task list", () => {
    expect(ROLES.map((r) => r.slug)).toEqual([
      "owners",
      "hr",
      "finance",
      "operations",
      "workers",
      "freelancers",
    ]);
    // Each page ends on its own line, and its accent is words of its own headline (slice LP.5).
    expect(new Set(ROLES.map((r) => r.cta)).size).toBe(ROLES.length);
    for (const role of ROLES) expect(role.headline).toContain(role.accent);
    for (const role of ROLES) {
      expect(role.blocks).toHaveLength(3);
      expect(role.tasks.length).toBeGreaterThanOrEqual(3);
      expect(MARKETING_PATHS).toContain(role.href);
    }
  });
});

describe("site URL", () => {
  it("uses NEXT_PUBLIC_APP_URL without a trailing slash", () => {
    expect(siteUrl({ NEXT_PUBLIC_APP_URL: "https://preview.example.com/" })).toBe(
      "https://preview.example.com",
    );
  });

  it("falls back to the production domain", () => {
    expect(siteUrl({})).toBe(SITE_URL_FALLBACK);
    expect(siteUrl({ NEXT_PUBLIC_APP_URL: "not a url" })).toBe("https://ops.metaliratech.com");
  });
});

describe("landing sections", () => {
  it("says it is open to freelancers and sole proprietors, linking /for/freelancers (slice 3.0)", () => {
    const landing = FILES.find((f) => f.name === "src/app/(marketing)/page.tsx")!.text;
    expect(landing).toContain('id="freelancers"');
    expect(landing).toContain("freelancers and sole proprietors");
    expect(landing).toContain('href="/for/freelancers"');
    expect(MARKETING_PATHS).toContain("/for/freelancers");
  });

  it("speaks to any organisation, leading with people and pay (slice LP.3, owner 21 Dec 2026)", () => {
    const landing = FILES.find((f) => f.name === "src/app/(marketing)/page.tsx")!.text;
    for (const kind of [
      "Charities and NGOs",
      "Shops and retail",
      "Factories",
      "Offices",
      "Security",
    ]) {
      expect(landing).toContain(kind);
    }
    expect(landing).toContain("Workforce and business operations for any organisation");
    const layout = readFileSync(join(ROOT, "src", "app", "layout.tsx"), "utf8");
    for (const { name, text } of [...FILES, { name: "src/app/layout.tsx", text: layout }]) {
      expect(text, name).not.toMatch(/shift-based teams|service companies/i);
    }
  });

  it("names no school, clinic or hospital in any copy (owner, 21 Dec 2026)", () => {
    for (const { name, text } of FILES) {
      // Comments may state the rule; copy may not name them.
      const copy = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
      expect(copy, name).not.toMatch(/school|clinic|hospital/i);
    }
  });

  it("claims nothing that isn't live yet (docs/PHASE_12.md, 12.0 to 12.9)", () => {
    for (const { name, text } of FILES) {
      expect(text, name).not.toMatch(
        /volunteer|corps member|unpaid (?:people|staff)|switch (?:off )?billing/i,
      );
    }
  });

  it("names the pilot section Pilot, at #pilot, and shows no Pricing link", () => {
    expect(SECTION_LINKS).toContainEqual({ href: "/#pilot", label: "Pilot" });
    expect(SECTION_LINKS.map((l) => l.label)).not.toContain("Pricing");
    const landing = FILES.find((f) => f.name === "src/app/(marketing)/page.tsx")!.text;
    expect(landing).toContain('id="pilot"');
    expect(landing).not.toContain('id="pricing"');
  });
});

describe("Lira (live, owner 16 Dec 2026, slice LP.1)", () => {
  const strings = (value: unknown): string[] =>
    typeof value === "string"
      ? [value]
      : Array.isArray(value)
        ? value.flatMap(strings)
        : value && typeof value === "object"
          ? Object.values(value).flatMap(strings)
          : [];
  const COPY = [...strings(LIRA), ...strings(LIRA_FOR_ROLE)];
  const MONTHS =
    "jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?";

  it("has copy to check", () => {
    expect(COPY.length).toBeGreaterThan(10);
    expect(LIRA.capabilities).toHaveLength(4);
    expect(LIRA.safety).toHaveLength(4);
  });

  it("is presented as live: no Coming soon anywhere on the marketing pages", () => {
    expect(LIRA.status).toBe("Available now");
    for (const file of FILES) {
      expect(file.text, file.name).not.toMatch(/coming soon|ComingSoonChip/i);
    }
    const landing = FILES.find((f) => f.name === "src/app/(marketing)/page.tsx")!.text;
    expect(landing).toContain('id="lira"');
    // Slice LP.4: one component, with or without motion; the still cards went with the animation.
    expect(landing).toContain("<LiraShowcase");
    expect(landing).toContain("{LIRA.status}");
    const rolePage = FILES.find((f) => f.name === "src/components/marketing/role-page.tsx")!.text;
    expect(rolePage).toContain("{LIRA.status}");
    expect(SECTION_LINKS).toContainEqual({ href: "/#lira", label: "Lira" });
  });

  it("plays the four abilities the owner asked for, with the safety list kept", () => {
    expect(LIRA_DEMOS.map((d) => d.title)).toEqual([
      "Today's attendance",
      "Payroll check",
      "Invoice draft",
      "Rota gaps",
    ]);
    for (const demo of LIRA_DEMOS) {
      expect(demo.rows.length).toBeGreaterThan(0);
      expect(demo.card.rows.length).toBeGreaterThan(0);
      for (const text of [demo.answer, demo.card.title, demo.card.done]) {
        expect(text).not.toMatch(/\bsms\b|whatsapp|paystack|flutterwave|monnify/i);
      }
    }
    // The invoice adds up: subtotal plus 7.5% VAT is the total.
    const invoice = LIRA_DEMOS[2]!.card.rows.map((r) => Number(r.value.replace(/[^\d]/g, "")));
    expect(invoice[0]! + invoice[1]!).toBe(invoice[2]);
    expect(invoice[1]).toBe(Math.round(invoice[0]! * 0.075));
  });

  it("is on every manager role page and not on the workers page", () => {
    expect(Object.keys(LIRA_FOR_ROLE).sort()).toEqual([
      "finance",
      "freelancers",
      "hr",
      "operations",
      "owners",
    ]);
    expect(ROLES.map((r) => r.slug).filter((s) => !(s in LIRA_FOR_ROLE))).toEqual(["workers"]);
  });

  describe.each(COPY)("%s", (text) => {
    it("shows no price", () => {
      expect(text).not.toMatch(/₦|\bNGN\b|naira|\bprice|\bpric(e|ing)|\bfree\b|\bcost\b/i);
    });

    it("gives no launch date", () => {
      expect(text).not.toMatch(/\b20\d\d\b|\bQ[1-4]\b/);
      expect(text).not.toMatch(
        new RegExp(String.raw`\b\d{1,2}(st|nd|rd|th)?\s+(${MONTHS})\b`, "i"),
      );
      expect(text).not.toMatch(
        /\b(launch|launches|launching|release|beta|soon after|next month|next year)\b/i,
      );
    });

    it("names no AI vendor or model, and does not oversell", () => {
      expect(text).not.toMatch(
        /openai|chatgpt|\bgpt|anthropic|claude|gemini|google|llama|\bmeta ai|mistral|copilot|deepseek|grok|\bllm\b|model/i,
      );
      expect(text).not.toMatch(/\bAI\b|artificial intelligence|magic|revolution/i);
    });

    it("promises email and in-app only: no SMS or WhatsApp", () => {
      expect(text).not.toMatch(/\bsms\b|whatsapp|text message/i);
    });
  });

  it("states the four safety promises", () => {
    const safety = LIRA.safety.join(" ");
    expect(safety).toMatch(/only does what your role allows/);
    expect(safety).toMatch(/waits for you to confirm/);
    expect(safety).toMatch(/never approves its own work/);
    expect(safety).toMatch(/never moves money/);
  });
});
