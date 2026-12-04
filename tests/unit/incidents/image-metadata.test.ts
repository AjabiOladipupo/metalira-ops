/**
 * Slice L2.17, security review M3: incident photos lose their camera metadata on the server
 * before they are stored. The fixtures are generated here, byte by byte: a JPEG and a WebP whose
 * EXIF holds a GPS position (Lagos), plus XMP and Photoshop IPTC. Never a real photo. Security
 * review L-A (FU.1): only allowlisted JPEG segments and WebP chunks are kept, the JPEG is cut at
 * its end-of-image marker and the WebP at its RIFF end.
 */
import { describe, expect, it } from "vitest";

import { stripImageMetadata, stripJpegMetadata, stripWebpMetadata } from "@/lib/image-metadata";
import { sniffSelfie } from "@/lib/punches/image-bytes";

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const u16be = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32be = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u32le = (n: number) => [n & 0xff, (n >>> 8) & 0xff, (n >>> 16) & 0xff, (n >>> 24) & 0xff];

/** A big-endian TIFF with IFD0 pointing at a GPS IFD: latitude 6° 27' 15" N, longitude 3° 23' 47" E. */
function exifWithGps(): number[] {
  const tiff: number[] = [];
  tiff.push(...ascii("MM"), ...u16be(42), ...u32be(8));
  // IFD0 at 8: one entry, GPSInfo (0x8825, LONG) -> the GPS IFD at 26.
  tiff.push(...u16be(1), ...u16be(0x8825), ...u16be(4), ...u32be(1), ...u32be(26), ...u32be(0));
  // GPS IFD at 26: four entries, then the rationals at 26 + 2 + 4 * 12 + 4 = 80.
  const rationals = 80;
  tiff.push(...u16be(4));
  tiff.push(...u16be(1), ...u16be(2), ...u32be(2), ...ascii("N"), 0, 0, 0);
  tiff.push(...u16be(2), ...u16be(5), ...u32be(3), ...u32be(rationals));
  tiff.push(...u16be(3), ...u16be(2), ...u32be(2), ...ascii("E"), 0, 0, 0);
  tiff.push(...u16be(4), ...u16be(5), ...u32be(3), ...u32be(rationals + 24));
  tiff.push(...u32be(0));
  for (const [n, d] of [
    [6, 1],
    [27, 1],
    [15, 1],
    [3, 1],
    [23, 1],
    [47, 1],
  ] as const) {
    tiff.push(...u32be(n), ...u32be(d));
  }
  return [...ascii("Exif"), 0, 0, ...tiff];
}

const XMP = ascii(
  'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta><rdf:Description exif:GPSLatitude="6,27.25N"/></x:xmpmeta>',
);
const IPTC = [...ascii("Photoshop 3.0"), 0, ...ascii("8BIM"), 4, 4, 0, 0, 0, 0, 0, 4, 1, 2, 3, 4];

function segment(marker: number, body: number[]): number[] {
  return [0xff, marker, ...u16be(body.length + 2), ...body];
}

/** A small JPEG-shaped file: SOI, JFIF, EXIF with GPS, XMP, IPTC, a table, a frame, a scan, EOI. */
function gpsJpeg(): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]),
    ...segment(0xe1, exifWithGps()),
    ...segment(0xe1, XMP),
    ...segment(0xed, IPTC),
    ...segment(0xdb, [0, ...Array.from({ length: 64 }, (_, i) => i + 1)]),
    ...segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]),
    ...segment(0xda, [1, 1, 0, 0, 63, 0]),
    // Scan data, with a stuffed 0xFF 0x00 and a restart marker.
    0x12,
    0x34,
    0xff,
    0x00,
    0x56,
    0xff,
    0xd0,
    0x78,
    0xff,
    0xd9,
  ]);
}

function chunk(id: string, body: number[]): number[] {
  return [...ascii(id), ...u32le(body.length), ...body, ...(body.length % 2 ? [0] : [])];
}

/** A WebP-shaped file: VP8X announcing EXIF and XMP, the image chunk, EXIF with GPS and XMP. */
function gpsWebp(): Uint8Array {
  const vp8x = [0x08 | 0x04, 0, 0, 0, 15, 0, 0, 15, 0, 0];
  const body = [
    ...ascii("WEBP"),
    ...chunk("VP8X", vp8x),
    ...chunk("VP8 ", [0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x10, 0x00, 0x10, 0x00, 0xaa]),
    ...chunk("EXIF", exifWithGps().slice(6)),
    ...chunk("XMP ", XMP),
  ];
  return new Uint8Array([...ascii("RIFF"), ...u32le(body.length), ...body]);
}

