import "server-only";

import { z } from "zod";

import { nameKey } from "@/server/capabilities/ops-card-data";
import { remindLettersPin } from "@/server/capabilities/letter-previews";
import { emailLetterNotices } from "@/server/people/letter-notices";
import { remindLettersSpec, remindedMessage, type LetterNotice } from "@/server/people/letters";

import type { CardConfig } from "./cards";
import { text } from "./onboarding-cards";
import { selectUnanswered } from "./reads/letters";

/**
 * "Remind everybody who hasn't signed the leave policy" as one card (slice 2.2a), as certificates have.
 *
 * It runs the Letters list's own spec as the person, so their role, the People area, the once-in-3-days rule
 * and the `lira` audit channel all apply. The model names the letter and, if it likes, the people; the
 * prepare step finds the letters as the person, who may know only of some. The notice's words are fixed and
 * say nothing of the letter. The card pins each letter's state: Confirm refuses if any moved.
 */
type Raw = Record<string, unknown>;
type Ctx = Parameters<NonNullable<CardConfig["prepare"]>>[0];

const MAX_ON_CARD = 30;

const REMIND_INPUT = z.object({
  letter: z.string().optional().describe("The letter, by name. Default: every letter waiting."),
  late: z
    .string()
    .optional()
    .describe('"yes" for only those past their date. Default: all waiting.'),
  names: z
    .string()
    .optional()
    .describe("Only these people, by full name, comma separated. Default: everybody waiting."),
});

async function prepareRemind(ctx: Ctx, raw: Raw): Promise<Raw | string> {
  const letter = text(raw, "letter") || undefined;
  const found = await selectUnanswered(ctx.supabase, ctx.organisationId, {
    letter,
    late: /^(yes|true|late)$/i.test(text(raw, "late")),
    limit: 500,
  });
  if (typeof found === "string") return found;
  let { rows } = found;
  const names = text(raw, "names", 2000)
    .split(/\s*(?:,|;|\band\b|&)\s*/i)
    .map((n) => n.trim())
    .filter(Boolean);
  if (names.length > 0) {
    const picked: typeof rows = [];
    for (const name of names) {
      const matches = rows.filter((r) => nameKey(r.person) === nameKey(name));
      const people = new Set(matches.map((r) => r.worker_id));
      if (people.size === 0) return `${name} has no letter waiting that you can see.`;
      if (people.size > 1) {
        return `More than one person called ${name} has a letter waiting. Remind them from People > Letters.`;
      }
      picked.push(...matches.filter((m) => !picked.some((p) => p.id === m.id)));
    }
    rows = picked;
  }
  const ready = rows.filter((r) => r.can_remind);
  if (ready.length === 0) {
    return rows.length > 0
      ? `Everybody waiting was told in the last 3 days (${rows.length}).`
      : "Nobody has a letter waiting that you can see.";
  }
  if (ready.length > MAX_ON_CARD) {
    return `${ready.length} letters are waiting. Lira reminds at most ${MAX_ON_CARD} at a time: name a letter or people, or use Remind on People > Letters.`;
  }
  return { letterIds: ready.map((r) => r.id).join(",") };
}

export const LETTER_CARDS: Readonly<Record<string, CardConfig>> = {
  "letters.remind": {
    spec: remindLettersSpec,
    title: "Remind about a letter",
    toolInput: REMIND_INPUT,
    fields: { letter: "Letter", late: "Only late ones", names: "Only" },
    refuse: { letterIds: "Name the letter or the people; Lira finds the letters." },
    prepare: prepareRemind,
    pin: remindLettersPin,
    pinMessage:
      "A letter on this card was answered, withdrawn or reminded since the card was made. Ask Lira again.",
    follow: async (result) => {
      const sent = await emailLetterNotices((result as { sent: LetterNotice[] }).sent, "reminder");
      return sent > 0 ? `Emailed ${sent}.` : null;
    },
    done: (result) => ({
      message: remindedMessage(result as { sent: LetterNotice[]; skipped: number }),
      link: { href: "/app/people/letters", label: "Open letters" },
    }),
    revalidate: [{ path: "/app/people/letters" }],
  },
};
