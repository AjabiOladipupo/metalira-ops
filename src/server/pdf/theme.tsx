import "server-only";

import { Image, StyleSheet, Text, View } from "@react-pdf/renderer";
import type { Styles } from "@react-pdf/renderer";
import type { ReactNode } from "react";

import {
  DEFAULT_DOCUMENT_STYLE,
  documentStyleKey,
  documentStyleOrDefault,
  pdfTheme,
  type DocumentStyle,
  type PdfTheme,
} from "@/lib/pdf-theme";

import { DISPLAY_FONT } from "./fonts";

/**
 * Slice PDF.1 (owner, 17 Dec 2026): the shared look of every company PDF (invoices, deposit and
 * final invoices, credit notes, receipts, the client service report, payslips). Each template keeps
 * its own words, columns and order; this layer only draws them in the company's style (Classic,
 * Bold header, Modern minimal) and three colours (src/lib/pdf-theme.ts):
 *
 * - `DocPage` children start with `DocHeader` and end with `DocFooter`;
 * - `pdfStyles(theme)` gives the shared parts: party blocks, the line table (`thead`, `row(i)`),
 *   totals and the strong total, the soft panel, notes, labels.
 *
 * Classic with the default colours draws as the PDFs did before PDF.1 (Inter, ink and greys), plus
 * the footer, which now prints: it is anchored from the top, because react-pdf dropped a footer
 * placed with `bottom` inside the page's bottom padding (with its "Page x of y").
 *
 * Nothing here adds a word: tests/unit/pdf/styles.test.tsx compares every template's text in every
 * style with the text it printed before. Letter-spacing stays at 0.7 or less so words extract whole.
 */

type Style = Styles[string];

/** A4 height in points. */
export const A4_HEIGHT = 841.89;
/** The footer's top edge: 36 points above the page's bottom edge. */
export const FOOTER_TOP = A4_HEIGHT - 36;

export const PAGE_PADDING = { top: 36, bottom: 56, x: 40 } as const;

/** Every part a template can draw with (each style sets them all). */
export const STYLE_KEYS = [
  "page",
  "muted",
  "small",
  "strong",
  "label",
  "parties",
  "party",
  "table",
  "thead",
  "tr",
  "trAlt",
  "totals",
  "totalRow",
  "totalLabel",
  "totalValue",
  "totalStrong",
  "panel",
  "note",
  "sectionLabel",
  "heading",
  "totalAmount",
  "hero",
  "heroLabel",
  "heroValue",
  "heroNote",
  "header",
  "band",
  "accentStrip",
  "topStrip",
  "brand",
  "brandText",
  "logoTile",
  "company",
  "headSmall",
  "titleBlock",
  "title",
  "titleLines",
  "headPlain",
  "headMuted",
  "headRule",
  "footer",
] as const;

/** The shared parts every template draws with. */
export type PdfStyles = Record<(typeof STYLE_KEYS)[number], Style>;

