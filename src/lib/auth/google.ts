/**
 * Slice GS.1: Sign in with Google for managers and owners (owner, 16 Dec 2026;
 * docs/GOOGLE_SIGN_IN.md). Pure decisions, isomorphic: the start route, the callback, the pages
 * and the unit tests use them. Workers (/m) keep staff ID and PIN and the admin portal (/admin)
 * keeps password and TOTP: neither ever offers Google.
 */

import { APP_HOME_PATH, NO_ACCESS_PATH, SIGN_IN_PATH, safeNextPath } from "./routes";

/** The route that starts the Google flow (a GET, so the button is a plain link). */
export const GOOGLE_START_PATH = "/auth/google";
/** Where a new owner who signed up with Google names their company. */
export const CREATE_COMPANY_PATH = "/create-company";
/** Settings > Your account: the ways a manager signs in. */
export const ACCOUNT_PATH = "/app/settings/account";

/** Where the button was pressed. Decides only the landing page when the user has no company. */
export const GOOGLE_INTENTS = ["sign-in", "sign-up", "join"] as const;
export type GoogleIntent = (typeof GOOGLE_INTENTS)[number];

export function isGoogleIntent(value: unknown): value is GoogleIntent {
  return typeof value === "string" && (GOOGLE_INTENTS as readonly string[]).includes(value);
}

/**
 * The server-only switch: the button shows and the start route works only when
 * GOOGLE_SIGN_IN_ENABLED is exactly "true". Off by default, so a deployment shows nothing until
 * the owner has finished the Google and Supabase setup.
 */
export function googleSignInEnabled(value: string | undefined): boolean {
  return value === "true";
}

/** Addresses compared as the app's forms store them (schemas.ts: trimmed, lower case). */
export function normaliseEmail(value: string | null | undefined): string {
  return (value ?? "").trim().toLowerCase();
}

export function sameEmail(a: string | null | undefined, b: string | null | undefined): boolean {
  const left = normaliseEmail(a);
  return left !== "" && left === normaliseEmail(b);
}

/** The button's link: the start route with where to land after. `next` goes through safeNextPath. */
export function googleStartHref(intent: GoogleIntent, next?: string | null): string {
  const params = new URLSearchParams({ intent });
  if (next) params.set("next", safeNextPath(next));
  return `${GOOGLE_START_PATH}?${params.toString()}`;
}

/** The parts of a Supabase identity the app reads (provider and Google's claims). */
export interface IdentityLike {
  provider: string;
  identity_id?: string;
  identity_data?: Record<string, unknown> | null;
}

export interface GoogleIdentity {
  email: string;
  verified: boolean;
}

function readGoogle(identity: IdentityLike): GoogleIdentity {
  const data = identity.identity_data ?? {};
  const email = typeof data.email === "string" ? data.email : "";
  const raw = data.email_verified;
  const verified = raw === true || (typeof raw === "string" && raw.toLowerCase() === "true");
  return { email, verified };
}

/** Every Google identity on the login: its address and whether Google marked it verified. */
export function googleIdentitiesOf(
  identities: readonly IdentityLike[] | null | undefined,
): GoogleIdentity[] {
  return (identities ?? []).filter((i) => i.provider === "google").map(readGoogle);
}

/** The login's (first) Google identity, if any, for display. */
export function googleIdentityOf(
  identities: readonly IdentityLike[] | null | undefined,
): GoogleIdentity | null {
  return googleIdentitiesOf(identities)[0] ?? null;
}

/** One Google identity is usable: verified, on the login's own confirmed address. */
export function googleIdentityUsable(
  google: GoogleIdentity | null,
  user: { email: string | null | undefined; emailConfirmed: boolean },
): boolean {
  return (
    google !== null && google.verified && user.emailConfirmed && sameEmail(google.email, user.email)
  );
}

/**
 * A Google session opens the login only when the login has a Google identity and every one is
 * usable (security review M1: the session doesn't say which identity opened it). The database's
 * private.google_session_trusted is the same rule.
 */
export function googleIdentitiesUsable(
  googles: readonly GoogleIdentity[],
  user: { email: string | null | undefined; emailConfirmed: boolean },
): boolean {
  return googles.length > 0 && googles.every((g) => googleIdentityUsable(g, user));
}

