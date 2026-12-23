/** The words slice 13.3 dropped, for the tests that look for them. */

/** The old word, and what to write instead. */
export const OLD: readonly (readonly [RegExp, string])[] = [
  [/\brosters?\b/i, `"rota"`],
  [/\b(un)?rostered\b/i, `"on the rota" (or "rota hours", "rota days")`],
  [/\brostering\b/i, `"planning the rota"`],
  [/\bpunch(es|ed|ing)?\b/i, `"clock-in" or "clock-out"`],
  [/\bwork units?\b/i, `"approved work" or "approved days"`],
  [/\bunbilled\b/i, `"Ready to bill" (the page) or "work not yet billed"`],
  [/\bcollections\b/i, `"Money in" (the page) or "payments"`],
  [/\bmapping incomplete\b/i, `"Not mapped yet"`],
  [/\bcoming soon\b/i, `nothing: leave it out until it works`],
  [/\bphase \d+\b/i, `what the app does, not our build plan`],
];
export const OLD_WORDS = new RegExp(OLD.map(([re]) => re.source).join("|"), "i");
