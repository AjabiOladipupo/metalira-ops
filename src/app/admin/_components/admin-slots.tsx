import { Suspense } from "react";

import { ADMIN_ROLE_LABELS } from "@/lib/admin/roles";
import { adminSignOutAction } from "@/server/admin/actions";
import { requireAdmin } from "@/server/admin/session";

/**
 * Slice AP.1: the session-dependent parts of the portal shell, each behind its own Suspense
 * boundary (cacheComponents). requireAdmin() is cached per request, so they share one check.
 */

async function AdminGateInner({ children }: { children: React.ReactNode }) {
  await requireAdmin("read");
  return children;
}

/** Signed in as an admin at aal2, else a redirect. Every portal page sits inside it. */
export function AdminGate({ children }: { children: React.ReactNode }) {
  return (
    <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
      <AdminGateInner>{children}</AdminGateInner>
    </Suspense>
  );
}

async function AdminUserInner() {
  const session = await requireAdmin("read");
  return (
    <div className="flex min-w-0 flex-col gap-2">
      <div className="flex min-w-0 flex-col">
        <span className="truncate text-sm font-medium" title={session.email}>
          {session.email}
        </span>
        <span className="type-caption text-fg-muted">{ADMIN_ROLE_LABELS[session.role]}</span>
      </div>
      <form action={adminSignOutAction}>
        <button
          type="submit"
          className="rounded-md border border-line px-3 py-1.5 text-sm font-medium hover:bg-surface"
        >
          Sign out
        </button>
      </form>
    </div>
  );
}

export function AdminUser() {
  return (
    <Suspense fallback={<div aria-hidden className="h-14 rounded-md bg-surface" />}>
      <AdminUserInner />
    </Suspense>
  );
}
