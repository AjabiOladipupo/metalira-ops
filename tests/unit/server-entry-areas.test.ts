import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

import { describe, expect, it } from "vitest";

/**
 * Slice CR.4 (security review M1): every way into the server from the manager app checks the
 * caller's areas. Each Server Action export and Route Handler either goes through a mutate()
 * spec (which names its `area`), or calls canSeeArea / canSeeAreas / revealPii (which checks the
 * record's area) / requireAppAccess (the page gate) itself or through a helper it imports (two
 * levels deep). The rest are listed here by name, with why they need no area.
 */

const ROOT = process.cwd();

/** Exports that belong to no area of the manager app. */
const AREA_FREE: Record<string, string> = {
  // Signing in and out, and choosing a company.
  "src/app/app/people/hiring/applicants/[id]/cv/route.ts GET": "the database checks the area",
  "src/app/auth/callback/route.ts GET": "auth",
  "src/app/auth/confirm/route.ts GET": "auth",
  "src/server/identity/actions.ts signInWithPassword": "auth",
  "src/server/identity/actions.ts sendMagicLink": "auth",
  "src/server/identity/actions.ts signUp": "auth",
  "src/server/identity/actions.ts signOut": "auth",
  "src/server/identity/actions.ts switchOrganisation": "auth",
  "src/app/app/switch-company/route.ts POST": "auth",
  "src/server/identity/password-actions.ts setPasswordAction": "auth",
  "src/server/identity/password-actions.ts sendSetPasswordLinkAction": "auth",
  // Slice 4.3c: a manager limited to branches. They hold no areas; the database checks the limit,
  // the branch, the person and the company's part on every call.
  "src/server/people/branch-actions.ts assignBranchShiftAction": "limited manager",
  "src/server/people/branch-actions.ts removeBranchShiftAction": "limited manager",
  "src/server/people/branch-actions.ts publishBranchRotaAction": "limited manager",
  "src/server/people/branch-actions.ts decideBranchHoursAction": "limited manager",
  "src/server/people/branch-actions.ts decideBranchLeaveAction": "limited manager",
  // Slice ML.1: the person's own morning brief, in either app; the database takes only their own.
  "src/server/brief/actions.ts setWorkerBriefAction": "worker app",
  "src/server/brief/actions.ts markBriefSeenAction": "the person's own mark",
  // Slice 2.1: one's own papers; and the file behind a 60-second link, where the database checks People
  // shows for the role, and the paper, again (private.staff_document_way_in).
  "src/server/people/own-document-actions.ts startOwnDocumentUploadAction": "worker app",
  "src/server/people/own-document-actions.ts addOwnDocumentAction": "worker app",
  "src/server/people/own-document-actions.ts openOwnDocumentAction": "worker app",
  "src/app/m/(app)/me/documents/file/route.ts GET": "worker app",
  "src/app/app/people/documents/file/route.ts GET": "the database checks the area",
  // Slice 2.3: one's own tasks as a new starter; Lira's tick is its card alone.
  "src/server/people/own-checklist-actions.ts markOwnTaskAction": "the person's own",
  "src/server/lira/checklist-actions.ts liraMarkChecklistTaskAction": "always refuses",
  // Slice 2.2a: one's own letters, in the worker app and for a linked manager; and a letter's PDF, whose
  // area the database checks (open_letter_file). Lira's reminder is its card alone.
  "src/server/people/own-letter-actions.ts signOwnLetterAction": "the person's own",
  "src/server/people/own-letter-actions.ts confirmOwnLetterAction": "the person's own",
  "src/server/people/own-letter-actions.ts declineOwnLetterAction": "the person's own",
  "src/app/m/(app)/letters/[id]/file/route.ts GET": "the person's own",
  "src/app/app/my-letters/[id]/file/route.ts GET": "the person's own",
  "src/app/app/people/letters/[id]/file/route.ts GET": "the database checks the area",
  "src/server/people/letter-file-route.ts serveLetter": "the database checks the area",
  "src/server/lira/letter-actions.ts liraRemindLettersAction": "always refuses",
  // Slice 2.2b: the signed-out page behind a job offer's emailed link, where the database checks the link and
  // the address; and an offer's PDF for a manager, whose area the database checks (open_offer_file).
  "src/app/(auth)/letter/[token]/file/route.ts POST": "signed out",
  "src/app/(auth)/apply/[code]/send/route.ts POST": "signed out",
  "src/server/people/offer-public-actions.ts openOfferAction": "signed out",
  "src/server/people/offer-public-actions.ts answerOfferAction": "signed out",
  "src/app/app/people/letters/offers/[id]/file/route.ts GET": "the database checks the area",
  // Slice 2.4: one's own answer; and a file of column names, for a role the page opens for.
  "src/server/people/own-equipment-actions.ts answerEquipmentAction": "worker app",
  "src/server/people/own-training-actions.ts saidDoneAction": "worker app",
  // Slice 5.5: one's own anonymous survey answers, from either app; the database says who was asked.
  "src/server/surveys/actions.ts submitSurveyAction": "the database checks the area",
  "src/server/people/own-review-actions.ts selfReviewAction": "worker app",
  "src/server/people/own-review-actions.ts signReviewAction": "worker app",
  "src/server/people/own-goal-actions.ts proposeGoalAction": "worker app",
  "src/server/people/own-goal-actions.ts withdrawGoalAction": "worker app",
  "src/server/people/own-goal-actions.ts ownGoalProgressAction": "worker app",
  // Slice 3.2: one's own expense claim, and a claim's receipt (the database says who reads it).
  "src/server/people/expense-actions.ts sendExpenseAction": "worker app",
  "src/app/m/(app)/expenses/receipt/[id]/route.ts GET": "the database checks the area",
  "src/app/app/expenses/receipt/[id]/route.ts GET": "the database checks the area",
  // Slice 6.2: a purchase request's quote (the database says who reads the request).
  "src/app/app/purchases/quote/[id]/route.ts GET": "the database checks the area",
  // Slice 4.2b: a claim's receipt for a stand-in; private.stand_in_may checks the area and the record.
  "src/app/app/stand-ins/receipt/[id]/route.ts GET": "the database checks the area",
  "src/server/people/stand-in-receipt-route.ts openStandInReceipt": "the database checks the area",
  "src/app/app/my-expenses/receipt/[id]/route.ts GET": "the database checks the area",
  "src/server/people/expense-receipt-route.ts openExpenseReceipt": "the database checks the area",
  "src/app/app/people/equipment/import/template/route.ts GET": "holds no company data",
  // Profile pictures: a worker's or supervisor's own, from the worker app.
  "src/server/people/id-card-actions.ts readWorkerIdCardNoticeAction": "worker app",
  "src/server/people/id-card-actions.ts removeWorkerIdCardPictureAction": "worker app",
  "src/server/people/profile-photo-actions.ts readWorkerPhotoNoticeAction": "worker app",
  "src/server/people/profile-photo-actions.ts saveWorkerPhotoAction": "worker app",
  "src/server/people/profile-photo-actions.ts removeWorkerOwnPhotoAction": "worker app",
  // Slice GS.1: Sign in with Google, and the person's own sign-in methods (their own login only).
  "src/app/auth/google/route.ts GET": "auth",
  "src/app/auth/google/callback/route.ts GET": "auth",
  "src/server/identity/google-actions.ts createCompanyWithGoogleAction": "auth",
  "src/server/identity/google-actions.ts unlinkGoogleAction": "auth",
  "src/server/identity/google-actions.ts sendPasswordSetupLinkAction": "auth",
  "src/server/identity/google-actions.ts changePasswordAction": "auth",
  "src/server/identity/google-actions.ts reenableGoogleAction": "auth",
  "src/server/identity/two-step-actions.ts signInCodeAction": "auth",
  "src/server/identity/two-step-actions.ts emailCodeAction": "auth",
  "src/server/identity/two-step-actions.ts startDeviceAction": "auth",
  "src/server/identity/two-step-actions.ts notMyPhoneAction": "auth",
  "src/server/identity/two-step-actions.ts finishDeviceAction": "auth",
  "src/server/identity/two-step-actions.ts turnOnTwoStepAction": "auth",
  "src/server/identity/two-step-actions.ts turnOffTwoStepAction": "auth",
  "src/server/identity/two-step-actions.ts removeDeviceAction": "auth",
  "src/server/identity/two-step-actions.ts owesCodeAgainAction": "auth",
  "src/server/identity/two-step-actions.ts setTwoStepRuleAction": "owners only",
  "src/server/identity/two-step-actions.ts resetTwoStepAction": "owners and super admins only",
  "src/server/identity/two-step-reset-actions.ts resetLinkAction": "signed out, an emailed link",
  "src/server/identity/team-actions.ts acceptTeamInviteAction": "joining a company",
  "src/server/identity/team-actions.ts signUpForInviteAction": "joining a company",
  "src/server/identity/team-actions.ts signOutForInviteAction": "joining a company",
  // The bell's panel: Home's list. Each row is checked on its own, one level deeper than this test
  // looks (loadTodayList's todayPlan: canAccessHref and canSeeArea), and a role with no row gets none.
  "src/app/app/today/route.ts GET": "checked row by row",
  // Owners only, and owners see every area.
  "src/server/identity/team-actions.ts requestOwnerChangeAction": "owners only",
  // Signed out: the emailed cancel link and the public self-onboarding pages.
  "src/server/billing/solo-bank-cancel-actions.ts cancelSoloBankChangeAction": "signed out",
  "src/server/billing/bank-verification-cancel-actions.ts cancelBankVerificationAction":
    "signed out",
  "src/server/projects/review-accept-actions.ts acceptReviewAction": "signed out",
  "src/server/people/self-onboarding-public-actions.ts submitWorkerOnboardingAction": "signed out",
  "src/server/people/detail-links-public-actions.ts submitWorkerDetailsAction": "signed out",
  "src/server/people/self-onboarding-public-actions.ts emailOnboardingLinkAction": "signed out",
  "src/server/people/self-onboarding-public-actions.ts submitManagerOnboardingAction": "signed out",
  "src/server/people/self-onboarding-public-actions.ts signOutForOnboardingAction": "signed out",
  // The worker app (areas govern the manager app; owner default, 3 Dec 2026).
  "src/server/identity/worker-actions.ts signInWorker": "worker app",
  "src/server/identity/worker-actions.ts acceptWorkerInvite": "worker app",
  "src/server/identity/worker-actions.ts signOutWorker": "worker app",
  "src/server/payroll/payslip-actions.ts downloadMyPayslipAction": "worker app",
  "src/server/payroll/payslip-actions.ts askHrAboutPayslipAction": "worker app",
  "src/server/people/own-leave-actions.ts requestLeaveAction": "worker app",
  "src/server/people/own-leave-actions.ts cancelOwnLeaveAction": "worker app",
  "src/server/people/own-request-actions.ts requestOwnBankChangeAction": "worker app",
  "src/server/people/own-request-actions.ts lookupOwnBankAccountAction": "worker app",
  "src/server/people/own-request-actions.ts requestOwnChangeAction": "worker app",
  "src/server/people/query-actions.ts replyToQueryAction": "worker app",
  "src/server/workforce/checkpoint-scan-actions.ts checkpointScanContextAction": "worker app",
  "src/server/workforce/checkpoint-scan-actions.ts recordCheckpointScanAction": "worker app",
  "src/server/workforce/consent-actions.ts acceptConsentAction": "worker app",
  "src/server/workforce/consent-actions.ts withdrawConsentAction": "worker app",
  "src/server/workforce/app-notice-actions.ts readAppNoticeAction": "worker app",
  "src/server/workforce/crew-actions.ts uploadCrewPhotoAction": "worker app",
  "src/server/workforce/inbox-actions.ts markInboxReadAction": "worker app",
  "src/server/workforce/punch-actions.ts recordBreakAction": "worker app",
  "src/server/workforce/punch-actions.ts recordPunchAction": "worker app",
  "src/server/workforce/punch-actions.ts uploadPunchSelfieAction": "worker app",
  "src/server/data-export/request-actions.ts requestMyDataCopyAction": "worker app",
  "src/server/workforce/shift-swap-worker-actions.ts offerShiftAction": "worker app",
  "src/server/workforce/shift-swap-worker-actions.ts takeBackShiftAction": "worker app",
  "src/server/workforce/shift-swap-worker-actions.ts askForShiftAction": "worker app",
  "src/server/workforce/shift-swap-worker-actions.ts answerSwapAction": "worker app",
  "src/server/workforce/shift-swap-worker-actions.ts takeBackRequestAction": "worker app",
  "src/server/workforce/timesheet-approval-actions.ts disputeTimesheetLineAction": "worker app",
  "src/server/lira/supervisor/actions.ts liraClockInAction": "worker app",
  "src/server/lira/supervisor/actions.ts approveCrewDaysAction": "worker app",
  // Slice 14.0: a chat belongs to the people in it, not to a part of the app a role shows or hides;
  // the database checks the caller is in the chat, or may message the person, on every call.
  "src/app/app/chat/api/[op]/route.ts POST": "team chat",
  "src/app/m/(app)/chat/api/[op]/route.ts POST": "team chat",
  // Slice 14.6: the signed-in person's own messages and nobody else's, from their session alone.
  "src/app/app/chat/my-messages/route.ts GET": "one's own chat messages",
  "src/app/m/(app)/chat/my-messages/route.ts GET": "one's own chat messages",
  // Slice 14.5: a person's own phone alerts, on their own devices.
  "src/app/app/alerts/api/[op]/route.ts POST": "the person's own",
  "src/app/m/(app)/alerts/api/[op]/route.ts POST": "the person's own",
  // Always refuses: only Lira's card runs it, and its spec names Roster.
  "src/server/workforce/roster-actions.ts fillGapsAction": "always refuses",
  // Role parity HR (security review L1 of PR #147): only the card adds; the action refuses.
  "src/server/lira/hr-actions.ts liraAddWorkerAction": "always refuses",
  // Slice TS.1 (security review L4): one day's correction through Lira is its card alone.
  "src/server/lira/hr-actions.ts liraCorrectTimesheetAction": "always refuses",
  // Slice L2.11: only Lira's card sets rounds through patrols.set_schedule; the action refuses.
  "src/server/lira/patrol-actions.ts liraSetPatrolScheduleAction": "always refuses",
  "src/server/lira/revenue-actions.ts liraIssueStockAction": "always refuses",
  "src/server/projects/lira-plan-actions.ts liraProjectPlanAction": "always refuses",
  // Slice L2.16: only Lira's card reminds through credentials.remind; the action refuses.
  "src/server/lira/certificate-actions.ts liraRemindCertificatesAction": "always refuses",
  // Slice L2.16: the worker's own certificates in the worker app.
  "src/server/people/own-certificate-actions.ts startOwnCertificateUploadAction": "worker app",
  "src/server/people/own-certificate-actions.ts addOwnCertificateAction": "worker app",
  "src/server/people/own-certificate-actions.ts ownCertificateFileLinkAction": "worker app",
  // Slice 8.1: the worker's own project tasks; the database decides the task is theirs (MLPT6).
  "src/server/projects/my-task-actions.ts markMyTaskAction": "worker app",
  "src/server/projects/my-task-actions.ts tickMyChecklistItemAction": "worker app",
  // Slice L2.17: a worker's own incident report and its photos, from the worker app; only Lira's
  // card logs through incidents.log, whose action refuses.
  "src/server/workforce/incident-actions.ts incidentReportContextAction": "worker app",
  "src/server/workforce/incident-actions.ts reportIncidentAction": "worker app",
  "src/server/workforce/incident-actions.ts uploadIncidentPhotoAction": "worker app",
  "src/server/workforce/incident-actions.ts acceptIncidentPhotoConsentAction": "worker app",
  "src/server/workforce/incident-actions.ts workerIncidentPhotoLinkAction": "worker app",
  "src/server/lira/incident-actions.ts liraLogIncidentAction": "always refuses",
  // Slice AP.1: Metalira's own admin portal (platform staff, no customer company or area); the
  // database checks the admin role and the aal2 session in every function it calls.
  "src/server/admin/actions.ts adminSignInAction": "admin portal",
  "src/app/admin/(entry)/join/[token]/route.ts GET": "admin portal",
  "src/server/admin/actions.ts joinSignInAction": "admin portal",
  "src/server/admin/actions.ts joinCreateLoginAction": "admin portal",
  "src/server/admin/actions.ts startTotpEnrolAction": "admin portal",
  "src/server/admin/actions.ts verifyTotpEnrolAction": "admin portal",
  "src/server/admin/actions.ts verifyTotpAction": "admin portal",
  "src/server/admin/actions.ts adminSignOutAction": "admin portal",
  "src/server/admin/actions.ts addAdminAction": "admin portal",
  "src/server/admin/actions.ts changeAdminRoleAction": "admin portal",
  "src/server/admin/actions.ts removeAdminAction": "admin portal",
  "src/server/admin/actions.ts confirmAdminRequestAction": "admin portal",
  "src/server/admin/actions.ts cancelAdminRequestAction": "admin portal",
  "src/server/admin/actions.ts resendAdminInviteAction": "admin portal",
  "src/server/admin/actions.ts cancelAdminInviteAction": "admin portal",
  // Slice AP.3: actions on a company, from the admin portal (no customer area applies).
  "src/server/admin/company-actions.ts provisionCompanyAction": "admin portal",
  "src/server/admin/company-actions.ts resendOwnerInviteAction": "admin portal",
  "src/server/admin/company-actions.ts extendTrialAction": "admin portal",
  "src/server/admin/company-actions.ts setPlanAction": "admin portal",
  "src/server/admin/company-actions.ts setDiscountAction": "admin portal",
  "src/server/admin/company-actions.ts creditInvoiceAction": "admin portal",
  "src/server/admin/company-actions.ts reviewPaymentAction": "admin portal",
  "src/server/admin/company-actions.ts setModuleAction": "admin portal",
  "src/server/admin/company-actions.ts suspendCompanyAction": "admin portal",
  "src/server/admin/company-actions.ts banCompanyAction": "admin portal",
  "src/server/admin/company-actions.ts confirmBanAction": "admin portal",
  "src/server/admin/company-actions.ts liftHoldAction": "admin portal",
  "src/server/admin/company-actions.ts addLabelAction": "admin portal",
  "src/server/admin/company-actions.ts removeLabelAction": "admin portal",
  "src/server/admin/company-actions.ts addNoteAction": "admin portal",
  // Slice AP.4: the platform tools (no customer area: platform staff, checked by the database).
  "src/server/admin/platform-actions.ts postAnnouncementAction": "admin portal",
  "src/server/admin/platform-actions.ts withdrawAnnouncementAction": "admin portal",
  "src/server/admin/platform-actions.ts setFeatureAction": "admin portal",
  "src/server/admin/platform-actions.ts setMaintenanceAction": "admin portal",
  "src/app/admin/(portal)/customers/export/route.ts GET": "admin portal",
  // Slice AP.5: the support desk (no customer area: platform staff, checked by the database).
  "src/server/admin/support-actions.ts findPersonAction": "admin portal",
  "src/server/admin/support-actions.ts resendManagerInviteAction": "admin portal",
  "src/server/admin/support-actions.ts resendWorkerInviteAction": "admin portal",
  "src/server/admin/support-actions.ts sendPasswordLinkAction": "admin portal",
  "src/server/admin/support-actions.ts unlockSignInAction": "admin portal",
  "src/server/admin/support-actions.ts unlockPinAction": "admin portal",
  "src/server/admin/support-actions.ts signOutEverywhereAction": "admin portal",
  "src/server/admin/support-actions.ts startTwoStepResetAction": "admin portal",
};

