/**
 * Slice L2.17, security review M3: incident photos lose their camera metadata on the server
 * before they are stored. The fixtures are generated here, byte by byte: a JPEG and a WebP whose
 * EXIF holds a GPS position (Lagos), plus XMP and Photoshop IPTC. Never a real photo.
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
    for (const gone of [ascii("Exif"), GPS_LATITUDE_ENTRY, SIX_DEGREES, ascii("xap/1.0"), ascii("8BIM")]) {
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

  it("refuses a JPEG that doesn't parse or hides metadata after the scan", () => {
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0xff, 0xe1, 0x00]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0xff, 0xd8, 0x12, 0x34]))).toBeNull();
    expect(stripJpegMetadata(new Uint8Array([0x89, 0x50, 0x4e, 0x47]))).toBeNull();
    const hidden = new Uint8Array([
      0xff,
      0xd8,
      ...segment(0xda, [1, 1, 0, 0, 63, 0]),
      0x12,
      ...segment(0xe1, exifWithGps()),
      0xff,
      0xd9,
    ]);
    expect(stripJpegMetadata(hidden)).toBeNull();
  });

  it("drops a WebP's EXIF and XMP chunks, clears their VP8X flags and fixes the RIFF size", () => {
    const input = gpsWebp();
    expect(contains(input, GPS_LATITUDE_ENTRY)).toBe(true);
    const out = stripWebpMetadata(input)!;
    expect(out).not.toBeNull();
    expect(sniffSelfie(out)).toBe("webp");
    for (const gone of [ascii("EXIF"), ascii("XMP "), GPS_LATITUDE_ENTRY, SIX_DEGREES, ascii("xap/1.0")]) {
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
    const short = new Uint8Array([...ascii("RIFF"), ...u32le(40), ...ascii("WEBPVP8 "), ...u32le(24)]);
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
