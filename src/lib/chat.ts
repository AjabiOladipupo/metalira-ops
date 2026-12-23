import { normaliseDigits } from "@/lib/personal-number";
import { DIGIT_RUN, scanOutsideProtected } from "@/lib/text-numbers";

/**
 * Slice 14.0: team chat's switch, its limits and the warning before a personal number is sent
 * (docs/PHASE_14.md "14.0 design"). Pure and free of server imports, so the screens of 14.1 use it.
 */

/** Who has team chat (`organisations.chat_mode`). Off until an owner turns it on. */
export const CHAT_MODES = ["off", "managers", "everyone"] as const;
export type ChatMode = (typeof CHAT_MODES)[number];

export function isChatMode(value: unknown): value is ChatMode {
  return typeof value === "string" && (CHAT_MODES as readonly string[]).includes(value);
}

export const CHAT_MODE_LABELS: Record<ChatMode, string> = {
  off: "Off",
  managers: "Managers only",
  everyone: "Everyone",
};

/**
 * What an owner is told before "managers only": who leaves their groups. `null` is a count that
 * couldn't be read, and they are still told.
 */
export function managersOnlyWarning(people: number | null): string {
  const who =
    people === null
      ? "Anyone on the phone app who is in a group leaves it."
      : people === 1
        ? "1 person on the phone app is in a group and leaves it."
        : `${people.toLocaleString("en-NG")} people on the phone app are in groups and leave them.`;
  return `${who} If you turn chat back on for everyone, the groups the app makes take them back and a manager adds them to the others, and they read only what is said from then on. Chats between two people stay.`;
}

export const CHAT_MODE_HINTS: Record<ChatMode, string> = {
  off: "Nobody can open team chat. Messages already sent are kept.",
  managers: "People with a manager login can message each other.",
  everyone:
    "Managers can message anyone. People on the phone app can message their team, their supervisor, their line manager and HR.",
};

/**
 * The limits, as `private.chat_limits()` holds them in the database, which decides
 * (tests/rls/team-chat.test.ts compares the two).
 */
export const CHAT_LIMITS = {
  messageChars: 4000,
  messagesAMinute: 20,
  messagesADay: 1000,
  newChatsAnHour: 20,
  peopleAddedAnHour: 500,
  groupPeople: 100,
  groupNameChars: 80,
  editMinutes: 15,
  // Slice 14.4a: files.
  fileBytes: 10 * 1024 * 1024,
  smallPhotoBytes: 64 * 1024,
  voiceSeconds: 300,
  filesADay: 100,
  fileBytesADay: 50 * 1024 * 1024,
  filesUnfinished: 10,
  companyFilesUnfinished: 20,
  trialFilesUnfinished: 5,
  allFilesUnfinished: 40,
  companyFilesADay: 1000,
  removedFileDays: 7,
  // Slice 14.4b.
  mentionsAMessage: 20,
  workerMentionsAMessage: 5,
  everyoneADay: 5,
  reactionsAMinute: 30,
  reactionSignalPeople: 25,
  // Slice 14.7.
  reactionsADay: 300,
  signalPauseSeconds: 10,
  fileBytesOpenedADay: 300 * 1024 * 1024,
  wordBytesADay: 1024 * 1024,
  companyWordBytesADay: 10 * 1024 * 1024,
  messageRowBytes: 500,
  chatSwitchesADay: 20,
} as const;

/** Slice 14.3: the kinds of group the app makes and keeps up to date (`organisations.chat_groups`). */
export const CHAT_GROUP_KINDS = ["team", "site", "department", "project"] as const;
export type ChatGroupKind = (typeof CHAT_GROUP_KINDS)[number];

/** Who writes in a kind of group. A kind that isn't set is off. */
export const CHAT_GROUP_WRITERS = ["everyone", "leaders"] as const;
export type ChatGroupWriters = (typeof CHAT_GROUP_WRITERS)[number];
export type ChatGroupKinds = Partial<Record<ChatGroupKind, ChatGroupWriters>>;

export const CHAT_GROUP_LABELS: Record<ChatGroupKind, string> = {
  team: "Teams",
  site: "Places of work",
  department: "Departments",
  project: "Projects",
};

/** Why someone is in a group nobody made by hand. */
export const CHAT_GROUP_WHO: Record<ChatGroupKind, string> = {
  team: "A supervisor who uses the phone app, everyone who reports to them, and the supervisor's own manager.",
  site: "Everyone who works there today, and the people they report to.",
  department:
    "Everyone in the department and the departments under it, its head, and the people they report to.",
  project: "The project's manager and members, and everyone working on it, until it is done.",
};

