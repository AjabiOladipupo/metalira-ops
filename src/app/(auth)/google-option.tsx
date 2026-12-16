import { cookies } from "next/headers";
import { connection } from "next/server";

import { GoogleButton, OrDivider } from "@/components/google-button";
import type { GoogleIntent } from "@/lib/auth/google";
import { GOOGLE_TEST_COOKIE, googleEnabled } from "@/server/identity/google";

/**
 * Slice GS.1: "Continue with Google" and the "or" under it, only while the server-only switch is
 * on. Request-time (connection), so the switch is read when the page is served, not at build.
 * Render inside <Suspense>.
 */
export async function GoogleOption({
  intent,
  next,
}: {
  intent: GoogleIntent;
  next?: Promise<string | null> | string | null;
}) {
  await connection();
  if (!googleEnabled((await cookies()).get(GOOGLE_TEST_COOKIE)?.value)) return null;
  return (
    <div className="flex flex-col gap-5">
      <GoogleButton intent={intent} next={await next} />
      <OrDivider />
    </div>
  );
}
