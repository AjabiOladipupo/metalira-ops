/**
 * Slice 2.2a: Nigerian names in every PDF the app makes.
 * - Each font file the PDFs embed has every Yoruba, Igbo and Hausa letter with its marks as one glyph, as
 *   wide as the plain letter, with the marks above and below it, however it was typed. @react-pdf puts a
 *   mark that is a glyph of its own after the letter.
 * - The two fonts of the screens (src/app/fonts) do the same for the letters Nigerian languages mark.
 * - Every character the letters accept (private.letter_unprintable, the one list) is in the text font, so
 *   what a person reads on screen is what the PDF prints.
 */
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";

import { createElement } from "react";
import { Document, Page, renderToBuffer, Text } from "@react-pdf/renderer";
import { describe, expect, it } from "vitest";

import { DISPLAY_FONT, pdfWordParts, registerPdfFonts } from "@/server/pdf/fonts";

import { pdfPages } from "./extract";

interface Glyph {
  id: number;
  advanceWidth: number;
  bbox: { minX: number; minY: number; maxX: number; maxY: number };
}
interface FontFile {
  unitsPerEm: number;
  hasGlyphForCodePoint(code: number): boolean;
  layout(text: string): { glyphs: Glyph[] };
}

// fontkit is @react-pdf's own, so it is found from there.
const from = (at: string, name: string) => createRequire(at).resolve(name);
const fontkitAt = from(
  from(from(import.meta.filename, "@react-pdf/renderer"), "@react-pdf/font"),
  "fontkit",
);
const fontkit = createRequire(import.meta.url)(fontkitAt) as {
  openSync(file: string): FontFile;
};

const DIR = path.join(process.cwd(), "src/server/payroll/fonts");
const files = readdirSync(DIR).filter((f) => f.endsWith(".ttf"));
const fonts = files.map((f) => [f, fontkit.openSync(path.join(DIR, f))] as const);

const WEB = path.join(process.cwd(), "src/app/fonts");
const webFonts = ["Inter.woff2", "SpaceGrotesk.woff2"];

const LETTERS = [..."ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"];
const HAUSA = [..."ƁƊƘƳɓɗƙƴ"];
const BELOW = ["", "\u0323", "\u0329"];
const ABOVE = ["", ..."\u0300\u0301\u0302\u0303\u0304\u0307\u0308\u030c"];
const NAMES = "Adébáyọ̀ Ọkẹkẹ́ Ọláolúwa Ṣadé Ẹniọlá Bọ́lá Chídì Ṅkem Ụzọ Ị́fẹ́ M̀bà Ǹgọ́zí ṃ́";

/** Each letter with a mark below, above or both, however typed, that isn't one whole glyph. */
function notWhole(font: FontFile, letters: string[]): string[] {
  const wrong: string[] = [];
  const own = (c: string) => font.hasGlyphForCodePoint(c.codePointAt(0)!);
  for (const letter of letters.filter(own)) {
    const plain = font.layout(letter).glyphs[0]!;
    for (const below of BELOW)
      for (const above of ABOVE) {
        if (!below && !above) continue;
        // Czech ď, ľ and ť are drawn with a comma beside the letter, and are the font's own.
        if (above === "\u030c" && "LTdlt".includes(letter)) continue;
        const ways = new Set([letter + below + above, letter + above + below]);
        for (const w of [...ways]) ways.add(w.normalize("NFC")).add(w.normalize("NFD"));
        if (below) ways.add((letter + below).normalize("NFC") + above);
        if (above) ways.add((letter + above).normalize("NFC") + below);
        for (const way of ways) {
          const { glyphs } = font.layout(way);
          const [g] = glyphs;
          const code = [...way].map((c) => c.codePointAt(0)!.toString(16)).join(" ");
          if (glyphs.length !== 1 || !g || g.id === 0) wrong.push(`${way} (${code}): split`);
          // The dotless i's mark may stand where the dot did.
          else if (above && g.bbox.maxY <= plain.bbox.maxY - (/[ij]/.test(letter) ? 200 : 0))
            wrong.push(`${way} (${code}): nothing above`);
          else if (below && g.bbox.minY >= plain.bbox.minY && !/[Qgjpqyƴ]/.test(letter))
            wrong.push(`${way} (${code}): nothing below`);
          else if (Math.abs(g.advanceWidth - plain.advanceWidth) > font.unitsPerEm * 0.02)
            wrong.push(`${way} (${code}): another width`);
        }
      }
  }
  return wrong;
}

