import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { Suspense } from "react";

import { cleanAdminInviteToken, lookupAdminInvite } from "@/server/admin/invites";
import { ADMIN_JOIN_COOKIE, ADMIN_PATHS } from "@/server/admin/paths";
import { loadAdminState } from "@/server/admin/session";

/**
 * Slice AP.1: who may see a code page. An admin whose session needs a code (or a person holding
 * a live join link, signed in as its address); anyone else goes to sign-in, and a session that is
 * already through goes to the portal.
 */
async function CodeGateInner({
  step,
  children,
}: {
  step: "enroll" | "verify";
  children: React.ReactNode;
}) {
  const state = await loadAdminState();
  if (state.kind === "admin") redirect(ADMIN_PATHS.home);
  if (state.kind === "needs_code") {
    if (step === "enroll" && state.hasFactor) redirect(ADMIN_PATHS.verify);
    if (step === "verify" && !state.hasFactor) redirect(ADMIN_PATHS.enroll);
    return children;
  }
  if (state.kind === "not_admin") {
    const token = cleanAdminInviteToken((await cookies()).get(ADMIN_JOIN_COOKIE)?.value);
    if (token && (await lookupAdminInvite(token))) return children;
  }
  redirect(ADMIN_PATHS.signIn);
}

export function CodeGate({
  step,
  children,
}: {
  step: "enroll" | "verify";
  children: React.ReactNode;
}) {
  return (
    <Suspense fallback={<div aria-hidden className="h-40 rounded-xl bg-surface" />}>
      <CodeGateInner step={step}>{children}</CodeGateInner>
    </Suspense>
  );
}
