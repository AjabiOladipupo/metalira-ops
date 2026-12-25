import { sendVerificationSoloNotices } from "@/server/billing/bank-verification-notices";
import { runCompanyBankJob } from "@/server/billing/company-bank-notices";
import { sendGoogleLinkNotices } from "@/server/identity/google-notices";
import {
  sendApprovalStepNotices,
  sendBranchLimitNotices,
  sendRoleGrantNotices,
} from "@/server/identity/owner-notices";
import {
  sendTwoStepDeviceNotices,
  sendTwoStepLockNotices,
} from "@/server/identity/two-step-notices";
import { applyDueResets } from "@/server/identity/two-step-reset";
import { runBankChangeJob } from "@/server/people/bank-change-notices";
import { expireOnboardingSubmissions } from "@/server/people/self-onboarding-sweep";
import { isCronRequest } from "@/server/people/imports/sweep";
import { cronRoute } from "@/server/ops/cron-runs";

// Daily Vercel Cron job (vercel.json): applies bank-detail changes (slice 1.7) and company bank
// accounts (slice 2.3) whose 72-hour hold has ended, in case the database's own pg_cron jobs are
// not running, and sends the emails for each that applied. Vercel sends
// `Authorization: Bearer <CRON_SECRET>`; without a configured secret, or with the wrong one,
// every request gets an empty 404. It also closes self-onboarding submissions nobody decided
// within 14 days and clears their personal data (slice U.4, security review L4), and sends the
// owners' emails about sensitive grants the actions didn't get to (CR.2 review M1), and the
// cancel-link emails and reminders of bank account verifications confirmed alone (slice 9.5), and
// the owners' emails about Google accounts linked to manager logins (slice GS.1, re-review L-R1). It
// also applies two-step sign-in resets whose 3 days are over (slice 2.6a).

function notFound() {
  return new Response(null, { status: 404 });
}

async function handle(request: Request): Promise<Response> {
  if (!isCronRequest(request.headers.get("authorization"))) {
    return notFound();
  }
  const [
    workers,
    companyBank,
    onboardingExpired,
    roleGrantNotices,
    verificationSolo,
    googleLinked,
    twoStepResets,
    twoStepLocks,
    twoStepDevices,
    approvalStepNotices,
    branchLimitNotices,
  ] = await Promise.all([
    runBankChangeJob(),
    runCompanyBankJob(),
    expireOnboardingSubmissions(),
    sendRoleGrantNotices(null),
    sendVerificationSoloNotices(),
    sendGoogleLinkNotices(),
    applyDueResets(),
    sendTwoStepLockNotices(),
    sendTwoStepDeviceNotices(),
    sendApprovalStepNotices(),
    sendBranchLimitNotices(),
  ]);
  return Response.json({
    ...workers,
    companyBank,
    onboardingExpired,
    roleGrantNotices,
    verificationSolo,
    googleLinked,
    twoStepResets,
    twoStepLocks,
    twoStepDevices,
    approvalStepNotices,
    branchLimitNotices,
  });
}

/** Slice AP.4: the run is recorded for the admin portal's system health page. */
export const GET = cronRoute("bank-detail-changes", handle);
