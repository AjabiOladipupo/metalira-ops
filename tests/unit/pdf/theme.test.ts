/**
 * Slice PDF.1 (owner, 17 Dec 2026): the colour maths behind a company's PDF style. Text on Main
 * and Accent is white or near-black, whichever reads better; a Main or Accent that neither reaches
 * 4.5:1 with is refused with a shade that would; an Accent below 3:1 on white (the large total) is
 * refused; a Soft that body text (#0A0A0A) can't reach 4.5:1 on is refused. Every theme the
 * checks let through keeps every text colour at 4.5:1 on its background.
 */
import { describe, expect, it } from "vitest";

import {
  DEFAULT_DOCUMENT_STYLE,
  DOCUMENT_STYLES,
  LARGE_TEXT_CONTRAST,
  NEAR_BLACK,
  TEXT_CONTRAST,
  WHITE,
  colourProblem,
  contrastRatio,
  documentStyleOrDefault,
  documentStyleProblems,
  isHexColour,
  mix,
  normaliseHex,
  pdfTheme,
  relativeLuminance,
  textOn,
} from "@/lib/pdf-theme";
import { STYLE_KEYS, pdfStyles } from "@/server/pdf/theme";

describe("colour maths", () => {
  it("accepts only #RRGGBB", () => {
    expect(isHexColour("#6D4CFF")).toBe(true);
    expect(isHexColour("#6d4cff")).toBe(true);
    for (const bad of ["6D4CFF", "#FFF", "#6D4CFF00", "purple", "#GGGGGG", " #6D4CFF", ""]) {
      expect(isHexColour(bad), bad).toBe(false);
    }
    expect(normaliseHex("#6d4cff")).toBe("#6D4CFF");
    expect(() => normaliseHex("#FFF")).toThrow(RangeError);
  });

  it("works out WCAG luminance and contrast", () => {
    expect(relativeLuminance("#FFFFFF")).toBeCloseTo(1, 6);
    expect(relativeLuminance("#000000")).toBe(0);
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 6);
    expect(contrastRatio("#FFFFFF", "#000000")).toBeCloseTo(21, 6);
    // Known pairs (WebAIM): #767676 on white is 4.54:1, #777777 is 4.48:1.
    expect(contrastRatio("#767676", WHITE)).toBeCloseTo(4.54, 2);
    expect(contrastRatio("#777777", WHITE)).toBeCloseTo(4.48, 2);
  });

  it("puts white on dark colours and near-black on light ones", () => {
    expect(textOn("#0A0A0A").ink).toBe(WHITE);
    expect(textOn("#6D4CFF").ink).toBe(WHITE);
    expect(textOn("#F2C14E").ink).toBe(NEAR_BLACK);
    expect(textOn("#F4F4F5").ink).toBe(NEAR_BLACK);
  });

  it("mixes in sRGB", () => {
    expect(mix("#000000", "#FFFFFF", 0.5)).toBe("#808080");
    expect(mix("#6D4CFF", "#6D4CFF", 0.3)).toBe("#6D4CFF");
  });
});

