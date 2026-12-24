import localFont from "next/font/local";

/**
 * The two fonts of every screen (docs/design/brand), served by the app itself. They have the Yoruba, Igbo
 * and Hausa letters with their marks as whole letters, and ₦, which Google's files leave to another font.
 * Made by scripts/fonts/web_fonts.py; SIL OFL 1.1 (Inter-OFL.txt, SpaceGrotesk-OFL.txt).
 */
const inter = localFont({
  src: "./Inter.woff2",
  weight: "400 700",
  style: "normal",
  variable: "--font-inter",
});
const spaceGrotesk = localFont({
  src: "./SpaceGrotesk.woff2",
  weight: "500 700",
  style: "normal",
  variable: "--font-space-grotesk",
});

export const fontVariables = `${inter.variable} ${spaceGrotesk.variable}`;
