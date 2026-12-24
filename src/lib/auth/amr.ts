/**
 * The `amr` methods Supabase Auth writes for a session opened from an emailed link: a one-time
 * code or token hash (`otp`), a magic link, a recovery link, the sign-up confirmation and an
 * invite. Only these prove the person holds the mailbox.
 */
export const EMAIL_LINK_METHODS = [
  "otp",
  "magiclink",
  "recovery",
  "email/signup",
  "invite",
] as const;

/**
 * True only when the access token's `amr` claim shows an email-link session: every method is
 * one of EMAIL_LINK_METHODS. Anything else (a password sign-in, an unknown method, a missing or
 * unreadable claim) is false, so callers fail closed (slice 1.13): only an email-link session may
 * choose the password that then counts. private.session_trusted applies the same list.
 *
 * Slice 2.6a: a two-step code typed after the link (`totp`) stays an email-link session; a code alone isn't.
 */
export function signedInWithEmailLink(amr: unknown): boolean {
  if (!Array.isArray(amr) || amr.length === 0) return false;
  const methods = amr.map((entry) =>
    typeof entry === "object" && entry !== null ? (entry as { method?: unknown }).method : null,
  );
  const link = (m: unknown) =>
    typeof m === "string" && (EMAIL_LINK_METHODS as readonly string[]).includes(m);
  return methods.some(link) && methods.every((m) => link(m) || m === "totp");
}

/**
 * Slice GS.1: true only when the access token's `amr` has an `oauth` method and nothing but `oauth`
 * and `totp` (Google is the only external provider). Like signedInWithEmailLink it fails closed
 * on anything else. A Google session never counts as a password sign-in:
 * private.fresh_password_sign_in and the admin portal's platform_admin_role() both need a `password` entry, which a Google session never has.
 * The database (private.google_session_trusted) also checks the login's verified Google identity
 * has the login's own address; this is the optimistic twin for the proxy and the pages.
 */
export function signedInWithGoogle(amr: unknown): boolean {
  if (!Array.isArray(amr) || amr.length === 0) return false;
  const methods = amr.map((entry) =>
    typeof entry === "object" && entry !== null ? (entry as { method?: unknown }).method : null,
  );
  // Independent review L4: a TOTP step alongside Google still counts as a Google session.
  return methods.includes("oauth") && methods.every((m) => m === "oauth" || m === "totp");
}

/** True when the token's `amr` has a `password` entry (a password was typed for this session). */
export function signedInWithPassword(amr: unknown): boolean {
  return (
    Array.isArray(amr) &&
    amr.some(
      (entry) =>
        typeof entry === "object" &&
        entry !== null &&
        (entry as { method?: unknown }).method === "password",
    )
  );
}

/** app_metadata key the server sets (secret key) when a password was chosen after an email link. */
export const PASSWORD_SET_AT_KEY = "password_set_at";

/**
 * True when the account's password was chosen after its address was confirmed
 * (`password_set_at` at or after `email_confirmed_at`). Only then is a password sign-in
 * trusted: otherwise the password may be one somebody else chose by signing the address up
 * before its owner confirmed it. The database applies the same rule (private.password_trusted).
 */
export function passwordTrusted(
  passwordSetAt: unknown,
  confirmedAt: string | null | undefined,
): boolean {
  const confirmed = confirmedAt ? Date.parse(confirmedAt) : NaN;
  const set = typeof passwordSetAt === "string" ? Date.parse(passwordSetAt) : NaN;
  return !Number.isNaN(confirmed) && !Number.isNaN(set) && set >= confirmed;
}

export type InvitePasswordStep =
  /** Accept as is: the account's password is trusted. */
  | "ready"
  /** Arrived through an email link and no trusted password yet: choose one, then accept. */
  | "set_password"
  /** Signed in with a password that is not trusted: use an email link and choose a new one. */
  | "use_email_link";

/**
 * What the join page asks for before accepting (slice 1.13). The database applies the same rule
 * (accept_membership_invite, SQLSTATE MLPW1).
 */
export function invitePasswordStep(input: {
  fromEmailLink: boolean;
  confirmedAt: string | null;
  passwordSetAt: unknown;
  /**
   * Slice GS.1: a Google session whose verified Google address is the login's own (checked on
   * the server). Accepts as is, with no password: Google showed the person holds the address.
   */
  fromGoogle?: boolean;
}): InvitePasswordStep {
  if (passwordTrusted(input.passwordSetAt, input.confirmedAt)) return "ready";
  if (input.fromGoogle && input.confirmedAt) return "ready";
  return input.fromEmailLink ? "set_password" : "use_email_link";
}
