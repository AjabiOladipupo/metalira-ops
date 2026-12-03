/**
 * Slice L2.R (owner decision A, 3 Dec 2026): Lira's answers are read as a small, safe Markdown.
 * These tests prove the safety cases (no raw HTML, no images, no `javascript:` or outside links)
 * and that lists, bold, line breaks and simple tables come out as readable elements. The server's
 * refusals and notices are plain sentences, so they must come out as the same sentence.
 */
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiraMarkdown } from "@/components/lira-markdown";
import { MAX_LINE_CHARS, parseInline, parseLiraMarkdown } from "@/lib/lira-markdown";

const html = (text: string) => renderToStaticMarkup(<LiraMarkdown text={text} />);

describe("safety", () => {
  it("never renders raw HTML: a script tag is shown as text", () => {
    const out = html('Hello <script>alert("x")</script> <b onclick="x()">bold</b>');
    expect(out).not.toMatch(/<script/i);
    expect(out).not.toMatch(/<b[ >]/);
    // The attribute is only ever text, never on an element.
    expect(out).not.toMatch(/<[a-z]+[^>]*\sonclick=/i);
    expect(out).toContain("&lt;script&gt;");
  });

  it("never renders an image, only its alt text", () => {
    const out = html("Look ![a chart](https://evil.example/x.png) and ![](/app/x.png)");
    expect(out).not.toMatch(/<img/i);
    expect(out).not.toMatch(/evil\.example|x\.png/);
    expect(out).toContain("a chart");
  });

  it("never makes a javascript:, data:, outside or protocol-relative link", () => {
    for (const target of [
      "javascript:alert(1)",
      "JavaScript:alert(1)",
      "data:text/html,<script>x</script>",
      "https://evil.example/app/people",
      "//evil.example/app",
      "/app//evil.example",
      "/login",
      "mailto:someone@example.com",
    ]) {
      const out = html(`Open [the screen](${target}) now.`);
      expect(out, target).not.toMatch(/<a /);
      expect(out, target).not.toMatch(/javascript|evil|mailto|data:/i);
      expect(out, target).toContain("the screen");
    }
  });

  it("links only a screen the server sent with the answer, exactly, with no query string", () => {
    const withLinks = (text: string, links: string[]) =>
      renderToStaticMarkup(<LiraMarkdown text={text} links={links} />);
    const out = withLinks("Open [Payroll](/app/payroll) to check.", ["/app/payroll"]);
    expect(out).toContain('<a href="/app/payroll"');
    expect(out).toContain(">Payroll</a>");
    // An app path the server didn't send, a query string or a near miss: plain text.
    for (const [target, links] of [
      ["/app/payroll", []],
      ["/app/settings/team", ["/app/payroll"]],
      ["/app/payroll?run=1", ["/app/payroll?run=1"]],
      ["/app/payroll/", ["/app/payroll"]],
    ] as const) {
      const text = withLinks(`Open [the screen](${target}).`, [...links]);
      expect(text, target).not.toMatch(/<a /);
      expect(text, target).toContain("the screen");
    }
    // With no links given, nothing in the text is ever a link.
    expect(html("Open [Payroll](/app/payroll).")).not.toMatch(/<a /);
  });

  it("escapes HTML inside bold, code, list items and table cells", () => {
    const out = html(
      "**<img src=x onerror=alert(1)>**\n\n- `<iframe>`\n\n| A | B |\n|---|---|\n| <svg onload=x> | ok |",
    );
    expect(out).not.toMatch(/<img|<iframe|<svg/i);
    expect(out).toContain("&lt;img");
  });
});

