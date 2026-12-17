import "server-only";

import path from "node:path";

import { Font } from "@react-pdf/renderer";

/**
 * Inter for every PDF the app makes (payslips, slice 5.5; invoices, slice 6.3; receipts and
 * credit notes from 6.6 and 6.7): embedded so ₦ renders. The files live in
 * src/server/payroll/fonts (SIL Open Font License, LICENSE.txt there) and Next traces them only
 * for the routes that render PDFs (next.config.ts outputFileTracingIncludes). A new route that
 * renders a PDF must be added there. Slice PDF.1 adds Space Grotesk beside them for headings.
 */
const FONT_DIR = path.join(process.cwd(), "src", "server", "payroll", "fonts");

/** Longest word kept whole; a longer one (a long name with no spaces) breaks into pieces. */
const WHOLE_WORD = 28;
const PIECE = 14;

/** Words are never split, except one too long for a column, which breaks into pieces. */
export function pdfWordParts(word: string): string[] {
  if (word.length <= WHOLE_WORD) return [word];
  const parts: string[] = [];
  for (let i = 0; i < word.length; i += PIECE) parts.push(word.slice(i, i + PIECE));
  return parts;
}

/** The headings' family (slice PDF.1). */
export const DISPLAY_FONT = "Space Grotesk";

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
    family: DISPLAY_FONT,
    fonts: [
      { src: path.join(FONT_DIR, "SpaceGrotesk-Medium.ttf"), fontWeight: 500 },
      { src: path.join(FONT_DIR, "SpaceGrotesk-Bold.ttf"), fontWeight: 700 },
    ],
  });
  Font.registerHyphenationCallback(pdfWordParts);
  ready = true;
}
