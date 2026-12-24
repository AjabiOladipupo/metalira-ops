import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";

import { FormAlert } from "@/components/form";
import { Button } from "@/components/ui/button";
import { passwordTrusted, PASSWORD_SET_AT_KEY } from "@/lib/auth/amr";
import { SET_PASSWORD_PATH, SIGN_IN_PATH, safeNextPath } from "@/lib/auth/routes";
import { twoStepHref } from "@/lib/auth/two-step";
import { createServerSupabase } from "@/lib/supabase/server";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { ACCOUNT_PATH } from "@/lib/auth/google";
import { sessionFromEmailLink } from "@/server/identity/claims";
import { sessionFromGoogle } from "@/server/identity/google";
import { legalDocumentApproved } from "@/server/legal/approved";
import { supabaseWantsCode } from "@/server/identity/two-step";
import { sendSetPasswordLinkAction } from "@/server/identity/password-actions";

import { SetPasswordForm } from "./set-password-form";

export const metadata: Metadata = {
  title: "Choose a password",
  robots: { index: false, follow: false },
};

function Heading({ body }: { body: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">Your account</span>
      <h1 className="m-0 type-h1">Choose a password</h1>
      <p className="m-0 type-body-lg text-fg-muted">{body}</p>
    </div>
  );
}

async function SetPassword({ next }: { next: string }) {
  // Request-time only: reads the session (and the Auth client reads the clock).
  await connection();
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) {
    return (
      <>
        <Heading body="Sign in first, then choose your password." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={`${SIGN_IN_PATH}?next=${encodeURIComponent(next)}`}>Go to sign in</Link>
        </Button>
      </>
    );
  }
  if (passwordTrusted(user.app_metadata?.[PASSWORD_SET_AT_KEY], user.email_confirmed_at)) {
    return (
      <>
        <Heading body="Your password is set." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={next}>Continue</Link>
        </Button>
      </>
    );
  }
  // Slice GS.1: a Google session needs no password; one is added from Settings > Your account.
  if (await sessionFromGoogle(supabase)) {
    return (
      <>
        <Heading body="You signed in with Google, so you don't need a password to use the app. To add one, open Settings > Your account and choose Set a password." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={ACCOUNT_PATH}>Open Your account</Link>
        </Button>
      </>
    );
  }
  if (!(await sessionFromEmailLink(supabase))) {
    return (
      <>
        <Heading body="To keep your account safe, choose your password from a link we email you." />
        <FormAlert message="Your password was set before your email address was confirmed, so it can't be used yet." />
        <form action={sendSetPasswordLinkAction}>
          <input type="hidden" name="next" value={next} />
          <Button type="submit" className="h-11 rounded-lg px-5">
            Email me a link
          </Button>
        </form>
      </>
    );
  }
  // Slice 2.6a: Supabase takes a new password only after the code, for a login with a phone app.
  if (await supabaseWantsCode(supabase)) {
    redirect(twoStepHref(`${SET_PASSWORD_PATH}?next=${encodeURIComponent(next)}`));
  }
  // A new company's owner (a pending company name from sign-up and no membership yet) confirms
  // their name and company name here; nothing parked on the account before is used unseen.
  const pending = user.user_metadata?.company_name;
  const { count } = await supabase
    .from("memberships")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);
  const company =
    typeof pending === "string" && (count ?? 0) === 0
      ? {
          fullName:
            typeof user.user_metadata?.full_name === "string" ? user.user_metadata.full_name : "",
          companyName: pending,
        }
      : null;
  return (
    <>
      <Heading
        body={`Signed in as ${user.email ?? "you"}. Choose the password you will sign in with.`}
      />
      <SetPasswordForm
        next={next}
        company={company}
        dpa={{
          approved: legalDocumentApproved(CUSTOMER_DPA),
          version: CUSTOMER_DPA.version,
          href: CUSTOMER_DPA.path,
        }}
      />
    </>
  );
}

/**
 * /set-password (slice 1.13): after an email link, a manager chooses their password. A password
 * counts only once chosen here (or on the join page), after the address was confirmed.
 */
export default function SetPasswordPage({ searchParams }: PageProps<"/set-password">) {
  return (
    <Suspense fallback={<Heading body="One moment." />}>
      {searchParams.then((params) => {
        const raw = params.next;
        return <SetPassword next={safeNextPath(typeof raw === "string" ? raw : null)} />;
      })}
    </Suspense>
  );
}
