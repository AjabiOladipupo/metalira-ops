/**
 * Profile pictures (docs/PROFILE_PICTURES.md): the server's byte checks (type by its first bytes,
 * size, pixels, every trace of the camera gone), the crop sums and the notice's words. The
 * pictures are made up in tests/helpers/images.ts.
 */
import { describe, expect, it } from "vitest";

import { PROFILE_PHOTO_NOTICE, PROFILE_PHOTO_NOTICE_VERSION } from "@/lib/profile-photo-notice";
import {
  MAX_PHOTO_BYTES,
  checkPhoto,
  clampCrop,
  cropRect,
  dragCrop,
  photoSize,
  sniffPhoto,
  startCrop,
  stripPngMetadata,
} from "@/lib/profile-photos";

import {
  JPEG_FRAMES,
  JPEG_SCAN,
  SECRET,
  drawnFace,
  jpeg,
  jpegFrame,
  losslessWebp,
  png,
  pngChunk,
  segment,
  webp,
} from "../../helpers/images";

const text = (bytes: Uint8Array) => Buffer.from(bytes).toString("latin1");
const words = (s: string) => Array.from(s, (c) => c.charCodeAt(0));

describe("the bytes the server takes", () => {
  it.each([
    ["jpg", jpeg(256, 256)],
    ["webp", webp(256, 256)],
    ["png", drawnFace(64, [10, 120, 90])],
  ] as const)("cleans a %s of its location, comments and colour profile", (ext, bytes) => {
    expect(text(bytes)).toContain(SECRET);
    const checked = checkPhoto(bytes);
    expect(checked).toMatchObject({ ok: true, ext });
    if (!checked.ok) return;
    const stored = text(checked.bytes);
    for (const trace of [SECRET, "Exif", "EXIF", "ICC", "Kola", "tEXt", "JFIF", "thumb"]) {
      expect(stored).not.toContain(trace);
    }
    expect(sniffPhoto(checked.bytes)).toBe(ext);
    // Clean bytes come out as they went in.
    expect(checkPhoto(checked.bytes)).toEqual(checked);
  });

  it("no longer announces a colour profile or EXIF in a WebP", () => {
    const checked = checkPhoto(webp(100, 100));
    expect(checked.ok && checked.bytes[20]).toBe(0);
  });

  it("keeps an Adobe note's own 12 bytes and a scan's restart markers", () => {
    const checked = checkPhoto(jpeg(256, 256));
    if (!checked.ok) throw new Error(checked.problem);
    const adobe = text(checked.bytes).indexOf("Adobe");
    expect([...checked.bytes.subarray(adobe - 4, adobe)]).toEqual([0xff, 0xee, 0, 14]);
    expect([...checked.bytes.subarray(adobe + 12, adobe + 14)]).toEqual([0xff, 0xc0]);
    expect(text(checked.bytes).endsWith(text(new Uint8Array(JPEG_SCAN)))).toBe(true);
  });

  it.each(Object.entries(JPEG_FRAMES))(
    "never lets a stray restart marker hide a %s JPEG's real pixels (review M1)",
    (_, frame) => {
      // Read as a segment, the restart marker's "length" is the next marker, FF E0: 65,504 bytes,
      // which lands on a small frame header planted inside a JFIF block.
      const planted = [...jpegFrame(256, 256, frame), ...JPEG_SCAN.slice(0, 10)];
      const body = [...words("JFIF\0"), ...Array<number>(65_533 - 5).fill(0)];
      planted.forEach((b, k) => (body[65_508 - 8 + k] = b));
      const crafted = new Uint8Array([
        0xff,
        0xd8,
        0xff,
        0xd0,
        ...segment(0xe0, body),
        ...jpegFrame(16_000, 16_000, frame),
        ...JPEG_SCAN,
      ]);
      expect([...crafted.subarray(65_508, 65_510)]).toEqual([0xff, frame]);
      expect(crafted.length).toBeLessThan(MAX_PHOTO_BYTES);
      expect(checkPhoto(crafted)).toEqual({ ok: false, problem: "not_image" });
      // The size reader stops at it too, on its own.
      expect(photoSize(crafted, "jpg")).toBeNull();
    },
  );

  it("refuses a restart marker between segments, and a second frame header anywhere", () => {
    const start = [0xff, 0xd8];
    const good = new Uint8Array([...start, ...jpegFrame(256, 256), ...JPEG_SCAN]);
    expect(checkPhoto(good).ok).toBe(true);
    const scanOnly = JPEG_SCAN.slice(0, -2);
    for (const parts of [
      [...jpegFrame(256, 256), 0xff, 0xd3, ...JPEG_SCAN],
      [...jpegFrame(256, 256), ...jpegFrame(9000, 9000), ...JPEG_SCAN],
      [...jpegFrame(256, 256), ...scanOnly, ...jpegFrame(9000, 9000), ...JPEG_SCAN],
    ]) {
      expect(checkPhoto(new Uint8Array([...start, ...parts])).ok).toBe(false);
    }
    for (const marker of [0x00, 0x01, 0xd0, 0xd7, 0xd8, 0xd9, 0xff]) {
      const bytes = new Uint8Array([...start, 0xff, marker, ...jpegFrame(256, 256), ...JPEG_SCAN]);
      expect(photoSize(bytes, "jpg")).toBeNull();
    }
  });

  it("refuses anything that isn't a JPEG, PNG or WebP, whatever its name says", () => {
    for (const file of [
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>',
      "GIF89a then a picture",
      "%PDF-1.7",
      "<!doctype html>",
      "\0\0\0\x18ftypheic",
    ]) {
      expect(checkPhoto(new Uint8Array(words(file)))).toEqual({ ok: false, problem: "not_image" });
    }
    expect(checkPhoto(new Uint8Array())).toEqual({ ok: false, problem: "empty" });
    // The right first bytes and nothing behind them.
    expect(checkPhoto(new Uint8Array([0xff, 0xd8, 0xff, 0xe0])).ok).toBe(false);
  });

  it("refuses a file over the limit before reading it", () => {
    const big = new Uint8Array(MAX_PHOTO_BYTES + 1);
    big.set(jpeg(256, 256));
    expect(checkPhoto(big)).toEqual({ ok: false, problem: "too_big" });
  });

  it.each([
    ["jpg", (w: number, h: number) => jpeg(w, h)],
    ["webp", (w: number, h: number) => webp(w, h)],
    ["lossless webp", losslessWebp],
    // Only the header is read, so a huge PNG needs no huge picture.
    [
      "png",
      (w: number, h: number) => {
        const bytes = png(1, 1);
        const header = pngChunk("IHDR", [
          ...[w >>> 24, w >>> 16, w >>> 8, w].map((n) => n & 0xff),
          ...[h >>> 24, h >>> 16, h >>> 8, h].map((n) => n & 0xff),
          8,
          2,
          0,
          0,
          0,
        ]);
        bytes.set(header, 8);
        return bytes;
      },
    ],
  ] as const)("counts a %s's pixels from its own header", (_, make) => {
    expect(checkPhoto(make(256, 256)).ok).toBe(true);
    expect(checkPhoto(make(512, 64)).ok).toBe(true);
    for (const [w, h] of [
      [513, 256],
      [256, 12000],
      [63, 256],
      [1, 1],
    ] as const) {
      expect(checkPhoto(make(w, h))).toEqual({ ok: false, problem: "wrong_size" });
    }
  });

  it("refuses a WebP whose two sizes disagree", () => {
    expect(checkPhoto(webp(9000, 9000, { width: 256, height: 256 })).ok).toBe(false);
    expect(checkPhoto(webp(256, 256, { width: 9000, height: 9000 })).ok).toBe(false);
  });

  it("refuses an animated or damaged PNG, and drops what follows its end", () => {
    expect(checkPhoto(png(64, 64, [pngChunk("acTL", [0, 0, 0, 2, 0, 0, 0, 0])])).ok).toBe(false);
    const damaged = png(64, 64);
    damaged[40] = damaged[40]! ^ 0xff;
    expect(stripPngMetadata(damaged)).toBeNull();
    expect(stripPngMetadata(png(64, 64).slice(0, -12))).toBeNull();
    const trailed = new Uint8Array([...png(64, 64), ...words(SECRET)]);
    expect(stripPngMetadata(trailed)).toEqual(png(64, 64));
    expect(photoSize(png(64, 80), "png")).toEqual({ width: 64, height: 80 });
  });
});

