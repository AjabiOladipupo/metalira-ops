import "server-only";

import { JOB_NAMES, type JobName } from "@/lib/admin/jobs";
import { isCronRequest } from "@/server/people/imports/sweep";
import { createAdminSupabase } from "@/server/supabase/admin";

/**
 * Slice AP.4: each daily job records its run for the admin portal's system health page
 * (private.platform_job_runs: started, finished, ok, the HTTP status and a counts-only summary).
 * `cronRoute` wraps a cron route's handler without changing it: a request that isn't the cron's
 * (no or wrong CRON_SECRET) goes straight to the handler, which answers its empty 404, and nothing
 * is recorded. Recording never fails or slows the job: every call is caught and logged by name.
 */

type Handler = (request: Request) => Promise<Response>;

/** Numbers and true/false only, one level of nesting flattened ("emails.sent"), at most 40. */
export function jobSummary(body: unknown): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  if (typeof body !== "object" || body === null || Array.isArray(body)) return out;
  const add = (key: string, value: unknown) => {
    if (Object.keys(out).length >= 40) return;
    if (!/^[A-Za-z][A-Za-z0-9_.]{0,59}$/.test(key)) return;
    if (typeof value === "boolean") out[key] = value;
    else if (typeof value === "number" && Number.isFinite(value)) out[key] = value;
  };
  for (const [key, value] of Object.entries(body as Record<string, unknown>)) {
    if (typeof value === "object" && value !== null && !Array.isArray(value)) {
      for (const [inner, v] of Object.entries(value as Record<string, unknown>)) {
        add(`${key}.${inner}`, v);
      }
    } else {
      add(key, value);
    }
  }
  return out;
}

function logFailure(step: string, error: unknown): void {
  console.error(`ops.job_run_${step}_failed:`, error instanceof Error ? error.name : "unknown");
}

/** The secret-key client, or null when the server isn't configured (no record, nothing logged). */
function adminOrNull() {
  try {
    return createAdminSupabase({ channel: "system" });
  } catch {
    return null;
  }
}

async function startRun(job: JobName): Promise<string | null> {
  const admin = adminOrNull();
  if (!admin) return null;
  try {
    const { data, error } = await admin.rpc("platform_job_run_start", { p_job: job });
    if (error) {
      console.error("ops.job_run_start_failed:", `code ${error.code}`);
      return null;
    }
    return typeof data === "string" ? data : null;
  } catch (error) {
    logFailure("start", error);
    return null;
  }
}

async function finishRun(id: string, ok: boolean, status: number, summary: object): Promise<void> {
  const admin = adminOrNull();
  if (!admin) return;
  try {
    const { error } = await admin.rpc("platform_job_run_finish", {
      p_id: id,
      p_ok: ok,
      p_http_status: status,
      p_summary: summary as never,
    });
    if (error) console.error("ops.job_run_finish_failed:", `code ${error.code}`);
  } catch (error) {
    logFailure("finish", error);
  }
}

/** A cron route's GET, recording its run. The handler itself is unchanged. */
export function cronRoute(job: JobName, handler: Handler): Handler {
  if (!JOB_NAMES.includes(job)) throw new Error("Unknown job");
  return async (request: Request) => {
    if (!isCronRequest(request.headers.get("authorization"))) return handler(request);
    const runId = await startRun(job);
    let response: Response;
    try {
      response = await handler(request);
    } catch (error) {
      if (runId) await finishRun(runId, false, 500, {});
      throw error;
    }
    if (runId) {
      let summary: object = {};
      try {
        summary = jobSummary(await response.clone().json());
      } catch {
        summary = {};
      }
      const body = summary as Record<string, unknown>;
      const ok = response.ok && body.ok !== false;
      await finishRun(runId, ok, response.status, summary);
    }
    return response;
  };
}
