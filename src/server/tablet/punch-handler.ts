import "server-only";

import { after } from "next/server";

import { errorSummary } from "@/lib/observability/scrub";
import { notifyCompanyThrottled } from "@/server/identity/sign-in-alerts";
import { databaseSignInStore } from "@/server/identity/worker-sign-in";
import { createAdminSupabase } from "@/server/supabase/admin";
import { deviceContext, fromTabletPage } from "./device";
import { runTabletPunch } from "./punch";
import { answer, updating } from "./respond";

/** One queued clock-in or clock-out from a shared tablet (slice 3.4). Form data, never cached. */
export async function tabletPunch(request: Request) {
  if (!fromTabletPage(request)) return answer({ error: "forbidden" }, 403);
  if (await updating()) return answer({ error: "updating" }, 503);
  if (Number(request.headers.get("content-length") ?? 0) > 400 * 1024) {
    return answer({ error: "invalid" }, 413);
  }
  try {
    const admin = createAdminSupabase({ channel: "worker_app" });
    const context = await deviceContext(admin);
    if (!context) return answer({ result: "unknown" });
    if (context.state === "off") return answer({ result: "off" });
    if (context.state === "paused") return answer({ result: "later", reason: "paused" });
    const form = await request.formData();
    const photo = form.get("photo");
    const fields: Record<string, unknown> = {};
    for (const [key, value] of form) if (typeof value === "string") fields[key] = value;
    const result = await runTabletPunch(
      admin,
      {
        deviceId: context.deviceId,
        secretHash: context.secretHash,
        organisationId: context.organisation_id,
        companyCode: context.company_code,
      },
      fields,
      photo instanceof Blob ? photo : null,
      databaseSignInStore(admin, "tablet"),
      (organisationId) => after(() => notifyCompanyThrottled(organisationId)),
    );
    return answer(result);
  } catch (error) {
    console.error("tablet.punch_failed:", errorSummary(error));
    return answer({ error: "failed" }, 500);
  }
}