/** Slice 14.5: urgent messages a manager may send. `private.phone_alert_limits()` holds the same. */
export const URGENT_LIMITS = { anHour: 3, aDay: 10 } as const;

/** Slice 14.6: what is wrong with a message someone reports (`private.chat_reports.reason`). */
export const REPORT_REASONS = ["bullying", "threat", "sexual", "private_details", "other"] as const;
export type ReportReason = (typeof REPORT_REASONS)[number];
export const REPORT_REASON_LABELS: Record<ReportReason, string> = {
  bullying: "Bullying or insults",
  threat: "A threat",
  sexual: "Unwanted sexual words",
  private_details: "Someone's private details",
  other: "Something else",
};
export const REPORT_NOTE_CHARS = 1000;

/** The team chat notice in use (`private.chat_notice_known`). */
export const CHAT_NOTICE_VERSION = "0.4";

/**
 * A group's name: nothing hidden and no direction marks, which make one name pass for another, and at least
 * one character that can be seen (`private.chat_name_ok`, tests/rls/team-chat-safety.test.ts).
 */
export function groupNameOk(name: string): boolean {
  return (
    name.isWellFormed() &&
    !/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}<>\u{34f}\u{115f}\u{1160}\u{17b4}\u{17b5}\u{180b}-\u{180f}\u{3164}\u{fe00}-\u{fe0e}\u{ffa0}\u{e0000}-\u{e0fff}]/u.test(
      name,
    ) &&
    /[^\s\u2800]/u.test(name)
  );
}

/** What a message looks like it holds. */
export type PrivateNumberKind = "bvn_or_nin" | "account_number" | "pension_pin";

export const PRIVATE_NUMBER_WARNINGS: Record<PrivateNumberKind, string> = {
  bvn_or_nin: "This looks like a BVN or NIN. Everyone in this chat would see it. Send it anyway?",
  account_number:
    "This looks like a bank account number. Everyone in this chat would see it. Send it anyway?",
  pension_pin: "This looks like a pension PIN. Everyone in this chat would see it. Send it anyway?",
};

const RSA_PIN = /PEN[\s.\-/]{0,2}(?:\d[\s.\-/]{0,2}){11}\d(?!\d)/i;
/** A date as people write one ("22/12/2026"): never part of a number next to it. */
const DATE = /(?<!\d)\d{1,2}([/.-])\d{1,2}\1(?:\d{4}|\d{2})(?!\d)/g;
/** A Nigerian mobile number: people send these to each other all day. */
const MOBILE = /^(?:0|234)[789][01]\d{8}$/;

function kindOf(digits: string): PrivateNumberKind | null {
  if (MOBILE.test(digits)) return null;
  if (digits.length === 11) return "bvn_or_nin";
  if (digits.length === 10) return "account_number";
  return null;
}

/** A run of digits as it is, or the groups in it: "0123 456 789 5000" holds an account number. */
function kindInRun(run: string): PrivateNumberKind | null {
  const groups = run.split(/\D+/).filter((g) => g !== "");
  const all = groups.join("");
  if (MOBILE.test(all)) return null;
  const whole = kindOf(all);
  if (whole) return whole;
  for (let from = 0; from < groups.length; from += 1) {
    let joined = "";
    for (const group of groups.slice(from)) {
      // Groups of one or two digits next to others are dates and times, not one number.
      if (group.length < 3) break;
      joined += group;
      if (joined.length > 11) break;
      const kind = kindOf(joined);
      if (kind) return kind;
    }
  }
  return null;
}

/**
 * Whether a message looks like it holds a BVN, an NIN, a bank account number or a pension PIN, for
 * a warning before it is sent. It returns the kind only, never the number: nothing here, and no
 * caller, stores or logs what matched. The person may still send it: a warning can be wrong either
 * way (a mobile number is left alone, so a BVN written like one isn't caught).
 */
export function privateNumberIn(text: string): PrivateNumberKind | null {
  const plain = normaliseDigits(text).replace(DATE, " date ");
  if (RSA_PIN.test(plain)) return "pension_pin";
  let found: PrivateNumberKind | null = null;
  scanOutsideProtected(plain, (marked) => {
    for (const run of marked.match(DIGIT_RUN) ?? []) found ??= kindInRun(run);
    return marked;
  });
  return found;
}
