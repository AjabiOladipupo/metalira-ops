import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cookies } from "next/headers";
import { z } from "zod";

import { FormAlert } from "@/components/form";
import { PhoneAlerts } from "@/components/alerts/phone-alerts";
import { ProfilePhotoEditor } from "@/components/profile-photo";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { canUnlinkGoogle, googleIdentitiesOf } from "@/lib/auth/google";
import { NO_ACCESS_PATH, SIGN_IN_PATH } from "@/lib/auth/routes";
import { formatDate, lagosToday } from "@/lib/dates";
import { accountInitials } from "@/lib/people";
import { createServerSupabase } from "@/lib/supabase/server";
import { loadAlertsState } from "@/server/alerts/http";
import { managerPageAlerts } from "@/server/alerts/page";
import { managerPageBrief } from "@/server/brief/page";
import { GOOGLE_TEST_COOKIE, googleEnabled, hasTrustedPassword } from "@/server/identity/google";
import { loadDailyEmail } from "@/server/home/email-preference";
import { loadMyPhotoForPage } from "@/server/people/profile-photo-page";
import {
  readPhotoNoticeAction,
  removeMyPhotoAction,
  saveMyPhotoAction,
} from "@/server/people/profile-photo-actions";
import { getPageSession } from "@/server/identity/session";
import { getTwoStep, listDevices } from "@/server/identity/two-step";

import { RouteGate } from "../../_shell/slots";
import {
  ChangePasswordForm,
  DailyEmailForm,
  ReenableGoogleForm,
  SetPasswordButton,
  UnlinkGoogleButton,
} from "./account-forms";
import { TwoStepSection } from "./two-step";

export const metadata: Metadata = { title: "Your account" };

function Way({
  id,
  title,
  status,
  detail = "",
  children,
}: {
  id: string;
  title: string;
  status: string;
  /** More of the status, shown after it. */
  detail?: string;
  children?: React.ReactNode;
}) {
  return (
    <section
      aria-labelledby={id}
      className="flex flex-col gap-4 border-t border-line pt-6"
      data-testid={`sign-in-way-${id}`}
    >
      <div className="flex flex-col gap-1">
        <h3 id={id} className="m-0 type-h3">
          {title}
        </h3>
        <p className="m-0 max-w-2xl text-sm text-fg-muted">{`${status}${detail}`}</p>
      </div>
      {children}
    </section>
  );
}

/**
 * Settings > Your account (slice GS.1): the ways the signed-in manager signs in. Password (set or
 * change), Google (link or unlink; unlinking refused while no password stays) and email links,
 * plus their own morning-email switch (slice 11.14). Their own login only, for any manager role;
 * nothing about the company.
 */
