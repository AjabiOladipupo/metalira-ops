/**
 * Employee ID cards (docs/ID_CARDS.md): the rules and measurements the screens, the server and
 * the printed card share. No secrets: the code on a card is worked out in src/server/people.
 */

/** The database deletes a leaver's or an expired card's picture this many days later. */
export const LEAVER_CARD_PHOTO_DAYS = 30;
/** "Keep the old card working": never past the old card's own end date. */
export const KEEP_OLD_CARD_DAYS = 14;
/** People on one page of pictures to check, and the most made at once. */
export const CARDS_AT_ONCE = 50;
/** A card on a screen says "Active" only this long after the server last said so. */
export const FRESH_MINUTES = 10;
/** With no network, a card stays on the screen only this long after the server last checked it. */
export const SHOWN_HOURS = 24;

/** Whether a card may still be shown. A phone's clock set back doesn't make an old check new. */
export function checkedLately(checkedAt: string, now: number): boolean {
  return Math.abs(now - new Date(checkedAt).getTime()) <= SHOWN_HOURS * 3_600_000;
}

export type IdCardState = "ready" | "card" | "no_picture" | "notice" | "no_job_title";

export type IdCardStop = "lost" | "ended" | "left" | "photo_removed" | "replaced" | "renewed";

/** 26 characters of a-z and 2-7: 130 bits. */
export const CARD_CODE = /^[a-z2-7]{26}$/;

/** Everything printed on a card. Pictures are data addresses, so a card also opens offline. */
export interface IdCardFace {
  companyName: string;
  logo: string | null;
  /** The company's Main colour and the text colour that reads on it (PDF.1). */
  main: string;
  ink: string;
  photo: string | null;
  fullName: string;
  jobTitle: string;
  department: string | null;
  staffId: string;
  /** "22 Dec 2026" */
  issued: string;
  validUntil: string;
  address: string | null;
  phone: string | null;
  code: CardCode | null;
}

/** The scan code as squares: `size` across, dark ones as one SVG path. */
export interface CardCode {
  size: number;
  path: string;
  /** Printed under the code, so a card with a code to another site is easy to spot. */
  host: string;
}

/** What a card stopped for, on the person page and in its history. */
export const STOP_LABELS: Record<IdCardStop, string> = {
  lost: "was reported lost",
  ended: "was ended",
  left: "stopped when they left",
  photo_removed: "stopped when their picture was removed",
  replaced: "was replaced",
  renewed: "was renewed",
};

/** The same, to the person whose card it was. */
export const MY_STOP_TEXT: Record<IdCardStop, string> = {
  lost: "Your last card was reported lost. Ask HR for a new one.",
  ended: "Your last card was ended. Ask HR if you need a new one.",
  left: "Your last card stopped when you left. Ask HR for a new one.",
  photo_removed:
    "Your last card stopped when your profile picture was removed. Ask HR for a new one.",
  replaced: "Your last card was replaced.",
  renewed: "Your last card was renewed.",
};

/** The card is drawn on a 340 x 539 grid: 54 x 85.6 mm. */
export const CARD_WIDTH = 340;
export const CARD_HEIGHT = 539;

export interface TextFit {
  size: number;
  lines: number;
}

/**
 * The largest of `options` at which `text` fits `width`, wrapping between words. A rough width
 * for each letter is enough: the smallest option also clips, so nothing ever runs off the card.
 */
export function fitText(
  text: string,
  width: number,
  options: readonly TextFit[],
  perLetter = 0.6,
): TextFit {
  const words = text.split(/\s+/).filter(Boolean);
  for (const option of options) {
    const room = Math.floor(width / (option.size * perLetter));
    let lines = 1;
    let used = 0;
    for (const word of words) {
      const letters = [...word].length;
      if (letters > room) {
        lines = Infinity;
        break;
      }
      const next = used === 0 ? letters : used + 1 + letters;
      if (next > room) {
        lines += 1;
        used = letters;
      } else {
        used = next;
      }
    }
    if (lines <= option.lines) return option;
  }
  return options.at(-1)!;
}

const one = (size: number): TextFit => ({ size, lines: 1 });
const two = (size: number): TextFit => ({ size, lines: 2 });

/** The sizes each long text may take, largest first. */
export const cardFits = {
  company: (text: string) => fitText(text, 250, [one(15), two(13), two(11), { size: 9, lines: 3 }]),
  name: (text: string) =>
    fitText(text, 300, [
      one(31),
      one(27),
      one(23),
      two(23),
      two(20),
      two(17),
      { size: 14, lines: 3 },
    ]),
  job: (text: string) => fitText(text, 300, [one(16), one(14), two(13), two(11)], 0.55),
  staffId: (text: string) =>
    fitText(text, 180, [one(20), one(16), one(13), one(10), { size: 8, lines: 3 }], 0.62),
  department: (text: string) => fitText(text, 180, [one(14), two(12), two(10)], 0.56),
};

/** "First", "Second", … "Number 6". */
export function cardOrdinal(n: number): string {
  return ["First", "Second", "Third", "Fourth", "Fifth"][n - 1] ?? `Number ${n}`;
}

export function initialOf(companyName: string): string {
  return ([...companyName.trim()][0] ?? "?").toUpperCase();
}

// Printing (slice ID.2) ------------------------------------------------------------------------

export const PRINT_LAYOUTS = ["card", "a4"] as const;
export type PrintLayout = (typeof PRINT_LAYOUTS)[number];
/** Cards in one file: ten A4 sheets. More people become more files, never fewer cards. */
export const CARDS_A_FILE = 90;
export const CARDS_A_SHEET = 9;

/** Staff IDs named for cards whose picture didn't load; the rest are counted. */
export const NO_PICTURE_NAMED = 20;

/** Working cards left out of a file because their picture didn't load, by staff ID. */
export function noPictureText(staffIds: readonly string[], more = 0): string {
  if (staffIds.length === 1 && more === 0) {
    return `The picture for ${staffIds[0]} didn't load, so that card isn't in the file. Print it again in a minute.`;
  }
  const named = staffIds.slice(0, NO_PICTURE_NAMED);
  const rest = staffIds.length - named.length + more;
  return `The pictures for ${named.join(", ")}${rest > 0 ? ` and ${rest} more` : ""} didn't load, so those cards aren't in the file. Print them again in a minute.`;
}

/** Everyone, in files of `CARDS_A_FILE`. */
export function printFiles<T>(cards: readonly T[]): T[][] {
  return Array.from({ length: Math.ceil(cards.length / CARDS_A_FILE) }, (_, i) =>
    cards.slice(i * CARDS_A_FILE, (i + 1) * CARDS_A_FILE),
  );
}

/** What a person sees about their own card. */
export interface MyIdCard {
  enabled: boolean;
  noticeRead: boolean;
  /** When HR recorded giving them the notice, and they haven't read it in the app. */
  noticeGivenAt: string | null;
  hasPicture: boolean;
  /** Their newest card, working or not. */
  card: {
    id: string;
    works: boolean;
    validUntil: string;
    stopped: IdCardStop | null;
    /** HR took its picture for the card only. */
    hrPicture: boolean;
  } | null;
  /** Drawn only while it works. */
  face: IdCardFace | null;
  timeZone: string;
}
