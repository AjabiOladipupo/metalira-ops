/**
 * Made-up pictures for the profile picture tests: a drawn PNG face (never a real person's photo)
 * and JPEG and WebP files built byte by byte, each able to carry EXIF with a location.
 */
import { deflateSync } from "node:zlib";

import { crc32 } from "@/lib/profile-photos";

const ascii = (s: string) => Array.from(s, (c) => c.charCodeAt(0));
const u16 = (n: number) => [(n >> 8) & 0xff, n & 0xff];
const u32 = (n: number) => [(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff];
const u32le = (n: number) => u32(n).reverse();

/** What a camera might leave in a file. The tests check none of it is stored. */
export const SECRET = "GPS 6.4541 N 3.3947 E";

export function pngChunk(type: string, body: readonly number[] | Uint8Array): number[] {
  const typed = [...ascii(type), ...body];
  return [...u32(body.length), ...typed, ...u32(crc32(new Uint8Array(typed)))];
}

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** A PNG with these chunks between its header and its picture. */
export function png(width: number, height: number, extra: number[][] = [], rgb?: Uint8Array) {
  const stride = width * 3 + 1;
  const raw = new Uint8Array(stride * height);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width * 3; x += 1) {
      raw[y * stride + 1 + x] = rgb ? rgb[y * width * 3 + x]! : 200;
    }
  }
  return new Uint8Array([
    ...PNG,
    ...pngChunk("IHDR", [...u32(width), ...u32(height), 8, 2, 0, 0, 0]),
    ...extra.flat(),
    ...pngChunk("IDAT", deflateSync(raw)),
    ...pngChunk("IEND", []),
  ]);
}

/** A drawn face: a plain circle with two eyes and a smile, on a coloured background. */
export function drawnFace(size: number, background: [number, number, number]): Uint8Array {
  const rgb = new Uint8Array(size * size * 3);
  const at = (x: number, y: number) => {
    const u = (x / size) * 2 - 1;
    const v = (y / size) * 2 - 1;
    const near = (a: number, b: number, r: number) => (u - a) ** 2 + (v - b) ** 2 < r * r;
    if (near(-0.25, -0.15, 0.07) || near(0.25, -0.15, 0.07)) return [20, 20, 20];
    const smile = Math.hypot(u, v - 0.05);
    if (smile > 0.33 && smile < 0.4 && v > 0.15) return [20, 20, 20];
    if (near(0, 0, 0.65)) return [246, 205, 120];
    return background;
  };
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) rgb.set(at(x, y), (y * size + x) * 3);
  }
  return png(size, size, [pngChunk("tEXt", ascii(`Comment\0${SECRET}`))], rgb);
}

export const segment = (marker: number, body: number[]) => [
  0xff,
  marker,
  ...u16(body.length + 2),
  ...body,
];

/** Baseline (SOF0) and progressive (SOF2) frame headers. */
export const JPEG_FRAMES = { baseline: 0xc0, progressive: 0xc2 } as const;

/** A frame header naming these sides. */
export const jpegFrame = (width: number, height: number, frame: number = JPEG_FRAMES.baseline) =>
  segment(frame, [8, ...u16(height), ...u16(width), 1, 1, 0x11, 0]);
/** A scan with a restart marker in its data, and the end of the image. */
export const JPEG_SCAN = [
  ...segment(0xda, [1, 1, 0, 0, 63, 0]),
  0x12,
  0xff,
  0xd0,
  0x34,
  0xff,
  0xd9,
];

/** A JPEG-shaped file with a thumbnail, EXIF, a colour profile, an Adobe note and a comment. */
export function jpeg(width: number, height: number, frame?: number): Uint8Array {
  return new Uint8Array([
    0xff,
    0xd8,
    ...segment(0xe0, [...ascii("JFIF"), 0, 1, 1, 0, 0, 1, 0, 1, 1, 1, ...ascii("thumb")]),
    ...segment(0xe1, [...ascii("Exif"), 0, 0, ...ascii(SECRET)]),
    ...segment(0xe2, [...ascii("ICC_PROFILE"), 0, 1, 1, ...ascii("Kola's phone")]),
    ...segment(0xfe, ascii(SECRET)),
    ...segment(0xdb, [0, ...Array.from({ length: 64 }, (_, i) => i + 1)]),
    ...segment(0xee, [...ascii("Adobe"), 0, 100, 0, 0, 0, 0, 1, ...ascii(SECRET)]),
    ...jpegFrame(width, height, frame),
    ...JPEG_SCAN,
    ...ascii(SECRET),
  ]);
}

const riffChunk = (id: string, body: number[]) => [
  ...ascii(id),
  ...u32le(body.length),
  ...body,
  ...(body.length % 2 ? [0] : []),
];
const riff = (chunks: number[]) =>
  new Uint8Array([...ascii("RIFF"), ...u32le(chunks.length + 4), ...ascii("WEBP"), ...chunks]);
const le = (n: number, bytes: number) => u32le(n).slice(0, bytes);

/** A WebP-shaped file with EXIF and a colour profile; `canvas` when its two sizes disagree. */
export function webp(width: number, height: number, canvas = { width, height }): Uint8Array {
  return riff([
    ...riffChunk("VP8X", [
      0x20 | 0x08,
      0,
      0,
      0,
      ...le(canvas.width - 1, 3),
      ...le(canvas.height - 1, 3),
    ]),
    ...riffChunk("ICCP", ascii("Kola's phone")),
    ...riffChunk("VP8 ", [0x10, 2, 0, 0x9d, 1, 0x2a, ...le(width, 2), ...le(height, 2), 0xaa]),
    ...riffChunk("EXIF", ascii(SECRET)),
  ]);
}

/** A lossless WebP-shaped file. */
export function losslessWebp(width: number, height: number): Uint8Array {
  return riff(riffChunk("VP8L", [0x2f, ...u32le((width - 1) | ((height - 1) << 14)), 1, 2]));
}