describe("refusals", () => {
  it("lets Metalira's defaults through", () => {
    expect(documentStyleProblems(DEFAULT_DOCUMENT_STYLE)).toEqual([]);
  });

  it("refuses a mid grey Main that neither white nor black reads on, and suggests a shade", () => {
    // #777777: 4.48:1 with white and 4.42:1 with #0A0A0A.
    const p = colourProblem("main", "#777777");
    expect(p?.message).toMatch(/Neither white nor black text reads well/);
    expect(p?.suggestion).toMatch(/^#[0-9A-F]{6}$/);
    expect(textOn(p!.suggestion!).ratio).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });

  it("refuses a light Accent the total can't be read in on white, and suggests a darker one", () => {
    // Yellow reads under black text but is 1.07:1 as text on white.
    const p = colourProblem("accent", "#FFFF00");
    expect(p?.message).toMatch(/too light/);
    const s = p!.suggestion!;
    expect(contrastRatio(s, WHITE)).toBeGreaterThanOrEqual(LARGE_TEXT_CONTRAST);
    expect(textOn(s).ratio).toBeGreaterThanOrEqual(TEXT_CONTRAST);
    expect(relativeLuminance(s)).toBeLessThan(relativeLuminance("#FFFF00"));
  });

  it("refuses a dark Soft and suggests a lighter one", () => {
    const p = colourProblem("soft", "#3F3F46");
    expect(p?.message).toMatch(/too dark/);
    expect(contrastRatio(NEAR_BLACK, p!.suggestion!)).toBeGreaterThanOrEqual(TEXT_CONTRAST);
  });

  it("refuses anything that isn't #RRGGBB", () => {
    expect(colourProblem("main", "black")?.message).toMatch(/#6D4CFF/);
    expect(
      documentStyleProblems({ style: "bold", main: "#FFF", accent: "x", soft: "" }),
    ).toHaveLength(3);
  });

  it("falls back to the defaults for an unreadable or unknown stored choice", () => {
    expect(documentStyleOrDefault(null)).toEqual(DEFAULT_DOCUMENT_STYLE);
    expect(
      documentStyleOrDefault({
        style: "fancy",
        main: "#000000",
        accent: "#6D4CFF",
        soft: "#FFFFFF",
      }),
    ).toEqual(DEFAULT_DOCUMENT_STYLE);
    expect(
      documentStyleOrDefault({
        style: "bold",
        main: "#777777",
        accent: "#6D4CFF",
        soft: "#FFFFFF",
      }),
    ).toEqual(DEFAULT_DOCUMENT_STYLE);
    expect(
      documentStyleOrDefault({
        style: "bold",
        main: "#0f4c5c",
        accent: "#c2410c",
        soft: "#eef6f4",
      }),
    ).toEqual({ style: "bold", main: "#0F4C5C", accent: "#C2410C", soft: "#EEF6F4" });
  });
});

/** A spread of colours across the wheel and lightness, passing and failing. */
function sweep(): string[] {
  const out: string[] = [];
  for (let r = 0; r <= 255; r += 51) {
    for (let g = 0; g <= 255; g += 51) {
      for (let b = 0; b <= 255; b += 51) {
        out.push(
          `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`.toUpperCase(),
        );
      }
    }
  }
  return out;
}

describe("every theme the checks let through reads", () => {
  const colours = sweep();
  const mains = colours.filter((c) => !colourProblem("main", c));
  const accents = colours.filter((c) => !colourProblem("accent", c));
  const softs = colours.filter((c) => !colourProblem("soft", c));

  it("finds both passing and refused colours in the sweep", () => {
    expect(mains.length).toBeGreaterThan(50);
    expect(mains.length).toBeLessThan(colours.length);
    expect(accents.length).toBeLessThan(mains.length);
    expect(softs.length).toBeLessThan(colours.length);
  });

  it("keeps text at 4.5:1 on Main, Accent, Soft and white", () => {
    for (let i = 0; i < mains.length; i += 1) {
      const t = pdfTheme({
        style: "bold",
        main: mains[i]!,
        accent: accents[i % accents.length]!,
        soft: softs[i % softs.length]!,
      });
      expect(t.main).toBe(mains[i]);
      for (const [ink, bg] of [
        [t.onMain, t.main],
        [t.onMainMuted, t.main],
        [t.onMainNote, t.main],
        [t.onAccent, t.accent],
        [t.onAccentMuted, t.accent],
        [t.onAccentNote, t.accent],
        [t.fg, t.soft],
        [t.mutedOnSoft, t.soft],
        [t.mutedOnSoft, WHITE],
        [t.mainInk, WHITE],
      ] as const) {
        expect(contrastRatio(ink, bg), `${ink} on ${bg}`).toBeGreaterThanOrEqual(TEXT_CONTRAST);
      }
      expect(contrastRatio(t.accent, WHITE)).toBeGreaterThanOrEqual(LARGE_TEXT_CONTRAST);
    }
  });

  it("offers a suggestion that passes for every refused Main and Accent", () => {
    for (const c of colours) {
      for (const kind of ["main", "accent", "soft"] as const) {
        const p = colourProblem(kind, c);
        if (!p) continue;
        expect(p.suggestion, `${kind} ${c}`).not.toBeNull();
        expect(colourProblem(kind, p.suggestion!), `${kind} ${c} → ${p.suggestion}`).toBeNull();
      }
    }
  });
});

describe("the default theme is today's look", () => {
  it("draws Classic with the ink and greys the PDFs used before PDF.1", () => {
    const t = pdfTheme(DEFAULT_DOCUMENT_STYLE);
    expect(t).toMatchObject({
      style: "classic",
      main: "#0A0A0A",
      onMain: WHITE,
      onMainMuted: "#A1A1AA",
      onMainNote: "#D4D4D8",
      mainInk: "#0A0A0A",
      soft: "#F4F4F5",
      mutedOnSoft: "#52525B",
      line: "#E4E4E7",
    });
  });

  it("sets every shared part in every style", () => {
    for (const style of DOCUMENT_STYLES) {
      const s = pdfStyles(pdfTheme({ ...DEFAULT_DOCUMENT_STYLE, style }));
      expect(Object.keys(s).sort()).toEqual([...STYLE_KEYS].sort());
    }
  });

  it("keeps micro-label letter-spacing at 0.7 or less so words extract whole", () => {
    for (const style of DOCUMENT_STYLES) {
      const s = pdfStyles(pdfTheme({ ...DEFAULT_DOCUMENT_STYLE, style }));
      for (const key of STYLE_KEYS) {
        const ls = (s[key] as { letterSpacing?: number }).letterSpacing ?? 0;
        expect(ls, `${style}.${key}`).toBeLessThanOrEqual(0.7);
      }
    }
  });
});
