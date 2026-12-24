import "server-only";

import { lagosToday } from "@/lib/dates";
import { isCrossSiteRequest } from "@/lib/cross-site";
import { createServerSupabase } from "@/lib/supabase/server";
import { MutationError, runMutation } from "@/server/identity/mutate";
import { getSession } from "@/server/identity/session";
import { createAdminSupabase } from "@/server/supabase/admin";

import {
  ExportLimitError,
  companyExportFileName,
  companyExportSpec,
  writeCompanyExport,
} from "./company-export";
import { filePartSpec, writeFilePart } from "./file-parts";
import { checkExportLink, type ExportFile } from "./links";
import { streamFrom } from "./write";
import { workerExportFileName, workerExportSpec, writeWorkerExport } from "./worker-export";

/**
 * Serves a data export from its route handler (slice 9.2), as the reports' downloads
 * (src/server/reports/download.ts):
 *
 * 1. A request from another site is refused before any work.
 * 2. The person must be signed in, and the link must be one made for them in their active
 *    company, for this export, still in time (./links.ts).
 * 3. `runMutation()` checks their packs and the area; the database checks the role again, Lira,
 *    one's own record and the limits, and records the export (`begin_data_export`); the start
 *    is audited with counts only.
 * 4. The ZIP is streamed while it is written: `no-store`, an attachment, never stored. The error
 *    path logs error names only, never the request, the link or the data.
 */

function plain(message: string, status: number): Response {
  return new Response(message, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
      "cache-control": "private, no-store",
      "referrer-policy": "no-referrer",
    },
  });
}

export async function serveDataExport(request: Request, file: ExportFile): Promise<Response> {
  const from = file.kind !== "worker" ? "Settings > Data and export" : "the employee's page";
  if (isCrossSiteRequest(request)) return plain(`Start the export from ${from} in Metalira.`, 403);
  const session = await getSession();
  if (!session) return plain("Sign in to export data.", 401);
  if (!session.active) return plain("Your role can't export this data.", 403);
  const params = new URL(request.url).searchParams;
  const check = checkExportLink(
    file,
    { organisationId: session.active.organisationId, userId: session.user.id },
    { exp: params.get("exp"), sig: params.get("sig") },
  );
  if (check === "expired") {
    return plain(`This export link has expired. Start it again from ${from}.`, 410);
  }
  if (check !== "ok") {
    return plain(`This export link isn't valid for you. Start it again from ${from}.`, 403);
  }

  const supabase = await createServerSupabase();
  const ctx = {
    supabase,
    userId: session.user.id,
    organisationId: session.active.organisationId,
    role: session.active.role,
    access: session.active.access,
  };
  const madeBy = session.user.fullName?.trim() || "a manager";
  const today = lagosToday();
  try {
    if (file.kind === "company") {
      const plan = await runMutation(ctx, companyExportSpec, { withFiles: file.withFiles });
      const admin = createAdminSupabase();
      return zipResponse(
        companyExportFileName(plan.companyName, today),
        streamFrom(async (sink) => {
          await writeCompanyExport(
            { supabase, admin, organisationId: ctx.organisationId, madeBy, plan },
            sink,
          );
        }),
      );
    }
    if (file.kind === "files") {
      const plan = await runMutation(ctx, filePartSpec, { part: file.part });
      const admin = createAdminSupabase();
      return zipResponse(
        companyExportFileName(plan.companyName, today).replace(
          "-data-export-",
          `-files-${plan.part}-`,
        ),
        streamFrom(async (sink) => {
          await writeFilePart(
            { supabase, admin, organisationId: ctx.organisationId, madeBy, plan },
            sink,
          );
        }),
      );
    }
    const plan = await runMutation(ctx, workerExportSpec, { workerId: file.workerId });
    const admin = createAdminSupabase();
    return zipResponse(
      workerExportFileName(plan.staffId, today),
      streamFrom(async (sink) => {
        await writeWorkerExport(
          { supabase, admin, organisationId: ctx.organisationId, madeBy, plan },
          sink,
        );
      }),
    );
  } catch (error) {
    if (error instanceof ExportLimitError) return plain(error.message, 429);
    if (error instanceof MutationError) {
      if (error.code === "unauthenticated") return plain("Sign in to export data.", 401);
      if (error.code === "forbidden") return plain(error.message, 403);
      if (error.code === "invalid") return plain(error.message, 400);
    }
    console.error(
      "data_export.start_failed:",
      error instanceof MutationError && error.cause instanceof Error
        ? error.cause.name
        : error instanceof Error
          ? error.name
          : "unknown error",
    );
    return plain("The export couldn't start. Try again in a minute.", 500);
  }
}

function zipResponse(fileName: string, body: ReadableStream<Uint8Array>): Response {
  return new Response(body, {
    status: 200,
    headers: {
      "content-type": "application/zip",
      "content-disposition": `attachment; filename="${fileName}"`,
      "cache-control": "private, no-store, max-age=0",
      pragma: "no-cache",
      "x-content-type-options": "nosniff",
      "referrer-policy": "no-referrer",
    },
  });
}
