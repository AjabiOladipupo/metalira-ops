import { NextResponse } from "next/server";

import { createServerSupabase } from "@/lib/supabase/server";
import { purchaseQuoteUrl } from "@/server/business/purchases";
import { getSession } from "@/server/identity/session";

/** Opens a request's quote by a 60-second link; anything else is "Not found". */
export async function GET(_request: Request, ctx: RouteContext<"/app/purchases/quote/[id]">) {
  const { id } = await ctx.params;
  const organisationId = (await getSession())?.active?.organisationId;
  const url = organisationId
    ? await purchaseQuoteUrl(await createServerSupabase(), organisationId, id)
    : null;
  if (!url) return new Response("Not found", { status: 404 });
  return NextResponse.redirect(url, { status: 303, headers: { "Cache-Control": "no-store" } });
}
