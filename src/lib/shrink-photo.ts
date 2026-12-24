import { scaledSize } from "./punches/image-bytes";

/**
 * Draws a chosen picture smaller, on the device, before it is sent (incident photos, slice L2.17;
 * team chat, 14.4a). WebP where the browser can write it (Chrome, Android), JPEG otherwise (older
 * Safari). Drawing it again also leaves behind everything the camera wrote, so where it was taken
 * never leaves the phone. Browser only.
 */

export function openPhoto(file: Blob): Promise<ImageBitmap | null> {
  return createImageBitmap(file).catch(() => null);
}

const toBlob = (canvas: HTMLCanvasElement, type: string, quality: number) =>
  new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, quality));

export interface SmallerPhoto {
  blob: Blob;
  ext: "webp" | "jpg";
  width: number;
  height: number;
}

/** The picture with its longer side at most `maxSide`, under `maxBytes`; null when it can't be made. */
export async function shrinkPhoto(
  bitmap: ImageBitmap,
  maxSide: number,
  maxBytes: number,
  qualities: readonly number[] = [0.75, 0.6, 0.45, 0.3],
  /** JPEG only, where the store takes no WebP (staff documents, slice 2.1). */
  jpegOnly = false,
): Promise<SmallerPhoto | null> {
  const size = scaledSize(bitmap.width, bitmap.height, maxSide);
  if (size.width === 0) return null;
  const canvas = document.createElement("canvas");
  canvas.width = size.width;
  canvas.height = size.height;
  const context = canvas.getContext("2d");
  if (!context) return null;
  // A see-through picture gets white behind it: JPEG would make that black.
  context.fillStyle = "#fff";
  context.fillRect(0, 0, size.width, size.height);
  context.imageSmoothingQuality = "high";
  context.drawImage(bitmap, 0, 0, size.width, size.height);
  try {
    for (const quality of qualities) {
      let blob = jpegOnly ? null : await toBlob(canvas, "image/webp", quality);
      // A browser that can't write WebP hands back PNG.
      if (blob?.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
      if (!blob || blob.size > maxBytes) continue;
      if (blob.type === "image/webp") return { blob, ext: "webp", ...size };
      if (blob.type === "image/jpeg") return { blob, ext: "jpg", ...size };
    }
    return null;
  } finally {
    // Safari keeps a canvas's memory until it is made empty.
    canvas.width = 0;
    canvas.height = 0;
  }
}
