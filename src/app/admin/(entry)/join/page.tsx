import type { Metadata } from "next";
import { cookies } from "next/headers";
import Link from "next/link";
import { Suspense } from "react";

import { ADMIN_ROLE_LABELS } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { cleanAdminInviteToken, lookupAdminInvite } from "@/server/admin/invites";
import { ADMIN_JOIN_COOKIE, ADMIN_PATHS } from "@/server/admin/paths";

import { JoinCreateLoginForm, JoinSignInForm } from "./join-forms";

// The invite's token never sits in this page's address, but keep Referer headers empty anyway.
export const metadata: Metadata = {
  title: "Join the admin portal",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

/**
 * Slice AP.1: an admin invite, opened from its emailed link (/admin/join/<token> put the token
 * in an httpOnly cookie and sent the browser here). With a login, the person signs in with its
 * password; with none, they choose a name and password. Then the code step accepts the invite.
 */
async function JoinInner() {
  const token = cleanAdminInviteToken((await cookies()).get(ADMIN_JOIN_COOKIE)?.value);
  const invite = token ? await lookupAdminInvite(token) : null;
  if (!invite || invite.workerLogin) {
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 rounded-lg border border-foreground bg-surface px-3 py-2.5 text-sm">
          This link has expired, was used or was cancelled. Open the newest invite email again, or
          ask a Metalira owner admin for a new invite.
        </p>
        <Link href={ADMIN_PATHS.signIn} className="text-sm">
          Go to admin sign-in
        </Link>
      </div>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      <dl className="m-0 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-xl border border-line p-4 text-sm">
        <dt className="text-fg-muted">Email</dt>
        <dd className="m-0 break-all">{invite.email}</dd>
        <dt className="text-fg-muted">Role</dt>
        <dd className="m-0">{ADMIN_ROLE_LABELS[invite.role]}</dd>
        <dt className="text-fg-muted">Link works until</dt>
        <dd className="m-0">{formatDateTime(invite.expiresAt)}</dd>
      </dl>
      {invite.hasLogin ? <JoinSignInForm /> : <JoinCreateLoginForm />}
    </div>
  );
}

export default function AdminJoinPage() {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Join the admin portal</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Sign in, then set up a code from an authenticator app to finish.
        </p>
      </div>
      <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
        <JoinInner />
      </Suspense>
    </>
  );
}
