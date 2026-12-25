import { headers } from "next/headers";
import { z } from "zod";

import { normaliseCode, CODE_LENGTH } from "@/lib/tablet/shared";
import { errorSummary } from "@/lib/observability/scrub";
import { clientIp, ipKey } from "@/server/identity/worker-sign-in";
import { createAdminSupabase } from "@/server/supabase/admin";
import { fromTabletPage, setDeviceCookie } from "@/server/tablet/device";
import { codeHash, devicePublicKey, newSecret, secretHash } from "@/server/tablet/keys";
import { answer, updating } from "@/server/tablet/route";

/**
 * A tablet uses its one-time code (slice 3.4). It gets its secret once, as a cookie only this server
 * can read; the database keeps the hash. At most 10 tries in 15 minutes from one address.
 */

const schema = z.object({
  code: z.string().max(32).transform(normaliseCode).pipe(z.string().length(CODE_LENGTH)),
});

export async function POST(request: Request) {
  if (!fromTabletPage(request)) return answer({ error: "forbidden" }, 403);
  if (await updating()) return answer({ error: "updating" }, 503);
  const parsed = schema.safeParse(await request.json().catch(() => null));
  if (!parsed.success) return answer({ error: "invalid" }, 400);
  try {
    const admin = createAdminSupabase({ channel: "worker_app" });
    const secret = newSecret();
    const { data, error } = await admin
      .rpc("claim_tablet", {
        p_code_hash: codeHash(parsed.data.code),
        p_secret_hash: secretHash(secret),
        p_ip_key: ipKey(`tablet-code:${clientIp(await headers()) ?? ""}`),
      })
      .single();
    if (error || !data) throw new Error(`claim: ${error?.code ?? "no row"}`);
    if (data.outcome === "too_many") return answer({ error: "too_many" }, 429);
    if (data.outcome !== "ok" || !data.device_id) return answer({ error: "invalid" }, 400);
    await setDeviceCookie(data.device_id, secret);
    const context = await admin
      .rpc("tablet_context", { p_device_id: data.device_id, p_secret_hash: secretHash(secret) })
      .single();
    if (context.error) throw new Error(`context: ${context.error.code}`);
    return answer({
      info: {
        deviceId: data.device_id,
        organisationId: data.organisation_id,
        organisationName: context.data.organisation_name,
        siteName: context.data.site_name,
        deviceName: context.data.device_name,
        publicKey: devicePublicKey(data.device_id),
      },
    });
  } catch (error) {
    console.error("tablet.register_failed:", errorSummary(error));
    return answer({ error: "failed" }, 500);
  }
}
