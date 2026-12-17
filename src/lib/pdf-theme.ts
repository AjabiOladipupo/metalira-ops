/**
 * Slice PDF.1 (owner, 17 Dec 2026): a customer company's PDF style and three colours, and the
 * colour maths that keeps every pick readable. Pure: the settings screen, the server's PDF
 * renderers and the tests share it, and `private.document_style_problem` repeats the same checks in
 * the database (supabase/migrations/20261217100000_company_document_styles.sql).
 *
 * - Styles: Classic (today's look), Bold header, Modern minimal.
 * - Main: header band, table headers, title rule. Accent: the total and highlights. Soft: row
 *   shading and summary panels.
 * - Text on Main and on Accent is white or near-black, whichever reads better (WCAG contrast).
 * - Refused: a Main or Accent that reaches 4.5:1 with neither; an Accent below 3:1 as text on white
 *   (it prints the large total); a Soft below 4.5:1 for body text (#0A0A0A) on it.
 * - Greyscale printing keeps luminance contrast, which is what these checks measure, so a pick that
 *   passes still reads when printed in grey. Totals are also bold and larger, never colour alone.
 */

export const DOCUMENT_STYLES = ["classic", "bold", "minimal"] as const;
export type DocumentStyleName = (typeof DOCUMENT_STYLES)[number];

export const DOCUMENT_STYLE_LABELS: Record<DocumentStyleName, string> = {
  classic: "Classic",
  bold: "Bold header",
  minimal: "Modern minimal",
};

export const DOCUMENT_STYLE_BLURBS: Record<DocumentStyleName, string> = {
  classic: "Today's look: white page, thin lines, grey panels.",
  bold: "A coloured band across the top, shaded rows and a coloured total.",
  minimal: "A large title, hairlines and a large total under a thin accent line.",
};

export interface DocumentStyle {
  style: DocumentStyleName;
  /** #RRGGBB, upper case. */
  main: string;
  accent: string;
  soft: string;
}

export type DocumentColour = "main" | "accent" | "soft";

export const DOCUMENT_COLOUR_LABELS: Record<DocumentColour, string> = {
  main: "Main",
  accent: "Accent",
  soft: "Soft",
};

export const DOCUMENT_COLOUR_HINTS: Record<DocumentColour, string> = {
  main: "Header band, table headers and the title line.",
  accent: "The total and highlights.",
  soft: "Row shading and summary panels.",
};

/** Every company's PDFs until an owner or super admin picks (owner, 17 Dec 2026). */
export const DEFAULT_DOCUMENT_STYLE: DocumentStyle = {
  style: "classic",
  main: "#0A0A0A",
  accent: "#6D4CFF",
  soft: "#F4F4F5",
};

/** Metalira's own subscription invoice always looks like this (never a company's pick). */
export const METALIRA_DOCUMENT_STYLE: DocumentStyle = DEFAULT_DOCUMENT_STYLE;

export const NEAR_BLACK = "#0A0A0A";
export const WHITE = "#FFFFFF";

/** Contrast every text colour on Main and Accent must reach, and body text on Soft. */
export const TEXT_CONTRAST = 4.5;
/** Contrast the Accent needs as text on white: it prints the large, bold total. */
export const LARGE_TEXT_CONTRAST = 3;

const HEX = /^#[0-9A-Fa-f]{6}$/;

/** Whether a value is a #RRGGBB colour (no shorthand, no alpha, no names). */
export function isHexColour(value: string): boolean {
  return HEX.test(value);
}

/** "#6d4cff" → "#6D4CFF"; throws on anything but #RRGGBB. */
export function normaliseHex(value: string): string {
  if (!isHexColour(value)) throw new RangeError("Use a colour like #6D4CFF.");
  return value.toUpperCase();
}

function channels(hex: string): [number, number, number] {
  const h = normaliseHex(hex);
  return [
    Number.parseInt(h.slice(1, 3), 16),
    Number.parseInt(h.slice(3, 5), 16),
    Number.parseInt(h.slice(5, 7), 16),
  ];
}

function toHex(rgb: readonly [number, number, number]): string {
  return `#${rgb
    .map((c) =>
      Math.max(0, Math.min(255, Math.round(c)))
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`.toUpperCase();
}

