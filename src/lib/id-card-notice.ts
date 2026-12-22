/**
 * The notice a person reads before they can have an ID card (CLAUDE.md rule 9). DRAFT, for the
 * lawyer to confirm (docs/legal/README.md): version 0.x is never an approved legal text. It is a
 * notice, not consent. A new version needs a migration that lets private.id_card_notice_known()
 * record it.
 */
import { LEAVER_CARD_PHOTO_DAYS } from "./id-cards";

export const ID_CARD_NOTICE_VERSION = "0.1";

export const ID_CARD_NOTICE = {
  title: "Before you have an ID card",
  points: [
    "Your card shows your picture, name, job title, department, staff ID and company. It's so people you meet at work can check that you work here.",
    "Anyone who scans the code on your card sees your picture, name, job title, staff ID and company, your company's phone number, and the date the card runs to. They don't need to sign in.",
    "The card never shows your phone number, home address, date of birth, NIN, bank details or where you are. Your company isn't told who scanned it.",
    "The card uses a copy of your profile picture. If you don't have one, HR can take a picture of you for the card only. It never becomes your profile picture, and it's never used to clock you in or to match faces.",
    "You can have the picture removed, in the app or by asking HR. The card then stops working. Changing your profile picture later doesn't change the card.",
    `When you leave, or the card is lost or replaced, the code stops working. The card's picture is deleted within ${LEAVER_CARD_PHOTO_DAYS} days.`,
  ],
  confirm: "I have read this",
} as const;
