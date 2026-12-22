import { stripJpegMetadata, stripWebpMetadata } from "./image-metadata";

/**
 * Profile pictures (docs/PROFILE_PICTURES.md): what a picture may be, how the server checks and
 * cleans its bytes, and the sums behind the crop. Isomorphic: no I/O.
 *
 * The browser draws the chosen square at 256 by 256 pixels before it is sent, which already drops
 * everything a camera wrote. The server never trusts that: the type comes from the file's own
 * first bytes, only the parts a picture needs are kept (no EXIF, location, comments or colour
 * profile), and the pixels are counted from the picture's own header.
 */

/** The bucket's limit too (migration 20270101110000). A 256-pixel square is about 15 KB. */
export const MAX_PHOTO_BYTES = 100 * 1024;
/** The square the browser sends, in pixels. */
export const PHOTO_SIDE = 256;
/** The sides the server accepts, in pixels. */
export const PHOTO_MIN_SIDE = 64;
export const PHOTO_MAX_SIDE = 512;
/** The smallest picture a person can choose: its shorter side, in pixels. */
export const SOURCE_MIN_SIDE = 128;
/** The largest file a person can choose. It never leaves their phone or computer. */
export const SOURCE_MAX_BYTES = 25 * 1024 * 1024;
export const MAX_ZOOM = 4;

export const REMOVAL_REASON_MIN = 3;
export const REMOVAL_REASON_MAX = 200;

export type PhotoExt = "jpg" | "png" | "webp";

export const PHOTO_MIME: Record<PhotoExt, string> = {
  jpg: "image/jpeg",
  png: "image/png",
  webp: "image/webp",
};

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

/** The picture's type from its first bytes, or null: SVG, GIF, HEIC and anything else are out. */
export function sniffPhoto(bytes: Uint8Array): PhotoExt | null {
  const starts = (at: number, want: readonly number[]) => want.every((b, k) => bytes[at + k] === b);
  if (starts(0, [0xff, 0xd8, 0xff])) return "jpg";
  if (starts(0, PNG_SIGNATURE)) return "png";
  if (starts(0, [0x52, 0x49, 0x46, 0x46]) && starts(8, [0x57, 0x45, 0x42, 0x50])) return "webp";
  return null;
}

const be32 = (b: Uint8Array, at: number) =>
  ((b[at]! << 24) | (b[at + 1]! << 16) | (b[at + 2]! << 8) | b[at + 3]!) >>> 0;
const le24 = (b: Uint8Array, at: number) => b[at]! | (b[at + 1]! << 8) | (b[at + 2]! << 16);
const code = (b: Uint8Array, at: number) => String.fromCharCode(...b.subarray(at, at + 4));

const CRC_TABLE = Array.from({ length: 256 }, (_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});

export function crc32(bytes: Uint8Array): number {
  let c = 0xffffffff;
  for (const b of bytes) c = CRC_TABLE[(c ^ b) & 0xff]! ^ (c >>> 8);
  return (c ^ 0xffffffff) >>> 0;
}

/** The chunks a still PNG needs. Text, EXIF, time, colour profile and unknown ones are dropped. */
const PNG_KEPT = new Set(["IHDR", "PLTE", "tRNS", "IDAT", "IEND"]);
/** An animated PNG is refused: a profile picture is one still picture. */
const PNG_REFUSED = new Set(["acTL", "fcTL", "fdAT"]);

/** The PNG with only the chunks above, ended at IEND, or null when it doesn't parse. */
export function stripPngMetadata(bytes: Uint8Array): Uint8Array | null {
  if (sniffPhoto(bytes) !== "png") return null;
  const kept: Uint8Array[] = [bytes.subarray(0, 8)];
  let at = 8;
  let headers = 0;
  let data = 0;
  while (at + 12 <= bytes.length) {
    const length = be32(bytes, at);
    const end = at + 12 + length;
    if (end > bytes.length) return null;
    const type = code(bytes, at + 4);
    if (crc32(bytes.subarray(at + 4, end - 4)) !== be32(bytes, end - 4)) return null;
    if (PNG_REFUSED.has(type)) return null;
    if (type === "IHDR") {
      if (at !== 8 || length !== 13) return null;
      headers += 1;
    } else if (headers !== 1) {
      return null;
    }
    if (type === "IDAT") data += length;
    if (PNG_KEPT.has(type)) kept.push(bytes.subarray(at, end));
    if (type === "IEND") {
      if (length !== 0 || data === 0) return null;
      const out = new Uint8Array(kept.reduce((n, p) => n + p.length, 0));
      let to = 0;
      for (const part of kept) {
        out.set(part, to);
        to += part.length;
      }
      return out;
    }
    at = end;
  }
  return null;
}

export interface Size {
  width: number;
  height: number;
}

function jpegSize(b: Uint8Array): Size | null {
  let size: Size | null = null;
  let at = 2;
  while (at + 4 <= b.length && b[at] === 0xff) {
    const marker = b[at + 1]!;
    // A marker that carries no length (TEM, restart, start or end of image, or none at all): what
    // follows it is not a length, and following it as one could skip the real frame header.
    if (marker <= 0x01 || (marker >= 0xd0 && marker <= 0xd9) || marker === 0xff) return null;
    const length = (b[at + 2]! << 8) | b[at + 3]!;
    if (length < 2) return null;
    if (marker >= 0xc0 && marker <= 0xcf && ![0xc4, 0xc8, 0xcc].includes(marker)) {
      // One picture has one frame.
      if (size || at + 9 > b.length) return null;
      size = {
        height: (b[at + 5]! << 8) | b[at + 6]!,
        width: (b[at + 7]! << 8) | b[at + 8]!,
      };
    }
    if (marker === 0xda) return size;
    at += 2 + length;
  }
  return null;
}