function sheet(t: PdfTheme): PdfStyles {
  const display = t.style === "classic" ? "Inter" : DISPLAY_FONT;
  const base: PdfStyles = {
    page: {
      fontFamily: "Inter",
      fontSize: 10,
      color: t.fg,
      paddingTop: PAGE_PADDING.top,
      paddingBottom: PAGE_PADDING.bottom,
      paddingHorizontal: PAGE_PADDING.x,
      lineHeight: 1.4,
    },
    muted: { color: t.mutedOnSoft },
    small: { fontSize: 8.5, color: t.mutedOnSoft },
    strong: { fontWeight: 600 },
    label: {
      fontSize: 8,
      fontWeight: 600,
      letterSpacing: 0.6,
      textTransform: "uppercase",
      color: t.mutedOnSoft,
      marginBottom: 3,
    },
    parties: { flexDirection: "row", gap: 24, marginTop: 20 },
    party: { flex: 1 },
    table: { marginTop: 20 },
    thead: {
      flexDirection: "row",
      borderBottomWidth: 1,
      borderBottomColor: t.line,
      paddingBottom: 5,
      color: t.mutedOnSoft,
      fontSize: 8.5,
    },
    tr: {
      flexDirection: "row",
      borderBottomWidth: 1,
      borderBottomColor: t.soft,
      paddingVertical: 6,
    },
    trAlt: {},
    totals: { marginTop: 14, marginLeft: "auto", width: 280 },
    totalRow: {
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 12,
      paddingVertical: 3,
    },
    totalLabel: { flexGrow: 1, flexShrink: 1, flexBasis: 0 },
    totalValue: { flexShrink: 0, flexGrow: 0, textAlign: "right" },
    totalStrong: {
      borderTopWidth: 1,
      borderTopColor: t.line,
      marginTop: 3,
      paddingTop: 6,
      fontWeight: 700,
      fontSize: 11,
      lineHeight: 1.3,
      color: t.mainInk,
    },
    panel: { padding: 14, borderRadius: 8, backgroundColor: t.soft },
    note: { marginTop: 8, fontSize: 9, color: t.mutedOnSoft },
    /** A section's title (payslip columns, report tables). */
    sectionLabel: {
      fontSize: 8,
      fontWeight: 600,
      letterSpacing: 0.6,
      textTransform: "uppercase",
      color: t.mutedOnSoft,
      marginBottom: 4,
    },
    heading: { fontSize: 12, lineHeight: 1.3, fontWeight: 600, color: t.mainInk },
    /** A large amount printed on a Soft panel (receipt amount): ink, the style's display font. */
    totalAmount: { fontFamily: t.style === "classic" ? "Inter" : DISPLAY_FONT },
    /** The one figure a document is about (payslip net pay, receipt amount). */
    hero: { padding: 14, borderRadius: 8, backgroundColor: t.main, color: t.onMain },
    heroLabel: { fontSize: 8, fontWeight: 600, letterSpacing: 0.6, color: t.onMainMuted },
    heroValue: { fontSize: 24, lineHeight: 1.2, fontWeight: 700, marginTop: 2 },
    heroNote: { fontSize: 9, color: t.onMainNote, marginTop: 2 },
    // The header.
    header: { flexDirection: "row", justifyContent: "space-between", gap: 16 },
    band: {},
    accentStrip: {},
    topStrip: {},
    brand: { flexDirection: "row", gap: 10, alignItems: "center", flexShrink: 1, flexGrow: 1 },
    brandText: { flexShrink: 1 },
    logoTile: {},
    company: {
      fontSize: 13,
      lineHeight: 1.3,
      fontWeight: 600,
      fontFamily: display,
      color: t.mainInk,
    },
    headSmall: { fontSize: 8.5, color: t.mutedOnSoft },
    titleBlock: { alignItems: "flex-end", flexShrink: 0 },
    title: {
      fontSize: 24,
      lineHeight: 1.2,
      fontWeight: 700,
      fontFamily: display,
      color: t.mainInk,
    },
    titleLines: {},
    headPlain: {},
    headMuted: { color: t.mutedOnSoft },
    headRule: {},
    footer: {
      position: "absolute",
      top: FOOTER_TOP,
      left: PAGE_PADDING.x,
      right: PAGE_PADDING.x,
      fontSize: 8,
      lineHeight: 1.4,
      color: t.mutedOnSoft,
      flexDirection: "row",
      justifyContent: "space-between",
      gap: 12,
    },
  };

  if (t.style === "bold") {
    return {
      ...base,
      party: { flex: 1, borderLeftWidth: 2, borderLeftColor: t.main, paddingLeft: 10 },
      thead: {
        flexDirection: "row",
        backgroundColor: t.main,
        color: t.onMain,
        fontSize: 8.5,
        fontWeight: 600,
        paddingVertical: 6,
        paddingHorizontal: 8,
        borderRadius: 3,
      },
      tr: { flexDirection: "row", paddingVertical: 6, paddingHorizontal: 8 },
      trAlt: { backgroundColor: t.soft },
      totalStrong: {
        marginTop: 6,
        paddingVertical: 7,
        paddingHorizontal: 8,
        borderRadius: 3,
        backgroundColor: t.accent,
        color: t.onAccent,
        fontWeight: 700,
        fontSize: 12,
        lineHeight: 1.3,
      },
      panel: {
        padding: 14,
        borderRadius: 4,
        backgroundColor: t.soft,
        borderLeftWidth: 3,
        borderLeftColor: t.accent,
      },
      sectionLabel: {
        fontSize: 8,
        fontWeight: 600,
        letterSpacing: 0.6,
        textTransform: "uppercase",
        color: t.onMain,
        backgroundColor: t.main,
        paddingVertical: 4,
        paddingHorizontal: 6,
        borderRadius: 3,
        marginBottom: 4,
      },
      heading: { ...base.heading, fontFamily: DISPLAY_FONT, fontWeight: 700, color: t.fg },
      hero: { padding: 14, borderRadius: 4, backgroundColor: t.accent, color: t.onAccent },
      heroLabel: { ...base.heroLabel, color: t.onAccentMuted },
      heroValue: { ...base.heroValue, fontFamily: DISPLAY_FONT },
      heroNote: { ...base.heroNote, color: t.onAccentNote },
      band: {
        marginTop: -PAGE_PADDING.top,
        marginHorizontal: -PAGE_PADDING.x,
        paddingHorizontal: PAGE_PADDING.x,
        paddingTop: 24,
        paddingBottom: 18,
        backgroundColor: t.main,
        color: t.onMain,
      },
      accentStrip: { marginHorizontal: -PAGE_PADDING.x, height: 4, backgroundColor: t.accent },
      logoTile: { backgroundColor: "#FFFFFF", borderRadius: 6, padding: 4 },
      company: { ...base.company, fontSize: 15, fontWeight: 700, color: t.onMain },
      headSmall: { fontSize: 8.5, color: t.onMainMuted },
      title: { ...base.title, fontSize: 28, lineHeight: 1.15, color: t.onMain },
      headPlain: { fontWeight: 600 },
      headMuted: { color: t.onMainMuted },
    };
  }

  if (t.style === "minimal") {
    return {
      ...base,
      label: { ...base.label, fontSize: 7, letterSpacing: 0.7, color: t.faint, marginBottom: 4 },
      parties: {
        flexDirection: "row",
        gap: 24,
        marginTop: 12,
        paddingTop: 10,
        borderTopWidth: 0.5,
        borderTopColor: t.line,
      },
      thead: {
        flexDirection: "row",
        borderBottomWidth: 0.5,
        borderBottomColor: t.line,
        paddingBottom: 5,
        color: t.faint,
        fontSize: 7.5,
        letterSpacing: 0.3,
      },
      tr: {
        flexDirection: "row",
        borderBottomWidth: 0.5,
        borderBottomColor: t.line,
        paddingVertical: 6,
      },
      totalStrong: {
        borderTopWidth: 1.5,
        borderTopColor: t.accent,
        marginTop: 6,
        paddingTop: 8,
        fontWeight: 700,
        fontSize: 15,
        lineHeight: 1.25,
        fontFamily: DISPLAY_FONT,
        color: t.accent,
      },
      panel: { padding: 14, borderRadius: 2, backgroundColor: t.soft },
      sectionLabel: { ...base.sectionLabel, fontSize: 7, letterSpacing: 0.7, color: t.faint },
      heading: { ...base.heading, fontFamily: DISPLAY_FONT, fontWeight: 700, color: t.fg },
      hero: {
        paddingVertical: 12,
        borderTopWidth: 1.5,
        borderTopColor: t.accent,
        borderBottomWidth: 0.5,
        borderBottomColor: t.line,
      },
      heroLabel: { ...base.heroLabel, fontSize: 7, letterSpacing: 0.7, color: t.faint },
      heroValue: {
        ...base.heroValue,
        fontSize: 28,
        lineHeight: 1.15,
        fontFamily: DISPLAY_FONT,
        color: t.fg,
      },
      heroNote: { ...base.heroNote, color: t.mutedOnSoft },
      topStrip: {
        position: "absolute",
        top: 0,
        left: 0,
        right: 0,
        height: 3,
        backgroundColor: t.accent,
      },
      header: { flexDirection: "column", gap: 8 },
      brand: {
        flexDirection: "row",
        gap: 10,
        alignItems: "flex-start",
        justifyContent: "space-between",
      },
      brandText: { flexShrink: 1, marginLeft: "auto", alignItems: "flex-end", textAlign: "right" },
      company: { ...base.company, fontSize: 10.5, fontWeight: 700, color: t.fg },
      headSmall: { fontSize: 8, color: t.mutedOnSoft },
      titleBlock: { alignItems: "flex-start" },
      title: { ...base.title, fontSize: 32, lineHeight: 1.1, fontWeight: 700, color: t.fg },
      titleLines: { flexDirection: "row", flexWrap: "wrap", columnGap: 18, marginTop: 4 },
      headPlain: { fontWeight: 600 },
    };
  }

  return base;
}

