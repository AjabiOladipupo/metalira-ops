import "server-only";

import { NextResponse } from "next/server";
import { z } from "zod";

import { EXPENSE_RECEIPTS_BUCKET } from "@/lib/expenses";
import { createAdminSupabase } from "@/server/supabase/admin";
import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";

const NOT_FOUND = () => new Response("Not found", { status: 404 });

/**
 * The receipt of a claim someone is asked about as a stand-in (slice 4.2b): a redirect to a
 * 60-second signed link. The database says whether it is theirs to see.
 */
export async function openStandInReceipt(claimId: string, standInId: string | null) {
  const organisationId = (await getSession())?.active?.organisationId;
  const ids = z.object({ claimId: z.uuid(), standInId: z.uuid() }).safeParse({ claimId, standInId });
  if (!organisationId || !ids.success) return NOT_FOUND();
  const supabase = await createServerSupabase();
  const { data: path, error } = await supabase.rpc("stand_in_receipt_path", {
    p_organisation_id: organisationId,
    p_stand_in_id: ids.data.standInId,
    p_claim_id: ids.data.claimId,
  });
  if (error || !path) return NOT_FOUND();
  const signed = await createAdminSupabase()
    .storage.from(EXPENSE_RECEIPTS_BUCKET)
    .createSignedUrl(path, 60);
  if (!signed.data?.signedUrl) return NOT_FOUND();
  return NextResponse.redirect(signed.data.signedUrl, {
    status: 303,
    headers: { "Cache-Control": "no-store" },
  });
}
