import "server-only";

import { createAdminSupabase } from "@/server/supabase/admin";

import { BANK_VERIFICATION_BUCKET } from "./bank-verification";

/**
 * Deletes bank verification uploads that never became a document (slice 9.5): objects in the
 * private bank-verification bucket at least a day old that no bank_verification_files row names
 * (the tab closed before Send, or a refused file whose immediate delete failed), then forgets
 * started uploads over a day old. Secret key only; objects go through the Storage API. Run daily
 * by /api/cron/contract-documents, as 7.1's cost evidence sweep. Logs counts only, never paths.
 */

const MINUTES = 24 * 60;
const PASS = 500;
const MAX_PASSES = 20;

export async function runBankVerificationSweep(): Promise<{ deleted: number; forgotten: number }> {
  const admin = createAdminSupabase();
  let deleted = 0;
  for (let pass = 0; pass < MAX_PASSES; pass += 1) {
    const { data, error } = await admin.rpc("orphan_bank_verification_objects", {
      p_older_than_minutes: MINUTES,
      p_limit: PASS,
    });
    if (error) throw new Error(`Could not list orphan uploads (${error.code})`);
    const names = (data ?? []) as string[];
    if (names.length === 0) break;
    const { error: removeError } = await admin.storage.from(BANK_VERIFICATION_BUCKET).remove(names);
    if (removeError) throw new Error(`Could not delete uploads (${removeError.name})`);
    deleted += names.length;
    if (names.length < PASS) break;
  }
  const { data: forgotten, error } = await admin.rpc("prune_bank_verification_uploads", {
    p_older_than_minutes: MINUTES + 60,
  });
  if (error) throw new Error(`Could not forget old uploads (${error.code})`);
  return { deleted, forgotten: Number(forgotten ?? 0) };
}
