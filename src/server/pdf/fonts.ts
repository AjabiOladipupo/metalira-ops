import "server-only";

import path from "node:path";

import { Font } from "@react-pdf/renderer";

/**
 * Inter for every PDF the app makes (payslips, slice 5.5; invoices, slice 6.3; receipts and
 * credit notes from 6.6 and 6.7): embedded so ₦ renders. The files live in
 * src/server/payroll/fonts (SIL Open Font License, LICENSE.txt there) and Next traces them only
 * for the routes that render PDFs (next.config.ts outputFileTracingIncludes). A new route that
 * renders a PDF must be added there. Slice PDF.1 adds Space Grotesk beside them for headings.
 *
 * The files are changed copies (24 Dec 2026): @react-pdf puts a combining mark after its letter, so each
 * Yoruba, Igbo and Hausa letter with a dot below and a tone is one ready-made glyph, however it was typed.
 * A new or newer font file goes through scripts/fonts/compose_accents.py first;
 * tests/unit/pdf/font-letters.test.ts fails otherwise.
 */
const FONT_DIR = path.join(process.cwd(), "src", "server", "payroll", "fonts");

/** Longest word kept whole; a longer one (a long name with no spaces) breaks into pieces. */
const WHOLE_WORD = 28;
const PIECE = 14;

/** Words are never split, except one too long for a column, which breaks into pieces. */
export function pdfWordParts(word: string): string[] {
  if (word.length <= WHOLE_WORD) return [word];
  const parts: string[] = [];
  for (let i = 0; i < word.length;) {
    let end = Math.min(i + PIECE, word.length);
    // A mark stays with its letter, and the second half of a character with the first.
    while (end < word.length && /^[\p{M}\uDC00-\uDFFF]/u.test(word.slice(end))) end += 1;
    parts.push(word.slice(i, end));
    i = end;
  }
  return parts;
}

const HEADINGS = "Space Grotesk";

/** The headings' family (slice PDF.1). Inter for a letter it lacks: the Hausa ɓ, ɗ, ƙ and ƴ. */
export const DISPLAY_FONT = [HEADINGS, "Inter"];

let ready = false;

export function registerPdfFonts(): void {
  if (ready) return;
  Font.register({
    family: "Inter",
    fonts: [
      { src: path.join(FONT_DIR, "Inter-Regular.ttf"), fontWeight: 400 },
      { src: path.join(FONT_DIR, "Inter-SemiBold.ttf"), fontWeight: 600 },
      { src: path.join(FONT_DIR, "Inter-Bold.ttf"), fontWeight: 700 },
    ],
  });
  // Slice PDF.1: Space Grotesk (SIL OFL, SpaceGrotesk-LICENSE.txt) for the company name, title
  // and large total in the Bold header and Modern minimal styles. It has the ₦ sign.
  Font.register({
    family: HEADINGS,
    fonts: [
      { src: path.join(FONT_DIR, "SpaceGrotesk-Medium.ttf"), fontWeight: 500 },
      { src: path.join(FONT_DIR, "SpaceGrotesk-Bold.ttf"), fontWeight: 700 },
    ],
  });
  Font.registerHyphenationCallback(pdfWordParts);
  ready = true;
}