/** Sign-in page messages for the callback's refusals (`?error=`). */
export const GOOGLE_ERRORS = {
  google_email:
    "Your Google account's email address isn't verified, or isn't the address of your Metalira Ops login, so it can't sign you in. Sign in with your password or an email link.",
  google_worker: "Staff sign in on their phone with their staff ID and PIN, not with Google.",
  google_off: "Sign in with Google isn't available. Sign in with your password or an email link.",
  google_busy: "Too many tries. Wait a few minutes and try again.",
  google_failed:
    "Google sign-in didn't finish. Try again, or sign in with your password or an email link.",
  google_cancelled:
    "Google sign-in was cancelled. Try again, or sign in with your password or an email link.",
} as const;
export type GoogleError = keyof typeof GOOGLE_ERRORS;

export function googleErrorMessage(value: string | null | undefined): string | undefined {
  return value && value in GOOGLE_ERRORS ? GOOGLE_ERRORS[value as GoogleError] : undefined;
}

/** The join page's message when the Google address isn't the invited one. */
export const INVITE_OTHER_EMAIL = "This invite is for a different email address";

/** A team invite page, /join/<64 hex characters>. */
export function teamJoinPath(path: string): boolean {
  return /^\/join\/[0-9a-f]{64}$/.test(path.split(/[?#]/)[0] ?? "");
}

/** A self-onboarding page, /onboard/<64 hex characters>. */
function onboardPath(path: string): boolean {
  return /^\/onboard\/[0-9a-f]{64}$/.test(path.split(/[?#]/)[0] ?? "");
}

export type GoogleLanding =
  | { type: "redirect"; path: string }
  /** Sign the Google session out (and drop a Google identity with another address) first. */
  | { type: "refuse"; path: string; dropGoogleIdentity: boolean };

export interface GoogleLandingInput {
  /** Where the flow was going, already through safeNextPath. */
  next: string;
  isWorkerLogin: boolean;
  userEmail: string;
  emailConfirmed: boolean;
  /** Every Google identity on the login. */
  googles: readonly GoogleIdentity[];
  /** The pending invite behind `next` when it is a team invite page, else null. */
  invite: { email: string } | null;
  /** The login's memberships' roles (any company). */
  roles: readonly string[];
}

/**
 * Where a Google sign-in lands, after the code was exchanged and the AP.3 ban check passed:
 * - a worker login never signs in with Google (owner decision 1);
 * - the Google address must be verified and be the login's own address, else signed out (a Google
 *   identity linked with another address is dropped);
 * - an invite is accepted only by the invited address: otherwise signed out, back to the invite
 *   page with "This invite is for a different email address";
 * - a login whose only memberships are worker logins gets the no-access page;
 * - a login with no company and no invite or onboarding page to go to names its new company
 *   (Google sign-up; nothing is created until they do);
 * - otherwise `next`, as the email-link and password sign-ins.
 */
export function googleLanding(input: GoogleLandingInput): GoogleLanding {
  if (input.isWorkerLogin) {
    return {
      type: "refuse",
      path: `${SIGN_IN_PATH}?error=google_worker`,
      dropGoogleIdentity: false,
    };
  }
  if (
    !googleIdentitiesUsable(input.googles, {
      email: input.userEmail,
      emailConfirmed: input.emailConfirmed,
    })
  ) {
    const otherAddress = input.googles.some((g) => !sameEmail(g.email, input.userEmail));
    return {
      type: "refuse",
      path: `${SIGN_IN_PATH}?error=google_email`,
      dropGoogleIdentity: otherAddress,
    };
  }
  const nextPath = input.next.split(/[?#]/)[0] ?? APP_HOME_PATH;
  if (teamJoinPath(input.next) && input.invite && !sameEmail(input.invite.email, input.userEmail)) {
    return { type: "refuse", path: `${nextPath}?error=google_email`, dropGoogleIdentity: false };
  }
  if (input.roles.length > 0 && input.roles.every((role) => role === "worker")) {
    return { type: "redirect", path: NO_ACCESS_PATH };
  }
  if (input.roles.length === 0 && !teamJoinPath(input.next) && !onboardPath(input.next)) {
    return { type: "redirect", path: CREATE_COMPANY_PATH };
  }
  return { type: "redirect", path: input.next };
}

/** Whether Google can be unlinked: only when a trusted password stays as a way in. */
export function canUnlinkGoogle(input: { hasPassword: boolean; googleLinked: boolean }): boolean {
  return input.googleLinked && input.hasPassword;
}
