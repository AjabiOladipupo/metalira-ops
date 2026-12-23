import { INCIDENT_PHOTO_MAX_SIDE, MAX_INCIDENT_PHOTO_BYTES } from "./incidents";
import { openPhoto, shrinkPhoto } from "./shrink-photo";

/**
 * Makes the photo the phone queues with an incident report (slice L2.17): the longer side at most
 * 1280 px, never over the bucket's 600 KB (src/lib/shrink-photo.ts). Browser only.
 */

/** A picked or captured photo at report size, or null when the browser can't make one. */
export async function compressIncidentPhoto(file: Blob): Promise<Blob | null> {
  const bitmap = await openPhoto(file);
  if (!bitmap) return null;
  try {
    return (
      (await shrinkPhoto(bitmap, INCIDENT_PHOTO_MAX_SIDE, MAX_INCIDENT_PHOTO_BYTES))?.blob ?? null
    );
  } finally {
    bitmap.close();
  }
}
