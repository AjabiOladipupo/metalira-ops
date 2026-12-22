/**
 * The job title typed on an onboarding invite (slice 12.2), the rules both sides share. Pure: safe
 * for client components. The database is the authority: `private.invite_job_title_clean` and
 * `private.invite_job_title_ok` (migration 20261229100000_invite_job_titles.sql) decide the same
 * way, and tests/rls/self-onboarding.test.ts runs fixtures/people/invite-job-titles.json there.
 *
 * The title goes in an email from Metalira's domain to someone who has never heard of us, so it
 * passes a person's own job title rules and more: 60 characters, letters used in Nigerian
 * languages and English only (no Cyrillic, Greek or other look-alikes, no invisible characters),
 * nothing a mail app could turn into a link, and at most 4 digits, so no phone number either.
 */

export const INVITE_JOB_TITLE_MAX = 60;

/** Latin letters, with the accented and dotted ones; never the click letters that look like "|". */
const LETTER =
  "A-Za-z\\u00C0-\\u00D6\\u00D8-\\u00F6\\u00F8-\\u01BF\\u01C4-\\u024F\\u0253\\u0254\\u0256\\u0257\\u025B\\u1E00-\\u1EFF";
/** Tone marks and dots below that have no single-character form ("ẹ́"). */
const MARK = "\\u0300\\u0301\\u0304\\u0323";

const ALLOWED = new RegExp(`^[${LETTER}${MARK}0-9 &/,'().-]+$`);
const STARTS_WELL = new RegExp(`^[${LETTER}0-9]`);
const HAS_LETTER = new RegExp(`[${LETTER}]`);
const STACKED_MARKS = new RegExp(`[${MARK}]{2}`);
/** "paypal.co", "Asst.Manager", "10.0": a dot with no space after it reads as an address. */
const LINK_LIKE = new RegExp(`\\.([${LETTER}${MARK}]{2}|[0-9])|www\\.`, "i");
const FIVE_DIGITS = /([0-9][^0-9]*){5}/;

/** As the database keeps it: NFKC, plain quotes and dashes, single spaces, trimmed. */
export function cleanInviteJobTitle(text: string): string {
  return text
    .normalize("NFKC")
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(/[\u2010-\u2014]/g, "-")
    .replace(/[\t\n\v\f\r \u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+/g, " ")
    .replace(/^ +| +$/g, "");
}

/** Why a cleaned title can't go on an invite, or null when it can. */
export function inviteJobTitleProblem(title: string): string | null {
  if (title === "") return "Enter their job title";
  if ([...title].length > INVITE_JOB_TITLE_MAX) {
    return `Job title must be ${INVITE_JOB_TITLE_MAX} characters or fewer`;
  }
  if (LINK_LIKE.test(title)) return "Leave web addresses out of the job title";
  if (
    !ALLOWED.test(title) ||
    !STARTS_WELL.test(title) ||
    !HAS_LETTER.test(title) ||
    STACKED_MARKS.test(title)
  ) {
    return "Use ordinary letters, numbers and simple punctuation in the job title";
  }
  if (FIVE_DIGITS.test(title)) return "Leave phone and other long numbers out of the job title";
  return null;
}
