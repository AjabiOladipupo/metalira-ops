import "server-only";

import { errorSummary } from "@/lib/observability/scrub";
import { createAdminSupabase } from "@/server/supabase/admin";

/** Where the picture on each ID card is kept: a copy, never the profile picture's own file. */
export const ID_CARD_PHOTOS_BUCKET = "id-card-photos";

const SWEEP = 500;

/**
 * Deletes the pictures of cards that stopped, and of leavers' and expired cards after 30 days. The
 * database names them, so a file is never deleted while its card works. Runs every day, and
 * straight after a card stops.
 */
export async function runIdCardPhotoSweep(): Promise<{ deleted: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < 10; pass += 1) {
    const { data, error } = await admin.rpc("id_card_files_to_delete", { p_limit: SWEEP });
    if (error) {
      throw new Error(`Could not list ID card pictures to delete (${error.code})`, { cause: error });
    }
    if (data.length === 0) break;
    const removed = await admin.storage
      .from(ID_CARD_PHOTOS_BUCKET)
      .remove(data.map((f) => f.photo_path));
    if (removed.error) throw new Error("Could not delete ID card pictures");
    deleted += data.length;
    if (data.length < SWEEP) break;
  }
  return { deleted };
}

/** The same, where a failure must not undo what the person did: the daily job tries again. */
export async function deleteStoppedCardPhotos(): Promise<void> {
  try {
    await runIdCardPhotoSweep();
  } catch (error) {
    console.error("people.id_card_sweep_failed:", errorSummary(error));
  }
}
