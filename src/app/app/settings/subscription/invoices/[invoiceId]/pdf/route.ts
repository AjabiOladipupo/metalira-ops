import { z } from "zod";

import { canSeeArea, hasAnyPack } from "@/lib/access";
import { lagosToday } from "@/lib/dates";
import { createServerSupabase } from "@/lib/supabase/server";
import { subscriptionInvoicePdf } from "@/server/billing/subscription-pdf";
import { SUBSCRIPTION_READERS } from "@/server/billing/subscriptions";
import { getSession } from "@/server/identity/session";

/**
 * Downloads one of Metalira's subscription invoices as a PDF (slice 9.4): owners, super admins and
 * Finance of the active company, Settings shown. Read under the person's own RLS and made on
 * click: never stored, `no-store`, saved as an attachment. Nothing is logged.
 */

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "private, no-store" },
  });
}

export async function GET(
  _request: Request,
  { params }: { params: Promise<{ invoiceId: string }> },
) {
  const session = await getSession();
  if (!session) return plain("Sign in to download invoices.", 401);
  const active = session.active;
  if (
    !active ||
    !hasAnyPack(active.access, SUBSCRIPTION_READERS) ||
    !canSeeArea(active.access, "settings")
  ) {
    return plain("Your role can't download subscription invoices.", 403);
  }
  const { invoiceId } = await params;
  if (!z.uuid().safeParse(invoiceId).success) return plain("That invoice wasn't found.", 404);
  let file;
  try {
    const supabase = await createServerSupabase();
    file = await subscriptionInvoicePdf(supabase, active.organisationId, invoiceId, lagosToday());
  } catch (error) {
    console.error("subscription.pdf_failed:", error instanceof Error ? error.name : "unknown");
    return plain("The PDF couldn't be made. Try again in a minute.", 500);
  }
  if (!file) return plain("That invoice wasn't found.", 404);
  return new Response(file.bytes as BodyInit, {
    status: 200,
    headers: {
      "content-type": "application/pdf",
      "content-disposition": `attachment; filename="${file.fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