async function Account({
  googleResult,
  companyId,
}: {
  googleResult: string | null;
  /** The company a morning email's "Stop this email" link was about (11.14 review L3). */
  companyId: string | null;
}) {
  const session = await getPageSession();
  if (!session) redirect(SIGN_IN_PATH);
  if (!session.active) redirect(NO_ACCESS_PATH);
  const supabase = await createServerSupabase();
  const { data } = await supabase.auth.getUser();
  const user = data.user;
  if (!user) redirect(SIGN_IN_PATH);
  const password = hasTrustedPassword(user);
  const googles = googleIdentitiesOf(user.identities);
  const enabled = googleEnabled((await cookies()).get(GOOGLE_TEST_COOKIE)?.value);
  const email = user.email ?? session.user.email;
  const [dailyEmail, brief, twoStep, devices] = await Promise.all([
    loadDailyEmail(supabase, session.active.organisationId),
    managerPageBrief(),
    getTwoStep(),
    listDevices(supabase),
  ]);
  // The morning email is one a company: the section names the company it is about, and a link
  // from another company's email says to switch first (the switch is the company menu's).
  const companyName = session.active.organisationName;
  const linked = companyId
    ? session.managerMemberships.find((m) => m.organisationId === companyId)
    : undefined;
  const otherCompany =
    linked && linked.organisationId !== session.active.organisationId
      ? linked.organisationName
      : null;
  // Re-review M-R1: Google blocked for this login (a cancel by link, support's sign-out
  // everywhere, a password reset) until it is turned back on with the password.
  const { data: blockRows } = await supabase.rpc("my_google_sign_in_block");
  const block = blockRows?.[0]?.blocked ? blockRows[0] : null;
  const photo = await loadMyPhotoForPage(session.active.organisationId);
  const faceName = session.user.fullName?.trim() || email;
  return (
    <div className="flex flex-col gap-2">
      <section aria-labelledby="profile-picture" className="mb-6 flex flex-col gap-4">
        <div className="flex flex-col gap-1">
          <h2 id="profile-picture" className="m-0 type-h2">
            Profile picture
          </h2>
          <p className="m-0 max-w-2xl text-sm text-fg-muted">
            {`Optional. People at ${companyName} see it next to your name.`}
          </p>
        </div>
        <ProfilePhotoEditor
          url={photo.url}
          noticeRead={photo.noticeRead}
          removed={
            photo.removedByCompany
              ? {
                  on: formatDate(lagosToday(new Date(photo.removedByCompany.at))),
                  reason: photo.removedByCompany.reason,
                }
              : null
          }
          fallback={
            <span
              aria-hidden
              className="inline-flex size-20 shrink-0 items-center justify-center rounded-full bg-action text-xl font-semibold text-on-action"
            >
              {accountInitials(faceName)}
            </span>
          }
          actions={{
            readNotice: readPhotoNoticeAction,
            save: saveMyPhotoAction,
            remove: removeMyPhotoAction,
          }}
        />
      </section>
      <MyPhoneAlerts />
      {/* Off: this database doesn't have two-step sign-in, or it was taken out. */}
      {twoStep.mode === "off" ? null : (
        <TwoStepSection state={twoStep} devices={devices} email={email} />
      )}
      <h2 className="m-0 type-h2">Ways you sign in</h2>
      <p className="m-0 max-w-2xl text-sm text-fg-muted">
        Signed in as {email}. Steps that move money or close the company ask for your password
        again, even when you sign in with Google.
      </p>
      {googleResult === "failed" ? (
        <FormAlert message="Google sign-in didn't finish. Try again from the sign-in page." />
      ) : null}
      <div className="mt-4 flex flex-col gap-6">
        <Way
          id="password"
          title="Password"
          status={
            password
              ? "Set. You can sign in with your email address and password."
              : "Not set. You sign in with Google or an email link. Set a password for the steps that ask for it, such as changing where clients pay or closing the company."
          }
        >
          {password ? <ChangePasswordForm /> : <SetPasswordButton />}
        </Way>
        <Way
          id="google"
          title="Google"
          status={
            block
              ? "Turned off for your safety after a change was cancelled from an emailed link, Metalira support signed you out everywhere, or your password was reset. Sign-ins with Google don't open the app until you turn it back on with your password."
              : googles.length > 0
                ? `Linked to ${googles.map((g) => g.email || "a Google account").join(", ")}.`
                : enabled
                  ? `Not linked. To link it, sign out and choose Continue with Google once, with the Google account that uses ${email}.`
                  : "Not available."
          }
        >
          {block ? (
            password ? (
              <ReenableGoogleForm />
            ) : (
              <SetPasswordButton />
            )
          ) : googles.length > 0 ? (
            <UnlinkGoogleButton
              allowed={canUnlinkGoogle({ hasPassword: password, googleLinked: true })}
            />
          ) : null}
        </Way>
        <Way
          id="email-link"
          title="Email link"
          status={`Always on. On the sign-in page, choose Email link and we email ${email} a link that signs you in once.`}
        />
        <Way
          id="morning-email"
          title={`Morning email at ${companyName}`}
          status={
            otherCompany
              ? `The email you opened was about ${otherCompany}. You're working in ${companyName} now, and this switch is for ${companyName}. To change it for ${otherCompany}, switch company from the menu first, then come back here. `
              : ""
          }
          detail={
            dailyEmail
              ? "On. Each morning we email you one list of what needs you, the same as Home, and nothing when nothing is waiting. It replaces the separate emails about leave, overdue tasks, certificates, low stock and probations. An overdue task of yours is listed every morning until it is done (the separate reminder came the day after the deadline, then weekly); switch this off to go back to that. Approvals, security and incident emails still come when they happen."
              : "Off. No morning email. You get the separate emails about leave, overdue tasks, certificates, low stock and probations as before."
          }
        >
          <DailyEmailForm on={dailyEmail} />
        </Way>
        {brief?.state.state === "on" ? (
          <Way
            id="morning-brief"
            title={`Lira's morning brief at ${companyName}`}
            status={
              brief.state.stopped
                ? "Stopped. You can start it again on its page."
                : `On. It is in the app, ready at ${brief.state.time} on the days you work. It isn't an email.`
            }
          >
            <Button asChild variant="outline" className="h-11 self-start">
              <Link href="/app/brief">Open the morning brief</Link>
            </Button>
          </Way>
        ) : null}
      </div>
    </div>
  );
}

/** Their own phone alerts (slices 14.5 and ML.2), while there is something to be told about. */
async function MyPhoneAlerts() {
  const page = await managerPageAlerts();
  if (!page) return null;
  const alerts = await loadAlertsState(page.ctx, page.key);
  if (!alerts) return null;
  const { organisationId, userId } = page.ctx;
  return (
    <section
      id="phone-alerts"
      aria-labelledby="phone-alerts-title"
      className="mb-8 flex scroll-mt-24 flex-col gap-4"
    >
      <div className="flex flex-col gap-1">
        <h2 id="phone-alerts-title" className="m-0 type-h2">
          Phone alerts
        </h2>
        <p className="m-0 max-w-2xl text-sm text-fg-muted">{page.about}</p>
      </div>
      <PhoneAlerts
        app="app"
        me={{ organisationId, userId }}
        publicKey={page.key.publicKey}
        initial={alerts}
        chat={page.chat}
        brief={page.brief}
      />
    </section>
  );
}

export default function Page({ searchParams }: PageProps<"/app/settings/account">) {
  return (
    <RouteGate href="/app/settings/account">
      <PageHeader
        back={{ href: "/app", label: "dashboard" }}
        title="Your account"
        description="Your profile picture, phone alerts and how you sign in to Metalira Ops."
      />
      {searchParams.then((params) => (
        <Account
          googleResult={typeof params.google === "string" ? params.google : null}
          companyId={
            typeof params.company === "string" && z.uuid().safeParse(params.company).success
              ? params.company
              : null
          }
        />
      ))}
    </RouteGate>
  );
}
