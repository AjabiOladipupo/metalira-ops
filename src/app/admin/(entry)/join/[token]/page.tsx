import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { ADMIN_ROLE_LABELS } from "@/lib/admin/roles";
import { formatDateTime } from "@/lib/dates";
import { cleanAdminInviteToken, lookupAdminInvite } from "@/server/admin/invites";
import { ADMIN_PATHS } from "@/server/admin/paths";

import { JoinCreateLoginForm, JoinSignInForm } from "./join-forms";

export const metadata: Metadata = { title: "Join the admin portal" };

/**
 * Slice AP.1: an admin invite's link. With a login, the person signs in with its password; with
 * none, they choose a name and password. Then the code step, which accepts the invite.
 */
async function JoinInner({ params }: { params: Promise<{ token: string }> }) {
  const { token: raw } = await params;
  const token = cleanAdminInviteToken(raw);
  const invite = token ? await lookupAdminInvite(token) : null;
  if (!token || !invite || invite.workerLogin) {
    return (
      <div className="flex flex-col gap-3">
        <p className="m-0 rounded-lg border border-foreground bg-surface px-3 py-2.5 text-sm">
          This link has expired, was used or was cancelled. Ask a Metalira owner admin for a new
          invite.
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
      {invite.hasLogin ? <JoinSignInForm token={token} /> : <JoinCreateLoginForm token={token} />}
    </div>
  );
}

export default function AdminJoinPage({ params }: PageProps<"/admin/join/[token]">) {
  return (
    <>
      <div className="flex flex-col gap-1.5">
        <h1 className="m-0 type-h1">Join the admin portal</h1>
        <p className="m-0 type-body-lg text-fg-muted">
          Sign in, then set up a code from an authenticator app to finish.
        </p>
      </div>
      <Suspense fallback={<div aria-hidden className="h-48 rounded-xl bg-surface" />}>
        <JoinInner params={params} />
      </Suspense>
    </>
  );
}
