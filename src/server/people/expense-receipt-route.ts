import "server-only";

import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { getSession } from "@/server/identity/session";
import { lookupWorkerSession } from "@/server/identity/worker-session";

import { expenseReceiptUrl } from "./expenses";

const NOT_FOUND = () => new Response("Not found", { status: 404 });

/**
 * Opens a claim's receipt: a redirect to a 60-second signed link. The database says whether this
 * person may read the claim; anything else is "Not found".
 */
export async function openExpenseReceipt(claimId: string): Promise<Response> {
  const worker = await lookupWorkerSession();
  const organisationId =
    worker.type === "worker"
      ? worker.session.organisationId
      : (await getSession())?.active?.organisationId;
  if (!organisationId) return NOT_FOUND();
  const url = await expenseReceiptUrl(await createServerSupabase(), organisationId, claimId);
  if (!url) return NOT_FOUND();
  return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store" } });
}