describe("the font files the PDFs embed", () => {
  it("are the five of Inter and Space Grotesk", () => {
    expect(files).toEqual([
      "Inter-Bold.ttf",
      "Inter-Regular.ttf",
      "Inter-SemiBold.ttf",
      "SpaceGrotesk-Bold.ttf",
      "SpaceGrotesk-Medium.ttf",
    ]);
  });

  it.each(fonts)("%s draws each letter with its marks as one glyph, however typed", (_, font) => {
    expect(notWhole(font, [...LETTERS, ...HAUSA])).toEqual([]);
  });

  it.each(fonts)("%s tells í from ì", (_, font) => {
    const [acute, grave] = ["í", "ì"].map((c) => font.layout(c).glyphs[0]!);
    const middle = (g: Glyph) => (g.bbox.minX + g.bbox.maxX) / 2;
    expect(acute!.id).not.toBe(grave!.id);
    expect(middle(acute!)).toBeGreaterThan(middle(grave!));
  });

  it("have the Hausa letters: Inter's own, and Inter's again where the headings font has none", () => {
    for (const [file, font] of fonts) {
      if (!file.startsWith("Inter")) continue;
      for (const c of HAUSA) expect(font.hasGlyphForCodePoint(c.codePointAt(0)!), c).toBe(true);
    }
    expect(DISPLAY_FONT).toEqual(["Space Grotesk", "Inter"]);
  });

  it("have every character a letter may hold", () => {
    const sql = readFileSync(
      path.join(process.cwd(), "supabase/migrations/20270112140000_letters.sql"),
      "utf8",
    );
    const list = /regexp_match\(t\.n, '\[\^([^']+)\]'\)/.exec(sql)?.[1];
    expect(list).toBeDefined();
    const allowed = new RegExp(`^[${list}]$`, "u");
    let count = 0;
    const lacking: string[] = [];
    for (let code = 0x20; code <= 0x1ffff; code += 1) {
      if (code >= 0xd800 && code <= 0xdfff) continue;
      if (!allowed.test(String.fromCodePoint(code))) continue;
      count += 1;
      for (const [file, font] of fonts) {
        if (file.startsWith("Inter") && !font.hasGlyphForCodePoint(code))
          lacking.push(`${file} U+${code.toString(16)}`);
      }
    }
    expect(count).toBeGreaterThan(700);
    expect(lacking).toEqual([]);
    for (const c of NAMES.normalize("NFC") + HAUSA.join("") + "₦’–") expect(c).toMatch(allowed);
    for (const c of "☐😀عم文\u202e\u200b\u00ad") expect(c).not.toMatch(allowed);
  });
});

describe("the fonts of the screens", () => {
  it.each(webFonts)("%s draws the letters Nigerian languages mark as one glyph", (file) => {
    const font = fontkit.openSync(path.join(WEB, file));
    expect(notWhole(font, [..."AEIOUMNSaeioumns", ...HAUSA])).toEqual([]);
    for (const c of NAMES.normalize("NFC") + "₦’–…•−") {
      expect(font.hasGlyphForCodePoint(c.codePointAt(0)!), c).toBe(true);
    }
    for (const g of font.layout(NAMES).glyphs) expect(g.id).not.toBe(0);
  });

  it("stay small: a worker's phone downloads both, and their licences are beside them", () => {
    const kb = (f: string) => readFileSync(path.join(WEB, f)).length / 1024;
    expect(kb("Inter.woff2")).toBeLessThan(56);
    expect(kb("SpaceGrotesk.woff2")).toBeLessThan(34);
    for (const f of ["Inter-OFL.txt", "SpaceGrotesk-OFL.txt"])
      expect(readFileSync(path.join(WEB, f), "utf8")).toContain(
        "SIL Open Font License, Version 1.1",
      );
  });
});

describe("names in a PDF", () => {
  it("print whole in both families and every weight, and copy out as they were typed", async () => {
    registerPdfFonts();
    const line = `${NAMES} ${HAUSA.join("")}`;
    const styles = [
      ...[400, 600, 700].map((fontWeight) => ({ fontFamily: "Inter", fontWeight })),
      ...[500, 700].map((fontWeight) => ({ fontFamily: DISPLAY_FONT, fontWeight })),
    ];
    const pdf = await renderToBuffer(
      createElement(
        Document,
        null,
        styles.map((style, i) =>
          createElement(
            Page,
            { key: i, size: "A4" },
            createElement(Text, { style }, i % 2 ? line.normalize("NFD") : line),
          ),
        ),
      ),
    );
    const flat = (t: string) => t.normalize("NFC").replace(/\s+/g, "");
    const pages = await pdfPages(new Uint8Array(pdf));
    expect(pages).toHaveLength(5);
    for (const p of pages) expect(flat(p)).toBe(flat(line));
  }, 60_000);

  it("a long name breaks between letters, never between a letter and its mark", () => {
    const word = "ọ́".normalize("NFD").repeat(20) + "😀".repeat(20);
    const parts = pdfWordParts(word);
    expect(parts.join("")).toBe(word);
    expect(parts.length).toBeGreaterThan(3);
    for (const p of parts) expect(p).not.toMatch(/^[\p{M}\uDC00-\uDFFF]/u);
  });
});
