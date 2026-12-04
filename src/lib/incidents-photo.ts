import { INCIDENT_PHOTO_MAX_SIDE, MAX_INCIDENT_PHOTO_BYTES } from "./incidents";
import { scaledSize } from "./punches/image-bytes";

/**
 * Makes the photo the phone queues with an incident report (slice L2.17): the longer side at most
 * 1280 px, WebP where the browser can encode it (Chrome, Android), JPEG otherwise (older Safari),
 * never over the bucket's 600 KB. Drawing on a canvas also drops the camera's EXIF data, so the
 * place a photo was taken never leaves the phone. Browser only.
 */

function toBlob(canvas: HTMLCanvasElement, type: string, quality: number): Promise<Blob | null> {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

/** A picked or captured photo at report size, or null when the browser can't make one. */
export async function compressIncidentPhoto(file: Blob): Promise<Blob | null> {
  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return null;
  }
  try {
    const size = scaledSize(bitmap.width, bitmap.height, INCIDENT_PHOTO_MAX_SIDE);
    if (size.width === 0) return null;
    const canvas = document.createElement("canvas");
    canvas.width = size.width;
    canvas.height = size.height;
    const context = canvas.getContext("2d");
    if (!context) return null;
    context.drawImage(bitmap, 0, 0, size.width, size.height);
    for (const quality of [0.75, 0.6, 0.45, 0.3]) {
      let blob = await toBlob(canvas, "image/webp", quality);
      // A browser without a WebP encoder hands back PNG: use JPEG instead.
      if (!blob || blob.type !== "image/webp") blob = await toBlob(canvas, "image/jpeg", quality);
      if (
        blob &&
        (blob.type === "image/webp" || blob.type === "image/jpeg") &&
        blob.size <= MAX_INCIDENT_PHOTO_BYTES
      ) {
        return blob;
      }
    }
    return null;
  } finally {
    bitmap.close();
  }
}
