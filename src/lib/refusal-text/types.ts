/**
 * One plain refusal (slice 11.0): why it was refused, who can do it (an empty string when no one
 * can, or when the sentence already says), and what to do next. The three parts are kept apart so
 * a screen can show them as a short list; `refusalText()` joins them into one message.
 *
 * Wording rules: sentence case, plain words, no emoji, no numbers that belong to a record, no
 * names, and nothing that says whether a record the person can't see exists.
 */
export type RefusalEntry = readonly [why: string, who: string, next: string];

export type RefusalEntries = Readonly<Record<string, RefusalEntry>>;