function webpSize(b: Uint8Array): Size | null {
  let canvas: Size | null = null;
  let at = 12;
  while (at + 8 <= b.length) {
    const id = code(b, at);
    const length = (le24(b, at + 4) | (b[at + 7]! << 24)) >>> 0;
    const body = at + 8;
    if (body + length > b.length) return null;
    if (id === "VP8X" && length >= 10) {
      canvas = { width: le24(b, body + 4) + 1, height: le24(b, body + 7) + 1 };
    }
    let picture: Size | null = null;
    if (id === "VP8 ") {
      if (length < 10 || b[body + 3] !== 0x9d || b[body + 4] !== 0x01 || b[body + 5] !== 0x2a) {
        return null;
      }
      picture = {
        width: (b[body + 6]! | (b[body + 7]! << 8)) & 0x3fff,
        height: (b[body + 8]! | (b[body + 9]! << 8)) & 0x3fff,
      };
    } else if (id === "VP8L") {
      if (length < 5 || b[body] !== 0x2f) return null;
      const bits = (le24(b, body + 1) | (b[body + 4]! << 24)) >>> 0;
      picture = { width: (bits & 0x3fff) + 1, height: ((bits >>> 14) & 0x3fff) + 1 };
    }
    if (picture) {
      // The two sizes a file gives must agree, or the larger could slip past the limit.
      if (canvas && (canvas.width !== picture.width || canvas.height !== picture.height)) {
        return null;
      }
      return picture;
    }
    at = body + length + (length % 2);
  }
  return null;
}

/** The picture's width and height from its own header, or null when it gives none. */
export function photoSize(bytes: Uint8Array, ext: PhotoExt): Size | null {
  if (ext === "jpg") return jpegSize(bytes);
  if (ext === "webp") return webpSize(bytes);
  return bytes.length >= 24 ? { width: be32(bytes, 16), height: be32(bytes, 20) } : null;
}

export type PhotoProblem = "empty" | "too_big" | "not_image" | "wrong_size";

export type CheckedPhoto =
  { ok: true; bytes: Uint8Array; ext: PhotoExt } | { ok: false; problem: PhotoProblem };

/** What the server stores of an uploaded picture, or why it refuses it. */
export function checkPhoto(bytes: Uint8Array): CheckedPhoto {
  if (bytes.length === 0) return { ok: false, problem: "empty" };
  if (bytes.length > MAX_PHOTO_BYTES) return { ok: false, problem: "too_big" };
  const ext = sniffPhoto(bytes);
  if (!ext) return { ok: false, problem: "not_image" };
  const clean =
    ext === "png"
      ? stripPngMetadata(bytes)
      : ext === "jpg"
        ? stripJpegMetadata(bytes, { pictureOnly: true })
        : stripWebpMetadata(bytes, { pictureOnly: true });
  if (!clean) return { ok: false, problem: "not_image" };
  const size = photoSize(clean, ext);
  if (!size) return { ok: false, problem: "not_image" };
  const fits = (side: number) => side >= PHOTO_MIN_SIDE && side <= PHOTO_MAX_SIDE;
  if (!fits(size.width) || !fits(size.height)) return { ok: false, problem: "wrong_size" };
  return { ok: true, bytes: clean, ext };
}

/** Where the square sits: its centre, as pixels of the chosen picture, and how far in it is. */
export interface Crop {
  x: number;
  y: number;
  zoom: number;
}

const clamp = (n: number, low: number, high: number) => Math.min(high, Math.max(low, n));

/** The side of the square, in pixels of the chosen picture. */
export function cropSide(image: Size, zoom: number): number {
  return Math.min(image.width, image.height) / clamp(zoom, 1, MAX_ZOOM);
}

/** The same crop, kept inside the picture. */
export function clampCrop(image: Size, crop: Crop): Crop {
  const zoom = clamp(crop.zoom, 1, MAX_ZOOM);
  const half = cropSide(image, zoom) / 2;
  return {
    zoom,
    x: clamp(crop.x, half, image.width - half),
    y: clamp(crop.y, half, image.height - half),
  };
}

/** The first crop: the whole short side, in the middle. */
export function startCrop(image: Size): Crop {
  return { x: image.width / 2, y: image.height / 2, zoom: 1 };
}

/** The crop after dragging the picture by this many screen pixels in a frame this wide. */
export function dragCrop(image: Size, crop: Crop, dx: number, dy: number, frame: number): Crop {
  const scale = cropSide(image, crop.zoom) / frame;
  return clampCrop(image, { ...crop, x: crop.x - dx * scale, y: crop.y - dy * scale });
}

/** The square to copy out of the picture. */
export function cropRect(image: Size, crop: Crop): { x: number; y: number; side: number } {
  const inside = clampCrop(image, crop);
  const side = cropSide(image, inside.zoom);
  return { x: inside.x - side / 2, y: inside.y - side / 2, side };
}