const CHECK =
  /[a-zA-Z]Spec\b|\bmutate\(|\brunMutation\(|\bcanSeeAreas?\(|\brevealPii\(|\brequireAppAccess\(/;

function walk(dir: string, out: string[] = []): string[] {
  for (const name of readdirSync(dir)) {
    const p = path.join(dir, name);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (/\.(ts|tsx)$/.test(name)) out.push(p);
  }
  return out;
}

function exportsOf(src: string): Map<string, string> {
  const map = new Map<string, string>();
  for (const part of src.split(/\nexport (?:async function|const|function) /).slice(1)) {
    const name = /^(\w+)/.exec(part)?.[1];
    if (name) map.set(name, part);
  }
  return map;
}

function resolve(spec: string, fromFile: string): string | null {
  const base = spec.startsWith(".")
    ? path.join(path.dirname(fromFile), spec)
    : path.join(ROOT, "src", spec.replace(/^@\//, ""));
  for (const p of [`${base}.ts`, `${base}.tsx`, path.join(base, "index.ts")]) {
    if (existsSync(p)) return p;
  }
  return null;
}

function imports(src: string): Map<string, { name: string; from: string }> {
  const out = new Map<string, { name: string; from: string }>();
  for (const m of src.matchAll(/import\s*\{([^}]*)\}\s*from\s*"((?:@\/server\/|\.)[^"]+)"/g)) {
    for (const entry of m[1]!.split(",")) {
      const n = entry.trim().replace(/^type\s+/, "");
      if (!n) continue;
      const [name, local] = n.split(/\s+as\s+/);
      out.set(local ?? name!, { name: name!, from: m[2]! });
    }
  }
  return out;
}

function checked(body: string, src: string, file: string, depth: number): boolean {
  if (CHECK.test(body)) return true;
  if (depth === 0) return false;
  // A helper defined in the same file (`async function editorSession()`).
  for (const m of src.matchAll(/\n(?:async )?function (\w+)\(/g)) {
    const local = m[1]!;
    if (!new RegExp(`\\b${local}\\(`).test(body)) continue;
    const start = m.index! + 1;
    const next = src.slice(start + 1).search(/\n(?:export )?(?:async )?function |\nexport const /);
    const fn = next === -1 ? src.slice(start) : src.slice(start, start + 1 + next);
    if (CHECK.test(fn)) return true;
  }
  for (const [local, { name, from }] of imports(src)) {
    if (!new RegExp(`\\b${local}\\(`).test(body)) continue;
    const other = resolve(from, file);
    if (!other) continue;
    const otherSrc = readFileSync(other, "utf8");
    const fn = exportsOf(otherSrc).get(name);
    if (fn && checked(fn, otherSrc, other, depth - 1)) return true;
  }
  return false;
}

describe("server entry points check areas (CR.4)", () => {
  const files = walk(path.join(ROOT, "src"));
  const entries: string[] = [];
  const unchecked: string[] = [];
  for (const file of files) {
    const rel = path.relative(ROOT, file);
    const src = readFileSync(file, "utf8");
    const isServer = /^\s*["']use server["']/.test(src);
    const isRoute = file.endsWith("route.ts");
    if (!isServer && !isRoute) continue;
    // Cron jobs and the debug route run without a signed-in member.
    if (rel.startsWith("src/app/api/")) continue;
    for (const [name, body] of exportsOf(src)) {
      // Constants such as a route's `maxDuration` are not entry points.
      if (!/^\w+\s*[(<]/.test(body) && !/^\w+[^=\n]*=\s*async/.test(body)) continue;
      const key = `${rel} ${name}`;
      entries.push(key);
      if (!(key in AREA_FREE) && !checked(body, src, file, 2)) unchecked.push(key);
    }
  }

  it("finds the entry points", () => {
    expect(entries.length).toBeGreaterThan(150);
  });

  it("checks an area in every one not listed as area-free", () => {
    expect(unchecked).toEqual([]);
  });

  it("lists only entry points that exist", () => {
    for (const key of Object.keys(AREA_FREE)) expect(entries, key).toContain(key);
  });
});

/**
 * Specs that name no area (security re-review L5), with why. A spec with `area: null` that
 * isn't listed fails the test. "per site" specs must check the site's area in `run()`.
 */
const AREA_NULL_SPECS: Record<
  string,
  | "worker app"
  | "lira ask"
  | "per site"
  | "per source"
  | "own clock-in"
  | "own record"
  | "own setting"
> = {
  "src/server/capabilities/crew-card-previews.ts liraClockInSpec": "worker app",
  "src/server/capabilities/crew-card-previews.ts approveDaysSpec": "worker app",
  "src/server/brief/settings.ts setMyBriefSpec": "own setting", // ML.1
  // Slice 4.4a: a report's parts depend on its kind. Each kind is checked against the page it
  // mirrors (reportSourcesFor), and the table has its own area guard.
  "src/server/reports/builder.ts builtReportSpec": "per source",
  "src/server/reports/builder.ts saveReportSpec": "per source",
  "src/server/reports/builder.ts deleteReportSpec": "per source",
  // Slice ID.1: one's own ID card notice, and taking one's own card picture away.
  "src/server/people/id-cards.ts readIdCardNoticeSpec": "own record",
  "src/server/people/id-cards.ts removeMyIdCardPictureSpec": "own record",
  "src/server/lira/supervisor/specs.ts makeAskSupervisorLiraSpec": "worker app",
  // Slice 9.6: a worker's own Lira choices (the notice, their own switch).
  "src/server/lira/worker/choices.ts recordWorkerLiraChoiceSpec": "worker app",
  // Slice 9.7: worker Lira's question and its two cards (the worker's own leave and day).
  "src/server/lira/worker/specs.ts makeAskWorkerLiraSpec": "worker app",
  "src/server/capabilities/worker-card-previews.ts liraRequestLeaveSpec": "worker app",
  "src/server/capabilities/worker-card-previews.ts liraDisputeDaySpec": "worker app",
  "src/server/workforce/crew.ts recordCrewPunchSpec": "worker app",
  // Asking Lira writes nothing; its reads and cards check their own areas.
  "src/server/lira/specs.ts makeAskLiraSpec": "lira ask",
  "src/server/sites/sites.ts updateSiteSpec": "per site",
  "src/server/sites/sites.ts setGeofenceSpec": "per site",
  "src/server/sites/sites.ts setSiteStatusSpec": "per site",
  "src/server/sites/sites.ts addCheckpointSpec": "per site",
  "src/server/sites/sites.ts renameCheckpointSpec": "per site",
  "src/server/sites/sites.ts moveCheckpointSpec": "per site",
  "src/server/sites/sites.ts retireCheckpointSpec": "per site",
  "src/server/sites/sites.ts rotateCheckpointQrSpec": "per site",
  // Slice L2.11: a site's patrol rounds are its site's area, as checkpoints are.
  "src/server/workforce/patrol-schedules.ts setPatrolScheduleSpec": "per site",
  "src/server/workforce/patrol-schedules.ts stopPatrolScheduleSpec": "per site",
  // Slice MC.1 (owner decision 3): a person's own clock-in and its link belong to no area, so a
  // custom role that hides parts of the app never breaks its member's own clock-in. The database
  // decides whose record it is (the caller's own membership).
  "src/server/people/manager-clock-links.ts acceptManagerClockLinkSpec": "own clock-in",
  "src/server/people/manager-clock-links.ts declineManagerClockLinkSpec": "own clock-in",
  // Slice MC.3: the sole owner links their own record (owner only; owners hide no area).
  "src/server/people/manager-clock-links.ts linkOwnRecordSoleOwnerSpec": "own clock-in",
  "src/server/workforce/my-time.ts recordMyPunchSpec": "own clock-in",
  "src/server/workforce/my-time.ts uploadMySelfieSpec": "own clock-in",
  "src/server/workforce/my-time.ts acceptMyNoticeSpec": "own clock-in",
  "src/server/workforce/my-time.ts readMyAppNoticeSpec": "own clock-in",
  // Slice MC.2: a linked manager's own days, leave, notices and payslips, as the worker app has
  // them (the worker app is unaffected by areas); the database decides whose record it is.
  "src/server/workforce/my-self-service.ts disputeMyDaySpec": "own record",
  "src/server/workforce/my-self-service.ts requestMyLeaveSpec": "own record",
  "src/server/workforce/my-self-service.ts cancelMyLeaveSpec": "own record",
  "src/server/workforce/my-self-service.ts withdrawMyNoticeSpec": "own record",
  "src/server/workforce/my-self-service.ts downloadMyOwnPayslipSpec": "own record",
  // Slice 11.14: a manager's own morning-email switch belongs to no part of the app, so a custom
  // role that hides parts of it never loses the way to stop an email; the database checks the
  // caller is a manager of that company and writes only their own row.
  "src/server/home/email-preference.ts setDailyEmailSpec": "own setting",
  // A manager's own profile picture: whose it is comes from the session (private.my_photo_place).
  "src/server/people/profile-photos.ts readPhotoNoticeSpec": "own setting",
  "src/server/people/profile-photos.ts saveMyPhotoSpec": "own setting",
  "src/server/people/profile-photos.ts removeMyPhotoSpec": "own setting",
};

describe("specs that name no area (CR.4, security re-review L5)", () => {
  const found = new Map<string, string>();
  for (const file of walk(path.join(ROOT, "src"))) {
    const rel = path.relative(ROOT, file);
    const src = readFileSync(file, "utf8");
    if (!/\barea:\s*null\b/.test(src)) continue;
    for (const [name, body] of exportsOf(src)) {
      if (/\barea:\s*null\b/.test(body)) found.set(`${rel} ${name}`, body);
    }
  }

  it("allows `area: null` only on listed specs", () => {
    expect([...found.keys()].filter((k) => !(k in AREA_NULL_SPECS))).toEqual([]);
  });

  it("checks the site's area in every per-site spec", () => {
    for (const [key, why] of Object.entries(AREA_NULL_SPECS)) {
      expect(found.has(key), key).toBe(true);
      if (why === "per site") expect(found.get(key), key).toMatch(/\bassertSiteArea\(/);
    }
  });
});
