import type { Metadata } from "next";
import Link from "next/link";
import { connection } from "next/server";
import { Suspense } from "react";

import { Button } from "@/components/ui/button";
import { APP_HOME_PATH, SIGN_IN_PATH, SIGN_UP_PATH } from "@/lib/auth/routes";
import { CUSTOMER_DPA } from "@/lib/legal/documents";
import { redirectIfCodeOwed } from "@/server/identity/two-step";
import { createServerSupabase } from "@/lib/supabase/server";
import { signOut } from "@/server/identity/actions";
import { sessionFromGoogle } from "@/server/identity/google";
import { legalDocumentApproved } from "@/server/legal/approved";

import { CreateCompanyForm } from "./create-company-form";

export const metadata: Metadata = {
  title: "Create your company",
  robots: { index: false, follow: false },
};

function Heading({ body }: { body: string }) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="type-label text-fg-muted">New company</span>
      <h1 className="m-0 type-h1">Create your company</h1>
      <p className="m-0 type-body-lg text-fg-muted">{body}</p>
    </div>
  );
}

async function CreateCompany() {
  await connection();
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) {
    return (
      <>
        <Heading body="Sign in first." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={SIGN_IN_PATH}>Go to sign in</Link>
        </Button>
      </>
    );
  }
  // Slice 2.6a: a sign-in that owes a two-step code makes nothing yet.
  await redirectIfCodeOwed("/app");
  const { count } = await supabase
    .from("memberships")
    .select("id", { count: "exact", head: true })
    .eq("user_id", user.id);
  if ((count ?? 0) > 0) {
    return (
      <>
        <Heading body="Your login already belongs to a company." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={APP_HOME_PATH}>Open the app</Link>
        </Button>
      </>
    );
  }
  if (!(await sessionFromGoogle(supabase))) {
    return (
      <>
        <Heading body="Create an account from the sign-up page." />
        <Button asChild className="h-11 self-start rounded-lg px-5">
          <Link href={SIGN_UP_PATH}>Create an account</Link>
        </Button>
      </>
    );
  }
  const meta = user.user_metadata ?? {};
  const fullName =
    typeof meta.full_name === "string"
      ? meta.full_name
      : typeof meta.name === "string"
        ? meta.name
        : "";
  return (
    <>
      <Heading
        body={`Signed in with Google as ${user.email ?? "you"}. You become the owner of your company's account. Invite your team after setup.`}
      />
      <CreateCompanyForm
        fullName={fullName}
        dpa={{
          approved: legalDocumentApproved(CUSTOMER_DPA),
          version: CUSTOMER_DPA.version,
          href: CUSTOMER_DPA.path,
        }}
      />
      <div className="flex flex-col gap-3 border-t border-line pt-5 text-sm">
        <p className="m-0 text-fg-muted">
          Invited to join a company? Open the invite link in your email and accept it instead.
        </p>
        <form action={signOut}>
          <Button type="submit" variant="outline" className="h-11 rounded-lg">
            Sign out
          </Button>
        </form>
      </div>
    </>
  );
}

/**
 * /create-company (slice GS.1): after "Continue with Google" with no company and no invite, the new
 * owner types their name and company name. Nothing is made until they do; the email sign-up asks
 * the same on /set-password.
 */
export default function CreateCompanyPage() {
  return (
    <Suspense fallback={<Heading body="One moment." />}>
      <CreateCompany />
    </Suspense>
  );
}