describe("structure", () => {
  it("reads paragraphs and keeps single line breaks", () => {
    const blocks = parseLiraMarkdown("First line\nsecond line\n\nNext paragraph");
    expect(blocks.map((b) => b.type)).toEqual(["paragraph", "paragraph"]);
    expect(html("First line\nsecond line")).toContain("<br/>");
  });

  it("reads bullet and numbered lists, keeping the first number", () => {
    const blocks = parseLiraMarkdown(
      "Who to check:\n- Ade Bello\n- Bisi Okoro\n\n3. Third\n4. Fourth",
    );
    expect(blocks[0]?.type).toBe("paragraph");
    expect(blocks[1]).toMatchObject({ type: "bullets" });
    expect(blocks[2]).toMatchObject({ type: "numbered", start: 3 });
    const out = html("1. Open Payroll\n2. Recalculate\n\n- one\n- two");
    expect(out).toMatch(/<ol start="1"[^>]*><li>.*Open Payroll.*<\/li><li>.*Recalculate/);
    expect(out).toMatch(/<ul[^>]*><li>.*one.*<\/li><li>.*two/);
  });

  it("joins a wrapped line to its list item", () => {
    const [list] = parseLiraMarkdown("- Ade Bello, ₦60,000.00\n  a month\n- Bisi");
    expect(list).toMatchObject({ type: "bullets" });
    expect(list?.type === "bullets" && list.items.length).toBe(2);
  });

  it("reads bold and code inline", () => {
    expect(parseInline("**3 workers** are below `₦70,000.00`")).toEqual([
      { type: "strong", text: "3 workers" },
      { type: "text", text: " are below " },
      { type: "code", text: "₦70,000.00" },
    ]);
  });

  it("reads a simple table and keeps it inside a sideways scroller", () => {
    const out = html(
      "| Name | Monthly pay |\n|---|---:|\n| Ade Bello | ₦60,000.00 |\n| Bisi | ₦65,000.00 |",
    );
    expect(out).toContain('class="max-w-full overflow-x-auto');
    expect(out).toMatch(/<th scope="col"[^>]*><span>Name<\/span><\/th>/);
    expect((out.match(/<tr /g) ?? []).length).toBe(2);
    expect(out).toContain("₦65,000.00");
  });

  it("shows a heading as a bold line, not a page heading", () => {
    const out = html("## Payroll checks\nAll clear.");
    expect(out).not.toMatch(/<h[1-6]/);
    expect(out).toContain('<p class="m-0 font-semibold"><span>Payroll checks</span></p>');
  });

  it("shows the server's refusals and notices as the same sentence", () => {
    for (const notice of [
      "The Line manager role can't see this. Owner, HR and Finance can.",
      "Lira couldn't answer just now. Try again in a minute.",
      "That lookup needs different input: Choose a week.",
      "I can't make changes yet. Open the screen for it and make the change there.",
    ]) {
      const blocks = parseLiraMarkdown(notice);
      expect(blocks).toEqual([{ type: "paragraph", lines: [[{ type: "text", text: notice }]] }]);
    }
  });

  it("keeps asterisks that are not bold, and money with stars, as text", () => {
    expect(parseInline("5 * 3 and ₦1,000*")).toEqual([{ type: "text", text: "5 * 3 and ₦1,000*" }]);
  });
});

describe("linear time (security review M1)", () => {
  const fast = (text: string) => {
    const started = performance.now();
    parseLiraMarkdown(text);
    renderToStaticMarkup(<LiraMarkdown text={text} />);
    return performance.now() - started;
  };

  it("parses long runs of spaces, hashes, pipes, dashes and stars quickly", () => {
    const spaces = " ".repeat(6000);
    for (const text of [
      `# a${spaces}#x`,
      `#${spaces}`,
      `# ${"#".repeat(6000)} x`,
      `|${spaces}|${spaces}x`,
      `| a | b |\n|${" -".repeat(3000)}|${spaces}x`,
      `| a |\n|${"---|".repeat(1500)}${spaces}`,
      `-${spaces}x`,
      `1.${spaces}x`,
      `**${"a".repeat(6000)}`,
      `[${"a".repeat(6000)}`,
      `![${"a".repeat(150)}](${"(".repeat(6000)}`,
      `${"# a   \n".repeat(1500)}`,
      `${"*".repeat(12000)}`,
      `${"_".repeat(12000)}`,
      `${"\` ".repeat(6000)}`,
    ]) {
      expect(fast(text), JSON.stringify(text.slice(0, 20))).toBeLessThan(250);
    }
  });

  it("cuts each line before any pattern runs", () => {
    const [block] = parseLiraMarkdown("a".repeat(MAX_LINE_CHARS + 200));
    expect(block?.type === "paragraph" && block.lines[0]?.[0]).toEqual({
      type: "text",
      text: "a".repeat(MAX_LINE_CHARS),
    });
  });

  it("still strips a heading's closing hashes and spaces", () => {
    expect(parseLiraMarkdown("## Payroll checks ##   ")).toEqual([
      { type: "heading", content: [{ type: "text", text: "Payroll checks" }] },
    ]);
    expect(parseLiraMarkdown("# C#")).toEqual([
      { type: "heading", content: [{ type: "text", text: "C#" }] },
    ]);
  });
});
