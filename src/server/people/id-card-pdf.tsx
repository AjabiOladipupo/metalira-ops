import "server-only";

import {
  Document,
  Image,
  Page,
  Path,
  Svg,
  Text,
  View,
  renderToBuffer,
} from "@react-pdf/renderer";
import type { Styles } from "@react-pdf/renderer";

import {
  CARDS_A_SHEET,
  CARD_WIDTH,
  cardFits,
  initialOf,
  type CardCode,
  type IdCardFace,
  type PrintLayout,
  type TextFit,
} from "@/lib/id-cards";
import { DISPLAY_FONT, registerPdfFonts } from "@/server/pdf/fonts";

/**
 * ID cards to print (slice ID.2, docs/ID_CARDS.md "Printing"), drawn on the same 340 x 539 grid
 * as src/components/id-card.tsx:
 *
 * - `card`: the front and back of each card as two pages of exactly 54 x 85.6 mm.
 * - `a4`: nine fronts with cut marks, then their nine backs with the columns mirrored, so the two
 *   line up when the sheet is turned over on its long edge.
 *
 * Corners are square: the printer's cutter or a punch rounds them. An SVG logo prints as the
 * company's first letter, as on the other PDFs.
 */

type Style = Styles[string];

const MM = 72 / 25.4;
export const CARD_MM = { width: 54, height: 85.6 } as const;
export const CARD_PT = { width: CARD_MM.width * MM, height: CARD_MM.height * MM } as const;
const A4 = { width: 595.28, height: 841.89 } as const;
/** Between cards on a sheet: a blade can wander without touching the next one. */
const GAP = 4 * MM;
const BLEED = 1.5 * MM;
const COLUMNS = 3;
const ROWS = 3;
export const SHEET_LEFT = (A4.width - COLUMNS * CARD_PT.width - (COLUMNS - 1) * GAP) / 2;
export const SHEET_TOP = (A4.height - ROWS * CARD_PT.height - (ROWS - 1) * GAP) / 2;

const INK = "#0a0a0a";
const MUTED = "#52525b";
const RULE = "#e4e4e7";

const K = CARD_PT.width / CARD_WIDTH;
/** One unit of the card's grid, in points. */
const u = (units: number) => units * K;

const at = (left: number, top: number, width: number, height?: number): Style => ({
  position: "absolute",
  left: u(left),
  top: u(top),
  width: u(width),
  ...(height === undefined ? {} : { height: u(height) }),
});

function Words({
  children,
  fit,
  style,
}: {
  children: string;
  fit: TextFit;
  style?: Style;
}) {
  return (
    <Text
      style={{
        fontSize: u(fit.size),
        lineHeight: 1.15,
        maxLines: fit.lines,
        textOverflow: "ellipsis",
        ...style,
      }}
    >
      {children}
    </Text>
  );
}

const display: Style = { fontFamily: DISPLAY_FONT, fontWeight: 700 };

/** The squares, with the same white edge as on the screen. */
function Code({ code, side }: { code: CardCode; side: number }) {
  return (
    <Svg
      viewBox={`-1 -1 ${code.size + 2} ${code.size + 2}`}
      style={{ width: u(side), height: u(side) }}
    >
      <Path d={code.path} fill={INK} />
    </Svg>
  );
}

const printable = (picture: string | null) =>
  picture && /^data:image\/(png|jpeg);/.test(picture) ? picture : null;

function Slot({ color, opacity }: { color: string; opacity: number }) {
  return (
    <View
      style={{ ...at(141, 14, 58, 10), borderRadius: u(5), backgroundColor: color, opacity }}
    />
  );
}

