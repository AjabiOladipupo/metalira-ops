import { adminCan } from "@/lib/admin/roles";
import { adminRefusalMessage } from "@/lib/admin/refusals";
import { createServerSupabase } from "@/lib/supabase/server";
import { customerExportPages, customerFilters } from "@/server/admin/customers";
import {
  csvLineOf,
  customerCsvFileName,
  customerCsvRow,
  customerCsvStart,
  exportFetchAllowed,
} from "@/server/admin/customers-csv";
import { loadAdminState } from "@/server/admin/session";

/**
 * Slice AP.4: the customer list as CSV, with the list's filters (the test-account filter
 * included). Any admin who reads the portal; logged as `customers.exported` with the filters, 10
 * an hour an admin (MLPX2), both by the database before the first row. Streamed page by page.
 * Counts and company details only: no owner's name or address. Never cached.
 */

export const maxDuration = 60;

function first(value: string | null): string | undefined {
  return value ?? undefined;
}

function plain(status: number, message: string): Response {
  return new Response(message, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" },
  });
}

export async function GET(request: Request): Promise<Response> {
  // Review L4: only from the portal's own pages.
  if (!exportFetchAllowed(request.headers.get("sec-fetch-site"))) {
    return plain(403, "Export the list from the customers page.");
  }
  const state = await loadAdminState();
  if (state.kind !== "admin" || !adminCan(state.session.role, "read")) {
    return new Response(null, { status: 404 });
  }
  const params = new URL(request.url).searchParams;
  const filters = customerFilters.parse({
    q: first(params.get("q")),
    status: first(params.get("status")),
    plan: first(params.get("plan")),
    type: first(params.get("type")),
    risk: first(params.get("risk")),
  });
  const supabase = await createServerSupabase();
  const { error } = await supabase.rpc("platform_admin_customers_export_begin", {
    p_filters: {
      ...(filters.q ? { q: filters.q } : {}),
      ...(filters.status ? { status: filters.status } : {}),
      ...(filters.plan ? { plan: filters.plan } : {}),
      ...(filters.type ? { type: filters.type } : {}),
      ...(filters.risk ? { risk: "1" } : {}),
    },
  });
  if (error) {
    return plain(error.code === "MLPX2" ? 429 : 403, adminRefusalMessage(error.code));
  }

  const encoder = new TextEncoder();
  const pages = customerExportPages(filters, supabase);
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(encoder.encode(customerCsvStart()));
    },
    async pull(controller) {
      try {
        const next = await pages.next();
        if (next.done) {
          controller.close();
          return;
        }
        controller.enqueue(
          encoder.encode(next.value.map((r) => csvLineOf(customerCsvRow(r))).join("")),
        );
      } catch (e) {
        console.error("admin.customers_export_failed:", e instanceof Error ? e.name : "unknown");
        controller.error(new Error("export failed"));
      }
    },
    async cancel() {
      await pages.return(undefined);
    },
  });
  const today = new Date(Date.now() + 60 * 60 * 1000).toISOString().slice(0, 10);
  return new Response(stream, {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="${customerCsvFileName(today)}"`,
      "Cache-Control": "no-store",
      "X-Robots-Tag": "noindex",
    },
  });
}
