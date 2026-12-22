/**
 * The notice a person reads before their first profile picture (CLAUDE.md rule 9). DRAFT, for the
 * lawyer to confirm (docs/legal/README.md): version 0.x is never an approved legal text. It is a
 * notice, not consent: a picture is optional and nothing at work depends on it. A new version
 * needs a migration that lets private.profile_photo_notice_known() record it.
 */
export const PROFILE_PHOTO_NOTICE_VERSION = "0.2";

/** How long a picture is kept, unseen, after the person leaves (sweep_profile_photos). */
export const LEAVER_PHOTO_DAYS = 30;

export const PROFILE_PHOTO_NOTICE = {
  title: "Before you add a picture",
  points: [
    "It's so the people you work with can tell who's who. It's never used to clock you in, to match faces or to decide anything about you.",
    "People in your company who can already see your name here can see it. It's never on payslips, invoices or emails.",
    "If your company gives you an ID card, the card uses a copy of this picture. You read a separate notice first.",
    "You don't have to add one, and nothing at work depends on it. Change it or remove it here whenever you like, and the old file is deleted.",
    `An owner, an admin or HR can remove it, and you'll see why. If you leave, it stops showing at once and is deleted after ${LEAVER_PHOTO_DAYS} days.`,
  ],
  confirm: "I have read this",
} as const;
