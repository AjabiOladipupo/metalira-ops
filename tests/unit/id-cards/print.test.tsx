/**
 * Printed ID cards (slice ID.2, docs/ID_CARDS.md "Printing"): the two layouts' sizes, backs that
 * line up with their fronts, files that never leave anybody out, and the code read back from the
 * page as a printer draws it, at its real size.
 */
import { randomUUID } from "node:crypto";

import { OPS, getDocument } from "pdfjs-dist/legacy/build/pdf.mjs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { CARDS_A_FILE, printFiles, type IdCardFace } from "@/lib/id-cards";

import { drawnFace } from "../../helpers/images";
import { readQr } from "../../helpers/qr";
import { pdfPages } from "../pdf/extract";

vi.mock("server-only", () => ({}));

const { cardCheckUrl, cardCode, codeSquares } = await import("@/server/people/id-card-code");
const { CARD_PT, renderIdCardsPdf, sheetPlace } = await import("@/server/people/id-card-pdf");

beforeEach(() => {
  vi.stubEnv("PII_ENCRYPTION_KEY", Buffer.alloc(32, 7).toString("base64"));
});
afterEach(() => vi.unstubAllEnvs());

const MM = 72 / 25.4;
const photo = `data:image/png;base64,${Buffer.from(drawnFace(64, [40, 120, 180])).toString("base64")}`;

function card(n: number, extra: Partial<IdCardFace> = {}): { code: string; face: IdCardFace } {
  const code = cardCode(randomUUID());
  return {
    code,
    face: {
      companyName: "Zenith & Sons Guarding",
      logo: null,
      main: "#0A0A0A",
      ink: "#FFFFFF",
      photo,
      fullName: `Person ${n} Okafor`,
      jobTitle: "Security guard",
      department: "Operations",
      staffId: `EMP-${n}`,
      issued: "22 Dec 2026",
      validUntil: "21 Dec 2027",
      address: "12 Creek Road, Apapa, Lagos",
      phone: "0201 555 0100",
      code: codeSquares(code),
      ...extra,
    },
  };
}

type Matrix = [number, number, number, number, number, number];
const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];

