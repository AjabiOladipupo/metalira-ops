/**
 * The database's own refusals say the words the app has since dropped (slice 13.3): "roster",
 * "punch", "Work Unit". A few of them reach a person as they are, because they hold what the shared
 * sentence can't: a name, a day, whose rota it is. Those pass through here, so a function in the
 * database needn't be made again for a word. tests/unit/words/database-words.test.ts reads every
 * refusal in the migrations and fails when one would still show an old word.
 */
const NOW: readonly (readonly [RegExp, string])[] = [
  [/\brostered\b/g, "rota"],
  [/\bRosters\b/g, "Rotas"],
  [/\brosters\b/g, "rotas"],
  [/\bRoster\b/g, "Rota"],
  [/\broster\b/g, "rota"],
  [/\bPunches\b/g, "Clock-ins"],
  [/\bpunches\b/g, "clock-ins"],
  [/\bpunch\b/g, "clock-in"],
  [/\bA Work Unit\b/g, "Approved work"],
  [/\b(a|A new) Work Unit\b/g, "approved work"],
  [/\bWork Units?\b/g, "approved work"],
  [/\bunbilled work\b/g, "work not yet billed"],
  [/\bin Collections\b/g, "in Money in"],
  [/\(collections\)/g, "(Money in)"],
];

export function inAppWords(message: string): string {
  let said = message;
  for (const [old, now] of NOW) said = said.replace(old, now);
  return said;
}