/** WCAG 2.x relative luminance. */
export function relativeLuminance(hex: string): number {
  const [r, g, b] = channels(hex).map((c) => {
    const s = c / 255;
    return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  }) as [number, number, number];
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio, 1 to 21. */
export function contrastRatio(a: string, b: string): number {
  const la = relativeLuminance(a);
  const lb = relativeLuminance(b);
  const [hi, lo] = la > lb ? [la, lb] : [lb, la];
  return (hi + 0.05) / (lo + 0.05);
}

/** White or near-black, whichever reads better on `background`, with its ratio. */
export function textOn(background: string): { ink: string; ratio: number } {
  const white = contrastRatio(WHITE, background);
  const black = contrastRatio(NEAR_BLACK, background);
  return white >= black ? { ink: WHITE, ratio: white } : { ink: NEAR_BLACK, ratio: black };
}

/** `a` moved toward `b` by `t` (0 to 1), in sRGB. */
export function mix(a: string, b: string, t: number): string {
  const ca = channels(a);
  const cb = channels(b);
  return toHex([0, 1, 2].map((i) => ca[i]! + (cb[i]! - ca[i]!) * t) as [number, number, number]);
}

/** The nearest shade of `hex` (toward black, else white) that passes `ok`; null if none. */
function nearestShade(hex: string, ok: (c: string) => boolean): string | null {
  for (let step = 1; step <= 100; step += 1) {
    const t = step / 100;
    const darker = mix(hex, "#000000", t);
    if (ok(darker)) return darker;
    const lighter = mix(hex, "#FFFFFF", t);
    if (ok(lighter)) return lighter;
  }
  return null;
}

function nearestDarker(hex: string, ok: (c: string) => boolean): string | null {
  for (let step = 1; step <= 100; step += 1) {
    const c = mix(hex, "#000000", step / 100);
    if (ok(c)) return c;
  }
  return null;
}

function nearestLighter(hex: string, ok: (c: string) => boolean): string | null {
  for (let step = 1; step <= 100; step += 1) {
    const c = mix(hex, "#FFFFFF", step / 100);
    if (ok(c)) return c;
  }
  return null;
}

export interface ColourProblem {
  colour: DocumentColour;
  /** A plain sentence for the screen. */
  message: string;
  /** A shade that passes, to offer as "Use #…". */
  suggestion: string | null;
}

const readsWithText = (c: string) => textOn(c).ratio >= TEXT_CONTRAST;
const accentOk = (c: string) => readsWithText(c) && contrastRatio(c, WHITE) >= LARGE_TEXT_CONTRAST;
const softOk = (c: string) => contrastRatio(NEAR_BLACK, c) >= TEXT_CONTRAST;

/** What's wrong with one colour, or null when it reads. Not #RRGGBB is a problem too. */
export function colourProblem(colour: DocumentColour, value: string): ColourProblem | null {
  if (!isHexColour(value)) {
    return {
      colour,
      message: "Use a colour like #6D4CFF (# and six letters or digits).",
      suggestion: null,
    };
  }
  const hex = normaliseHex(value);
  const name = DOCUMENT_COLOUR_LABELS[colour];
  if (colour === "soft") {
    if (softOk(hex)) return null;
    return {
      colour,
      message: `${name} is too dark for text on it. Pick a lighter shade.`,
      suggestion: nearestLighter(hex, softOk),
    };
  }
  if (!readsWithText(hex)) {
    return {
      colour,
      message: `Neither white nor black text reads well on this ${name.toLowerCase()} colour. Pick a darker or lighter shade.`,
      suggestion: nearestShade(hex, colour === "accent" ? accentOk : readsWithText),
    };
  }
  if (colour === "accent" && contrastRatio(hex, WHITE) < LARGE_TEXT_CONTRAST) {
    return {
      colour,
      message:
        "Accent prints the total on white and is too light to read there. Pick a darker shade.",
      suggestion: nearestDarker(hex, accentOk),
    };
  }
  return null;
}

/** Every problem with a choice; empty when it can be saved. */
export function documentStyleProblems(choice: {
  style: string;
  main: string;
  accent: string;
  soft: string;
}): ColourProblem[] {
  const problems: ColourProblem[] = [];
  for (const colour of ["main", "accent", "soft"] as const) {
    const p = colourProblem(colour, choice[colour]);
    if (p) problems.push(p);
  }
  return problems;
}

export function isDocumentStyleName(value: unknown): value is DocumentStyleName {
  return typeof value === "string" && (DOCUMENT_STYLES as readonly string[]).includes(value);
}

/**
 * A stored or requested choice as the PDFs use it: anything unreadable (an unknown style, a colour
 * that isn't #RRGGBB or fails a check) falls back to the defaults, so a PDF is never unreadable.
 */
export function documentStyleOrDefault(
  choice: Partial<Record<keyof DocumentStyle, unknown>> | null | undefined,
): DocumentStyle {
  if (!choice) return DEFAULT_DOCUMENT_STYLE;
  const { style, main, accent, soft } = choice;
  if (
    !isDocumentStyleName(style) ||
    typeof main !== "string" ||
    typeof accent !== "string" ||
    typeof soft !== "string"
  ) {
    return DEFAULT_DOCUMENT_STYLE;
  }
  if (documentStyleProblems({ style, main, accent, soft }).length > 0) {
    return DEFAULT_DOCUMENT_STYLE;
  }
  return {
    style,
    main: normaliseHex(main),
    accent: normaliseHex(accent),
    soft: normaliseHex(soft),
  };
}

/** The greys every style shares (DESIGN_SYSTEM "Documents (PDF)"). */
export const PDF_GREYS = {
  fg: NEAR_BLACK,
  muted: "#52525B",
  faint: "#71717A",
  line: "#E4E4E7",
} as const;

/**
 * Secondary text for `background` whose main text is `ink`: today's greys first (#A1A1AA and
 * #D4D4D8 on ink, #52525B and #3F3F46 on light colours), else `ink` softened, always at 4.5:1.
 */
function secondaryOn(background: string, ink: string, prefer: readonly string[]): string {
  for (const c of prefer) {
    if (contrastRatio(c, background) >= TEXT_CONTRAST) return c;
  }
  for (const t of [0.3, 0.25, 0.2, 0.15, 0.1, 0.05]) {
    const c = mix(ink, background, t);
    if (contrastRatio(c, background) >= TEXT_CONTRAST) return c;
  }
  return ink;
}

const ON_DARK = { label: ["#A1A1AA"], note: ["#D4D4D8"] } as const;
const ON_LIGHT = { label: ["#52525B", "#3F3F46"], note: ["#3F3F46", "#27272A"] } as const;

/** The first grey that reads at 4.5:1 on `background`, from the usual muted grey to ink. */
function mutedOn(background: string): string {
  for (const c of [PDF_GREYS.muted, "#3F3F46", "#27272A", NEAR_BLACK]) {
    if (contrastRatio(c, background) >= TEXT_CONTRAST) return c;
  }
  return NEAR_BLACK;
}

/** The colours a template draws with, worked out once from a (checked) choice. */
export interface PdfTheme {
  style: DocumentStyleName;
  main: string;
  /** Text on Main; labels and notes on Main. */
  onMain: string;
  onMainMuted: string;
  onMainNote: string;
  /** Main as text on white when it reads at 4.5:1 there, else ink (Classic titles). */
  mainInk: string;
  accent: string;
  onAccent: string;
  onAccentMuted: string;
  onAccentNote: string;
  soft: string;
  /** Grey notes on Soft, darkened as needed to keep 4.5:1. */
  mutedOnSoft: string;
  fg: string;
  muted: string;
  faint: string;
  line: string;
}

export function pdfTheme(choice: DocumentStyle = DEFAULT_DOCUMENT_STYLE): PdfTheme {
  const c = documentStyleOrDefault(choice);
  const onMain = textOn(c.main).ink;
  const onAccent = textOn(c.accent).ink;
  const mainPrefs = onMain === WHITE ? ON_DARK : ON_LIGHT;
  const accentPrefs = onAccent === WHITE ? ON_DARK : ON_LIGHT;
  return {
    style: c.style,
    main: c.main,
    onMain,
    onMainMuted: secondaryOn(c.main, onMain, mainPrefs.label),
    onMainNote: secondaryOn(c.main, onMain, mainPrefs.note),
    mainInk: contrastRatio(c.main, WHITE) >= TEXT_CONTRAST ? c.main : NEAR_BLACK,
    accent: c.accent,
    onAccent,
    onAccentMuted: secondaryOn(c.accent, onAccent, accentPrefs.label),
    onAccentNote: secondaryOn(c.accent, onAccent, accentPrefs.note),
    soft: c.soft,
    mutedOnSoft: mutedOn(c.soft),
    ...PDF_GREYS,
  };
}

/** A short key for caching a theme's stylesheet. */
export function documentStyleKey(choice: DocumentStyle): string {
  return `${choice.style}:${choice.main}:${choice.accent}:${choice.soft}`;
}