interface Shape {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/**
 * Every code on a page: each filled path made of many small rectangles, in points from the top
 * left, as the printer puts it on paper.
 */
async function codesOnPage(bytes: Uint8Array, pageNumber: number): Promise<Shape[][]> {
  const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
  const page = await doc.getPage(pageNumber);
  const height = page.view[3]!;
  const list = await page.getOperatorList();
  const saved: Matrix[] = [];
  let now: Matrix = [1, 0, 0, 1, 0, 0];
  const codes: Shape[][] = [];
  list.fnArray.forEach((fn, i) => {
    const args = list.argsArray[i] as unknown[];
    if (fn === OPS.save) saved.push(now);
    else if (fn === OPS.restore) now = saved.pop() ?? [1, 0, 0, 1, 0, 0];
    else if (fn === OPS.transform) now = times(now, args as Matrix);
    else if (fn === OPS.constructPath) {
      const data = (args[1] as (Float32Array | null)[])[0];
      if (!data) return;
      const shapes: Shape[] = [];
      let points: [number, number][] = [];
      const end = () => {
        if (points.length < 4) return;
        const at = points.map(([x, y]) => [
          now[0] * x + now[2] * y + now[4],
          height - (now[1] * x + now[3] * y + now[5]),
        ]);
        const xs = at.map((p) => p[0]!);
        const ys = at.map((p) => p[1]!);
        shapes.push({
          left: Math.min(...xs),
          right: Math.max(...xs),
          top: Math.min(...ys),
          bottom: Math.max(...ys),
        });
      };
      for (let k = 0; k < data.length;) {
        const op = data[k]!;
        if (op === 0) {
          end();
          points = [[data[k + 1]!, data[k + 2]!]];
          k += 3;
        } else if (op === 1) {
          points.push([data[k + 1]!, data[k + 2]!]);
          k += 3;
        } else if (op === 2) k += 7;
        else if (op === 3) k += 5;
        else k += 1;
      }
      end();
      if (shapes.length > 100) codes.push(shapes);
    }
  });
  await doc.destroy();
  return codes;
}

/** The code as a printer at 300 dots an inch lays it down, read at the middle of each square. */
function scan(shapes: Shape[], size: number): string {
  const DPI = 300 / 72;
  const left = Math.min(...shapes.map((s) => s.left));
  const top = Math.min(...shapes.map((s) => s.top));
  const side = (Math.max(...shapes.map((s) => s.right)) - left) * DPI;
  const dots = Math.ceil(side);
  const paper = new Uint8Array(dots * dots);
  for (const s of shapes) {
    for (let y = Math.round((s.top - top) * DPI); y < Math.round((s.bottom - top) * DPI); y += 1) {
      paper.fill(
        1,
        y * dots + Math.round((s.left - left) * DPI),
        y * dots + Math.round((s.right - left) * DPI),
      );
    }
  }
  const one = side / size;
  return readQr(
    Array.from({ length: size * size }, (_, i) => {
      const x = Math.floor(((i % size) + 0.5) * one);
      const y = Math.floor((Math.floor(i / size) + 0.5) * one);
      return paper[y * dots + x] === 1;
    }),
    size,
  );
}

describe("files", () => {
  it("put everybody in one, however many people there are", () => {
    for (const n of [0, 1, 89, 90, 91, 1234]) {
      const people = Array.from({ length: n }, (_, i) => i);
      const files = printFiles(people);
      expect(files.flat()).toEqual(people);
      expect(files.every((f) => f.length > 0 && f.length <= CARDS_A_FILE)).toBe(true);
    }
  });
});

describe("card size", () => {
  it("is two pages of 54 x 85.6 mm a card, front then back", async () => {
    const one = card(1);
    const two = card(2);
    const bytes = await renderIdCardsPdf([one.face, two.face], "card");
    const doc = await getDocument({ data: bytes.slice(), useSystemFonts: false }).promise;
    expect(doc.numPages).toBe(4);
    for (let n = 1; n <= 4; n += 1) {
      const [, , width, height] = (await doc.getPage(n)).view;
      expect(width! / MM).toBeCloseTo(54, 1);
      expect(height! / MM).toBeCloseTo(85.6, 1);
    }
    const about = await doc.getMetadata();
    expect(JSON.stringify(about.info)).not.toContain("Okafor");
    await doc.destroy();
    const pages = await pdfPages(bytes);
    expect(pages[0]).toContain("Person 1 Okafor");
    expect(pages[0]).toContain("EMP-1");
    expect(pages[1]).toContain("Person 1 Okafor still works at Zenith & Sons Guarding");
    expect(pages[1]).toContain("Opens ops.metaliratech.com");
    expect(pages[2]).toContain("Person 2 Okafor");
  });

  it("prints a code that reads back as this card's address, big enough for a phone", async () => {
    const { code, face } = card(1);
    const bytes = await renderIdCardsPdf([face], "card");
    for (const [page, least] of [
      [1, 0.4],
      [2, 0.7],
    ] as const) {
      const [shapes, ...others] = await codesOnPage(bytes, page);
      expect(others).toEqual([]);
      const size = face.code!.size;
      const width =
        Math.max(...shapes!.map((s) => s.right)) - Math.min(...shapes!.map((s) => s.left));
      // Millimetres a square. Phones read 0.33 mm at arm's length; 0.4 leaves room for wear.
      expect(width / MM / size).toBeGreaterThan(least);
      expect(scan(shapes!, size)).toBe(cardCheckUrl(code));
    }
  });

  it("keeps the longest details on their two pages", async () => {
    const { face } = card(1, {
      companyName:
        "The Very Long Named Integrated Facilities Management Company of Nigeria Limited",
      fullName: "Oluwafunmilayo Chukwuemeka-Adebayo Nnamdi-Okonkwo Ibironke",
      jobTitle: "Assistant deputy regional operations and quality assurance supervisor",
      department: "Facilities, cleaning and grounds maintenance (Lagos Mainland)",
      staffId: "LAGOS-MAINLAND-2026-000123",
      address:
        "Suite 14, Third Floor, The Commerce Building, 205 Herbert Macaulay Way, Yaba, Lagos",
    });
    const pages = await pdfPages(await renderIdCardsPdf([face], "card"));
    expect(pages).toHaveLength(2);
    expect(pages[0]).toContain("Oluwafunmilayo");
    expect(pages[1]).toContain("0201 555 0100");
  });
});

describe("A4 sheets", () => {
  it("puts each back behind its own front when the sheet turns on its long edge", () => {
    for (let i = 0; i < 9; i += 1) {
      const front = sheetPlace(i, false);
      const back = sheetPlace(i, true);
      expect(back.top).toBe(front.top);
      // Turned over, the left edge of the back is as far from the right of the paper.
      expect(595.28 - back.left - CARD_PT.width).toBeCloseTo(front.left, 6);
      expect(front.left).toBeGreaterThan(10 * MM);
      expect(front.top).toBeGreaterThan(10 * MM);
    }
  });

  it("holds nine a sheet, each code its own card's, front and back", async () => {
    const people = Array.from({ length: 10 }, (_, i) => card(i + 1));
    const bytes = await renderIdCardsPdf(
      people.map((p) => p.face),
      "a4",
    );
    const pages = await pdfPages(bytes);
    expect(pages).toHaveLength(4);
    expect(pages[0]).toContain("Person 9 Okafor");
    expect(pages[0]).not.toContain("Person 10 Okafor");
    expect(pages[2]).toContain("Person 10 Okafor");
    for (const [page, mirrored] of [
      [1, false],
      [2, true],
    ] as const) {
      const codes = await codesOnPage(bytes, page);
      expect(codes).toHaveLength(9);
      for (const shapes of codes) {
        const x = Math.min(...shapes.map((s) => s.left));
        const y = Math.min(...shapes.map((s) => s.top));
        const i = people.slice(0, 9).findIndex((_, n) => {
          const place = sheetPlace(n, mirrored);
          return (
            x >= place.left &&
            x < place.left + CARD_PT.width &&
            y >= place.top &&
            y < place.top + CARD_PT.height
          );
        });
        expect(scan(shapes, people[i]!.face.code!.size)).toBe(cardCheckUrl(people[i]!.code));
      }
    }
  });
});
