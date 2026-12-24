import { expect, test } from "@playwright/test";

/**
 * Names on screen: "Adébáyọ̀ Ọkẹkẹ́" in a heading and a line of text comes from the app's own fonts alone, and is
 * as wide as the name without its marks. Drawn from two fonts, the marks stand beside the letters.
 */
const NAME = "Adébáyọ̀ Ọkẹkẹ́";
const PLAIN = "Adebayo Okeke";

test("a name's accents sit on their letters, in a heading and in text", async ({ page }) => {
  await page.goto("/sign-in");
  const got = await page.evaluate(
    async ([name, plain]) => {
      const out: { tag: string; widths: number[] }[] = [];
      const box = document.createElement("div");
      box.id = "names";
      document.body.prepend(box);
      for (const [tag, cls] of [
        ["h1", "type-h1"],
        ["p", "type-body-lg"],
      ] as const) {
        const line = document.createElement(tag);
        line.className = cls;
        const spans = [name!, name!.normalize("NFD"), plain!].map((text) => {
          const span = document.createElement("span");
          span.textContent = text;
          line.append(span, document.createElement("br"));
          return span;
        });
        box.append(line);
        await document.fonts.ready;
        out.push({ tag, widths: spans.map((s) => s.getBoundingClientRect().width) });
      }
      return out;
    },
    [NAME, PLAIN],
  );
  for (const { tag, widths } of got) {
    const [composed, apart, plain] = widths as [number, number, number];
    expect(plain, tag).toBeGreaterThan(50);
    expect(Math.abs(composed - plain), `${tag}: as typed`).toBeLessThan(1);
    expect(Math.abs(apart - plain), `${tag}: marks typed apart`).toBeLessThan(1);
  }

  const cdp = await page.context().newCDPSession(page);
  await cdp.send("DOM.enable");
  await cdp.send("CSS.enable");
  const { root } = await cdp.send("DOM.getDocument");
  for (const [selector, family] of [
    ["#names h1 span", /Space ?Grotesk/],
    ["#names p span", /Inter/],
  ] as const) {
    const { nodeId } = await cdp.send("DOM.querySelector", { nodeId: root.nodeId, selector });
    const { fonts } = await cdp.send("CSS.getPlatformFontsForNode", { nodeId });
    expect(fonts, selector).toHaveLength(1);
    expect(fonts[0]!.familyName).toMatch(family);
    expect(fonts[0]!.isCustomFont).toBe(true);
  }
});