const cache = new Map<string, PdfStyles>();

/** The shared stylesheet for a theme (made once per style and colours). */
export function pdfStyles(theme: PdfTheme): PdfStyles {
  const key = `${theme.style}:${theme.main}:${theme.accent}:${theme.soft}`;
  let s = cache.get(key);
  if (!s) {
    s = StyleSheet.create(sheet(theme));
    if (cache.size > 64) cache.clear();
    cache.set(key, s);
  }
  return s;
}

/** A company's choice as the templates draw it, falling back to the defaults. */
export function resolveTheme(choice: DocumentStyle | null | undefined): {
  theme: PdfTheme;
  s: PdfStyles;
} {
  const style = documentStyleOrDefault(choice ?? DEFAULT_DOCUMENT_STYLE);
  const theme = pdfTheme(style);
  return { theme, s: pdfStyles(theme) };
}

export { documentStyleKey };

/** Row style for the i-th line of a table (Bold header shades every other row). */
export function rowStyle(s: PdfStyles, i: number): Style[] {
  return i % 2 === 1 ? [s.tr, s.trAlt] : [s.tr];
}

export interface HeaderLine {
  text: string;
  tone?: "plain" | "muted" | "small";
}

/**
 * The header: logo and company on the left, the title and its lines on the right (Classic, Bold
 * header in a band of Main with an Accent strip under it), or the company above a large title
 * (Modern minimal). Text order is the same in every style.
 */