function contains(haystack: Uint8Array, needle: number[]): boolean {
  outer: for (let i = 0; i + needle.length <= haystack.length; i += 1) {
    for (let j = 0; j < needle.length; j += 1) if (haystack[i + j] !== needle[j]) continue outer;
    return true;
  }
  return false;
}

/** The GPS IFD's latitude entry (tag 2, RATIONAL, 3 values) and the "6/1" degrees. */
const GPS_LATITUDE_ENTRY = [...u16be(2), ...u16be(5), ...u32be(3)];
const SIX_DEGREES = [...u32be(6), ...u32be(1), ...u32be(27), ...u32be(1)];

describe("stripping camera metadata from incident photos (security review M3)", () => {
  it("drops a JPEG's EXIF (with its GPS), XMP and IPTC and keeps the picture", () => {
    const input = gpsJpeg();
    expect(contains(input, GPS_LATITUDE_ENTRY)).toBe(true);
    const out = stripJpegMetadata(input)!;
    expect(out).not.toBeNull();
    expect(sniffSelfie(out)).toBe("jpg");
    for (const gone of [
      ascii("Exif"),
      GPS_LATITUDE_ENTRY,
      SIX_DEGREES,
      ascii("xap/1.0"),
      ascii("8BIM"),
    ]) {
      expect(contains(out, gone)).toBe(false);
    }
    expect(contains(out, [0xff, 0xe1])).toBe(false);
    expect(contains(out, [0xff, 0xed])).toBe(false);
    // JFIF, the table, the frame, the scan and its data are copied byte for byte.
    expect(contains(out, ascii("JFIF"))).toBe(true);
    const scan = input.slice(input.indexOf(0xda) - 1);
    expect(contains(out, Array.from(scan))).toBe(true);
    expect(Array.from(out.slice(-2))).toEqual([0xff, 0xd9]);
    // Clean bytes stay as they are.
    expect(Array.from(stripJpegMetadata(out)!)).toEqual(Array.from(out));
  });

  it("refuses a JPEG that doesn't parse", () => {
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0x12, 0x34]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    // A scan that never ends, and a file with no end-of-image marker.
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12])),
    ).toBeNull();
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...segment(0xdb, [0, 1, 2, 3])])),
    ).toBeNull();
  });

  it("drops metadata hidden after a scan", () => {
    const sof = segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);
    const hidden = new Uint8Array([
      0xff,
      0xd8,
      ...sof,
      ...segment(0xda, [1, 1, 0, 0, 63, 0]),
      0x12,
      ...segment(0xe1, exifWithGps()),
      0xff,
      0xd9,
    ]);
    const out = stripJpegMetadata(hidden)!;
    expect(Array.from(out)).toEqual([
      0xff,
      0xd8,
      ...sof,
      ...segment(0xda, [1, 1, 0, 0, 63, 0]),
      0x12,
      0xff,
      0xd9,
    ]);
    expect(contains(out, GPS_LATITUDE_ENTRY)).toBe(false);
  });

  it("drops a WebP's EXIF and XMP chunks, clears their VP8X flags and fixes the RIFF size", () => {
    const input = gpsWebp();
    expect(contains(input, GPS_LATITUDE_ENTRY)).toBe(true);
    const out = stripWebpMetadata(input)!;
    expect(out).not.toBeNull();
    expect(sniffSelfie(out)).toBe("webp");
    for (const gone of [
      ascii("EXIF"),
      ascii("XMP "),
      GPS_LATITUDE_ENTRY,
      SIX_DEGREES,
      ascii("xap/1.0"),
    ]) {
      expect(contains(out, gone)).toBe(false);
    }
    const riffSize = out[4]! | (out[5]! << 8) | (out[6]! << 16) | (out[7]! << 24);
    expect(riffSize).toBe(out.length - 8);
    // VP8X flags (the byte after its 8-byte header): no EXIF (0x08), no XMP (0x04).
    const vp8x = 12;
    expect(String.fromCharCode(...out.slice(vp8x, vp8x + 4))).toBe("VP8X");
    expect(out[vp8x + 8]! & 0x0c).toBe(0);
    expect(contains(out, ascii("VP8 "))).toBe(true);
  });

  it("refuses a WebP whose chunks run past the file", () => {
    const short = new Uint8Array([
      ...ascii("RIFF"),
      ...u32le(40),
      ...ascii("WEBPVP8 "),
      ...u32le(24),
    ]);
    expect(stripWebpMetadata(short)).toBeNull();
    const torn = gpsWebp().slice(0, 40);
    expect(stripWebpMetadata(torn)).toBeNull();
  });

  it("picks the stripper by the sniffed type", () => {
    expect(stripImageMetadata(gpsJpeg(), "jpg")).not.toBeNull();
    expect(stripImageMetadata(gpsWebp(), "webp")).not.toBeNull();
    expect(stripImageMetadata(gpsJpeg(), "webp")).toBeNull();
  });
});

