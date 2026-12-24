import type { Metadata } from "next";
import Link from "next/link";
import { Suspense } from "react";

import { BackLink } from "@/components/back-link";
import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { INVITE_OTHER_EMAIL } from "@/lib/auth/google";
import { SIGN_IN_PATH, TEAM_JOIN_PATH } from "@/lib/auth/routes";
import { ROLE_LABELS } from "@/lib/roles";
import { teamInvitePath } from "@/lib/team";
import { lagosDate } from "@/lib/worker-invites";
import { createServerSupabase } from "@/lib/supabase/server";
import { invitePasswordStepFor } from "@/server/identity/invite-password";
import { getPageSession } from "@/server/identity/session";
import { redirectIfCodeOwed } from "@/server/identity/two-step";
import { signOutForInviteAction } from "@/server/identity/team-actions";
import { lookupTeamInvite } from "@/server/identity/team-invite-lookup";

import { GoogleOption } from "../../google-option";

import { AcceptForm, JoinSignUpForm } from "./join-forms";

// The token is in the path: keep it out of Referer headers and search engines.
export const metadata: Metadata = {
  title: "Join your team",
  referrer: "no-referrer",
  robots: { index: false, follow: false },
};

const STATE_MESSAGES = {
  invalid: "This invite link is not valid. Check you copied the whole link from the email.",
  unavailable: "We couldn't check this invite just now. Try again in a minute.",
  accepted: "This invite has already been used. If it was you, sign in to open the app.",
  revoked: "This invite was cancelled. Ask the person who invited you for a new one.",
  expired: "This invite has expired. Ask the person who invited you to send it again.",
} as const;

function Heading({ eyebrow, title, body }: { eyebrow: string; title: string; body?: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">{eyebrow}</span>
      <h1 className="m-0 type-h1">{title}</h1>
      {body ? <p className="m-0 type-body-lg text-fg-muted">{body}</p> : null}
    </div>
  );
}

async function Join({ token, error }: { token: string; error: string | null }) {
  const invite = await lookupTeamInvite(token);
  if (invite.state !== "pending") {
    return (
      <>
        <Heading
          eyebrow="Team invite"
          title={
            "organisationName" in invite
              ? `Join ${invite.organisationName}`
              : invite.state === "unavailable"
                ? "We couldn't check this invite"
                : "This invite can't be used"
          }
        />
        <FormAlert message={STATE_MESSAGES[invite.state]} />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={SIGN_IN_PATH}>Go to sign in</Link>
        </Button>
      </>
    );
  }

  const role = invite.roleLabel;
  const who = invite.inviterName ?? `Someone at ${invite.organisationName}`;
  const path = teamInvitePath(token);
  const session = await getPageSession();
  const intro = (
    <Heading
      eyebrow="Team invite"
      title={`Join ${invite.organisationName}`}
      body={`${who} invited ${invite.email} to join as ${role}. The invite works until ${lagosDate(invite.expiresAt)}.`}
    />
  );

  // Slice GS.1: a Google sign-in with another address was signed out and sent back here.
  const googleRefusal =
    error === "google_email" ? (
      <FormAlert
        message={`${INVITE_OTHER_EMAIL}. Use the Google account for ${invite.email}, or sign in another way.`}
      />
    ) : null;

  if (!session) {
    return (
      <>
        {intro}
        {googleRefusal}
        <Suspense fallback={null}>
          <GoogleOption intent="join" next={path} />
        </Suspense>
        <section aria-labelledby="join-sign-in" className="flex flex-col gap-3">
          <h2 id="join-sign-in" className="m-0 type-h3">
            Already have an account?
          </h2>
          <p className="m-0 text-sm text-fg-muted">Sign in with {invite.email}, then accept.</p>
          <Button asChild className="h-11 self-start rounded-lg px-5">
            <Link href={`${SIGN_IN_PATH}?next=${encodeURIComponent(path)}`}>Sign in to accept</Link>
          </Button>
        </section>
        <section
          aria-labelledby="join-sign-up"
          className="flex flex-col gap-4 border-t border-line pt-5"
        >
          <h2 id="join-sign-up" className="m-0 type-h3">
            New to Metalira Ops?
          </h2>
          <JoinSignUpForm token={token} email={invite.email} />
        </section>
      </>
    );
  }

  // Slice 2.6a: a sign-in that owes a two-step code can't accept anything yet.
  await redirectIfCodeOwed(`${TEAM_JOIN_PATH}/${token}`);
  const signedInAs = session.user.email.toLowerCase();
  if (signedInAs !== invite.email) {
    return (
      <>
        {intro}
        <FormAlert
          message={`You are signed in as ${session.user.email}. This invite is for ${invite.email}: sign out, then sign in or create an account with that address.`}
        />
        <form action={signOutForInviteAction}>
          <input type="hidden" name="token" value={token} />
          <Button type="submit" className="h-11 rounded-lg px-5">
            Sign out and switch account
          </Button>
        </form>
      </>
    );
  }

  const existing = session.memberships.find((m) => m.organisationId === invite.organisationId);
  if (existing) {
    return (
      <>
        {intro}
        <FormAlert
          message={
            existing.role === "worker"
              ? `Your sign-in is a worker's at ${invite.organisationName}, so it can't also be a manager's. Ask ${who} to invite another email address.`
              : `You are already a member of ${invite.organisationName} (${ROLE_LABELS[existing.role]}).`
          }
        />
        {existing.role !== "worker" ? (
          <Button asChild className="h-11 self-start rounded-lg px-5">
            <Link href="/app">Open the app</Link>
          </Button>
        ) : null}
      </>
    );
  }

  // After an email link (no password yet, or one somebody else may have chosen): set one first.
  const step = await invitePasswordStepFor(await createServerSupabase());
  if (step === "use_email_link") {
    return (
      <>
        {intro}
        <FormAlert message="Your password was set before your email address was confirmed, so it can't be used to join. For your safety, sign in with the link we email you and choose your password there, then accept." />
        <form action={signOutForInviteAction}>
          <input type="hidden" name="token" value={token} />
          <Button type="submit" className="h-11 rounded-lg px-5">
            Sign out and use an email link
          </Button>
        </form>
      </>
    );
  }
  const needsPassword = step === "set_password";
  return (
    <>
      {intro}
      <AcceptForm
        token={token}
        organisationName={invite.organisationName}
        role={role}
        needsPassword={needsPassword}
      />
    </>
  );
}

function JoinSkeleton() {
  return (
    <div aria-hidden className="flex flex-col gap-3">
      <span className="h-3 w-24 rounded bg-surface" />
      <span className="h-9 w-56 rounded bg-surface" />
      <span className="h-4 w-80 max-w-full rounded bg-surface" />
      <span className="h-11 w-40 rounded-lg bg-surface" />
    </div>
  );
}

/**
 * /join/[token]: a manager (or owner) invited from Settings → Team signs in, or confirms the
 * invited address by email link and then chooses a password, then accepts and joins the company
 * with the invited role (slices 1.12, 1.13).
 */
export default function JoinPage({ params, searchParams }: PageProps<"/join/[token]">) {
  return (
    <>
      {/* Outside Suspense so it is in the first paint and nothing shifts when the invite loads.
          The negative bottom margin keeps it 6px above the eyebrow despite the column's gap. */}
      <BackLink href="/" label="home" className="-mt-2 -mb-[26px]" />
      <Suspense fallback={<JoinSkeleton />}>
        {Promise.all([params, searchParams]).then(([{ token }, query]) => (
          <Join token={token} error={typeof query.error === "string" ? query.error : null} />
        ))}
      </Suspense>
    </>
  );
}
