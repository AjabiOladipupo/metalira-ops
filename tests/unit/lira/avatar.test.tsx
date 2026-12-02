import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";

import { LiraAvatar } from "@/components/lira-avatar";

/** Every value of an attribute (`fill="..."`) or CSS property (`color:...`) in the markup. */
function values(markup: string, name: string): string[] {
  const attr = [...markup.matchAll(new RegExp(`\\s${name}="([^"]*)"`, "g"))].map((m) => m[1]!);
  const css = [...markup.matchAll(new RegExp(`[";]${name}:([^;"]*)`, "g"))].map((m) =>
    m[1]!.trim(),
  );
  return [...attr, ...css];
}

describe("LiraAvatar", () => {
  for (const size of [40, 48, 56]) {
    const markup = renderToStaticMarkup(<LiraAvatar size={size} />);

    it(`renders an inline, decorative SVG at ${size}px`, () => {
      expect(markup).toMatch(/^<svg /);
      expect(markup).toContain('viewBox="0 0 48 48"');
      expect(markup).toContain(`width="${size}"`);
      expect(markup).toContain('aria-hidden="true"');
      expect((markup.match(/<path /g) ?? []).length).toBeGreaterThan(5);
      expect(markup).not.toMatch(/NaN|Infinity/);
    });

    it(`carries no text and loads nothing at ${size}px`, () => {
      expect(markup).not.toMatch(/<text|<image|<use|href=|https?:/);
    });

    it(`uses only ink, paper and one signal accent at ${size}px`, () => {
      expect(markup).not.toMatch(/#[0-9a-f]{3,8}\b/i);
      expect(markup).not.toMatch(/rgba?\(|hsla?\(|oklch\(|gr[ae]y|gradient|opacity/i);
      for (const prop of ["fill", "stroke"]) {
        for (const value of values(markup, prop)) {
          expect(["none", "currentColor", "var(--bg)"], `${prop}="${value}"`).toContain(value);
        }
      }
      for (const value of values(markup, "color")) expect(value).toBe("var(--signal)");
      expect(markup.split("var(--signal)").length - 1).toBe(1);
    });
  }

  it("keeps lines about 2px wide at any size", () => {
    for (const size of [40, 56]) {
      const markup = renderToStaticMarkup(<LiraAvatar size={size} />);
      const width = Number(/stroke-width="([\d.]+)"/.exec(markup)?.[1]);
      expect(width * (size / 48)).toBeCloseTo(2, 5);
    }
  });
});