describe("allowlists (security review L-A)", () => {
  const scan = [...segment(0xda, [1, 1, 0, 0, 63, 0]), 0x12, 0x34, 0xff, 0x00, 0x56];
  const frame = segment(0xc0, [8, 0, 16, 0, 16, 1, 1, 0x11, 0]);
  const table = segment(0xdb, [0, ...Array.from({ length: 64 }, (_, i) => i + 1)]);
  const huffman = segment(0xc4, [0, ...Array.from({ length: 16 }, () => 0)]);
  const jfif = segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 0, 0]);
  const icc = segment(0xe2, [...ascii("ICC_PROFILE"), 0, 1, 1, 9, 9, 9]);
  const adobe = segment(0xee, [...ascii("Adobe"), 0, 100, 0, 0, 0, 0, 1]);
  const dri = segment(0xdd, [0, 4]);

  it("keeps a JPEG's JFIF, ICC, Adobe, tables, frame, DRI, scans and restart markers", () => {
    const input = new Uint8Array([
      0xff,
      0xd8,
      ...jfif,
      ...icc,
      ...adobe,
      ...table,
      ...huffman,
      ...frame,
      ...dri,
      ...scan,
      0xff,
      0xd3,
      0x9a,
      0xff,
      0xd9,
    ]);
    expect(Array.from(stripJpegMetadata(input)!)).toEqual(Array.from(input));
  });

  it("drops APP3, any other APPn, COM and look-alike APP0 and APP2, wherever they are", () => {
    const app3 = segment(0xe3, ascii("Secret maker note 6.45N 3.39E"));
    const app15 = segment(0xef, ascii("Anything else"));
    const comment = segment(0xfe, ascii("Taken at 12 Marina Road"));
    const jfxx = segment(0xe0, [...ascii("JFXX"), 0, 0x10, 1, 2, 3]);
    const fakeIcc = segment(0xe2, [...ascii("MPF"), 0, ...ascii("hidden")]);
    const input = new Uint8Array([
      0xff,
      0xd8,
      ...jfif,
      ...app3,
      ...comment,
      ...jfxx,
      ...fakeIcc,
      ...table,
      ...frame,
      ...scan,
      // Between two scans (a progressive file): EXIF, a comment and APP15, then a second scan.
      ...segment(0xe1, exifWithGps()),
      ...comment,
      ...app15,
      ...huffman,
      ...scan,
      0xff,
      0xd9,
    ]);
    const out = stripJpegMetadata(input)!;
    expect(out).not.toBeNull();
    for (const gone of [
      ascii("Secret maker note"),
      ascii("Marina Road"),
      ascii("JFXX"),
      ascii("MPF"),
      ascii("Anything else"),
      ascii("Exif"),
      GPS_LATITUDE_ENTRY,
    ]) {
      expect(contains(out, gone)).toBe(false);
    }
    for (const marker of [0xe1, 0xe3, 0xef, 0xfe])
      expect(contains(out, [0xff, marker])).toBe(false);
    expect(Array.from(out)).toEqual([
      0xff,
      0xd8,
      ...jfif,
      ...table,
      ...frame,
      ...scan,
      ...huffman,
      ...scan,
      0xff,
      0xd9,
    ]);
  });

  it("cuts a JPEG at its first end-of-image marker after the scan", () => {
    const tail = [...ascii("PK"), 3, 4, ...segment(0xe1, exifWithGps()), 0xff, 0xd9];
    const input = new Uint8Array([
      0xff,
      0xd8,
      ...jfif,
      ...table,
      ...frame,
      ...scan,
      0xff,
      0xd9,
      ...tail,
    ]);
    const out = stripJpegMetadata(input)!;
    expect(Array.from(out)).toEqual([0xff, 0xd8, ...jfif, ...table, ...frame, ...scan, 0xff, 0xd9]);
    expect(contains(out, GPS_LATITUDE_ENTRY)).toBe(false);
  });

  it("refuses a JPEG without a frame and a scan, or with DAC, DNL, DHP or EXP (L5)", () => {
    const ok = [0xff, 0xd8, ...jfif, ...table, ...frame, ...scan, 0xff, 0xd9];
    expect(stripJpegMetadata(new Uint8Array(ok))).not.toBeNull();
    // No scan, no frame, or a scan before the frame.
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...jfif, ...frame, 0xff, 0xd9])),
    ).toBeNull();
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...jfif, ...table, 0xff, 0xd9])),
    ).toBeNull();
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...table, ...scan, 0xff, 0xd9])),
    ).toBeNull();
    expect(
      stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...scan, ...frame, ...scan, 0xff, 0xd9])),
    ).toBeNull();
    // DAC, DNL, DHP and EXP, before or after the scan.
    for (const marker of [0xcc, 0xdc, 0xde, 0xdf]) {
      const odd = segment(marker, [0, 1, 2, 3]);
      expect(
        stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...odd, ...frame, ...scan, 0xff, 0xd9])),
      ).toBeNull();
      expect(
        stripJpegMetadata(new Uint8Array([0xff, 0xd8, ...frame, ...scan, ...odd, 0xff, 0xd9])),
      ).toBeNull();
    }
  });

  const vp8 = chunk("VP8 ", [0x10, 0x02, 0x00, 0x9d, 0x01, 0x2a, 0x10, 0x00, 0x10, 0x00, 0xaa]);

  function webp(chunks: number[][], trailing: number[] = []): Uint8Array {
    const body = [...ascii("WEBP"), ...chunks.flat()];
    return new Uint8Array([...ascii("RIFF"), ...u32le(body.length), ...body, ...trailing]);
  }

  it("keeps only VP8, VP8L, VP8X, ALPH and ICCP chunks, by exact case", () => {
    const vp8x = chunk("VP8X", [0x20 | 0x10 | 0x08 | 0x04 | 0x02, 0, 0, 0, 15, 0, 0, 15, 0, 0]);
    const iccp = chunk("ICCP", [1, 2, 3, 4]);
    const alph = chunk("ALPH", [9, 9, 9]);
    const input = webp([
      vp8x,
      chunk("exif", exifWithGps().slice(6)),
      iccp,
      chunk("Exif", exifWithGps().slice(6)),
      chunk("xmp ", XMP),
      alph,
      chunk("vp8 ", [1, 2, 3, 4]),
      vp8,
      chunk("JUNK", ascii("Lagos 6.45N")),
    ]);
    const out = stripWebpMetadata(input)!;
    expect(out).not.toBeNull();
    for (const gone of [
      ascii("exif"),
      ascii("Exif"),
      ascii("xmp "),
      ascii("vp8 "),
      ascii("JUNK"),
      GPS_LATITUDE_ENTRY,
      ascii("xap/1.0"),
    ]) {
      expect(contains(out, gone)).toBe(false);
    }
    // ICC, alpha and the other flags stay; EXIF and XMP are no longer announced.
    const cleanVp8x = [...vp8x];
    cleanVp8x[8] = 0x20 | 0x10 | 0x02;
    expect(Array.from(out)).toEqual(Array.from(webp([cleanVp8x, iccp, alph, vp8])));
    const riffSize = out[4]! | (out[5]! << 8) | (out[6]! << 16) | (out[7]! << 24);
    expect(riffSize).toBe(out.length - 8);
  });

  it("refuses a WebP without exactly one picture, or an animation (security review L5)", () => {
    const vp8l = chunk("VP8L", [0x2f, 1, 2, 3, 4]);
    const vp8x = chunk("VP8X", [0x02, 0, 0, 0, 15, 0, 0, 15, 0, 0]);
    expect(stripWebpMetadata(webp([vp8l]))).not.toBeNull();
    expect(stripWebpMetadata(webp([vp8x]))).toBeNull();
    expect(stripWebpMetadata(webp([vp8x, chunk("ICCP", [1, 2])]))).toBeNull();
    expect(stripWebpMetadata(webp([vp8, vp8l]))).toBeNull();
    expect(stripWebpMetadata(webp([vp8, vp8]))).toBeNull();
    expect(stripWebpMetadata(webp([vp8x, chunk("ANIM", [0, 0, 0, 0, 0, 0]), vp8]))).toBeNull();
    expect(
      stripWebpMetadata(webp([vp8x, vp8, chunk("ANMF", [1, 2, 3, 4, 5, 6, 7, 8])])),
    ).toBeNull();
  });

  it("drops bytes after the RIFF", () => {
    const input = webp([vp8], [...ascii("EXIF"), ...exifWithGps()]);
    const out = stripWebpMetadata(input)!;
    expect(Array.from(out)).toEqual(Array.from(webp([vp8])));
    expect(contains(out, GPS_LATITUDE_ENTRY)).toBe(false);
  });
});