export function DocHeader({
  s,
  logoPng,
  name,
  details,
  title,
  lines,
  titleWidth,
  sizes,
}: {
  s: PdfStyles;
  logoPng?: Uint8Array | null;
  name: string;
  details: (string | null | undefined)[];
  title: string;
  lines: HeaderLine[];
  /** The title block's width (Classic and Bold header). */
  titleWidth?: number;
  /** Classic's sizes, as each document had them before PDF.1. */
  sizes?: { logo?: number; company?: Style; title?: Style; brand?: Style };
}) {
  const minimal = Object.keys(s.topStrip).length > 0;
  const bold = Object.keys(s.band).length > 0;
  const logoSize = sizes?.logo ?? 52;
  const lineStyle = (tone: HeaderLine["tone"]) =>
    tone === "muted" ? s.headMuted : tone === "small" ? s.headSmall : s.headPlain;
  const logo = logoPng ? (
    <View style={s.logoTile}>
      {/* eslint-disable-next-line jsx-a11y/alt-text -- a PDF image, not an <img> */}
      <Image
        style={{
          width: minimal ? 36 : logoSize,
          height: minimal ? 36 : logoSize,
          objectFit: "contain",
        }}
        src={{ data: Buffer.from(logoPng), format: "png" }}
      />
    </View>
  ) : null;
  const header = (
    <View style={s.header}>
      <View style={bold || minimal ? s.brand : [s.brand, sizes?.brand ?? {}]}>
        {logo}
        <View style={s.brandText}>
          <Text style={bold || minimal ? s.company : [s.company, sizes?.company ?? {}]}>
            {name}
          </Text>
          {details.map((d, i) =>
            d ? (
              <Text key={i} style={s.headSmall}>
                {d}
              </Text>
            ) : null,
          )}
        </View>
      </View>
      <View style={titleWidth && !minimal ? [s.titleBlock, { width: titleWidth }] : s.titleBlock}>
        <Text style={bold || minimal ? s.title : [s.title, sizes?.title ?? {}]}>{title}</Text>
        <View style={s.titleLines}>
          {lines.map((l, i) => (
            <Text key={i} style={lineStyle(l.tone)}>
              {l.text}
            </Text>
          ))}
        </View>
      </View>
    </View>
  );
  if (bold) {
    return (
      <>
        <View style={s.band}>{header}</View>
        <View style={s.accentStrip} />
      </>
    );
  }
  return header;
}

/** The Modern minimal accent line across the top of every page (nothing in other styles). */
export function TopStrip({ s }: { s: PdfStyles }) {
  return Object.keys(s.topStrip).length > 0 ? <View style={s.topStrip} fixed /> : null;
}

/** The footer on every page: who made it and when, and "Page x of y" unless told otherwise. */
export function DocFooter({ s, left, right }: { s: PdfStyles; left: string; right?: ReactNode }) {
  return (
    <View style={s.footer} fixed>
      <Text>{left}</Text>
      {right ?? (
        <Text render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
      )}
    </View>
  );
}

/** Totals rows; the strong one (the total) in the style's total look. */
export function TotalRows({
  s,
  rows,
}: {
  s: PdfStyles;
  rows: readonly { label: string; value: string; strong?: boolean }[];
}) {
  return (
    <View style={s.totals}>
      {rows.map((r) => (
        <View key={r.label} style={r.strong ? [s.totalRow, s.totalStrong] : s.totalRow}>
          <Text style={s.totalLabel}>{r.label}</Text>
          <Text style={s.totalValue}>{r.value}</Text>
        </View>
      ))}
    </View>
  );
}
