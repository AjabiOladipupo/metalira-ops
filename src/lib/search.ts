/**
 * Search (slice 4.1a, docs/PHASE_12_WAVE_4.md): pure and browser-safe. People are found by name or
 * staff ID, clients, sites and projects by name, invoices by number. Never by phone, email, bank
 * or ID number: those columns are not read.
 */

export const SEARCH_MIN_LENGTH = 2;
export const SEARCH_MAX_LENGTH = 80;
/** Rows shown of each kind. */
export const SEARCH_PER_GROUP = 10;

const MAX_WORDS = 5;

/** What was typed, trimmed and tidied, at most SEARCH_MAX_LENGTH characters. */
export function searchText(value: string | string[] | undefined): string {
  const raw = (Array.isArray(value) ? value[0] : value) ?? "";
  return raw
    .replace(/\s+/g, " ")
    .replace(/\p{Cc}/gu, "")
    .trim()
    .slice(0, SEARCH_MAX_LENGTH)
    .trim();
}

/**
 * The words every result must hold. The characters that mean something to the database's pattern
 * match or filter syntax (% \ * ") separate words instead. Empty when too short to search.
 */
export function searchWords(text: string): string[] {
  const words = text
    .toLowerCase()
    .split(/[\s%\\*"]+/)
    .filter(Boolean)
    .slice(0, MAX_WORDS);
  return words.join(" ").length >= SEARCH_MIN_LENGTH ? words : [];
}

/** Whether a person's name or staff ID holds every word, in any order. */
export function matchesWords(
  person: { firstName: string; lastName: string; staffId: string },
  words: readonly string[],
): boolean {
  const text = `${person.firstName} ${person.lastName} ${person.staffId}`.toLowerCase();
  return words.length > 0 && words.every((w) => text.includes(w));
}
