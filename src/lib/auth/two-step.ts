/**
 * Slice 2.6a: two-step sign-in for managers. The pure parts: what the pages do for a login, and the words
 * they share. The database decides (private.two_step_passed); this only says which page comes next.
 */

/** The code page, and the set-up page for someone past the date. Outside /app, like /set-password. */
export const TWO_STEP_PATH = "/two-step";
/** The emailed links of a reset Metalira support started: /two-step/reset/<token>. */
export const TWO_STEP_RESET_PATH = "/two-step/reset";
/** Where a manager switches it on and off. */
export const TWO_STEP_SETTINGS = "/app/settings/account#two-step";

/** A phone and a spare, and one more while changing phones. */
export const MAX_DEVICES = 3;

export interface TwoStepState {
  /**
   * `off`: this login is asked nothing (never switched on, not signed in, or a database without 2.6a).
   * `live`: the database's own answer.
   * `tryout`: a preview whose database doesn't have 2.6a yet. Only the pages ask.
   */
  mode: "off" | "live" | "tryout";
  on: boolean;
  /** This session has passed the code, or owes none. */
  passed: boolean;
  required: boolean;
  dueAt: string | null;
  overdue: boolean;
  seesPay: boolean;
  metaliraAdmin: boolean;
  lockedUntil: string | null;
  /** When a reset Metalira support started takes effect, once confirmed. */
  resetDueAt: string | null;
  /** This session typed the code sent to the login's own email, so it may switch it on. */
  emailConfirmed: boolean;
}

export const TWO_STEP_OFF: TwoStepState = {
  mode: "off",
  on: false,
  passed: true,
  required: false,
  dueAt: null,
  overdue: false,
  seesPay: false,
  metaliraAdmin: false,
  lockedUntil: null,
  resetDueAt: null,
  emailConfirmed: false,
};

export type TwoStepNext = "none" | "code" | "set_up";

/** What this session still owes before anything opens. */
export function twoStepNext(state: TwoStepState): TwoStepNext {
  if (state.mode === "off" || state.passed) return "none";
  return state.on ? "code" : "set_up";
}

/**
 * Is a failed read of `my_two_step` the one failure that means "this database doesn't have 2.6a yet"?
 * PostgREST answers exactly this when no such function exists. Everything else (a timeout, a refusal, a
 * database error) is not, and opens nothing.
 */
export function functionMissing(error: { code?: string | null } | null | undefined): boolean {
  return error?.code === "PGRST202";
}

/**
 * Try-out mode: a Vercel preview, exactly, whose database has no 2.6a. In production, while the app is
 * newer than the database, sign-in works as it did before.
 *
 * TRY-OUT ONLY: remove with everything that names `tryout` in the first slice after 2.6a is merged.
 */
export function tryOutMode(
  vercelEnv: string | undefined,
  error: { code?: string | null } | null | undefined,
): boolean {
  return vercelEnv === "preview" && functionMissing(error);
}

/** The code page, coming back to `next` after it. */
export function twoStepHref(next: string): string {
  return next === "/app" ? TWO_STEP_PATH : `${TWO_STEP_PATH}?next=${encodeURIComponent(next)}`;
}

/** Six digits, however they were typed or pasted ("123 456"). */
export function cleanCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 20) return null;
  const digits = value.replace(/[\s-]/g, "");
  return /^[0-9]{6}$/.test(digits) ? digits : null;
}

export const TWO_STEP_TEXT = {
  apps: "Google Authenticator, Microsoft Authenticator, Apple Passwords and 2FAS are all free and all work.",
  needCode: "Type the 6-digit code from the app on your phone.",
  wrong: "That code didn't work. Type the one your phone app shows now.",
  /** After two refusals: a phone whose clock is wrong shows wrong codes. */
  clock:
    "That code didn't work either. Check that your phone sets its time automatically, then type the code it shows now.",
  locked: "Too many wrong codes. Wait 15 minutes, then sign in again.",
  busy: "Too many tries at once. Wait a minute and try again.",
  failed: "We couldn't check the code just now. Try again in a minute.",
  ended: "Your sign-in has ended. Sign in again.",
  tryOut:
    "Try-out. This preview asks for the code; the live app doesn't yet. The live app will first email you a code, to check it is you turning it on: this preview skips that. Requiring it for others, resets, the lock after 5 wrong codes and the emails aren't part of the try-out either.",
  admin:
    "You also use this phone app for the Metalira admin portal. Turning two-step sign-in off here keeps the phone app, because the portal needs it.",
} as const;

/** Eight digits, from the email sent before switching it on: longer than a phone app's code, to tell apart. */
export function cleanEmailCode(value: unknown): string | null {
  if (typeof value !== "string" || value.length > 24) return null;
  const digits = value.replace(/[\s-]/g, "");
  return /^[0-9]{8}$/.test(digits) ? digits : null;
}

/** Who an owner may require it for. */
export const TWO_STEP_RULES = {
  nobody: "Nobody has to",
  pay: "Everyone who sees pay and bank details",
  everyone: "Every manager",
} as const;
export type TwoStepRule = keyof typeof TWO_STEP_RULES;
export const isTwoStepRule = (value: unknown): value is TwoStepRule =>
  typeof value === "string" && value in TWO_STEP_RULES;
