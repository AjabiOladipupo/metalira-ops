import "server-only";

import { errorSummary } from "@/lib/observability/scrub";
import { createAdminSupabase } from "@/server/supabase/admin";
import { deviceContext, fromTabletPage, setDeviceCookie } from "./device";
import { devicePublicKey } from "./keys";
import { answer, updating } from "./respond";

/** Whether this tablet may still be used, and what to show on it (slice 3.4). */
export async function tabletStatus(request: Request) {
  if (!fromTabletPage(request)) return answer({ error: "forbidden" }, 403);
  if (await updating()) return answer({ error: "updating" }, 503);
  try {
    const context = await deviceContext(createAdminSupabase({ channel: "worker_app" }));
    // Only a tablet the database knows to be switched off clears itself (it keeps the queue otherwise).
    if (!context) return answer({ state: "unknown" });
    if (context.state === "off") return answer({ state: "off" });
    await setDeviceCookie(context.deviceId, context.secret);
    return answer({
      state: context.state,
      info: {
        deviceId: context.deviceId,
        organisationId: context.organisation_id,
        organisationName: context.organisation_name,
        siteName: context.site_name,
        deviceName: context.device_name,
        publicKey: devicePublicKey(context.deviceId),
      },
    });
  } catch (error) {
    console.error("tablet.status_failed:", errorSummary(error));
    return answer({ error: "failed" }, 500);
  }
}