function Front({ face, bleed }: { face: IdCardFace; bleed: number }) {
  const logo = printable(face.logo);
  const label: Style = { fontSize: u(12), lineHeight: 1.4, color: MUTED };
  const light = face.ink.toUpperCase() === "#FFFFFF";
  return (
    <>
      <View
        style={{
          position: "absolute",
          left: -bleed,
          top: -bleed,
          width: CARD_PT.width + 2 * bleed,
          height: u(196) + bleed,
          backgroundColor: face.main,
        }}
      />
      <Slot color={face.ink} opacity={light ? 0.28 : 0.2} />
      <View
        style={{
          ...at(20, 36, 300, 50),
          flexDirection: "row",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <View
          style={{
            width: u(28),
            height: u(28),
            borderRadius: u(8),
            backgroundColor: "#ffffff",
            alignItems: "center",
            justifyContent: "center",
            overflow: "hidden",
            marginRight: u(10),
            flexShrink: 0,
          }}
        >
          {logo ? (
            // eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture takes no alt
            <Image src={logo} style={{ width: u(28), height: u(28), objectFit: "contain" }} />
          ) : (
            <Text
              style={{
                ...display,
                fontSize: u(16),
                lineHeight: 1,
                color: face.ink.toUpperCase() === "#FFFFFF" ? face.main : face.ink,
              }}
            >
              {initialOf(face.companyName)}
            </Text>
          )}
        </View>
        <View style={{ maxWidth: u(255) }}>
          <Words fit={cardFits.company(face.companyName)} style={{ ...display, color: face.ink }}>
            {face.companyName}
          </Words>
        </View>
      </View>
      <View
        style={{ ...at(84, 96, 172, 172), borderRadius: u(24), backgroundColor: "#ffffff" }}
      />
      <View
        style={{ ...at(89, 101, 162, 162), borderRadius: u(19), overflow: "hidden" }}
      >
        {face.photo ? (
          // eslint-disable-next-line jsx-a11y/alt-text -- a PDF picture takes no alt
          <Image
            src={face.photo}
            style={{ width: u(162), height: u(162), objectFit: "cover" }}
          />
        ) : null}
      </View>
      <View
        style={{ ...at(18, 272, 304, 118), alignItems: "center", justifyContent: "center" }}
      >
        <Words
          fit={cardFits.name(face.fullName)}
          style={{ ...display, color: INK, textAlign: "center" }}
        >
          {face.fullName}
        </Words>
        <Words
          fit={cardFits.job(face.jobTitle)}
          style={{ color: MUTED, textAlign: "center", lineHeight: 1.3, marginTop: u(4) }}
        >
          {face.jobTitle}
        </Words>
      </View>
      <View style={{ ...at(24, 397, 292, 1), backgroundColor: RULE }} />
      <View style={{ ...at(24, 405, 182, 114), justifyContent: "flex-end" }}>
        <Text style={label}>Staff ID</Text>
        <Words
          fit={cardFits.staffId(face.staffId)}
          style={{ ...display, color: INK, lineHeight: 1.2, marginBottom: u(7) }}
        >
          {face.staffId}
        </Words>
        {face.department ? (
          <>
            <Text style={label}>Department</Text>
            <Words
              fit={cardFits.department(face.department)}
              style={{ fontWeight: 600, color: INK, lineHeight: 1.25 }}
            >
              {face.department}
            </Words>
          </>
        ) : null}
      </View>
      <View style={at(216, 419, 100, 100)}>
        {face.code ? <Code code={face.code} side={100} /> : null}
      </View>
    </>
  );
}

function Back({ face }: { face: IdCardFace }) {
  const small: Style = { fontSize: u(12), lineHeight: 1.4, color: MUTED };
  const rule: Style = {
    borderTopWidth: 0.5,
    borderTopColor: RULE,
    paddingTop: u(10),
    marginTop: u(10),
  };
  return (
    <>
      <Slot color={RULE} opacity={1} />
      <View style={{ ...at(26, 36, 288, 491), alignItems: "center" }}>
        <View style={{ width: u(180), height: u(180) }}>
          {face.code ? <Code code={face.code} side={180} /> : null}
        </View>
        <Text style={{ ...display, fontSize: u(20), lineHeight: 1.15, marginTop: u(12) }}>
          Scan to check this card
        </Text>
        <Words
          fit={{ size: 12, lines: 3 }}
          style={{ ...small, textAlign: "center", marginTop: u(4) }}
        >
          {`It shows if ${face.fullName} still works at ${face.companyName} today.`}
        </Words>
        {face.code ? (
          <Text style={{ fontSize: u(11), lineHeight: 1.4, fontWeight: 600, marginTop: u(3) }}>
            {`Opens ${face.code.host}`}
          </Text>
        ) : null}
        <View style={{ ...rule, width: "100%", flexDirection: "row" }}>
          {(
            [
              ["Issued", face.issued],
              ["Valid until", face.validUntil],
            ] as const
          ).map(([term, value]) => (
            <View key={term} style={{ flex: 1 }}>
              <Text style={small}>{term}</Text>
              <Text style={{ fontSize: u(14), lineHeight: 1.4, fontWeight: 600 }}>{value}</Text>
            </View>
          ))}
        </View>
        <View style={{ ...rule, width: "100%" }}>
          <Text style={{ ...small, color: INK, fontWeight: 600 }}>If found, please return to</Text>
          <Words fit={{ size: 12, lines: 3 }} style={small}>
            {face.address ?? face.companyName}
          </Words>
          {face.phone ? <Text style={small}>{face.phone}</Text> : null}
        </View>
      </View>
      <Text
        style={{
          ...at(26, 512, 288),
          fontSize: u(11),
          lineHeight: 1.4,
          color: "#71717a",
          textAlign: "center",
        }}
      >
        Made with Metalira Ops
      </Text>
    </>
  );
}

const cardBox: Style = {
  width: CARD_PT.width,
  height: CARD_PT.height,
  fontFamily: "Inter",
  color: INK,
};

/** Where a card goes on a sheet: `mirrored` for the backs. */
export function sheetPlace(index: number, mirrored: boolean): { left: number; top: number } {
  const across = index % COLUMNS;
  const column = mirrored ? COLUMNS - 1 - across : across;
  return {
    left: SHEET_LEFT + column * (CARD_PT.width + GAP),
    top: SHEET_TOP + Math.floor(index / COLUMNS) * (CARD_PT.height + GAP),
  };
}

/** Thin lines outside the cards, at every edge to cut. */
function CutMarks() {
  const length = 5 * MM;
  const away = 2.5 * MM;
  const right = SHEET_LEFT + COLUMNS * CARD_PT.width + (COLUMNS - 1) * GAP;
  const bottom = SHEET_TOP + ROWS * CARD_PT.height + (ROWS - 1) * GAP;
  const across = [0, 1, 2].flatMap((c) => {
    const { left } = sheetPlace(c, false);
    return [left, left + CARD_PT.width];
  });
  const down = [0, 3, 6].flatMap((r) => {
    const { top } = sheetPlace(r, false);
    return [top, top + CARD_PT.height];
  });
  const marks: { left: number; top: number; upright: boolean }[] = [
    ...across.flatMap((left) => [
      { left, top: SHEET_TOP - away - length, upright: true },
      { left, top: bottom + away, upright: true },
    ]),
    ...down.flatMap((top) => [
      { left: SHEET_LEFT - away - length, top, upright: false },
      { left: right + away, top, upright: false },
    ]),
  ];
  const thin = 0.4;
  return marks.map((m, i) => (
    <View
      key={i}
      style={{
        position: "absolute",
        left: m.upright ? m.left - thin / 2 : m.left,
        top: m.upright ? m.top : m.top - thin / 2,
        width: m.upright ? thin : length,
        height: m.upright ? length : thin,
        backgroundColor: INK,
      }}
    />
  ));
}

function Sheet({ faces, back }: { faces: readonly IdCardFace[]; back: boolean }) {
  return (
    <Page size="A4">
      {faces.map((face, i) => (
        <View key={i} style={{ ...cardBox, position: "absolute", ...sheetPlace(i, back) }}>
          {back ? <Back face={face} /> : <Front face={face} bleed={BLEED} />}
        </View>
      ))}
      {back ? null : <CutMarks />}
    </Page>
  );
}

export async function renderIdCardsPdf(
  faces: readonly IdCardFace[],
  layout: PrintLayout,
): Promise<Uint8Array> {
  registerPdfFonts();
  const pages =
    layout === "card"
      ? faces.flatMap((face, i) => [
          <Page key={`${i}f`} size={[CARD_PT.width, CARD_PT.height]} wrap={false}>
            <View style={cardBox}>
              <Front face={face} bleed={0} />
            </View>
          </Page>,
          <Page key={`${i}b`} size={[CARD_PT.width, CARD_PT.height]} wrap={false}>
            <View style={cardBox}>
              <Back face={face} />
            </View>
          </Page>,
        ])
      : Array.from({ length: Math.ceil(faces.length / CARDS_A_SHEET) }, (_, i) => {
          const on = faces.slice(i * CARDS_A_SHEET, (i + 1) * CARDS_A_SHEET);
          return [
            <Sheet key={`${i}f`} faces={on} back={false} />,
            <Sheet key={`${i}b`} faces={on} back />,
          ];
        }).flat();
  // No names in the file's own details: it goes to a print shop.
  return new Uint8Array(
    await renderToBuffer(
      <Document title="ID cards" producer="Metalira Ops">
        {pages}
      </Document>,
    ),
  );
}