describe("the crop", () => {
  const wide = { width: 1000, height: 400 };

  it("starts on the whole short side, in the middle", () => {
    expect(cropRect(wide, startCrop(wide))).toEqual({ x: 300, y: 0, side: 400 });
  });

  it("follows a drag at the size it is shown, and stops at the edges", () => {
    // 200 screen pixels show 400 of the picture's: 50 to the right moves the square 100 left.
    const moved = dragCrop(wide, startCrop(wide), 50, 30, 200);
    expect(cropRect(wide, moved)).toEqual({ x: 200, y: 0, side: 400 });
    expect(cropRect(wide, dragCrop(wide, moved, 9999, 0, 200)).x).toBe(0);
    expect(cropRect(wide, dragCrop(wide, moved, -9999, 0, 200)).x).toBe(600);
  });

  it("zooms about its centre between 1 and 4 times, always inside the picture", () => {
    expect(cropRect(wide, { x: 500, y: 200, zoom: 2 })).toEqual({ x: 400, y: 100, side: 200 });
    expect(clampCrop(wide, { x: 500, y: 200, zoom: 99 }).zoom).toBe(4);
    expect(cropRect(wide, { x: 0, y: 0, zoom: 4 })).toEqual({ x: 0, y: 0, side: 100 });
    // Zooming back out near an edge pulls the square back in.
    expect(cropRect(wide, { x: 990, y: 390, zoom: 1 })).toEqual({ x: 600, y: 0, side: 400 });
  });
});

describe("the notice", () => {
  const said = [PROFILE_PHOTO_NOTICE.title, ...PROFILE_PHOTO_NOTICE.points].join(" ");

  it("is a draft, says it is optional, and never asks for consent", () => {
    expect(PROFILE_PHOTO_NOTICE_VERSION).toMatch(/^0\./);
    expect(said).toContain("You don't have to add one");
    expect(`${said} ${PROFILE_PHOTO_NOTICE.confirm}`).not.toMatch(/consent|agree/i);
  });

  it("says what it is for, who sees it, how to remove it and how long it stays", () => {
    for (const part of ["match faces", "can see it", "remove it", "30 days"]) {
      expect(said).toContain(part);
    }
  });
});
